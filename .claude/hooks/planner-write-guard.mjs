#!/usr/bin/env node
// PreToolUse guard for the implementation-planner agent. Allows Write, Edit,
// and NotebookEdit only on <repository root>/.scratch/<slug>/plan.md, given
// as an absolute path. It blocks ".." segments, symlinks that resolve
// elsewhere (including a symlinked .scratch), hidden slugs, nested folders,
// any other file name, and every path outside the root.
// Fails closed: any problem prints one reason to stderr and exits with 2.
// If guard-common.mjs cannot load, Node exits with 1 and the hook command's
// "|| exit 2" still blocks the write.
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as common from './guard-common.mjs';

const GUARD = 'implementation-planner';
const PLAN_FILE = 'plan.md';
// A visible folder name: no leading dot, no separators, no spaces.
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function check() {
  const root = common.repoRoot(import.meta.url);
  const scratch = join(root, '.scratch');
  const allowed = `${scratch}${sep}<slug>${sep}${PLAN_FILE}`;

  const input = common.readInput(GUARD);
  const path = common.requestedPath(GUARD, input);
  if (path.split('/').includes('..')) {
    common.block(`${GUARD} does not accept paths with ".." segments. Blocked: ${path}.`);
  }
  if (!isAbsolute(path)) {
    common.block(`${GUARD} requires an absolute file path. Blocked: ${path}.`);
  }
  const target = common.canonicalPath(GUARD, resolve(path));

  const parts = common.isInside(scratch, target) ? relative(scratch, target).split(sep) : [];
  if (parts.length !== 2 || !SLUG.test(parts[0]) || parts[1] !== PLAN_FILE) {
    common.block(
      `${GUARD} may write only its plan at ${allowed}. Blocked: ${target}. ` +
        'Return the content to the caller instead.',
    );
  }
}

common.runGuard(GUARD, check);
