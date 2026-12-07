/** Type badge of a project context document (spec AC-4). */
export type ProjectContextDocumentType = 'specs' | 'docs' | 'insights';

const TYPED_FOLDERS: ReadonlySet<string> = new Set<ProjectContextDocumentType>(['specs', 'docs', 'insights']);

/**
 * The innermost folder named `specs`, `docs` or `insights` wins; otherwise a
 * file named `INSIGHTS.md` is `insights`; otherwise there is no badge. So
 * `docs/INSIGHTS.md` is `docs`. Names compare case-sensitively.
 */
export function documentType(path: string): ProjectContextDocumentType | null {
  const segments = path.split('/');
  const fileName = segments.pop();
  for (let i = segments.length - 1; i >= 0; i--) {
    const folder = segments[i]!;
    if (TYPED_FOLDERS.has(folder)) return folder as ProjectContextDocumentType;
  }
  return fileName === 'INSIGHTS.md' ? 'insights' : null;
}
