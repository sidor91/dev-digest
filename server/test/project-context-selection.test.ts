import { describe, it, expect, vi } from 'vitest';
import {
  combineAttachments,
  selectWithinLimit,
  type ProjectDocumentRead,
  type RunContextAttachment,
} from '../src/modules/reviews/domain/project-context.js';

const skill = { skill_id: 's1', skill_name: 'API rules' };

/** A document read at the head whose text counts as `tokens` tokens. */
const read = (text: string, tokens: number): ProjectDocumentRead => ({
  status: 'read', version: 'head', text, minTokens: 1, countTokens: (max) => (tokens <= max ? tokens : null),
});
const repo = 'repo-pr';

describe('combineAttachments (AC-22)', () => {
  it('lists direct attachments in order, then each skill in link order, keeping a repeated document at its first position', () => {
    const combined = combineAttachments({
      direct: [
        { repo_id: repo, path: 'docs/b.md' },
        { repo_id: repo, path: 'docs/a.md' },
      ],
      skills: [
        {
          skill_id: 's1',
          skill_name: 'API rules',
          attachments: [
            { repo_id: repo, path: 'specs/api.md' },
            { repo_id: repo, path: 'docs/a.md' },
          ],
        },
        {
          skill_id: 's2',
          skill_name: 'Data rules',
          attachments: [
            { repo_id: repo, path: 'specs/api.md' },
            { repo_id: repo, path: 'INSIGHTS.md' },
            { repo_id: repo, path: 'INSIGHTS.md' },
          ],
        },
      ],
    }, repo);

    expect(combined).toEqual([
      { path: 'docs/b.md', origin: 'agent' },
      { path: 'docs/a.md', origin: 'agent' },
      { path: 'specs/api.md', origin: { skill_id: 's1', skill_name: 'API rules' } },
      { path: 'INSIGHTS.md', origin: { skill_id: 's2', skill_name: 'Data rules' } },
    ]);
  });
});

describe('combineAttachments (AC-23)', () => {
  it("drops attachments of other repositories, and another repository's copy of a path does not take its position", () => {
    const combined = combineAttachments({
      direct: [
        { repo_id: 'repo-other', path: 'docs/a.md' },
        { repo_id: 'repo-other', path: 'docs/only-other.md' },
        { repo_id: repo, path: 'docs/b.md' },
      ],
      skills: [
        {
          skill_id: 's1',
          skill_name: 'API rules',
          attachments: [
            { repo_id: repo, path: 'docs/a.md' },
            { repo_id: 'repo-other', path: 'specs/x.md' },
          ],
        },
      ],
    }, repo);

    expect(combined).toEqual([
      { path: 'docs/b.md', origin: 'agent' },
      { path: 'docs/a.md', origin: { skill_id: 's1', skill_name: 'API rules' } },
    ]);
  });
});

describe('selectWithinLimit (AC-28)', () => {
  it('adds documents in combined order, skips one that would exceed the limit as over_limit, and continues with smaller ones', () => {
    const attachments: RunContextAttachment[] = [
      { path: 'docs/a.md', origin: 'agent' },
      { path: 'docs/huge.md', origin: 'agent' },
      { path: 'specs/b.md', origin: skill },
      { path: 'docs/gone.md', origin: skill },
      { path: 'docs/bad.md', origin: 'agent' },
      { path: 'specs/c.md', origin: skill },
    ];
    const reads = new Map<string, ProjectDocumentRead>([
      ['docs/a.md', read('A', 40)],
      ['docs/huge.md', read('H', 500)],
      ['specs/b.md', read('B', 50)],
      ['docs/gone.md', { status: 'missing', version: 'head' }],
      ['docs/bad.md', { status: 'unreadable', version: 'head' }],
      ['specs/c.md', read('C', 10)],
    ]);

    const selection = selectWithinLimit(attachments, reads, 100);

    expect(selection.records).toEqual([
      { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 40 },
      { path: 'docs/huge.md', origin: 'agent', status: 'over_limit', version: 'head', tokens: null },
      { path: 'specs/b.md', origin: skill, status: 'read', version: 'head', tokens: 50 },
      { path: 'docs/gone.md', origin: skill, status: 'missing', version: 'head', tokens: null },
      { path: 'docs/bad.md', origin: 'agent', status: 'unreadable', version: 'head', tokens: null },
      { path: 'specs/c.md', origin: skill, status: 'read', version: 'head', tokens: 10 },
    ]);
    expect(selection.included).toEqual([
      { path: 'docs/a.md', text: 'A' },
      { path: 'specs/b.md', text: 'B' },
      { path: 'specs/c.md', text: 'C' },
    ]);
    expect(selection.totalTokens).toBe(100);
  });
});

