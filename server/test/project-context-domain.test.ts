import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PROJECT_CONTEXT_PATTERNS,
  InvalidProjectContextPatternError,
  compilePatterns,
  isProjectContextPath,
  parsePatterns,
} from '../src/modules/project-context/domain/patterns.js';
import { documentType } from '../src/modules/project-context/domain/document-type.js';

describe('project context pattern matcher (AC-2)', () => {
  it('keeps Markdown paths that match a pattern and drops dot-folders and node_modules', () => {
    const compiled = compilePatterns(['**/{specs,docs,insights}/**/*.md', '**/INSIGHTS.md']);
    const paths = [
      'docs/a.md',
      'server/docs/api/routes.md',
      'pkg/specs/x/y.md',
      'insights/n.md',
      'INSIGHTS.md',
      'client/INSIGHTS.md',
      'docs/.draft.md',
      'docs/diagram.png',
      'docs/a.mdx',
      'src/a.md',
      'README.md',
      '.github/docs/a.md',
      'docs/.archive/old.md',
      'node_modules/x/docs/a.md',
      'client/node_modules/pkg/INSIGHTS.md',
      'docs/node_modules.md',
    ];

    expect(paths.filter((path) => isProjectContextPath(path, compiled))).toEqual([
      'docs/a.md',
      'server/docs/api/routes.md',
      'pkg/specs/x/y.md',
      'insights/n.md',
      'INSIGHTS.md',
      'client/INSIGHTS.md',
      'docs/.draft.md',
      'docs/node_modules.md',
    ]);
  });
});

describe('project context glob syntax', () => {
  const matches = (pattern: string, path: string) => isProjectContextPath(path, compilePatterns([pattern]));

  it.each([
    ['docs/*.md', 'docs/a.md', true],
    ['docs/*.md', 'docs/x/a.md', false],
    ['docs/?.md', 'docs/a.md', true],
    ['docs/?.md', 'docs/ab.md', false],
    ['docs/**', 'docs/x/y/a.md', true],
    ['**/docs/*.md', 'docs/a.md', true],
    ['a/**/b/*.md', 'a/b/c.md', true],
    ['a/**/b/*.md', 'a/x/y/b/c.md', true],
    ['notes (v1)+.md', 'notes (v1)+.md', true],
    ['notes (v1)+.md', 'notes (v1)).md', false],
    ['docs/a.md', 'docsxa.md', false],
    ['docs/a.md', 'docs/a.md.md', false],
    ['**/insights.md', 'INSIGHTS.md', false],
    ['{docs,adr},x/*.md', 'adr,x/a.md', true],
  ])('%s matching %s is %s', (pattern, path, expected) => {
    expect(matches(pattern, path)).toBe(expected);
  });
});

describe('project context pattern setting', () => {
  it('splits the setting on whitespace and falls back to the defaults when it is empty', () => {
    expect(parsePatterns(' docs/**/*.md\n\t**/{ADR,RFC}-*.md  ')).toEqual(['docs/**/*.md', '**/{ADR,RFC}-*.md']);
    expect(parsePatterns(undefined)).toEqual(['**/{specs,docs,insights}/**/*.md', '**/INSIGHTS.md']);
    expect(parsePatterns('  \n ')).toEqual([...DEFAULT_PROJECT_CONTEXT_PATTERNS]);
  });

  it.each([
    ['docs/{a,{b,c}}/*.md', 'braces cannot be nested'],
    ['docs/{a,b/*.md', '"{" has no matching "}"'],
    ['docs/a}/*.md', '"}" has no matching "{"'],
    ['docs/a**/*.md', '"**" must be a whole path segment'],
    ['{docs,**}/*.md', '"**" cannot appear inside braces'],
    ['/docs/*.md', 'relative to the repository root'],
  ])('rejects the invalid glob %s', (glob, reason) => {
    expect(() => parsePatterns(`docs/**/*.md ${glob}`)).toThrow(InvalidProjectContextPatternError);
    expect(() => parsePatterns(glob)).toThrow(reason);
  });
});

describe('project context document type badge (AC-4)', () => {
  it.each([
    ['docs/a.md', 'docs'],
    ['server/specs/api.md', 'specs'],
    ['insights/n.md', 'insights'],
    ['docs/specs/x.md', 'specs'],
    ['specs/docs/x.md', 'docs'],
    ['docs/guides/specs/deep/x.md', 'specs'],
    ['INSIGHTS.md', 'insights'],
    ['client/INSIGHTS.md', 'insights'],
    ['docs/INSIGHTS.md', 'docs'],
    ['README.md', null],
    ['notes/plan.md', null],
    ['docs.md', null],
    ['notes/specs.md', null],
    ['Docs/a.md', null],
    ['notes/insights.md', null],
  ])('%s gets the badge %s', (path, expected) => {
    expect(documentType(path)).toBe(expected);
  });
});
