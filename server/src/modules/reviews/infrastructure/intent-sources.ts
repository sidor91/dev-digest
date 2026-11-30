import type { GitClient, GitHubClient, RepoRef } from '@devdigest/shared/adapters';
import { SOURCE_TEXT_LIMIT, type SourceCandidate, type SourceRead } from '../application/prepare-intent.js';
import { digest } from './intent-fingerprint.js';
import { readPublicSource } from './public-source.js';

import { cleanPath, parseGitHub, repoURL, sameRepo, SHA, SLUG, type PullSourceContext } from '../application/intent-references.js';

const MAX_BYTES = 128 * 1024;
const sizeLimited = { status: 'limit', reason: 'Source exceeded the size limit' } as const;

function boundedText(value: string, revision = '', url?: string): SourceRead {
  if (!value.trim() || value.includes('\0')) return { status: 'empty', reason: 'Source contained no readable text' };
  if (Buffer.byteLength(value) > MAX_BYTES) return sizeLimited;
  return {
    status: 'read', text: value.slice(0, SOURCE_TEXT_LIMIT), version: digest(`${revision}\n${value}`),
    ...(value.length > SOURCE_TEXT_LIMIT ? { truncated: true } : {}),
    ...(url ? { url } : {}),
  };
}

function splitGitHubRef(target: NonNullable<ReturnType<typeof parseGitHub>>, pull: PullSourceContext) {
  const parts = target.parts.map((part) => decodeURIComponent(part));
  const combined = parts.join('/');
  const same = sameRepo(pull.repo, target.repo);
  // A link on the base repository names the base branch when its name also
  // appears on the fork. Implicit repository paths already use the head SHA.
  const branches = same && !SHA.test(parts[0] ?? '')
    ? [{ name: pull.base, sha: pull.baseSha }, { name: pull.branch, sha: pull.headSha }]
      .sort((a, b) => b.name.length - a.name.length) : [];
  const branch = branches.find(({ name }) => combined.startsWith(`${name}/`));
  if (branch) {
    const path = cleanPath(combined.slice(branch.name.length + 1));
    return path ? [{ ref: branch.sha ?? branch.name, path }] : [];
  }
  // GitHub blob URLs can contain unescaped slashes in a ref. Bound the
  // possible ref/path splits and try them within the source deadline.
  const maxParts = SHA.test(parts[0] ?? '') ? 1 : 4;
  return parts.slice(0, -1).slice(0, maxParts).flatMap((_, index) => {
    const ref = parts.slice(0, index + 1).join('/');
    const path = cleanPath(parts.slice(index + 1).join('/'));
    return ref && path ? [{ ref, path }] : [];
  });
}

export function createIntentSourceReader(
  pull: PullSourceContext,
  git: GitClient,
  authenticatedGitHub: () => Promise<GitHubClient>,
  publicGitHub: GitHubClient,
) {
  const github = async (repo: RepoRef) => {
    if (sameRepo(repo, pull.repo)) {
      try {
        return await authenticatedGitHub();
      } catch {
        // A public repository remains readable without a configured token.
      }
    }
    return publicGitHub;
  };

  const read = async (candidate: SourceCandidate, signal: AbortSignal): Promise<SourceRead> => {
    const target = parseGitHub(new URL(candidate.url));
    if (target && candidate.kind === 'github_issue') {
      const reader = await github(target.repo);
      const issue = await reader.getIssue(target.repo, Number(target.parts[0]), signal);
      return boundedText(`${issue.title}\n${issue.body ?? ''}`);
    }
    if (target && candidate.kind === 'repo_file') {
      const same = sameRepo(pull.repo, target.repo);
      const references = splitGitHubRef(target, pull);
      if (!references.length) return { status: 'unavailable', reason: 'Repository document reference could not be resolved' };
      if (candidate.fallbackBase && same && pull.baseSha && pull.baseSha !== references[0]!.ref) {
        references.push({ ref: pull.baseSha, path: references[0]!.path });
      }
      let reader: GitHubClient | undefined;
      for (const { ref, path } of references) {
        const pinnedUrl = (sha: string) => `${repoURL(target.repo)}/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
        if (same && SHA.test(ref)) {
          let overLimit = false;
          const local: Map<string, string> | undefined = await git.readFilesAt(target.repo, ref, [path], {
            limit: 1, maxBytes: MAX_BYTES, onFileOverLimit: () => { overLimit = true; },
          }).catch(() => undefined);
          if (overLimit) return sizeLimited;
          const content = local?.get(path);
          if (content) return boundedText(content, ref, pinnedUrl(ref));
        }
        if (signal.aborted) break;
        reader ??= await github(target.repo);
        const document = await reader.getFileAt?.(target.repo, ref, path, MAX_BYTES, signal).catch(() => undefined);
        if (document) return 'status' in document ? sizeLimited : boundedText(document.text, document.sha, pinnedUrl(document.sha));
      }
      return { status: 'unavailable', reason: 'Repository document could not be read at the selected revision' };
    }
    return readPublicSource(candidate.url);
  };

  return {
    read: async (candidate: SourceCandidate): Promise<SourceRead> => {
      const signal = AbortSignal.timeout(8_000);
      let abort: (() => void) | undefined;
      const deadline = new Promise<SourceRead>((resolve) => {
        abort = () => resolve({ status: 'limit', reason: 'Source timed out' });
        signal.addEventListener('abort', abort, { once: true });
      });
      try {
        return await Promise.race([read(candidate, signal), deadline]);
      } catch {
        return { status: 'unavailable', reason: 'Source could not be read' };
      } finally {
        if (abort) signal.removeEventListener('abort', abort);
      }
    },
    discover: async (): Promise<SourceCandidate[]> => {
      const reader = await authenticatedGitHub();
      const issues = await reader.listLinkedIssues?.(pull.repo, pull.number, AbortSignal.timeout(5_000));
      return (issues ?? []).slice(0, 4).flatMap(({ repo, number }, index) => {
        if (!SLUG.test(repo.owner) || !SLUG.test(repo.name) || !Number.isSafeInteger(number) || number < 1) return [];
        return [{ id: `linked-${index + 1}`, kind: 'github_issue', label: `Issue #${number}`, url: `${repoURL(repo)}/issues/${number}`, required: false }];
      });
    },
  };
}
