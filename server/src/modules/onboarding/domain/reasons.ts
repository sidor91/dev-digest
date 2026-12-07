/** One reason the model wrote for a file. */
export interface ModelReason {
  path: string;
  reason: string;
}

/** A listed file with the model's reason, or null when it gave none. */
export interface ReasonedPath {
  path: string;
  reason: string | null;
}

/**
 * Attaches the model's one-line reasons to the files the system listed
 * (decision 6, Q2 (a)). The system's files and order always win: a reason is
 * matched by exact path after trimming spaces, the first non-blank reason
 * for a path wins (trimmed), reasons for unlisted paths are dropped, the model's order is ignored
 * (AC-37), and a listed file without a reason gets null (AC-38).
 */
export function attachReasons(paths: readonly string[], modelReasons: readonly ModelReason[]): ReasonedPath[] {
  const byPath = new Map<string, string>();
  for (const { path, reason } of modelReasons) {
    const key = path.trim();
    const text = reason.trim();
    if (text !== '' && !byPath.has(key)) byPath.set(key, text);
  }
  return paths.map((path) => ({ path, reason: byPath.get(path) ?? null }));
}
