#!/usr/bin/env node
// PreToolUse guard for the implementation-planner agent's Bash tool. A strict
// allowlist: one command, or a pipeline of commands joined by "|", where each
// command and each of its options is listed below. Everything else is refused.
// The planner searches file contents with git grep, or with its Grep and
// Glob tools when the session has them.
//
//   git [--no-pager] <subcommand>, with only these options:
//     log        --oneline -n <num> -n<num> -<num> --stat --name-only
//                --name-status --format=<fmt> --pretty=<fmt> --since=<date>
//                --until=<date> --author=<name> --follow --no-color --graph
//                --all -p --patch -U<num> --no-ext-diff --no-textconv
//     show       --oneline --stat --name-only --name-status --format=<fmt>
//                --pretty=<fmt> --no-color -p --patch -s --no-patch -U<num>
//                --no-ext-diff --no-textconv
//     diff       --stat --name-only --name-status --no-color -p --patch
//                -U<num> --cached --staged --no-ext-diff --no-textconv
//     status     --short -s --porcelain --porcelain=v2 -b --branch -uno
//     ls-files   --cached --others --modified --deleted --exclude-standard -z
//     rev-parse  --show-toplevel --abbrev-ref --verify --git-dir
//                --is-inside-work-tree
//     blame      -L <start,end> -w
//     branch     -a -r --list --show-current -v -vv (lists only; no arguments)
//     merge-base (revisions only)
//     shortlog   -s -n -e and their clusters such as -sn, with at least one
//                revision (without one it reads stdin)
//     grep       -n -l -L -i -w -E -F -c -I -h -H -o and their clusters such
//                as -nI, -e <pattern>, -A/-B/-C <num> or -A<num>,
//                --max-depth <num>, --line-number --files-with-matches
//                --ignore-case --word-regexp --extended-regexp
//                --fixed-strings --count --untracked --cached --no-color
//                (no -O/--open-files-in-pager, -f, --no-index, or
//                --textconv)
//   --format= and --pretty= values may not contain %G (signature
//   placeholders run gpg or ssh-keygen).
//   ls    -l -a -A -R -1 -h -d -t -r -F, alone or clustered (-la). With -R,
//         every path must be relative, inside the working directory, and not
//         "." (no "..", "~", or absolute path), and at least one is needed,
//         so ls -R / and ls -R ~ are refused.
//   cat   -n
//   head  -n <num> -c <num> -<num>
//   tail  -n <[+]num> -c <[+]num> -<num> (no -f, -F, or --follow)
//   wc    -l -w -c -m, alone or clustered
//   pwd   (no arguments)
//
// cat, head, tail, and wc read only existing regular files: each path is
// resolved against the hook input's cwd and must not be under /dev, a
// directory, a FIFO, or missing. Without a path they read stdin, which is
// allowed only on the right side of "|". A Bash call with
// run_in_background: true is refused, because a background command has no
// timeout and the planner cannot stop it.
//
// Arguments that are not options (paths and revisions) may not start with
// "-". The diff-like git subcommands, log, ls-files, and blame accept "--";
// every word after it is a path and may not start with "-".
//
// Before splitting the command into words, the guard refuses any character
// outside printable ASCII (newlines, tabs, and other control characters
// included). It then refuses, outside quotes: "#", the glob and brace
// characters * ? [ ] { }, redirections (> >> < << &> >| and process
// substitution), separators and background (; && || & |&), and subshells
// ( ). It refuses "$", backticks, and backslashes outside single quotes,
// unbalanced quotes, empty pipeline parts, environment assignments before a
// command, and a command name that is quoted or contains a path. Single and
// double quotes are understood, so cat 'a b' reads one file.
//
// Fails closed: any problem prints one reason to stderr and exits with 2.
// If guard-common.mjs cannot load, Node exits with 1 and the hook command's
// "|| exit 2" still blocks the command.
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, resolve, sep } from 'node:path';
import * as common from './guard-common.mjs';

const GUARD = { label: 'implementation-planner Bash guard', subject: 'command' };
const ROLE = 'implementation-planner';

const NUM = /^\d+$/;
const SIGNED_NUM = /^\+?\d+$/;

// An option spec: `flags` are exact words; `values` maps an option to the
// validator of the next word; `patterns` match whole words such as -U3;
// `cluster` is a regex for clustered short flags; `dashdash` allows "--";
// `positional` is false for commands that take no other arguments.
const DIFF_COMMON = ['--stat', '--name-only', '--name-status', '--no-color', '-p', '--patch', '--no-ext-diff', '--no-textconv'];
const FMT = [/^--format=.+$/, /^--pretty=.+$/, /^-U\d+$/];

