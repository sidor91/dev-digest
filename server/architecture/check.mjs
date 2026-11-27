import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { cruise } from 'dependency-cruiser';
import extractTsConfig from 'dependency-cruiser/config-utl/extract-ts-config';
import { classifiedSource, rules } from './rules.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const baselinePath = 'server/architecture/known-violations.json';
const packages = ['server', 'reviewer-core'];

async function scan(packageName) {
  const root = packageName + '/src';
  const packageDirectory = join(repository, packageName);
  const tsConfigPath = join(packageDirectory, 'tsconfig.json');
  const tsConfig = extractTsConfig(tsConfigPath);
  if (!tsConfig.options) throw new Error('Could not load TypeScript options for ' + packageName);

  // Without baseUrl, dependency-cruiser resolves TS paths against cwd.
  // Report paths against the repository root so baseline entries stay stable.
  process.chdir(packageDirectory);
  const { output } = await cruise([root], {
    baseDir: repository,
    outputType: 'json',
    validate: true,
    ruleSet: rules,
    tsConfig: { fileName: tsConfigPath },
    tsPreCompilationDeps: true,
    preserveSymlinks: true,
    // Each package's own pass resolves imports with that package's tsconfig.
    // Keep outgoing edges visible, including edges to npm and the other package.
    doNotFollow: { path: '^(?!' + root + '/)' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensionAlias: { '.js': ['.ts', '.js'], '.mjs': ['.mts', '.mjs'], '.cjs': ['.cts', '.cjs'] },
    },
  }, {}, { tsConfig });
  const { modules } = JSON.parse(output);
  const owned = modules.filter((module) => module.source.startsWith(root + '/'));
  if (owned.length === 0) throw new Error('No source modules analyzed for ' + packageName);

  const failures = owned
    .filter((module) => !classifiedSource.test(module.source))
    .map((module) => 'unclassified-source ' + module.source);
  const violations = [];
  for (const { source: from, dependencies } of owned) {
    for (const { resolved: to, rules: matchedRules = [] } of dependencies) {
      for (const { name } of matchedRules) {
        const edge = name + ' ' + from + ' -> ' + to;
        const target = name === 'no-unresolved-imports' ? failures : violations;
        target.push(edge);
      }
    }
  }
  return { count: owned.length, failures, violations };
}

function readBaseline(contents) {
  const entries = JSON.parse(contents);
  if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== 'string')) {
    throw new Error('Expected a JSON list of known dependency violations in ' + baselinePath);
  }
  return new Set(entries);
}

function readBaseBaseline(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected a full Git commit SHA for --base');
  const listing = execFileSync('git', ['ls-tree', '--name-only', sha, '--', baselinePath], {
    encoding: 'utf8',
  });
  // The first PR introduces the baseline. Review this file at rollout.
  if (!listing.trim()) return undefined;
  return readBaseline(execFileSync('git', ['show', sha + ':' + baselinePath], { encoding: 'utf8' }));
}

async function main() {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, report: { type: 'boolean' } },
  });
  const results = [];
  for (const name of packages) results.push(await scan(name));
  process.chdir(repository);
  const failures = results.flatMap((result) => result.failures).sort();
  const violations = new Set(results.flatMap((result) => result.violations).sort());

  if (!values.report) {
    const baseline = readBaseline(readFileSync(baselinePath, 'utf8'));
    const base = values.base === undefined ? undefined : readBaseBaseline(values.base);
    for (const entry of baseline) {
      if (base && !base.has(entry)) failures.push('added-baseline-entry ' + entry);
      if (!violations.has(entry)) failures.push('remove-fixed-baseline-entry ' + entry);
    }
    for (const entry of violations) {
      if (!baseline.has(entry)) failures.push(entry);
    }
  }

  if (failures.length > 0) throw new Error(failures.join('\n'));
  if (values.report) {
    console.log(JSON.stringify([...violations], null, 2));
  } else {
    const count = results.reduce((total, result) => total + result.count, 0);
    console.log(`Onion Architecture passed for ${count} source modules (${violations.size} known violations).`);
  }
}

main().catch((error) => {
  console.error('Onion Architecture failed.\n' + error.message);
  process.exitCode = 1;
});
