#!/usr/bin/env node
// Grades the runs of one iteration in three steps.
//
//   node grade.mjs script <iteration dir>
//     Decides every grader that code can decide and writes <run>/script-checks.json:
//     - `type: regex` graders, matched against the run's files the same way
//       `claude plugin eval` matches them (pattern, flags, match, file target);
//     - the `type: llm` graders listed in LOCAL_CHECKS, which code can stand in for
//       here (tests pass, a comment before each assertion). Under the CLI a judge
//       model grades them. Run run-all.sh first: tests-pass reads vitest.exit.
//
//   node grade.mjs blind <iteration dir> <key file>
//     Copies each run's test, report, and fixture to <iteration>/blind/<case>/<letter>/
//     in a shuffled order, and writes the letter-to-run key to <key file>, which
//     should live outside the iteration folder. A judge agent then grades the
//     remaining `type: llm` graders of each case (listed in <case>/graders.json)
//     without knowing which run is which, and writes
//     <iteration>/blind/<case>/<letter>/judge-checks.json:
//       [{ "grader": "02-fixed-clock", "passed": true, "evidence": "..." }]
//
//   node grade.mjs merge <iteration dir> <key file>
//     Combines script-checks.json and judge-checks.json into <run>/grading.json
//     in the order of the case's graders.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// ---------- grader files ----------

const evalsDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../evals');

// The grader front matter uses only flat keys and one nested `target` map,
// with values plain or in YAML single quotes ('' is a quote).
function frontMatter(text) {
  const block = text.match(/^---\n([\s\S]*?)\n---\n/);
  const data = {};
  let nested = null;
  for (const line of block ? block[1].split('\n') : []) {
    const entry = line.match(/^(\s*)([\w-]+):\s*(.*)$/);
    if (!entry) continue;
    const [, indent, key, raw] = entry;
    const value = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : raw;
    if (indent === '' && value === '') {
      nested = data[key] = {};
    } else if (indent !== '' && nested) {
      nested[key] = value;
    } else {
      nested = null;
      data[key] = value;
    }
  }
  return { data, body: block ? text.slice(block[0].length).trim() : text.trim() };
}

function graders(caseName) {
  const dir = path.join(evalsDir, caseName, 'graders');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const { data, body } = frontMatter(readFileSync(path.join(dir, file), 'utf8'));
      return { id: file.replace(/\.md$/, ''), text: body, type: data.type ?? 'llm', options: data };
    });
}

// ---------- regex graders ----------

function regexCheck({ options }, runDir) {
  const target = options.target;
  if (!target || typeof target !== 'object' || target.source !== 'file') {
    return { passed: false, evidence: `Target ${JSON.stringify(target ?? 'last_message')} is not graded here; only file targets are.` };
  }
  const file = path.join(runDir, 'outputs', target.path);
  if (!existsSync(file)) return { passed: false, evidence: `${target.path} does not exist.` };
  const regex = new RegExp(options.pattern, `${(options.flags ?? '').replace('g', '')}g`);
  const count = (readFileSync(file, 'utf8').match(regex) ?? []).length;
  const match = options.match ?? 'contains';
  const passed =
    match === 'contains' ? count > 0 : match === 'not_contains' ? count === 0 : count === Number(match.replace('count:', ''));
  return { passed, evidence: `/${options.pattern}/ matched ${count} time(s) in ${target.path} (match: ${match}).` };
}

// ---------- llm graders that code stands in for here ----------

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

function testSource(runDir) {
  const outputs = path.join(runDir, 'outputs');
  const file = readdirSync(outputs).find((name) => name.endsWith('.test.ts'));
  return file ? readFileSync(path.join(outputs, file), 'utf8') : '';
}

const LOCAL = {
  'tests-pass': (runDir) => {
    const exitFile = path.join(runDir, 'vitest.exit');
    if (!existsSync(exitFile)) return { passed: false, evidence: 'No vitest.exit: run run-all.sh first.' };
    const code = readFileSync(exitFile, 'utf8').trim();
    const log = existsSync(path.join(runDir, 'vitest.log')) ? readFileSync(path.join(runDir, 'vitest.log'), 'utf8') : '';
    const summary = (log.match(/^\s*Tests\s+.*$/m) ?? ['no Tests line'])[0].trim();
    return { passed: code === '0', evidence: `Vitest exit code ${code}; ${summary}.` };
  },
  'comment-before-expect': (runDir) => {
    const { total, missing } = commentedExpects(testSource(runDir));
    return {
      passed: total > 0 && missing.length === 0,
      evidence:
        missing.length === 0
          ? `All ${total} expect statements have a comment or belong to a commented group.`
          : `${missing.length} of ${total} expect statements have no comment above them (lines ${missing.join(', ')}).`,
    };
  },
};

// `type: llm` graders decided by code here, as <case>/<grader file without .md>.
export const LOCAL_CHECKS = {
  'relative-age-label/01-tests-pass': 'tests-pass',
  'relative-age-label/04-comment-before-assert': 'comment-before-expect',
  'pull-summary-fetch/01-tests-pass': 'tests-pass',
  'pull-summary-fetch/07-comment-before-assert': 'comment-before-expect',
  'findings-triage-llm/06-comment-before-assert': 'comment-before-expect',
  'review-stale-check/01-tests-pass': 'tests-pass',
  'review-stale-check/06-comment-before-assert': 'comment-before-expect',
};

const decidedByCode = (caseName, grader) => grader.type === 'regex' || Boolean(LOCAL_CHECKS[`${caseName}/${grader.id}`]);

// ---------- iteration layout ----------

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
    const checks = graders(caseName)
      .filter((grader) => decidedByCode(caseName, grader))
      .map((grader) => ({
        grader: grader.id,
        source: grader.type,
        ...(grader.type === 'regex' ? regexCheck(grader, runDir) : LOCAL[LOCAL_CHECKS[`${caseName}/${grader.id}`]](runDir)),
      }));
    writeFileSync(path.join(runDir, 'script-checks.json'), `${JSON.stringify(checks, null, 2)}\n`);
    console.log(`${caseName}/${config}: ${checks.filter((check) => check.passed).length}/${checks.length} checks decided by code passed`);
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
    const judged = graders(caseName).filter((grader) => !decidedByCode(caseName, grader));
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
      const source = grader.type === 'regex' ? 'regex' : decidedByCode(caseName, grader) ? 'script' : 'judge';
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