const GIT = {
  log: {
    flags: [...DIFF_COMMON, '--oneline', '--follow', '--graph', '--all'],
    values: { '-n': NUM },
    patterns: [...FMT, /^-n\d+$/, /^-\d+$/, /^--since=.+$/, /^--until=.+$/, /^--author=.+$/],
    dashdash: true,
  },
  show: { flags: [...DIFF_COMMON, '--oneline', '-s', '--no-patch'], patterns: FMT, dashdash: true },
  diff: { flags: [...DIFF_COMMON, '--cached', '--staged'], patterns: [/^-U\d+$/], dashdash: true },
  status: { flags: ['--short', '-s', '--porcelain', '--porcelain=v2', '-b', '--branch', '-uno'], dashdash: true },
  'ls-files': { flags: ['--cached', '--others', '--modified', '--deleted', '--exclude-standard', '-z'], dashdash: true },
  'rev-parse': { flags: ['--show-toplevel', '--abbrev-ref', '--verify', '--git-dir', '--is-inside-work-tree'] },
  blame: { flags: ['-w'], values: { '-L': /^\d+,\+?\d+$/ }, dashdash: true },
  branch: { flags: ['-a', '-r', '--list', '--show-current', '-v', '-vv'], positional: false },
  'merge-base': {},
  shortlog: { cluster: /^-[sne]+$/, minPositional: 1 },
  grep: {
    flags: ['--line-number', '--files-with-matches', '--ignore-case', '--word-regexp', '--extended-regexp',
      '--fixed-strings', '--count', '--untracked', '--cached', '--no-color'],
    values: { '-e': /^.+$/, '-A': NUM, '-B': NUM, '-C': NUM, '--max-depth': NUM },
    patterns: [/^-[ABC]\d+$/],
    cluster: /^-[nlLiwEFcIhHo]+$/,
    dashdash: true,
  },
};

// Commands that read files, or stdin when no file is given.
const FILE_READERS = new Set(['cat', 'head', 'tail', 'wc']);

const COMMANDS = {
  ls: { cluster: /^-[laAR1hdtrF]+$/ },
  cat: { flags: ['-n'] },
  head: { values: { '-n': NUM, '-c': NUM }, patterns: [/^-\d+$/] },
  tail: { values: { '-n': SIGNED_NUM, '-c': SIGNED_NUM }, patterns: [/^-\d+$/] },
  wc: { cluster: /^-[lwcm]+$/ },
  pwd: { positional: false },
  git: 'git',
};

let shownCommand = '';

function deny(reason) {
  common.block(`${ROLE} may run only read-only commands: ${reason}. Blocked: ${shownCommand}`);
}

function requestedCommand(input) {
  const toolInput = input.tool_input;
  if (toolInput === null || typeof toolInput !== 'object') common.badInput(GUARD, 'tool_input is missing');
  const command = toolInput.command;
  if (command === undefined || command === null) common.badInput(GUARD, 'command is missing');
  if (typeof command !== 'string') common.badInput(GUARD, 'command is not a string');
  if (command.includes('\0')) common.badInput(GUARD, 'command contains a NUL byte');
  return command;
}

// Splits the command into pipeline segments of words. A word records whether
// any part of it was quoted.
function tokenize(command) {
  for (const ch of command) {
    const code = ch.codePointAt(0);
    if (code < 0x20 || code > 0x7e) deny(`control or non-ASCII character ${JSON.stringify(ch)} is not allowed`);
  }

  const segments = [[]];
  let word = null;
  let quote = null;
  const startWord = () => {
    word ??= { text: '', quoted: false };
  };
  const endWord = () => {
    if (word !== null) segments.at(-1).push(word);
    word = null;
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    const next = command[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word.text += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '$' || ch === '`') deny(`substitution or expansion "${ch}" is not allowed`);
      else if (ch === '\\') deny('substitution or expansion "\\" (backslash escapes) is not allowed');
      else word.text += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      startWord();
      word.quoted = true;
      quote = ch;
    } else if (ch === ' ') {
      endWord();
    } else if (ch === '#') {
      deny('comment "#" is not allowed outside quotes');
    } else if (ch === ';') {
      deny('command separator or background ";" is not allowed');
    } else if (ch === '&') {
      if (next === '>') deny('redirection "&>" is not allowed');
      deny(`command separator or background "${next === '&' ? '&&' : '&'}" is not allowed`);
    } else if (ch === '|') {
      if (next === '|' || next === '&') deny(`command separator or background "|${next}" is not allowed`);
      endWord();
      segments.push([]);
    } else if (ch === '>' || ch === '<') {
      deny(`redirection "${ch}${next === '(' || next === ch || next === '|' ? next : ''}" is not allowed`);
    } else if (ch === '$' || ch === '`') {
      deny(`substitution or expansion "${ch}" is not allowed`);
    } else if (ch === '\\') {
      deny('substitution or expansion "\\" (backslash escapes) is not allowed');
    } else if (ch === '(' || ch === ')') {
      deny(`subshell "${ch}" is not allowed`);
    } else if ('*?[]{}'.includes(ch)) {
      deny(`unquoted glob or brace "${ch}" is not allowed; quote patterns`);
    } else {
      startWord();
      word.text += ch;
    }
  }
  if (quote !== null) deny('unbalanced quote');
  endWord();
  return segments;
}

