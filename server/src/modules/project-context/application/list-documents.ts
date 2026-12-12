import type { RepoRef } from '@devdigest/shared/adapters';
import { documentType, type ProjectContextDocumentType } from '../domain/document-type.js';
import { compilePatterns, isProjectContextPath, type CompiledPatterns } from '../domain/patterns.js';

/**
 * Project context discovery (spec AC-2, AC-5, AC-7–AC-11): which Markdown
 * documents a repository's local copy holds, their token counts, and how many
 * agents use each. Read-only: every port reads; nothing writes to the local copy.
 */

/** A regular file of a commit tree. */
export interface TreeFile {
  path: string;
  /** Blob ID; equal IDs mean equal content. */
  blob: string;
  bytes: number;
}

/** The local copy's HEAD commit and its regular files. */
export interface CheckoutTree {
  head: string;
  files: TreeFile[];
}

export interface ScanRepo {
  /** The HEAD tree of the repository's local copy; undefined when there is no local copy. */
  headTree(repo: RepoRef): Promise<CheckoutTree | undefined>;
  /**
   * Text of the given paths at a commit. A path is absent from the result when
   * it cannot be read as text or is over the per-file read limit.
   */
  read(repo: RepoRef, sha: string, paths: string[]): Promise<Map<string, string>>;
}

export interface ProjectContextPorts {
  /** The workspace's repository, or undefined when it does not exist there. */
  findRepo(workspaceId: string, repoId: string): Promise<RepoRef | undefined>;
  scan: ScanRepo;
  countTokens(text: string): number;
  /** Number of distinct agents that use each path of the repository (AC-5). */
  usedBy(workspaceId: string, repoId: string): Promise<Map<string, number>>;
}

export interface ProjectContextSettings {
  patterns: readonly string[];
  limitTokens: number;
  /** Bound of the token cache, in blobs. */
  tokenCacheSize?: number;
}

export interface DiscoveredDocument {
  path: string;
  name: string;
  folder: string;
  type: ProjectContextDocumentType | null;
  bytes: number;
  /** Null when the file cannot be read as text or is over the size limit. */
  tokens: number | null;
  usedBy: number;
}

interface Settings {
  /** The active patterns joined by one space. */
  pattern: string;
  limitTokens: number;
}

export type DocumentList =
  | ({ status: 'not_cloned' } & Settings)
  | ({
      status: 'ready';
      scannedAt: Date;
      files: number;
      tokensTotal: number;
      documents: DiscoveredDocument[];
    } & Settings);

export type ListResult = { kind: 'not_found' } | { kind: 'list'; list: DocumentList };

export type DocumentResult =
  | { kind: 'not_found' }
  | { kind: 'not_listed' }
  | { kind: 'document'; path: string; content: string | null; tokens: number | null };

interface ScannedDocument {
  path: string;
  blob: string;
  bytes: number;
  tokens: number | null;
}

interface Scan {
  /** Start order; a scan that started earlier never replaces a later one. */
  order: number;
  head: string;
  scannedAt: Date;
  documents: ScannedDocument[];
}

const DEFAULT_TOKEN_CACHE_SIZE = 10_000;

/** Repository IDs are UUIDs; one repository has one scan whatever the letter case. */
const scanKey = (repoId: string) => repoId.toLowerCase();

export class ProjectContextCatalog {
  private readonly compiled: CompiledPatterns;
  private readonly pattern: string;
  /** Latest scan per lower-cased repository ID; saves compare repository IDs without case. */
  private readonly scans = new Map<string, Scan>();
  private scanOrder = 0;
  /** Token count per blob ID, in insertion order for eviction. Null: not readable as text. */
  private readonly tokens = new Map<string, number | null>();
  private readonly tokenCacheSize: number;

  constructor(
    private readonly ports: ProjectContextPorts,
    private readonly settings: ProjectContextSettings,
  ) {
    this.compiled = compilePatterns(settings.patterns);
    this.pattern = settings.patterns.join(' ');
    this.tokenCacheSize = settings.tokenCacheSize ?? DEFAULT_TOKEN_CACHE_SIZE;
  }

  /** The list from the last scan, or a new scan when there is none. */
  list(workspaceId: string, repoId: string): Promise<ListResult> {
    return this.load(workspaceId, repoId, false);
  }

  /** Scan the local copy again (AC-7). */
  refresh(workspaceId: string, repoId: string): Promise<ListResult> {
    return this.load(workspaceId, repoId, true);
  }

