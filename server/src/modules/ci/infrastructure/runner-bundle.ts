import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { RUNNER_DIR } from '../domain/constants.js';

/**
 * The built agent-runner, copied as built under `.devdigest/runner/` (AC-8,
 * spec "External dependency: agent-runner contract"). Read from the configured
 * `CI_RUNNER_BUNDLE_DIR`. Anything that would make a copy the workflow cannot
 * run, or a copy of something outside the folder, makes the bundle unavailable
 * (AC-19): a missing, empty or unreadable folder, no `index.js` at its root, a
 * symbolic link or other non-regular entry, a file that is not valid UTF-8,
 * or more files or bytes than the cap.
 */
export type RunnerBundleProblem = 'missing' | 'empty' | 'no_entry_point' | 'unsupported_entry' | 'not_utf8' | 'too_large';

export type RunnerBundle =
  | { available: true; files: { path: string; contents: string }[]; fileCount: number; totalBytes: number }
  | { available: false; problem: RunnerBundleProblem; fileCount: 0; totalBytes: 0 };

export interface RunnerBundleLimits {
  /** Most files and folders in the bundle. */
  maxFiles: number;
  /** Most bytes over all files. Earlier builds were about 1.6 MB (spec Non-functional). */
  maxBytes: number;
}

export const RUNNER_BUNDLE_LIMITS: RunnerBundleLimits = { maxFiles: 200, maxBytes: 8 * 1024 * 1024 };

const ENTRY_POINT = 'index.js';

class BundleProblem extends Error {
  constructor(readonly problem: RunnerBundleProblem) {
    super(problem);
  }
}

/** Relative paths (with `/`) of the regular files under `root`, without following links, within the caps. */
async function listFiles(root: string, limits: RunnerBundleLimits): Promise<string[]> {
  const found: string[] = [];
  const pending: string[] = [''];
  let entries = 0;
  let bytes = 0;
  while (pending.length > 0) {
    const relDir = pending.pop() ?? '';
    for (const entry of await readdir(path.join(root, relDir), { withFileTypes: true })) {
      entries += 1;
      if (entries > limits.maxFiles) throw new BundleProblem('too_large');
      const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        pending.push(rel);
      } else if (entry.isFile()) {
        const { size } = await lstat(path.join(root, rel));
        bytes += size;
        if (bytes > limits.maxBytes) throw new BundleProblem('too_large');
        found.push(rel);
      } else {
        throw new BundleProblem('unsupported_entry');
      }
    }
  }
  return found;
}

function unavailable(problem: RunnerBundleProblem): RunnerBundle {
  return { available: false, problem, fileCount: 0, totalBytes: 0 };
}

export async function readRunnerBundle(
  dir: string,
  limits: RunnerBundleLimits = RUNNER_BUNDLE_LIMITS,
): Promise<RunnerBundle> {
  try {
    const root = await stat(dir);
    if (!root.isDirectory()) return unavailable('missing');
    const listed = await listFiles(dir, limits);
    if (listed.length === 0) return unavailable('empty');
    if (!listed.includes(ENTRY_POINT)) return unavailable('no_entry_point');

    listed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const files: { path: string; contents: string }[] = [];
    let totalBytes = 0;
    for (const rel of listed) {
      const bytes = await readFile(path.join(dir, rel));
      totalBytes += bytes.byteLength;
      if (totalBytes > limits.maxBytes) return unavailable('too_large');
      let contents: string;
      try {
        contents = decoder.decode(bytes);
      } catch {
        return unavailable('not_utf8');
      }
      files.push({ path: `${RUNNER_DIR}${rel}`, contents });
    }
    return { available: true, files, fileCount: files.length, totalBytes };
  } catch (error) {
    if (error instanceof BundleProblem) return unavailable(error.problem);
    return unavailable('missing');
  }
}
