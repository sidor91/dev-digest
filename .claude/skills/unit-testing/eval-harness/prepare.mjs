#!/usr/bin/env node
// Prepares one Skill Creator iteration from the case folders in ../evals:
// for each case, eval_metadata.json and an outputs/ folder per configuration
// with the case's input files already in place.
// Usage: node eval-harness/prepare.mjs <iteration dir> [configuration ...]
// Default configurations: with_skill without_skill.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [iterationDir, ...configs] = process.argv.slice(2);
if (!iterationDir) {
  console.error('usage: node prepare.mjs <iteration dir> [configuration ...]');
  process.exit(2);
}
const configurations = configs.length > 0 ? configs : ['with_skill', 'without_skill'];
const evalsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../evals');

function stripSettings(markdown) {
  const match = markdown.match(/^---\n[\s\S]*?\n---\n/);
  const body = match ? markdown.slice(match[0].length) : markdown;
  return body.replace(/\n*Input files:.*\s*$/, '').trim();
}

function graderText(file) {
  return readFileSync(file, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

const cases = readdirSync(evalsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(path.join(evalsDir, entry.name, 'prompt.md')))
  .map((entry) => entry.name)
  .sort();

for (const name of cases) {
  const caseDir = path.join(evalsDir, name);
  const targetDir = path.resolve(iterationDir, name);
  const gradersDir = path.join(caseDir, 'graders');
  const assertions = readdirSync(gradersDir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => graderText(path.join(gradersDir, file)));
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(
    path.join(targetDir, 'eval_metadata.json'),
    `${JSON.stringify(
      { eval_name: name, prompt: stripSettings(readFileSync(path.join(caseDir, 'prompt.md'), 'utf8')), assertions },
      null,
      2,
    )}\n`,
  );
  for (const configuration of configurations) {
    const outputs = path.join(targetDir, configuration, 'outputs');
    mkdirSync(outputs, { recursive: true });
    const files = path.join(caseDir, 'files');
    if (existsSync(files)) cpSync(files, outputs, { recursive: true });
  }
  console.log(`${name}: ${assertions.length} assertions, ${configurations.join(', ')}`);
}