  /**
   * One listed document with its text at the scanned commit (AC-8). Only paths
   * of the current list are read, so a request cannot reach any other file.
   */
  async document(workspaceId: string, repoId: string, path: string): Promise<DocumentResult> {
    const repo = await this.ports.findRepo(workspaceId, repoId);
    if (!repo) return { kind: 'not_found' };
    const scan = this.scans.get(scanKey(repoId)) ?? (await this.scan(repoId, repo));
    const doc = scan?.documents.find((candidate) => candidate.path === path);
    if (!scan || !doc) return { kind: 'not_listed' };
    const content = doc.tokens === null ? undefined : (await this.ports.scan.read(repo, scan.head, [path])).get(path);
    return { kind: 'document', path, content: content ?? null, tokens: doc.tokens };
  }

  private async load(workspaceId: string, repoId: string, rescan: boolean): Promise<ListResult> {
    const repo = await this.ports.findRepo(workspaceId, repoId);
    if (!repo) return { kind: 'not_found' };
    const scan = (!rescan && this.scans.get(scanKey(repoId))) || (await this.scan(repoId, repo));
    const settings = { pattern: this.pattern, limitTokens: this.settings.limitTokens };
    if (!scan) return { kind: 'list', list: { status: 'not_cloned', ...settings } };
    const usedBy = await this.ports.usedBy(workspaceId, repoId);
    const documents = scan.documents.map((doc) => describe(doc, usedBy.get(doc.path) ?? 0));
    return {
      kind: 'list',
      list: {
        status: 'ready',
        ...settings,
        scannedAt: scan.scannedAt,
        files: documents.length,
        tokensTotal: documents.reduce((sum, doc) => sum + (doc.tokens ?? 0), 0),
        documents,
      },
    };
  }

  private async scan(repoId: string, repo: RepoRef): Promise<Scan | undefined> {
    const order = ++this.scanOrder;
    const key = scanKey(repoId);
    // A scan that overlaps a later one never replaces the later result.
    const isLatest = () => (this.scans.get(key)?.order ?? 0) < order;
    const tree = await this.ports.scan.headTree(repo);
    if (!tree) {
      if (isLatest()) this.scans.delete(key);
      return undefined;
    }
    const files = tree.files
      .filter((file) => isProjectContextPath(file.path, this.compiled))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const counts = await this.countTokens(repo, tree.head, files);
    const scan: Scan = {
      order,
      head: tree.head,
      scannedAt: new Date(),
      documents: files.map((file) => ({ ...file, tokens: counts.get(file.blob) ?? null })),
    };
    if (isLatest()) this.scans.set(key, scan);
    return scan;
  }

  /**
   * Token count per blob of the files. Reads and counts only blobs without a
   * cached count, one path per blob, so a reload does not recount.
   */
  private async countTokens(
    repo: RepoRef,
    head: string,
    files: TreeFile[],
  ): Promise<Map<string, number | null>> {
    const counts = new Map<string, number | null>();
    const pathByBlob = new Map<string, string>();
    for (const file of files) {
      if (this.tokens.has(file.blob)) counts.set(file.blob, this.tokens.get(file.blob)!);
      else if (!pathByBlob.has(file.blob)) pathByBlob.set(file.blob, file.path);
    }
    if (pathByBlob.size === 0) return counts;
    const texts = await this.ports.scan.read(repo, head, [...pathByBlob.values()]);
    for (const [blob, path] of pathByBlob) {
      const text = texts.get(path);
      // The page shows exact counts and sums them against the per-run limit
      // (AC-4, AC-18, AC-19), so a listed document is counted in full. The
      // blob cache keeps that to once per blob for this process.
      const tokens = text === undefined ? null : this.ports.countTokens(text);
      counts.set(blob, tokens);
      this.remember(blob, tokens);
    }
    return counts;
  }

  private remember(blob: string, tokens: number | null): void {
    this.tokens.set(blob, tokens);
    while (this.tokens.size > this.tokenCacheSize) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }
  }
}

function describe(doc: ScannedDocument, usedBy: number): DiscoveredDocument {
  const slash = doc.path.lastIndexOf('/');
  return {
    path: doc.path,
    name: doc.path.slice(slash + 1),
    folder: slash < 0 ? '' : doc.path.slice(0, slash),
    type: documentType(doc.path),
    bytes: doc.bytes,
    tokens: doc.tokens,
    usedBy,
  };
}