describe('selectWithinLimit token lower bound (AC-28)', () => {
  it('records a document whose token lower bound exceeds the remaining budget as over_limit without counting it, and still adds smaller later ones', () => {
    const countHuge = vi.fn(() => 90);
    const countFits = vi.fn(() => 30);
    const attachments: RunContextAttachment[] = [
      { path: 'docs/a.md', origin: 'agent' },
      { path: 'docs/huge.md', origin: 'agent' },
      { path: 'docs/b.md', origin: skill },
    ];
    const reads = new Map<string, ProjectDocumentRead>([
      ['docs/a.md', read('A', 40)],
      // At least 61 tokens: more than the 60 left after docs/a.md.
      ['docs/huge.md', { status: 'read', version: 'head', text: 'H', minTokens: 61, countTokens: countHuge }],
      ['docs/b.md', { status: 'read', version: 'head', text: 'B', minTokens: 1, countTokens: countFits }],
    ]);

    const selection = selectWithinLimit(attachments, reads, 100);

    expect(selection.records).toEqual([
      { path: 'docs/a.md', origin: 'agent', status: 'read', version: 'head', tokens: 40 },
      { path: 'docs/huge.md', origin: 'agent', status: 'over_limit', version: 'head', tokens: null },
      { path: 'docs/b.md', origin: skill, status: 'read', version: 'head', tokens: 30 },
    ]);
    expect(countHuge).not.toHaveBeenCalled();
    expect(selection.included.map(({ path }) => path)).toEqual(['docs/a.md', 'docs/b.md']);
    expect(selection.totalTokens).toBe(70);
  });

  it('counts a document whose lower bound fits exactly', () => {
    const count = vi.fn(() => 100);
    const reads = new Map<string, ProjectDocumentRead>([
      ['docs/a.md', { status: 'read', version: 'head', text: 'A', minTokens: 100, countTokens: count }],
    ]);

    const selection = selectWithinLimit([{ path: 'docs/a.md', origin: 'agent' }], reads, 100);

    expect(selection.records[0]).toMatchObject({ status: 'read', tokens: 100 });
    expect(count).toHaveBeenCalledTimes(1);
  });
});

describe('combineAttachments repository match (AC-23)', () => {
  it('matches the PR repository regardless of letter case on either side, as the editor and Used by do', () => {
    const upper = 'AB12CD34-0000-4000-8000-00000000000A';
    const combined = combineAttachments({
      direct: [{ repo_id: upper, path: 'docs/a.md' }],
      skills: [{ skill_id: 's1', skill_name: 'API rules', attachments: [{ repo_id: upper.toLowerCase(), path: 'docs/b.md' }] }],
    }, upper.toLowerCase());

    expect(combined).toEqual([
      { path: 'docs/a.md', origin: 'agent' },
      { path: 'docs/b.md', origin: { skill_id: 's1', skill_name: 'API rules' } },
    ]);
    expect(combineAttachments({ direct: [{ repo_id: upper.toLowerCase(), path: 'docs/a.md' }], skills: [] }, upper))
      .toEqual([{ path: 'docs/a.md', origin: 'agent' }]);
  });
});
