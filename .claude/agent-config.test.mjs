import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const unquote = (v) => v.trim().replace(/^(["'])(.*)\1$/, '$2');

// Reads only single-line `key: value` scalars. Lists (such as `skills:`),
// multi-line values, and nested keys are skipped or read as empty strings.
function frontmatter(md) {
  const lines = md.split('\n');
  if (lines[0].trim() !== '---') return {};
  const end = lines.indexOf('---', 1);
  const out = {};
  for (const line of lines.slice(1, end === -1 ? lines.length : end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (m) out[m[1]] = unquote(m[2]);
  }
  return out;
}

// Reads the indented `key: value` lines of one top-level frontmatter map,
// such as `experimental:` followed by `  cacheTtl: 1h`. Returns {} when the
// map is missing.
function frontmatterMap(md, name) {
  const lines = md.split('\n');
  if (lines[0].trim() !== '---') return {};
  const end = lines.indexOf('---', 1);
  const body = lines.slice(1, end === -1 ? lines.length : end);
  const start = body.findIndex((line) => line === `${name}:`);
  if (start === -1) return {};
  const out = {};
  for (const line of body.slice(start + 1)) {
    const m = /^\s+([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (!m) break;
    out[m[1]] = unquote(m[2]);
  }
  return out;
}

// Reads only top-level `key = value` lines before `developer_instructions`.
// Keys after it, such as `[features]` tables, are not parsed.
function tomlHeader(toml) {
  const out = {};
  for (const line of toml.split('\n')) {
    if (line.startsWith('developer_instructions')) break;
    const m = /^([A-Za-z_][\w-]*)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = unquote(m[2]);
  }
  return out;
}

const list = (dir, ext) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith(ext) && f !== 'README.md')
    .map((f) => f.slice(0, -ext.length))
    .sort();

const mdRoles = list('.claude/agents', '.md');
const tomlRoles = list('.codex/agents', '.toml');
const allRoles = [...new Set([...mdRoles, ...tomlRoles])].sort();

const MATRIX = {
  'spec-creator': { claude: 'opus', effort: 'high', codex: 'gpt-6.1-sol' },
  'implementation-planner': { claude: 'opus', effort: 'high', codex: 'gpt-6.1-sol' },
  implementer: { claude: 'sonnet', effort: 'high', codex: 'gpt-6.1-terra' },
  'architecture-reviewer': { claude: 'opus', codex: 'gpt-6.1-sol' },
  'plan-verifier': { claude: 'sonnet', codex: 'gpt-6.1-terra' },
  reviewer: { claude: 'opus', codex: 'gpt-6.1-sol' },
  researcher: { claude: 'sonnet', codex: 'gpt-6.1-terra' },
  'doc-writer': { claude: 'sonnet', codex: 'gpt-6.1-terra' },
  'test-writer': { claude: 'sonnet', codex: 'gpt-6.1-terra' },
};
const EFFORT_HIGH = ['spec-creator', 'implementation-planner', 'implementer'];

const mdOf = (r) => read(`.claude/agents/${r}.md`);
const tomlOf = (r) => read(`.codex/agents/${r}.toml`);

describe('sdd skill', () => {
  test('A1 SKILL.md frontmatter is user-only', () => {
    const f = '.claude/skills/sdd/SKILL.md';
    assert.ok(existsSync(join(root, f)), `${f}: expected file to exist, actual missing`);
    const fm = frontmatter(read(f));
    assert.equal(fm.name, 'sdd', `${f}: expected name "sdd", actual ${JSON.stringify(fm.name)}`);
    assert.equal(
      fm['disable-model-invocation'],
      'true',
      `${f}: expected disable-model-invocation "true", actual ${JSON.stringify(fm['disable-model-invocation'])}`,
    );
    assert.ok(
      fm.description && fm.description.length > 0,
      `${f}: expected non-empty description, actual ${JSON.stringify(fm.description)}`,
    );
  });

  test('A2 openai.yaml disables implicit invocation', () => {
    const f = '.claude/skills/sdd/agents/openai.yaml';
    assert.ok(existsSync(join(root, f)), `${f}: expected file to exist, actual missing`);
    assert.match(
      read(f),
      /allow_implicit_invocation:\s*false/,
      `${f}: expected "allow_implicit_invocation: false"`,
    );
  });

  test('A3 skills README links sdd/SKILL.md', () => {
    const f = '.claude/skills/README.md';
    assert.ok(read(f).includes('sdd/SKILL.md'), `${f}: expected a link to "sdd/SKILL.md", actual none`);
  });

  test('A4 .agents/skills symlink exposes sdd', () => {
    const f = '.agents/skills';
    assert.ok(lstatSync(join(root, f)).isSymbolicLink(), `${f}: expected a symlink`);
    assert.equal(readlinkSync(join(root, f)), '../.claude/skills', `${f}: unexpected symlink target`);
    assert.ok(
      existsSync(join(root, '.agents/skills/sdd/SKILL.md')),
      `.agents/skills/sdd/SKILL.md: expected to exist through the symlink, actual missing`,
    );
  });

  test('A5 AGENTS.md mentions the sdd skill', () => {
    assert.ok(
      read('AGENTS.md').includes('.claude/skills/sdd/SKILL.md'),
      'AGENTS.md: expected a link to ".claude/skills/sdd/SKILL.md", actual none',
    );
  });
});

describe('workflow-retro skill starts only by hand', () => {
  const skill = '.claude/skills/workflow-retro/SKILL.md';

  test('G1 SKILL.md frontmatter is user-only', () => {
    assert.ok(existsSync(join(root, skill)), `${skill}: expected file to exist, actual missing`);
    const fm = frontmatter(read(skill));
    assert.equal(fm.name, 'workflow-retro', `${skill}: expected name "workflow-retro", actual ${JSON.stringify(fm.name)}`);
    assert.equal(
      fm['disable-model-invocation'],
      'true',
      `${skill}: expected disable-model-invocation "true", actual ${JSON.stringify(fm['disable-model-invocation'])}`,
    );
  });

  test('G2 openai.yaml disables implicit invocation', () => {
    const f = '.claude/skills/workflow-retro/agents/openai.yaml';
    assert.ok(existsSync(join(root, f)), `${f}: expected file to exist, actual missing`);
    assert.match(read(f), /allow_implicit_invocation:\s*false/, `${f}: expected "allow_implicit_invocation: false"`);
  });

  test('G3 no settings, hook, role, or other skill starts it', () => {
    const files = [
      '.claude/settings.json',
      ...readdirSync(join(root, '.claude/hooks')).map((f) => `.claude/hooks/${f}`),
      ...readdirSync(join(root, '.claude/agents')).map((f) => `.claude/agents/${f}`),
      ...readdirSync(join(root, '.codex/agents')).map((f) => `.codex/agents/${f}`),
      ...readdirSync(join(root, '.claude/skills'))
        .filter((d) => d !== 'workflow-retro' && existsSync(join(root, `.claude/skills/${d}/SKILL.md`)))
        .map((d) => `.claude/skills/${d}/SKILL.md`),
    ];
    for (const f of files) {
      assert.ok(!read(f).includes('workflow-retro'), `${f}: expected no reference to workflow-retro, actual one`);
    }
    for (const f of ['.claude/settings.local.json', '.codex/config.toml']) {
      if (existsSync(join(root, f))) {
        assert.ok(!read(f).includes('workflow-retro'), `${f}: expected no reference to workflow-retro, actual one`);
      }
    }
  });

  test('G4 skills README and AGENTS.md describe it as user-started', () => {
    assert.ok(read('.claude/skills/README.md').includes('workflow-retro/SKILL.md'), 'skills README: expected a link');
    assert.ok(read('AGENTS.md').includes('.claude/skills/workflow-retro/SKILL.md'), 'AGENTS.md: expected a link');
  });

  test('G5 scripts/workflow-retro.mjs exists', () => {
    assert.ok(existsSync(join(root, 'scripts/workflow-retro.mjs')), 'scripts/workflow-retro.mjs: expected to exist');
  });
});

describe('role parity', () => {
  test('B1 Claude and Codex define the same roles', () => {
    assert.deepEqual(
      mdRoles,
      tomlRoles,
      `.claude/agents vs .codex/agents: expected same roles, actual md=${mdRoles} toml=${tomlRoles}`,
    );
  });

  for (const role of allRoles) {
    test(`B2 ${role} names match file basename`, () => {
      const md = `.claude/agents/${role}.md`;
      const toml = `.codex/agents/${role}.toml`;
      assert.equal(frontmatter(read(md)).name, role, `${md}: name must equal "${role}"`);
      assert.equal(tomlHeader(read(toml)).name, role, `${toml}: name must equal "${role}"`);
    });

    test(`B3 ${role} md carries the mirror comment`, () => {
      const md = `.claude/agents/${role}.md`;
      const marker = `<!-- Mirror of .codex/agents/${role}.toml.`;
      assert.ok(read(md).includes(marker), `${md}: expected to contain "${marker}"`);
    });
  }
});

describe('model matrix', () => {
  for (const role of allRoles) {
    test(`C1 ${role} Claude model`, () => {
      const f = `.claude/agents/${role}.md`;
      assert.equal(
        frontmatter(mdOf(role)).model,
        MATRIX[role]?.claude,
        `${f}: expected model "${MATRIX[role]?.claude}", actual "${frontmatter(mdOf(role)).model}"`,
      );
    });

    test(`C3 ${role} Codex model`, () => {
      const f = `.codex/agents/${role}.toml`;
      assert.equal(
        tomlHeader(tomlOf(role)).model,
        MATRIX[role]?.codex,
        `${f}: expected model "${MATRIX[role]?.codex}", actual "${tomlHeader(tomlOf(role)).model}"`,
      );
    });

    test(`C5 ${role} is present in MATRIX`, () => {
      assert.ok(MATRIX[role], `${role}: role found in agent folders but missing from MATRIX`);
    });
  }

  for (const role of EFFORT_HIGH) {
    test(`C2 ${role} Claude effort`, () => {
      const f = `.claude/agents/${role}.md`;
      assert.equal(frontmatter(mdOf(role)).effort, 'high', `${f}: expected effort "high", actual "${frontmatter(mdOf(role)).effort}"`);
    });

    test(`C4 ${role} Codex reasoning effort`, () => {
      const f = `.codex/agents/${role}.toml`;
      assert.equal(
        tomlHeader(tomlOf(role)).model_reasoning_effort,
        'high',
        `${f}: expected model_reasoning_effort "high", actual "${tomlHeader(tomlOf(role)).model_reasoning_effort}"`,
      );
    });
  }
});

// maxTurns caps a runaway implementer; 120 is about 40% above the longest
// single plan task seen in past runs (86 API round-trips). Codex has no
// equivalent setting.
describe('turn limits', () => {
  test('L1 implementer Claude maxTurns', () => {
    const f = '.claude/agents/implementer.md';
    const actual = frontmatter(mdOf('implementer')).maxTurns;
    assert.equal(actual, '120', `${f}: expected maxTurns "120", actual ${JSON.stringify(actual)}`);
  });
});

describe('Codex README role table', () => {
  const f = '.codex/agents/README.md';
  const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
  const lines = read(f).split('\n');
  const headerAt = lines.findIndex((l) => l.startsWith('| Agent |'));
  const header = headerAt === -1 ? [] : cells(lines[headerAt]);
  const codexCol = header.indexOf('Codex model and reasoning effort');
  const claudeCol = header.indexOf('Claude Code model and effort');
  const rows = new Map();
  for (const line of lines.slice(headerAt + 2)) {
    if (!line.startsWith('|')) break;
    const row = cells(line);
    const m = /^\[`([\w-]+)`\]/.exec(row[0]);
    if (m) rows.set(m[1], row);
  }
  // The first backticked token of a model cell is the model name.
  const firstCode = (cell) => /`([^`]+)`/.exec(cell ?? '')?.[1];

  test('E1 role table has both model columns', () => {
    assert.notEqual(headerAt, -1, `${f}: expected a table header starting with "| Agent |"`);
    assert.notEqual(codexCol, -1, `${f}: expected a "Codex model and reasoning effort" column, actual ${JSON.stringify(header)}`);
    assert.notEqual(claudeCol, -1, `${f}: expected a "Claude Code model and effort" column, actual ${JSON.stringify(header)}`);
  });

  for (const role of allRoles) {
    test(`E2 ${role} README models match MATRIX`, () => {
      const row = rows.get(role);
      assert.ok(row, `${f}: expected a table row for "${role}", actual none`);
      assert.equal(firstCode(row[codexCol]), MATRIX[role]?.codex, `${f}: ${role} Codex model expected "${MATRIX[role]?.codex}", actual "${row[codexCol]}"`);
      assert.equal(firstCode(row[claudeCol]), MATRIX[role]?.claude, `${f}: ${role} Claude Code model expected "${MATRIX[role]?.claude}", actual "${row[claudeCol]}"`);
    });
  }
});

describe('default chain without test-writer', () => {
  test('D1 CLAUDE.md handoff paragraph', () => {
    const f = 'CLAUDE.md';
    const para = read(f)
      .split(/\n\s*\n/)
      .find((p) => p.includes('orchestrates the handoffs'));
    assert.ok(para, `${f}: expected a paragraph containing "orchestrates the handoffs", actual none`);
    assert.ok(!para.includes('test-writer'), `${f}: handoff paragraph must not contain "test-writer", actual: ${para.slice(0, 400)}`);
    assert.ok(para.includes('implementer'), `${f}: handoff paragraph must contain "implementer"`);
  });

  test('D2 Codex README Handoffs section', () => {
    const f = '.codex/agents/README.md';
    const text = read(f);
    const start = text.indexOf('## Handoffs');
    assert.notEqual(start, -1, `${f}: expected a "## Handoffs" heading`);
    const rest = text.slice(start + 3);
    const next = rest.indexOf('\n## ');
    const section = rest.slice(0, next === -1 ? undefined : next);
    assert.ok(!section.includes('test-writer'), `${f}: "## Handoffs" must not contain "test-writer", but it does`);
  });

  for (const [f, text] of [
    ['.claude/agents/implementation-planner.md', mdOf('implementation-planner')],
    ['.codex/agents/implementation-planner.toml', tomlOf('implementation-planner')],
  ]) {
    test(`D3 ${f} Multi-agent bullet`, () => {
      const start = text.indexOf('- Multi-agent:');
      const end = text.indexOf('- Single-agent:', start);
      assert.ok(start !== -1 && end > start, `${f}: expected "- Multi-agent:" followed by "- Single-agent:"`);
      assert.ok(!text.slice(start, end).includes('test-writer'), `${f}: Multi-agent bullet must not contain "test-writer", but it does`);
    });
  }

  for (const role of ['implementer', 'implementation-planner']) {
    test(`D4 ${role} descriptions omit test-writer`, () => {
      const md = `.claude/agents/${role}.md`;
      const toml = `.codex/agents/${role}.toml`;
      assert.ok(!(frontmatter(mdOf(role)).description ?? '').includes('test-writer'), `${md}: description must not contain "test-writer", actual "${frontmatter(mdOf(role)).description}"`);
      assert.ok(!(tomlHeader(tomlOf(role)).description ?? '').includes('test-writer'), `${toml}: description must not contain "test-writer", actual "${tomlHeader(tomlOf(role)).description}"`);
    });
  }
});

describe('workflow 2: one reviewer, planner-written plan, verify script', () => {
  const skill = '.claude/skills/sdd/SKILL.md';

  test('F1 SKILL.md names reviewer and scripts/verify.sh', () => {
    const text = read(skill);
    assert.ok(text.includes('`reviewer`'), `${skill}: expected the "reviewer" role, actual none`);
    assert.ok(text.includes('scripts/verify.sh'), `${skill}: expected "scripts/verify.sh", actual none`);
  });

  test('F2 SKILL.md stages do not run architecture-reviewer or plan-verifier', () => {
    const text = read(skill);
    const start = text.indexOf('## Stages');
    const end = text.indexOf('\n## ', start + 3);
    assert.notEqual(start, -1, `${skill}: expected a "## Stages" heading`);
    const stages = text.slice(start, end === -1 ? undefined : end);
    for (const role of ['architecture-reviewer', 'plan-verifier']) {
      assert.ok(!stages.includes(role), `${skill}: "## Stages" must not name "${role}", but it does`);
    }
  });

  test('F3 implementation-planner frontmatter wires planner-write-guard', () => {
    const f = '.claude/agents/implementation-planner.md';
    const text = mdOf('implementation-planner');
    const fmEnd = text.indexOf('\n---', 3);
    const fm = text.slice(0, fmEnd);
    assert.match(
      fm,
      /command:\s*'"\$CLAUDE_PROJECT_DIR"\/\.claude\/hooks\/planner-write-guard\.mjs \|\| exit 2'/,
      `${f}: expected a PreToolUse command running planner-write-guard.mjs with "|| exit 2"`,
    );
    assert.match(fm, /matcher:\s*"Write\|Edit\|NotebookEdit"/, `${f}: expected the hook matcher "Write|Edit|NotebookEdit"`);
    const disallowed = frontmatter(text).disallowedTools ?? '';
    for (const tool of ['Write', 'Edit']) {
      assert.ok(
        !disallowed.split(/,\s*/).includes(tool),
        `${f}: disallowedTools must not contain "${tool}", actual "${disallowed}"`,
      );
    }
  });

  test('F6 implementation-planner has a tools allowlist and a Bash PreToolUse guard', () => {
    const f = '.claude/agents/implementation-planner.md';
    const text = mdOf('implementation-planner');
    const fm = text.slice(0, text.indexOf('\n---', 3));
    const tools = (frontmatter(text).tools ?? '').split(/,\s*/).filter(Boolean).sort();
    assert.deepEqual(
      tools,
      ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'],
      `${f}: expected tools "Read, Grep, Glob, Bash, Write, Edit", actual ${JSON.stringify(frontmatter(text).tools)}`,
    );
    assert.match(
      fm,
      /- matcher:\s*"Bash"\s*\n\s*hooks:\s*\n\s*- type: command\s*\n\s*command:\s*'"\$CLAUDE_PROJECT_DIR"\/\.claude\/hooks\/planner-bash-guard\.mjs \|\| exit 2'/,
      `${f}: expected a PreToolUse entry with matcher "Bash" running planner-bash-guard.mjs with "|| exit 2"`,
    );
  });

  for (const role of ['spec-creator', 'implementation-planner']) {
    test(`F4 ${role} sets experimental.cacheTtl to 1h`, () => {
      const f = `.claude/agents/${role}.md`;
      const experimental = frontmatterMap(mdOf(role), 'experimental');
      assert.equal(experimental.cacheTtl, '1h', `${f}: expected experimental.cacheTtl "1h", actual ${JSON.stringify(experimental.cacheTtl)}`);
    });
  }

  test('F5 scripts/verify.sh exists and is executable', () => {
    const f = 'scripts/verify.sh';
    assert.ok(existsSync(join(root, f)), `${f}: expected file to exist, actual missing`);
    assert.notEqual(statSync(join(root, f)).mode & 0o111, 0, `${f}: expected an executable mode`);
  });
});
