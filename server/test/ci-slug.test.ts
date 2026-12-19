import { describe, it, expect } from 'vitest';
import { slugify, uniqueSlugs } from '../src/modules/ci/domain/slug.js';
import { ciFileLayout, outdatedDigestPayload } from '../src/modules/ci/domain/files.js';

// Plan section 3 "Generated files": slug = lower-case [a-z0-9-] of the name,
// duplicates get -2, -3 in link order, an empty slug becomes agent / skill.

describe('slugify', () => {
  it('lower-cases the name and joins words with single hyphens', () => {
    expect(slugify('  Security Reviewer (v2)!  ', 'agent')).toBe('security-reviewer-v2');
  });

  it('keeps only a-z, 0-9 and hyphens, dropping accents', () => {
    expect(slugify('Café_Ünïcode__Check', 'skill')).toBe('cafe-unicode-check');
  });

  it('uses the fallback when nothing usable is left', () => {
    expect(slugify('Ревьюер', 'agent')).toBe('agent');
    expect(slugify('---', 'skill')).toBe('skill');
    expect(slugify('', 'skill')).toBe('skill');
  });

  it('caps a long name at 64 characters without a trailing hyphen', () => {
    const slug = slugify(`${'a'.repeat(63)} b`, 'agent');
    expect(slug).toBe('a'.repeat(63));
    expect(slugify('x'.repeat(300), 'agent')).toHaveLength(64);
  });
});

describe('uniqueSlugs', () => {
  it('suffixes duplicates with -2, -3 in input order', () => {
    expect(uniqueSlugs(['Error handling', 'error-handling', 'Error  Handling'], 'skill')).toEqual([
      'error-handling',
      'error-handling-2',
      'error-handling-3',
    ]);
  });

  it('never repeats a slug, also when a name already ends in a suffix', () => {
    const slugs = uniqueSlugs(['a', 'a', 'a-2', '', ''], 'skill');
    expect(slugs).toEqual(['a', 'a-2', 'a-2-2', 'skill', 'skill-2']);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('ciFileLayout', () => {
  it('builds the manifest, skill, memory and workflow paths of AC-8 in link order', () => {
    expect(ciFileLayout({ agentName: 'Security Reviewer', skillNames: ['Secrets', 'SQL', 'secrets'] })).toEqual({
      agentSlug: 'security-reviewer',
      manifestPath: '.devdigest/agents/security-reviewer.yaml',
      skills: [
        { name: 'Secrets', slug: 'secrets', path: '.devdigest/skills/secrets.md' },
        { name: 'SQL', slug: 'sql', path: '.devdigest/skills/sql.md' },
        { name: 'secrets', slug: 'secrets-2', path: '.devdigest/skills/secrets-2.md' },
      ],
      memoryPath: '.devdigest/memory.jsonl',
      workflowPath: '.github/workflows/devdigest-review.yml',
    });
  });

  it('has no skill files for an agent without skills and falls back to "agent"', () => {
    const layout = ciFileLayout({ agentName: '???', skillNames: [] });
    expect(layout.agentSlug).toBe('agent');
    expect(layout.manifestPath).toBe('.devdigest/agents/agent.yaml');
    expect(layout.skills).toEqual([]);
  });
});

describe('outdatedDigestPayload', () => {
  const manifest = { path: '.devdigest/agents/a.yaml', contents: 'name: a\n' };
  const skillB = { path: '.devdigest/skills/b.md', contents: 'B' };
  const skillA = { path: '.devdigest/skills/a.md', contents: 'A' };
  const workflow = { path: '.github/workflows/devdigest-review.yml', contents: 'name: x' };
  const memory = { path: '.devdigest/memory.jsonl', contents: '' };

  it('covers only the manifest and skill files, sorted by path', () => {
    const payload = outdatedDigestPayload([workflow, skillB, memory, manifest, skillA]);
    expect(JSON.parse(payload)).toEqual([
      ['.devdigest/agents/a.yaml', 'name: a\n'],
      ['.devdigest/skills/a.md', 'A'],
      ['.devdigest/skills/b.md', 'B'],
    ]);
  });

  it('does not depend on input order or on the workflow text', () => {
    const a = outdatedDigestPayload([manifest, skillA, skillB, workflow]);
    const b = outdatedDigestPayload([skillB, { ...workflow, contents: 'edited' }, skillA, manifest]);
    expect(a).toBe(b);
  });

  it('changes when a skill body changes', () => {
    const a = outdatedDigestPayload([manifest, skillA]);
    const b = outdatedDigestPayload([manifest, { ...skillA, contents: 'A2' }]);
    expect(a).not.toBe(b);
  });

  it('cannot be confused by a path or body that contains the separator', () => {
    const a = outdatedDigestPayload([{ path: '.devdigest/skills/x.md', contents: 'y","z' }]);
    const b = outdatedDigestPayload([{ path: '.devdigest/skills/x.md","y', contents: 'z' }]);
    expect(a).not.toBe(b);
  });
});
