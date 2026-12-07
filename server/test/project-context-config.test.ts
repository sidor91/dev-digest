import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/platform/config.js';
import { compilePatterns, isProjectContextPath } from '../src/modules/project-context/domain/patterns.js';

describe('project context pattern setting (AC-3)', () => {
  it('defaults to the specs, docs and insights folders plus INSIGHTS.md files', () => {
    const patterns = loadConfig({}).projectContextPatterns;
    expect(patterns).toEqual(['**/{specs,docs,insights}/**/*.md', '**/INSIGHTS.md']);

    const compiled = compilePatterns(patterns);
    const matches = (path: string) => isProjectContextPath(path, compiled);
    for (const path of ['docs/a.md', 'pkg/specs/x/y.md', 'insights/n.md', 'INSIGHTS.md', 'server/INSIGHTS.md']) {
      expect(matches(path), path).toBe(true);
    }
    for (const path of ['src/a.md', '.github/docs/a.md', 'node_modules/x/docs/a.md']) {
      expect(matches(path), path).toBe(false);
    }
  });

  it('treats an empty setting as unset', () => {
    expect(loadConfig({ PROJECT_CONTEXT_PATTERN: '  ' }).projectContextPatterns).toEqual([
      '**/{specs,docs,insights}/**/*.md',
      '**/INSIGHTS.md',
    ]);
  });

  it('honours an explicit whitespace-separated pattern list', () => {
    expect(loadConfig({ PROJECT_CONTEXT_PATTERN: 'adr/*.md  **/{rfc,notes}/*.md' }).projectContextPatterns)
      .toEqual(['adr/*.md', '**/{rfc,notes}/*.md']);
  });

  it('fails at startup for an invalid pattern', () => {
    expect(() => loadConfig({ PROJECT_CONTEXT_PATTERN: 'docs/{a,b.md' })).toThrow(/PROJECT_CONTEXT_PATTERN/);
  });
});

describe('project context per-run token limit (AC-29)', () => {
  it('defaults to 16,000 tokens', () => {
    expect(loadConfig({}).projectContextMaxTokens).toBe(16000);
    expect(loadConfig({ PROJECT_CONTEXT_MAX_TOKENS: '' }).projectContextMaxTokens).toBe(16000);
  });

  it('honours an explicit positive integer', () => {
    expect(loadConfig({ PROJECT_CONTEXT_MAX_TOKENS: '4000' }).projectContextMaxTokens).toBe(4000);
  });

  it.each(['0', '-5', '1.5', 'many'])('fails at startup for %j', (value) => {
    expect(() => loadConfig({ PROJECT_CONTEXT_MAX_TOKENS: value })).toThrow(/PROJECT_CONTEXT_MAX_TOKENS/);
  });
});
