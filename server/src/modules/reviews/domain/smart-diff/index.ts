export const SMART_DIFF_ROLES = ['core', 'tests', 'wiring', 'docs', 'boilerplate'] as const;
export type SmartDiffRole = typeof SMART_DIFF_ROLES[number];

const RULES: readonly { role: SmartDiffRole; matches: (path: string, name: string, segments: string[]) => boolean }[] = [
  { role: 'boilerplate', matches: (_p, n, s) => /(?:\.lock|\.snap|\.min\.js)$/.test(n) || /\.generated\./.test(n) || n === 'pnpm-lock.yaml' || n === 'package-lock.json' || s.some(x => ['dist', 'build', '__snapshots__'].includes(x)) },
  { role: 'tests', matches: (_p, n, s) => /\.(?:test\.tsx?|spec\.ts)$/.test(n) || s.some(x => ['test', 'tests', '__tests__'].includes(x)) || s[0] === 'e2e' },
  { role: 'wiring', matches: (_p, n, s) => /^(?:index\.(?:ts|js)|tsconfig.*\.json|\.eslintrc.*|\.env.*|docker-compose.*\.yml)$/.test(n) || /\.config\./.test(n) || ['.github', '.claude'].includes(s[0] ?? '') },
  { role: 'docs', matches: (_p, n, s) => /(?:\.md)$/.test(n) || /^(?:README|CHANGELOG)/.test(n) || n === 'LICENSE' || s[0] === 'docs' },
];
export function classifyFile(path: string): SmartDiffRole {
  const segments = path.split('/');
  const name = segments.at(-1) ?? '';
  return RULES.find(rule => rule.matches(path, name, segments.slice(0, -1)))?.role ?? 'core';
}
