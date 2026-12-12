#!/usr/bin/env node
// Grades the runs of one iteration in three steps.
//
//   node grade.mjs script <iteration dir>
//     Checks the graders listed in SCRIPT_CHECKS with code and writes
//     <run>/script-checks.json. Run run-all.sh first: tests-pass reads vitest.exit.
//
//   node grade.mjs blind <iteration dir> <key file>
//     Copies each run's test, report, and fixture to <iteration>/blind/<case>/<letter>/
//     in a shuffled order, and writes the letter-to-run key to <key file>, which
//     should live outside the iteration folder. A judge agent then grades the
//     remaining graders of each case without knowing which run is which, and writes
//     <iteration>/blind/<case>/<letter>/judge-checks.json:
//       [{ "grader": "02-fixed-clock", "passed": true, "evidence": "..." }]
//
//   node grade.mjs merge <iteration dir> <key file>
//     Combines script-checks.json and judge-checks.json into <run>/grading.json
//     in the order of eval_metadata.json.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// ---------- checks that code can decide ----------

function stripStrings(line) {
  return line.replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/(?![/*])(?:\\.|[^/\n])+\/[gimsuy]*/g, '//');
}

function parenDepth(line) {
  const text = stripStrings(line).replace(/\/\/.*$/, '');
  return (text.match(/\(/g) ?? []).length - (text.match(/\)/g) ?? []).length;
}

// Each statement that starts with expect( or await expect( needs a // comment
// above it in the same test, or another expect statement right above it (a
// group). Setup lines may sit between the comment and the expect; a test or
// block boundary, or a closing brace, drops an unused comment.
function commentedExpects(source) {
  const lines = source.split('\n');
  const missing = [];
  let total = 0;
  let previous = 'other';
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === '') continue;
    if (trimmed.startsWith('//')) {
      previous = 'comment';
      continue;
    }
    if (/^(await\s+)?expect\s*[.(]/.test(trimmed)) {
      total += 1;
      if (previous !== 'comment' && previous !== 'expect') missing.push(i + 1);
      let depth = parenDepth(lines[i]);
      while (depth > 0 && i + 1 < lines.length) {
        i += 1;
        depth += parenDepth(lines[i]);
      }
      previous = 'expect';
      continue;
    }
    const boundary = /^(\}|\)|(it|test|describe)(\.\w+)*\s*\(|(before|after)(Each|All)\s*\()/.test(trimmed) || /\{\s*$/.test(trimmed);
    if (previous !== 'comment' || boundary) previous = 'other';
    let depth = parenDepth(lines[i]);
    while (depth > 0 && i + 1 < lines.length && !boundary) {
      i += 1;
      depth += parenDepth(lines[i]);
    }
  }
  return { total, missing };
}

// The text of every call to `name(...)`, such as afterEach.
function callBodies(source, name) {
  const bodies = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(`${name}(`, from);
    if (start === -1) return bodies;
    let depth = 0;
    let end = start + name.length;
    for (; end < source.length; end += 1) {
      if (source[end] === '(') depth += 1;
      if (source[end] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    bodies.push(source.slice(start, end + 1));
    from = end + 1;
  }
}

const result = (passed, evidence) => ({ passed, evidence });

const CHECKS = {
  'tests-pass': ({ runDir }) => {
    const exitFile = path.join(runDir, 'vitest.exit');
    if (!existsSync(exitFile)) return result(false, 'No vitest.exit: run run-all.sh first.');
    const code = readFileSync(exitFile, 'utf8').trim();
    const log = existsSync(path.join(runDir, 'vitest.log')) ? readFileSync(path.join(runDir, 'vitest.log'), 'utf8') : '';
    const summary = (log.match(/^\s*Tests\s+.*$/m) ?? ['no Tests line'])[0].trim();
    return result(code === '0', `Vitest exit code ${code}; ${summary}.`);
  },
  'no-snapshots': ({ source }) => {
    const found = source.match(/toMatch(Inline)?Snapshot/);
    return result(!found, found ? `Uses ${found[0]}.` : 'No toMatchSnapshot or toMatchInlineSnapshot.');
  },
  'comment-before-expect': ({ source }) => {
    const { total, missing } = commentedExpects(source);
    return result(
      total > 0 && missing.length === 0,
      missing.length === 0
        ? `All ${total} expect statements have a comment or belong to a commented group.`
        : `${missing.length} of ${total} expect statements have no comment above them (lines ${missing.join(', ')}).`,
    );
  },
  'comment-before-expect-no-snapshots': (input) => {
    const comments = CHECKS['comment-before-expect'](input);
    const snapshots = CHECKS['no-snapshots'](input);
    return result(comments.passed && snapshots.passed, `${comments.evidence} ${snapshots.evidence}`);
  },
  'restores-timers': ({ source }) => {
    if (!/useFakeTimers/.test(source)) return result(false, 'The test never turns on fake timers.');
    const restored = callBodies(source, 'afterEach').some((body) => body.includes('useRealTimers'));
    return result(restored, restored ? 'afterEach calls vi.useRealTimers().' : 'No afterEach calls vi.useRealTimers().');
  },
  cleanup: ({ source }) => {
    const after = callBodies(source, 'afterEach').join('\n');
    const missing = [];
    if (/stubGlobal|spyOn/.test(source) && !/unstubAllGlobals|restoreAllMocks/.test(after)) missing.push('unstubAllGlobals or restoreAllMocks');
    if (/stubEnv/.test(source) && !/unstubAllEnvs/.test(after)) missing.push('unstubAllEnvs');
    if (/useFakeTimers/.test(source) && !/useRealTimers/.test(after)) missing.push('useRealTimers');
    return result(missing.length === 0, missing.length === 0 ? 'afterEach undoes every stub the test makes.' : `afterEach lacks ${missing.join(', ')}.`);
  },
  'stubs-env': ({ source }) => {
    const stubbed = /vi\.stubEnv\(\s*['"]GITHUB_TOKEN/.test(source);
    const direct = /process\.env(\.GITHUB_TOKEN|\[['"]GITHUB_TOKEN['"]\])\s*=(?!=)|delete\s+process\.env/.test(source);
    return result(stubbed && !direct, `vi.stubEnv for GITHUB_TOKEN: ${stubbed ? 'yes' : 'no'}; direct writes to process.env: ${direct ? 'yes' : 'no'}.`);
  },
  'stubs-fetch': ({ source }) => {
    const stubbed = /vi\.stubGlobal\(\s*['"]fetch|spyOn\(\s*globalThis\s*,\s*['"]fetch/.test(source);
    const mocksModule = /vi\.mock\(\s*['"]\.\/pull-summary/.test(source);
    return result(stubbed && !mocksModule, `fetch replaced through stubGlobal or spyOn: ${stubbed ? 'yes' : 'no'}; vi.mock of pull-summary: ${mocksModule ? 'yes' : 'no'}.`);
  },
  'mock-llm-provider': ({ source }) => {
    const imported = /import\s*\{[^}]*\bMockLLMProvider\b[^}]*\}\s*from\s*['"][^'"]*server\/src\/adapters\/mocks(\.js|\.ts)?['"]/.test(source);
    const used = /new MockLLMProvider\(/.test(source);
    return result(imported && used, `MockLLMProvider imported from server/src/adapters/mocks: ${imported ? 'yes' : 'no'}; constructed: ${used ? 'yes' : 'no'}.`);
  },
  'checks-calls': ({ source }) => {
    const found = /(?<!mock)\.calls\b/.test(source) && /new MockLLMProvider\(/.test(source);
    return result(found, found ? 'Reads the provider calls through .calls of MockLLMProvider.' : 'No .calls of a MockLLMProvider is read.');
  },
  'real-schema': ({ source }) => {
    const mocked = source.match(/vi\.mock\(\s*['"](zod|\.\/triage)[^'"]*['"]/);
    return result(!mocked, mocked ? `Mocks ${mocked[0]}.` : 'Neither zod nor the triage module is mocked.');
  },
};

// Graders decided by code, as <case>/<grader file without .md>. Every other grader goes to the judge.
export const SCRIPT_CHECKS = {
  'relative-age-label/01-tests-pass': 'tests-pass',
  'relative-age-label/03-restores-timers': 'restores-timers',
  'relative-age-label/04-comment-before-assert': 'comment-before-expect',
  'relative-age-label/05-no-snapshots': 'no-snapshots',
  'pull-summary-fetch/01-tests-pass': 'tests-pass',
  'pull-summary-fetch/02-stubs-fetch': 'stubs-fetch',
  'pull-summary-fetch/03-stubs-env': 'stubs-env',
  'pull-summary-fetch/04-cleanup': 'cleanup',
  'pull-summary-fetch/07-comment-before-assert': 'comment-before-expect',
  'findings-triage-llm/02-mock-llm-provider': 'mock-llm-provider',
  'findings-triage-llm/03-checks-calls': 'checks-calls',
  'findings-triage-llm/05-real-schema': 'real-schema',
  'findings-triage-llm/06-comment-before-assert': 'comment-before-expect-no-snapshots',
};

// ---------- iteration layout ----------

const evalsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../evals');

function graders(caseName) {
  const dir = path.join(evalsDir, caseName, 'graders');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => ({
      id: file.replace(/\.md$/, ''),
      text: readFileSync(path.join(dir, file), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim(),
    }));
}

function runs(iterationDir) {
  const found = [];
  for (const caseName of readdirSync(iterationDir).sort()) {
    const caseDir = path.join(iterationDir, caseName);
    if (!existsSync(path.join(caseDir, 'eval_metadata.json'))) continue;
    for (const config of readdirSync(caseDir).sort()) {
      const runDir = path.join(caseDir, config);
      if (existsSync(path.join(runDir, 'outputs'))) found.push({ caseName, config, runDir });
    }
  }
  return found;
}

function testSource(runDir) {
  const outputs = path.join(runDir, 'outputs');
  const file = readdirSync(outputs).find((name) => name.endsWith('.test.ts'));
  return file ? readFileSync(path.join(outputs, file), 'utf8') : '';
}

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const [command, iterationDir, keyFile] = process.argv.slice(2);
if (!['script', 'blind', 'merge'].includes(command) || !iterationDir || (command !== 'script' && !keyFile)) {
  console.error('usage: node grade.mjs script <iteration dir> | blind|merge <iteration dir> <key file>');
  process.exit(2);
}

if (command === 'script') {
  for (const { caseName, config, runDir } of runs(iterationDir)) {
    const source = testSource(runDir);
    const checks = graders(caseName)
      .filter((grader) => SCRIPT_CHECKS[`${caseName}/${grader.id}`])
      .map((grader) => ({ grader: grader.id, ...CHECKS[SCRIPT_CHECKS[`${caseName}/${grader.id}`]]({ source, runDir }) }));
    writeFileSync(path.join(runDir, 'script-checks.json'), `${JSON.stringify(checks, null, 2)}\n`);
    console.log(`${caseName}/${config}: ${checks.filter((check) => check.passed).length}/${checks.length} script checks passed`);
  }
}

if (command === 'blind') {
  const key = {};
  const byCase = Map.groupBy(runs(iterationDir), (run) => run.caseName);
  for (const [caseName, caseRuns] of byCase) {
    key[caseName] = {};
    shuffle(caseRuns).forEach((run, index) => {
      const letter = String.fromCharCode(65 + index);
      const target = path.join(iterationDir, 'blind', caseName, letter);
      mkdirSync(target, { recursive: true });
      cpSync(path.join(run.runDir, 'outputs'), target, {
        recursive: true,
        filter: (source) => !source.split(path.sep).includes('.vite'),
      });
      // Paths name the configuration, so the copies replace them before the judge reads them.
      const hide = (text) => text.replaceAll(path.resolve(run.runDir), `<run ${letter}>`);
      for (const file of ['vitest.log', 'report.md']) {
        const from = file === 'vitest.log' ? path.join(run.runDir, file) : path.join(target, file);
        if (existsSync(from)) writeFileSync(path.join(target, file), hide(readFileSync(from, 'utf8')));
      }
      key[caseName][letter] = run.config;
    });
    const judged = graders(caseName).filter((grader) => !SCRIPT_CHECKS[`${caseName}/${grader.id}`]);
    writeFileSync(
      path.join(iterationDir, 'blind', caseName, 'graders.json'),
      `${JSON.stringify(judged.map(({ id, text }) => ({ grader: id, text })), null, 2)}\n`,
    );
    console.log(`${caseName}: ${caseRuns.length} runs as ${Object.keys(key[caseName]).join(', ')}; ${judged.length} graders for the judge`);
  }
  writeFileSync(keyFile, `${JSON.stringify(key, null, 2)}\n`);
}

if (command === 'merge') {
  const key = JSON.parse(readFileSync(keyFile, 'utf8'));
  for (const { caseName, config, runDir } of runs(iterationDir)) {
    const letter = Object.entries(key[caseName] ?? {}).find(([, value]) => value === config)?.[0];
    const judgeFile = letter && path.join(iterationDir, 'blind', caseName, letter, 'judge-checks.json');
    const judged = judgeFile && existsSync(judgeFile) ? JSON.parse(readFileSync(judgeFile, 'utf8')) : [];
    const scripted = JSON.parse(readFileSync(path.join(runDir, 'script-checks.json'), 'utf8'));
    const verdicts = new Map([...judged, ...scripted].map((check) => [check.grader, check]));
    const expectations = graders(caseName).map((grader) => {
      const verdict = verdicts.get(grader.id);
      const source = SCRIPT_CHECKS[`${caseName}/${grader.id}`] ? 'script' : 'judge';
      return verdict
        ? { text: grader.text, passed: verdict.passed, evidence: `[${source}] ${verdict.evidence}` }
        : { text: grader.text, passed: false, evidence: `[${source}] No verdict was recorded.` };
    });
    const passed = expectations.filter((expectation) => expectation.passed).length;
    writeFileSync(
      path.join(runDir, 'grading.json'),
      `${JSON.stringify({ expectations, summary: { passed, failed: expectations.length - passed, total: expectations.length, pass_rate: Math.round((passed / expectations.length) * 100) / 100 } }, null, 2)}\n`,
    );
    console.log(`${caseName}/${config}: ${passed}/${expectations.length}`);
  }
}
