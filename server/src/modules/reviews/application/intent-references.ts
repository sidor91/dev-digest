import type { RepoRef } from '@devdigest/shared/adapters';
import type { SourceCandidate } from './prepare-intent.js';

const GITHUB = 'https://github.com';
export const SLUG = /^[a-z\d_.-]+$/i;
export const SHA = /^[a-f\d]{40}$/i;
const DOCUMENT_PATH = /\.(?:md|markdown|mdx|txt|rst|adoc|ya?ml|json)$/i;
const SPEC_LABEL = /\b(?:spec(?:ification)?|requirements?|plan|ticket|issue|rfc|proposal)\b/i;
const DELEGATION = /\b(?:as (?:described|specified|defined) (?:in|by)|(?:requirements?|specification|scope|criteria|details|plan)\s+(?:(?:are|is|live)\s+)?(?:(?:defined|documented|specified|described|listed)\s+)?(?:in|at|here:)|(?:follow|implement)\s+(?:the\s+)?(?:plan|spec(?:ification)?))\b/i;

export interface PullSourceContext {
  repo: RepoRef;
  number: number;
  title: string;
  body: string;
  branch: string;
  base: string;
  headSha: string;
  baseSha: string | null;
  linkedIssue: number | null;
}

export function repoURL(repo: RepoRef): string {
  return `${GITHUB}/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;
}

export function cleanPath(path: string): string | undefined {
  try {
    const decoded = decodeURIComponent(path).replace(/^\.\//, '');
    if (DOCUMENT_PATH.test(decoded) && !decoded.includes('\\') && !/[\x00-\x1f]/.test(decoded) &&
        decoded.split('/').every((part) => part && part !== '..' && part !== '.')) return decoded;
  } catch {
    // Ignore malformed percent encoding.
  }
}

export function parseGitHub(url: URL) {
  if (url.origin !== GITHUB || url.username || url.password) return;
  const [owner, name, kind, ...parts] = url.pathname.slice(1).split('/');
  if (!owner || !name || !SLUG.test(owner) || !SLUG.test(name)) return;
  return { repo: { owner, name }, kind, parts };
}

export function sameRepo(a: RepoRef, b: RepoRef): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();
}

export function findIntentSources(pull: PullSourceContext): SourceCandidate[] {
  const root = repoURL(pull.repo);
  const candidates = new Map<string, Omit<SourceCandidate, 'id'>>();
  const add = (address: string, label: string, required: boolean) => {
    let url: URL;
    let relative = false;
    try {
      url = new URL(address);
    } catch {
      const path = cleanPath(address.split(/[?#]/)[0] ?? '');
      if (!path) return;
      relative = true;
      // Relative documents use the pinned PR head, with the pinned base as fallback.
      url = new URL(`${root}/blob/${encodeURIComponent(pull.headSha)}/${path.split('/').map(encodeURIComponent).join('/')}`);
    }
    if (url.protocol !== 'https:') {
      if (url.protocol !== 'http:') return;
      // Preserve an explicitly required insecure reference as a blocked source.
    }
    url.hash = '';
    const target = parseGitHub(url);
    const kind = target?.kind === 'issues' && /^[1-9]\d*$/.test(target.parts[0] ?? '') && target.parts.slice(1).every((part) => !part)
      ? 'github_issue'
      : target?.kind === 'blob' && DOCUMENT_PATH.test(target.parts.at(-1) ?? '')
        ? 'repo_file' : 'public_page';
    const prior = candidates.get(url.href);
    candidates.set(url.href, {
      url: url.href, kind, required: required || kind === 'github_issue' || kind === 'repo_file' || SPEC_LABEL.test(label) || prior?.required === true,
      fallbackBase: relative || prior?.fallbackBase === true,
      label: prior?.label ?? (label.trim().slice(0, 120) || (kind === 'github_issue' ? `Issue #${target?.parts[0]}` : url.hostname)),
    });
  };

  for (const line of `${pull.title}\n${pull.body.slice(0, 24_000)}`.split(/\n|(?<=[.!?;]) +(?=\p{Lu})/u)) {
    const delegated = DELEGATION.test(line) || SPEC_LABEL.test(line);
    const rest = line.replace(/\[([^\]]{1,240})\]\(([^\s)]{1,2048})(?:\s+"[^"]*")?\)/g, (_match, label: string, address: string) => {
      add(address.replace(/^<|>$/g, ''), label, delegated);
      return ' ';
    }).replace(/https?:\/\/[^\s<>"`]{1,2048}/gi, (address) => {
      add(address.replace(/[.,;!?)\]]+$/, ''), '', delegated);
      return ' ';
    });
    for (const match of rest.matchAll(/(?:^|[\s(])(?:([\w.-]+)\/([\w.-]+))?#([1-9]\d*)\b/g)) {
      const repo = match[1] && match[2] ? { owner: match[1], name: match[2] } : pull.repo;
      add(`${repoURL(repo)}/issues/${match[3]}`, `Issue #${match[3]}`, delegated);
    }
    for (const match of rest.matchAll(/(?:^|[\s(`])((?:\.?\/?[\w.-]+\/)*[\w.-]+\.(?:markdown|mdx|md|txt|rst|adoc|ya?ml|json))(?=$|[\s.,;:)`])/gi)) {
      const path = match[1]!;
      add(path, path, delegated);
    }
  }

  if (pull.linkedIssue !== null) add(`${root}/issues/${pull.linkedIssue}`, `Issue #${pull.linkedIssue}`, false);
  return [...candidates.values()]
    .sort((a, b) => Number(b.required) - Number(a.required) ||
      Number(b.kind !== 'public_page' || SPEC_LABEL.test(b.label)) - Number(a.kind !== 'public_page' || SPEC_LABEL.test(a.label)))
    .map((candidate, index) => ({ ...candidate, id: `ref-${index + 1}` }));
}