// Checks the words after a command or git subcommand against its spec.
// Returns the arguments that are not options or option values.
function checkArgs(name, spec, words) {
  const bad = (text) => deny(`${name}: this option or argument is not allowed: ${JSON.stringify(text)}`);
  const positionals = [];
  let pathsOnly = false;
  for (let i = 0; i < words.length; i += 1) {
    const text = words[i].text;
    if (pathsOnly) {
      if (text.startsWith('-')) bad(text);
      positionals.push(text);
      continue;
    }
    if (text === '--' && spec.dashdash) {
      pathsOnly = true;
      continue;
    }
    if (!text.startsWith('-')) {
      if (spec.positional === false) bad(text);
      positionals.push(text);
      continue;
    }
    if (spec.flags?.includes(text)) continue;
    if (spec.patterns?.some((pattern) => pattern.test(text))) continue;
    if (spec.cluster?.test(text)) continue;
    const validator = spec.values?.[text];
    if (validator) {
      const value = words[i + 1]?.text;
      if (value === undefined || !validator.test(value)) {
        deny(`${name}: the value of ${JSON.stringify(text)} is not allowed: ${JSON.stringify(value ?? '')}`);
      }
      i += 1;
      continue;
    }
    bad(text);
  }
  if (positionals.length < (spec.minPositional ?? 0)) {
    deny(`${name} needs a revision such as HEAD; without one it reads stdin`);
  }
  return positionals;
}

// The shell expands a leading "~" to the home folder.
function shellPath(cwd, text) {
  if (text === '~' || text.startsWith('~/')) return join(homedir(), text.slice(1));
  return resolve(cwd, text);
}

function checkFile(name, cwd, text) {
  const refuse = () => deny(`${name}: ${JSON.stringify(text)} must be an existing regular file, not under /dev`);
  const path = shellPath(cwd, text);
  const underDev = (p) => p === '/dev' || p.startsWith('/dev/');
  if (underDev(path)) refuse();
  let real;
  try {
    real = realpathSync.native(path);
    if (!statSync(real).isFile()) refuse();
  } catch (error) {
    if (error instanceof common.Blocked) throw error;
    refuse();
  }
  if (underDev(real)) refuse();
}

// ls -R walks a whole tree, so it needs relative paths inside the cwd.
function checkRecursiveLs(paths) {
  const why = 'ls -R needs at least one relative path inside the working directory, other than "." (no "..", "~", or absolute path)';
  if (paths.length === 0) deny(why);
  for (const text of paths) {
    const parts = normalize(text).split(sep);
    if (isAbsolute(text) || text.startsWith('~') || parts.includes('..') || normalize(text) === '.') deny(`${why}; got ${JSON.stringify(text)}`);
  }
}

function checkGit(words) {
  let i = 0;
  while (words[i]?.text === '--no-pager') i += 1;
  const sub = words[i]?.text;
  if (!Object.hasOwn(GIT, sub ?? '')) {
    deny(`git subcommand ${JSON.stringify(sub ?? '')} is not allowed; allowed: ${Object.keys(GIT).join(', ')}`);
  }
  const args = words.slice(i + 1);
  for (const { text } of args) {
    if (/^--(format|pretty)=/.test(text) && text.includes('%G')) {
      deny(`git ${sub}: the signature placeholder %G is not allowed in ${JSON.stringify(text)}`);
    }
  }
  checkArgs(`git ${sub}`, GIT[sub], args);
}

function check() {
  const input = common.readInput(GUARD);
  const command = requestedCommand(input);
  shownCommand = JSON.stringify(command.length > 200 ? `${command.slice(0, 200)}...` : command);
  if (input.tool_input.run_in_background === true) {
    deny('run_in_background is not allowed; a background command has no timeout');
  }
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : process.cwd();

  for (const [index, words] of tokenize(command).entries()) {
    if (words.length === 0) deny('empty command in the pipeline');
    const [first, ...args] = words;
    if (!first.quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(first.text)) {
      deny(`environment assignment ${JSON.stringify(first.text)} before a command is not allowed`);
    }
    if (first.quoted) deny(`command name must be a plain word, not quoted: ${JSON.stringify(first.text)}`);
    if (!Object.hasOwn(COMMANDS, first.text)) {
      deny(`${JSON.stringify(first.text)} is not on the read-only allowlist (${Object.keys(COMMANDS).join(', ')})`);
    }
    if (first.text === 'git') {
      checkGit(args);
      continue;
    }
    const paths = checkArgs(first.text, COMMANDS[first.text], args);
    if (FILE_READERS.has(first.text)) {
      if (paths.length === 0 && index === 0) {
        deny(`${first.text} without a file would read stdin; name a file or put it after "|"`);
      }
      for (const path of paths) checkFile(first.text, cwd, path);
    }
    if (first.text === 'ls' && args.some(({ text }) => /^-[^-]*R/.test(text))) checkRecursiveLs(paths);
  }
}

common.runGuard(GUARD, check);
