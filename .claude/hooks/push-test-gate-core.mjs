// Shared logic of the push test gate: finding git push invocations in a Bash
// command, choosing the checkout to test, running scripts/verify.sh, and the
// allow or block decision that the agent hook and the pre-push hook share.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

// One line of at most 200 printable characters, for text that reaches a
// reason.
const oneLine = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200);

// ---------------------------------------------------------------------------
// Tokenizer: a small part of the POSIX shell grammar. It never evaluates
// anything. Quoted text stays inside one word. A command substitution ($( ),
// backticks, <( ) or >( )) becomes a nested token list attached to the
// command around it, and leaves a "$(...)" marker in its word, so a path that
// contains one is never resolved. A subshell ( ) becomes "(" and ")"
// operators. Here-document bodies are kept as data.

const OPERATOR_CHARS = new Set([';', '&', '|', '(', ')', '<', '>']);
const SUBSTITUTION = '$(...)';

// Returns { tokens, complete }. Tokens are { type: 'word', text },
// { type: 'op', op } with op one of && || ; | & \n ( ),
// { type: 'subst', tokens } and { type: 'heredoc', body }. `complete` is
// false when a quote, substitution or here-document is not closed.
function tokenize(command) {
  let tokens = [];
  let word = null; // { text } while a word is open
  let i = 0;
  let skipTarget = false; // the next word is a redirection target
  const heredocs = []; // { delimiter, stripTabs } waiting for the next newline
  // Open contexts: 'group' for ( ), 'subst' for $( ) and process
  // substitution, 'backtick'. A substitution frame saves the outer tokens and
  // word, and `quoted` when it interrupted a double-quoted string.
  const stack = [];
  let complete = true;

  const addText = (text) => {
    word ??= { text: '' };
    word.text += text;
  };
  const endWord = () => {
    if (word === null) return;
    if (skipTarget) skipTarget = false;
    else tokens.push({ type: 'word', text: word.text });
    word = null;
  };
  const op = (value) => {
    endWord();
    skipTarget = false;
    tokens.push({ type: 'op', op: value });
  };

  function openSubst(kind, width, quoted) {
    addText(SUBSTITUTION);
    stack.push({ kind, quoted, tokens, word, skipTarget });
    tokens = [];
    word = null;
    skipTarget = false;
    i += width;
  }

  function closeSubst() {
    endWord();
    const frame = stack.pop();
    const inner = tokens;
    ({ tokens, word, skipTarget } = frame);
    tokens.push({ type: 'subst', tokens: inner });
    if (frame.quoted) readDouble();
  }

  // Reads a double-quoted string after its opening quote, up to the closing
  // quote or a substitution, which resumes it when it closes.
  function readDouble() {
    while (i < command.length) {
      const ch = command[i];
      const next = command[i + 1];
      if (ch === '"') {
        i += 1;
        return;
      }
      if (ch === '\\' && next !== undefined) {
        if (next !== '\n') addText('"\\$`'.includes(next) ? next : `\\${next}`);
        i += 2;
      } else if (ch === '$' && next === '(') {
        openSubst('subst', 2, true);
        return;
      } else if (ch === '`') {
        openSubst('backtick', 1, true);
        return;
      } else {
        addText(ch);
        i += 1;
      }
    }
    complete = false;
  }

  function readHeredocDelimiter(stripTabs) {
    while (command[i] === ' ' || command[i] === '\t') i += 1;
    let text = '';
    let quote = null;
    for (; i < command.length; i += 1) {
      const ch = command[i];
      if (quote) {
        if (ch === quote) quote = null;
        else text += ch;
      } else if (ch === "'" || ch === '"') quote = ch;
      else if (ch === '\\') {
        i += 1;
        text += command[i] ?? '';
      } else if (/\s/.test(ch) || OPERATOR_CHARS.has(ch)) break;
      else text += ch;
    }
    if (text === '') complete = false;
    else heredocs.push({ delimiter: text, stripTabs });
  }

  // Reads the bodies of waiting here-documents after a newline.
  function readHeredocBodies() {
    while (heredocs.length > 0) {
      const { delimiter, stripTabs } = heredocs.shift();
      const lines = [];
      for (;;) {
        if (i >= command.length) {
          complete = false;
          break;
        }
        const end = command.indexOf('\n', i);
        const raw = end === -1 ? command.slice(i) : command.slice(i, end);
        i = end === -1 ? command.length : end + 1;
        const line = stripTabs ? raw.replace(/^\t+/, '') : raw;
        if (line === delimiter) break;
        lines.push(line);
      }
      tokens.push({ type: 'heredoc', body: lines.join('\n') });
    }
  }

  while (i < command.length) {
    const ch = command[i];
    const next = command[i + 1];
    const kind = stack.at(-1)?.kind;

    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end === -1) {
        addText(command.slice(i + 1));
        complete = false;
        break;
      }
      addText(command.slice(i + 1, end));
      i = end + 1;
    } else if (ch === '"') {
      addText('');
      i += 1;
      readDouble();
    } else if (ch === '\\') {
      if (next !== '\n') addText(next ?? '');
      i += 2;
    } else if (ch === '`') {
      if (kind === 'backtick') {
        i += 1;
        closeSubst();
      } else openSubst('backtick', 1, false);
    } else if (ch === '$' && next === '(') {
      openSubst('subst', 2, false);
    } else if (ch === '#' && word === null) {
      while (i < command.length && command[i] !== '\n') i += 1;
    } else if (ch === ' ' || ch === '\t') {
      endWord();
      i += 1;
    } else if (ch === '\n') {
      op('\n');
      i += 1;
      readHeredocBodies();
    } else if (ch === ';') {
      op(';');
      i += next === ';' ? 2 : 1;
    } else if (ch === '&' && next === '&') {
      op('&&');
      i += 2;
    } else if (ch === '&' && next === '>') {
      endWord();
      i += command[i + 2] === '>' ? 3 : 2;
      skipTarget = true;
    } else if (ch === '&') {
      op('&');
      i += 1;
    } else if (ch === '|') {
      op(next === '|' ? '||' : '|');
      i += next === '|' || next === '&' ? 2 : 1;
    } else if (ch === '(') {
      op('(');
      stack.push({ kind: 'group' });
      i += 1;
    } else if (ch === ')') {
      i += 1;
      if (kind === 'subst') closeSubst();
      else {
        if (kind === 'group') stack.pop();
        op(')');
      }
    } else if ((ch === '<' || ch === '>') && next === '(') {
      // Process substitution: the commands inside run in another process.
      openSubst('subst', 2, false);
    } else if (ch === '<' || ch === '>') {
      // A file descriptor number written right before the operator.
      if (word !== null && /^\d+$/.test(word.text)) word = null;
      endWord();
      if (ch === '<' && next === '<' && command[i + 2] !== '<') {
        const stripTabs = command[i + 2] === '-';
        i += stripTabs ? 3 : 2;
        readHeredocDelimiter(stripTabs);
      } else {
        i += 1;
        while ('<>&|'.includes(command[i] ?? 'x')) i += 1;
        skipTarget = true;
      }
    } else {
      addText(ch);
      i += 1;
    }
  }
  endWord();
  if (stack.length > 0 || heredocs.length > 0) complete = false;
  // Unclosed substitutions: keep their commands so they are still scanned.
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame.kind === 'group') continue;
    const inner = tokens;
    tokens = frame.tokens;
    tokens.push({ type: 'subst', tokens: inner });
  }
  return { tokens, complete };
}

// Splits tokens into simple commands { words, substs, heredocs, before,
// after } and subshell markers { group: '(' | ')' }. `before` and `after` are
// the operators around the command.
function simpleCommands(tokens) {
  const commands = [];
  const empty = (before) => ({ words: [], substs: [], heredocs: [], before });
  let current = empty(null);
  const finish = (after) => {
    if (current.words.length > 0 || current.substs.length > 0) commands.push({ ...current, after });
    current = empty(after);
  };
  for (const token of tokens) {
    if (token.type === 'word') current.words.push(token.text);
    else if (token.type === 'subst') current.substs.push(token.tokens);
    else if (token.type === 'heredoc') (commands.findLast((c) => !c.group) ?? current).heredocs.push(token.body);
    else {
      finish(token.op);
      if (token.op === '(' || token.op === ')') commands.push({ group: token.op });
    }
  }
  finish(null);
  return commands;
}

// ---------------------------------------------------------------------------
// Finding git push invocations.

const baseName = (text) => text.slice(text.lastIndexOf('/') + 1);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash']);
// git options before the subcommand that take the next word as their value.
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);
const MAX_DEPTH = 4;

// Options and environment variables that point git at a repository.
const GIT_LOCATION_OPTIONS = new Set(['--git-dir', '--work-tree']);
const GIT_LOCATION_VARIABLES = /^(GIT_DIR|GIT_WORK_TREE)=(.*)$/s;

// A word whose text is known only after the shell expands it.
const NEEDS_EXPANSION = /[$`]/;

// Reads the git options after words[at] ("git"). Returns { push, chdirs,
// locations }: whether the subcommand is push, the -C values in order, and
// the --git-dir, --work-tree, GIT_DIR and GIT_WORK_TREE values. `exported`
// holds the GIT_DIR and GIT_WORK_TREE values set by earlier commands. A
// subcommand that needs expansion counts as push when the command mentions
// push (`mentionsPush`): when the parser cannot tell, the tests run.
function gitInvocation(words, at, exported, mentionsPush) {
  const chdirs = [];
  const locations = [
    ...exported,
    ...words
      .slice(0, at)
      .map((word) => word.match(GIT_LOCATION_VARIABLES)?.[2])
      .filter((value) => value !== undefined),
  ];
  for (let i = at + 1; i < words.length; i += 1) {
    const word = words[i];
    const equals = word.startsWith('--') ? word.indexOf('=') : -1;
    if (equals !== -1 && GIT_LOCATION_OPTIONS.has(word.slice(0, equals))) {
      locations.push(word.slice(equals + 1));
    } else if (GIT_VALUE_OPTIONS.has(word)) {
      if (word === '-C') chdirs.push(words[i + 1] ?? '');
      if (GIT_LOCATION_OPTIONS.has(word)) locations.push(words[i + 1] ?? '');
      i += 1;
    } else if (!word.startsWith('-')) {
      return { push: word === 'push' || (mentionsPush && NEEDS_EXPANSION.test(word)), chdirs, locations };
    }
  }
  return { push: false, chdirs, locations };
}

// The script of `<shell> ... -c <script>`, or null.
function shellScript(words, at) {
  for (let i = at + 1; i < words.length; i += 1) {
    if (!/^-[A-Za-z]*c[A-Za-z]*$/.test(words[i])) continue;
    for (let j = i + 1; j < words.length; j += 1) {
      if (words[j] === '-o' || words[j] === '+o') j += 1;
      else if (!/^[-+]/.test(words[j])) return words[j];
    }
  }
  return null;
}

// A directory is { path } when it can be resolved without the shell, or
// { unresolved: text } when it needs shell evaluation ($, ~, backticks,
// globs) or depends on a directory that does.
const NEEDS_SHELL = /[$~`*?[\]{}]/;

function step(base, text) {
  if (typeof text !== 'string') return text;
  if (text === '' || NEEDS_SHELL.test(text)) return { unresolved: text === '' ? '""' : text };
  if (isAbsolute(text)) return { path: resolve(text) };
  if (base.unresolved !== undefined) return { unresolved: text };
  return { path: resolve(base.path, text) };
}

// Words that can come before a command name in the same simple command.
const LEADING_WORDS = new Set(['{', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time', 'builtin', 'command', 'exec']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

// The directory a cd, pushd or popd at the start of `words` changes to, or
// undefined when the command is not one of them.
function changeDirectory(words, base) {
  let at = 0;
  while (LEADING_WORDS.has(words[at]) || ASSIGNMENT.test(words[at] ?? '')) at += 1;
  const name = words[at];
  if (name === 'popd') return { unresolved: 'popd' };
  if (name !== 'cd' && name !== 'pushd') return undefined;
  let i = at + 1;
  while (/^-[LPe@]+$/.test(words[i] ?? '')) i += 1;
  if (words[i] === '--') i += 1;
  const target = words[i];
  if (target === undefined) return { unresolved: '~' };
  if (target === '-') return { unresolved: '-' };
  return step(base, target);
}

// Wrapper commands that run the command after their own options. For each:
// - short: the short options that take a separate argument;
// - long: the long options that do, with "--";
// - positional: how many positional words come before the command
//   (timeout's duration).
// env and sudo can also move the command to another directory, so their
// options are listed in full (`flags`, `longFlags` for the ones without a
// value): an option that is not listed makes the directory unknown, because
// it may take a value or a directory. `chdir` is the option that changes the
// directory and `split` the option whose value env splits into arguments,
// each as a short letter and a long name.
const WRAPPERS = {
  env: {
    short: 'uCSPa',
    long: ['--unset', '--chdir', '--split-string', '--argv0'],
    flags: '0iv',
    longFlags: ['--ignore-environment', '--null', '--debug', '--list-signal-handling', '--help', '--version', '--block-signal', '--default-signal', '--ignore-signal'],
    positional: 0,
    chdir: { short: 'C', long: '--chdir' },
    split: { short: 'S', long: '--split-string' },
  },
  sudo: {
    short: 'aCcDghpRrTtUu',
    long: ['--auth-type', '--close-from', '--chdir', '--group', '--host', '--login-class', '--prompt', '--chroot', '--role', '--type', '--other-user', '--command-timeout', '--user'],
    flags: 'ABbEeHiKklNnPSsVv',
    longFlags: ['--askpass', '--background', '--bell', '--preserve-env', '--edit', '--set-home', '--help', '--login', '--remove-timestamp', '--reset-timestamp', '--list', '--no-update', '--non-interactive', '--preserve-groups', '--stdin', '--shell', '--version', '--validate'],
    positional: 0,
    chdir: { short: 'D', long: '--chdir' },
  },
  nohup: { short: '', long: [], positional: 0 },
  timeout: { short: 'ks', long: ['--kill-after', '--signal'], positional: 1 },
  nice: { short: 'n', long: ['--adjustment'], positional: 0 },
  doas: { short: 'aCu', long: [], positional: 0 },
  stdbuf: { short: 'ioe', long: ['--input', '--output', '--error'], positional: 0 },
  setsid: { short: '', long: [], positional: 0 },
  xargs: { short: 'adEIiLlnPs', long: ['--arg-file', '--delimiter', '--eof', '--replace', '--max-lines', '--max-args', '--max-procs', '--max-chars'], positional: 0 },
};

// The long option that `name` ("--text", without "=value") stands for in a
// wrapper's table, or undefined. A wrapper with a full option list (`flags`)
// accepts the shortest unambiguous prefix, as getopt does; the others need
// the exact name.
function longOption(wrapper, name) {
  const names = [...wrapper.long, ...(wrapper.longFlags ?? [])];
  if (names.includes(name)) return name;
  if (wrapper.flags === undefined) return wrapper.long.includes(name) ? name : undefined;
  const matches = names.filter((candidate) => candidate.startsWith(name));
  return matches.length === 1 ? matches[0] : undefined;
}

// The arguments env makes of the value of -S, and whether the string holds
// anything that is not modelled here. Words are split at spaces and tabs.
// Single quotes keep everything but \' and \\. Double quotes and the text
// outside quotes know the escapes \_ (a blank in double quotes, a separator
// outside), \c (the rest is ignored), \f \n \r \t \v \# \$ \" \' \; a # that
// starts a word begins a comment. env runs no shell, so no operator has a
// meaning here. Any other backslash sequence, and \c inside double quotes, is
// an error in env, differs between env versions, or (like `\ `, a literal
// space in BSD env) is simply not modelled: `unmodelled` is true, and the
// caller fails closed.
function splitString(text) {
  const parts = [];
  let current = null;
  let unmodelled = false;
  const add = (chars) => {
    current = (current ?? '') + chars;
  };
  const CONTROL = { f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' };
  // The text of the escape after a backslash at text[i], or undefined when it
  // is not modelled.
  const escape = (letter, inDouble) => {
    if (Object.hasOwn(CONTROL, letter)) return CONTROL[letter];
    if (letter !== undefined && '#$"\'\\'.includes(letter)) return letter;
    if (letter === '_' && inDouble) return ' ';
    return undefined;
  };
  let i = 0;
  scanning: while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (current !== null) parts.push(current);
      current = null;
      i += 1;
    } else if (ch === '#' && current === null) {
      break;
    } else if (ch === "'") {
      add('');
      for (i += 1; i < text.length && text[i] !== "'"; i += 1) {
        if (text[i] === '\\') {
          if (text[i + 1] === "'" || text[i + 1] === '\\') {
            i += 1;
            add(text[i]);
          } else {
            unmodelled = true;
            add('\\');
          }
        } else add(text[i]);
      }
      i += 1;
    } else if (ch === '"') {
      add('');
      for (i += 1; i < text.length && text[i] !== '"'; i += 1) {
        if (text[i] === '\\') {
          i += 1;
          const replacement = escape(text[i], true);
          if (replacement === undefined) {
            unmodelled = true;
            add(text[i] ?? '');
          } else add(replacement);
        } else add(text[i]);
      }
      i += 1;
    } else if (ch === '\\') {
      const letter = text[i + 1];
      i += 2;
      if (letter === '_') {
        if (current !== null) parts.push(current);
        current = null;
      } else if (letter === 'c') {
        break scanning;
      } else {
        const replacement = escape(letter, false);
        if (replacement === undefined) {
          unmodelled = true;
          add(letter ?? '');
        } else add(replacement);
      }
    } else {
      add(ch);
      i += 1;
    }
  }
  if (current !== null) parts.push(current);
  return { parts, unmodelled };
}

// Reads a wrapper command's options, assignments and positional words, from
// the wrapper's own index `at`. Returns:
// - next: the index where the wrapped command starts;
// - chdirs: the directory the wrapper moves the command to, as a list of
//   steps for `step` (empty without a chdir option). Only the last chdir
//   option counts, and it is relative to the directory the wrapper started
//   in. A value is '' when it is missing. An option the wrapper's table does
//   not list adds { unresolved } at the end, because it may change the
//   directory or take a value;
// - words: `words` with the value of every env -S replaced by the arguments
//   env splits it into, which env reads as further options and the command;
// - unresolved: true when such a value needs shell or env expansion ($, `) or
//   holds an escape that is not modelled, so the arguments are not known.
function skipWrapper(words, at) {
  const name = baseName(words[at]);
  const wrapper = WRAPPERS[name];
  const { short, long, positional, chdir, split } = wrapper;
  let lastChdir;
  let unknown;
  let list = words;
  let unresolved = false;
  let i = at + 1;
  // Inserts the arguments of the split string after the option and its value
  // (which end before `resume`), and reads on from there.
  const takeSplit = (value, resume) => {
    const { parts, unmodelled } = splitString(value);
    if (NEEDS_EXPANSION.test(value) || unmodelled) unresolved = true;
    list = [...list.slice(0, resume), ...parts, ...list.slice(resume)];
    i = resume;
  };
  while (i < list.length) {
    const word = list[i];
    if (word === '--') {
      i += 1;
      break;
    }
    if (ASSIGNMENT.test(word)) i += 1;
    else if (/^--[^=]/.test(word)) {
      const equals = word.indexOf('=');
      const option = longOption(wrapper, equals === -1 ? word : word.slice(0, equals));
      if (option === undefined && wrapper.flags !== undefined) unknown ??= word;
      const takesValue = option !== undefined && long.includes(option);
      const value = equals === -1 ? (list[i + 1] ?? '') : word.slice(equals + 1);
      if (option !== undefined && option === chdir?.long) lastChdir = value;
      const used = equals === -1 && takesValue ? 2 : 1;
      if (option !== undefined && option === split?.long) takeSplit(value, Math.min(i + used, list.length));
      else i += used;
    } else if (/^-[^-]/.test(word) || (word === '-' && wrapper.flags !== undefined)) {
      // A cluster of short options: the first one that takes a value ends it,
      // and the value is the rest of the word or else the next word.
      const letters = word.slice(1);
      const letterList = [...letters];
      const valueAt = letterList.findIndex((letter) => short.includes(letter));
      const flagLetters = valueAt === -1 ? letterList : letterList.slice(0, valueAt);
      if (wrapper.flags !== undefined && flagLetters.some((letter) => !wrapper.flags.includes(letter))) unknown ??= word;
      if (valueAt === -1) i += 1;
      else {
        const attached = letters.slice(valueAt + 1);
        const value = attached !== '' ? attached : (list[i + 1] ?? '');
        const used = attached !== '' ? 1 : 2;
        if (letters[valueAt] === chdir?.short) lastChdir = value;
        if (letters[valueAt] === split?.short) takeSplit(value, Math.min(i + used, list.length));
        else i += used;
      }
    } else break;
  }
  const chdirs = [];
  if (lastChdir !== undefined) chdirs.push(lastChdir);
  if (unknown !== undefined) chdirs.push({ unresolved: `unknown option ${oneLine(unknown)} of ${name}` });
  return { next: Math.min(i + positional, list.length), chdirs, words: list, unresolved };
}

// The command name of a simple command, found after assignments, leading
// words and wrapper commands (env, sudo, nohup, timeout, xargs, nice, doas,
// stdbuf, setsid) with their options. Returns:
// - at: its index in `words`;
// - words: the words with env -S values split into arguments;
// - chdirs: the directories that env -C, env --chdir, sudo -D and sudo
//   --chdir move the command to, outermost wrapper first;
// - unresolved: true when an env -S value could not be split (see skipWrapper).
function commandPosition(words) {
  let at = 0;
  let list = words;
  let unresolved = false;
  const chdirs = [];
  for (;;) {
    const word = list[at] ?? '';
    if (LEADING_WORDS.has(word) || ASSIGNMENT.test(word)) at += 1;
    else if (Object.hasOwn(WRAPPERS, baseName(word))) {
      const skipped = skipWrapper(list, at);
      chdirs.push(...skipped.chdirs);
      list = skipped.words;
      unresolved ||= skipped.unresolved;
      at = skipped.next;
    } else return { at, words: list, chdirs, unresolved };
  }
}

const DECLARATIONS = new Set(['export', 'declare', 'typeset', 'readonly']);

// { GIT_DIR, GIT_WORK_TREE } values that `export` or a command made only of
// assignments sets, or undefined when the command is neither.
function assignedLocations(words) {
  let first = 0;
  if (DECLARATIONS.has(words[0])) {
    first = 1;
    while (/^-/.test(words[first] ?? '')) first += 1;
  }
  const assignments = words.slice(first);
  if (assignments.length === 0 || !assignments.every((word) => ASSIGNMENT.test(word))) return undefined;
  const found = {};
  for (const word of assignments) {
    const match = word.match(GIT_LOCATION_VARIABLES);
    if (match) found[match[1]] = match[2];
  }
  return found;
}

// Scans one command string and returns the directory in effect at its end.
function scan(command, start, depth, pushes, exported = {}) {
  if (depth > MAX_DEPTH) {
    // Too deeply nested to read: when unsure, run the tests.
    if (command.includes('push')) pushes.push({ dir: start });
    return start;
  }
  const before = pushes.length;
  const { tokens, complete } = tokenize(command);
  const end = scanTokens(tokens, start, depth, pushes, exported, command.includes('push'));
  // A command that could not be read fully: when unsure, run the tests.
  if (!complete && pushes.length === before && command.includes('push')) pushes.push({ dir: end });
  return end;
}

// A cd persists only when it runs in the current shell: not inside ( ) or a
// substitution, and not as part of a pipeline or a background command.
// GIT_DIR and GIT_WORK_TREE set by `export` or a plain assignment persist the
// same way, and are checked for every later push.
function scanTokens(tokens, start, depth, pushes, startExported = {}, mentionsPush = false) {
  let base = start;
  let exported = startExported;
  const saved = [];
  for (const item of simpleCommands(tokens)) {
    if (item.group === '(') {
      saved.push({ base, exported });
      continue;
    }
    if (item.group === ')') {
      ({ base, exported } = saved.pop() ?? { base, exported });
      continue;
    }
    // Substitutions run first, in their own process.
    for (const inner of item.substs) scanTokens(inner, base, depth + 1, pushes, exported, mentionsPush);
    const { words } = item;
    const persists = item.before !== '|' && item.after !== '|' && item.after !== '&';
    const assigned = assignedLocations(words);
    if (assigned !== undefined) {
      if (persists) exported = { ...exported, ...assigned };
      continue;
    }
    const target = changeDirectory(words, base);
    if (target !== undefined) {
      if (persists) base = target;
      continue;
    }
    let shell = false;
    // A wrapper's chdir option moves the wrapped command, like a cd before it.
    const { at: commandAt, words: parts, chdirs: wrapperChdirs, unresolved: splitUnresolved } = commandPosition(words);
    const commandBase = wrapperChdirs.reduce(step, base);
    const pushesBefore = pushes.length;
    parts.forEach((word, at) => {
      const name = baseName(word);
      // A command name that needs expansion may be git.
      if (name === 'git' || (mentionsPush && at === commandAt && NEEDS_EXPANSION.test(word))) {
        const { push, chdirs, locations } = gitInvocation(parts, at, Object.values(exported), mentionsPush);
        if (push) {
          const dir = chdirs.reduce(step, commandBase);
          pushes.push({ dir, locations: locations.map((text) => step(dir, text)) });
        }
      }
      if (SHELLS.has(name)) {
        shell = true;
        const script = shellScript(parts, at);
        if (script !== null) {
          const before = pushes.length;
          scan(script, commandBase, depth + 1, pushes, exported);
          // A script that needs expansion may hold a push the parser cannot see.
          if (pushes.length === before && mentionsPush && NEEDS_EXPANSION.test(script)) {
            pushes.push({ dir: commandBase, locations: Object.values(exported).map((text) => step(commandBase, text)) });
          }
        }
      }
      if (word === 'eval' && at + 1 < parts.length) {
        const after = scan(parts.slice(at + 1).join(' '), commandBase, depth + 1, pushes, exported);
        if (persists && wrapperChdirs.length === 0) base = after;
      }
    });
    // An env -S string that needs expansion may hold a push the parser cannot see.
    if (splitUnresolved && mentionsPush && pushes.length === pushesBefore) {
      pushes.push({ dir: commandBase, locations: Object.values(exported).map((text) => step(commandBase, text)) });
    }
    // A here-document fed to a shell is a script; otherwise it is data.
    if (shell) for (const body of item.heredocs) scan(body, commandBase, depth + 1, pushes, exported);
  }
  return base;
}

// Returns { pushes: [{ dir }] } for one Bash command run from `cwd`. `dir` is
// { path } or { unresolved: text }.
export function findPushes(command, cwd) {
  const pushes = [];
  scan(command, { path: cwd }, 0, pushes);
  return { pushes };
}

// ---------------------------------------------------------------------------
// Checkouts of this repository.

// A copy of `env` without the GIT_* variables (GIT_DIR, GIT_WORK_TREE, ...):
// they would point git, in the tests or in the checkout list, at another repository.
const withoutGitVariables = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));

// The main checkout and worktrees of the repository that contains `hookRoot`,
// as canonical paths. GIT_* variables such as GIT_DIR are left out, so git
// finds the repository from `hookRoot` alone.
export function repositoryCheckouts(hookRoot) {
  const env = withoutGitVariables(process.env);
  const output = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: hookRoot,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const checkouts = [];
  for (const line of output.split('\n')) {
    if (!line.startsWith('worktree ')) continue;
    try {
      checkouts.push(realpathSync.native(line.slice('worktree '.length)));
    } catch {
      // A worktree folder that no longer exists cannot be pushed from.
    }
  }
  return checkouts;
}

const isWithin = (folder, target) => {
  const rel = relative(folder, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

// The checkout root that contains the existing folder `dir`, or null. A
// folder inside another repository nested in the checkout gives null.
function checkoutRootFor(dir, checkouts) {
  let real;
  try {
    real = realpathSync.native(dir);
  } catch {
    return null;
  }
  let best = null;
  for (const checkout of checkouts) {
    if (isWithin(checkout, real) && (best === null || checkout.length > best.length)) best = checkout;
  }
  for (let folder = real; best !== null && folder !== best; folder = dirname(folder)) {
    if (existsSync(join(folder, '.git'))) return null;
  }
  return best;
}

const notACheckout = (shown) =>
  `push test gate: Cannot verify a push from ${oneLine(shown)}: not a checkout of this repository`;

// The checkout root to test for one push, or { refusal } when its directory,
// or a --git-dir, --work-tree, GIT_DIR or GIT_WORK_TREE value, is not inside
// a checkout of this repository.
export function chooseCheckout({ dir, locations = [] }, checkouts) {
  for (const location of locations) {
    if (location.unresolved !== undefined) return { refusal: notACheckout(location.unresolved) };
    if (checkoutRootFor(location.path, checkouts) === null) return { refusal: notACheckout(location.path) };
  }
  if (dir.unresolved !== undefined) return { refusal: notACheckout(dir.unresolved) };
  const root = checkoutRootFor(dir.path, checkouts);
  return root === null ? { refusal: notACheckout(dir.path) } : { root };
}

// ---------------------------------------------------------------------------
// Running the fixed test command.

const VERIFY = 'scripts/verify.sh';
const MAX_OUTPUT = 256 * 1024;
export const LIMIT_MS = 8 * 60 * 1000;
// How long to wait for the output pipe to close after the test command
// exits, in case a leftover child process still holds it.
const CLOSE_GRACE_MS = 2000;

// Runs scripts/verify.sh with no arguments from `root`, in its own process
// group. Resolves to { code, signal, output }, { error } when it cannot
// start, or { timedOut: true } after `limitMs`, when the whole group is
// killed.
export function runVerify(root, { limitMs = LIMIT_MS } = {}) {
  return new Promise((resolvePromise) => {
    let output = '';
    let child;
    let settled = false;
    const timers = [];
    const settle = (result) => {
      if (settled) return;
      settled = true;
      for (const timer of timers) clearTimeout(timer);
      child?.stdout?.destroy();
      resolvePromise(result);
    };
    try {
      child = spawn(join(root, VERIFY), [], {
        cwd: root,
        shell: false,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...withoutGitVariables(process.env), pnpm_config_verify_deps_before_run: 'false' },
      });
    } catch (error) {
      settle({ error });
      return;
    }
    timers.push(
      setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The group is already gone.
        }
        settle({ timedOut: true });
      }, limitMs),
    );
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT);
    });
    child.on('error', (error) => settle({ error }));
    child.on('exit', (code, signal) => {
      timers.push(setTimeout(() => settle({ code, signal, output }), CLOSE_GRACE_MS));
    });
    child.on('close', (code, signal) => settle({ code, signal, output }));
  });
}

// Runs the test command once per checkout root, in order, and returns the
// first decision that does not allow the push, else { allow: true }. All runs
// share one budget of `limitMs`: each gets the time that is left, and when
// none is left the next checkout is not started and the push is blocked, so
// the whole command ends well before the hook timeout of the settings. The
// clock is monotonic, and no run gets more than the whole budget even if the
// clock goes back.
export async function verifyRoots(roots, { limitMs = LIMIT_MS, run = runVerify, now = () => performance.now() } = {}) {
  const deadline = now() + limitMs;
  for (const root of roots) {
    const left = Math.min(limitMs, deadline - now());
    const decision = decide(left > 0 ? await run(root, { limitMs: left }) : { timedOut: true });
    if (!decision.allow) return decision;
  }
  return { allow: true };
}

// ---------------------------------------------------------------------------
// The decision.

const MAX_REASON_LINES = 20;
const HEADER = '| Check | Result | Time | Note |';
// The shapes scripts/verify.mjs writes. Anything else in a table cell is not
// copied into a reason.
const CHECK_NAME = /^[\w./-]+: [\w .\/*:=@+-]{1,160}$/;
const LOG_PATH = /^\/[\w./-]{1,300}\.log$/;
const INSTALL_COMMAND = /^cd [\w./-]{1,100} && (pnpm install --frozen-lockfile|npm ci|npm install)$/;

// The rows of the last summary table in the output: [{ check, result, note }].
// Earlier text, such as excerpts of failed checks, is ignored.
function summaryRows(output = '') {
  const lines = output.split('\n');
  const start = lines.lastIndexOf(HEADER);
  if (start === -1) return [];
  const rows = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('| ')) break;
    const cells = line
      .slice(2, -2)
      .split(' | ')
      .map((cell) => cell.replace(/\\\|/g, '|').trim());
    if (cells.length !== 4) continue;
    rows.push({ check: cells[0], result: cells[1], note: cells[3] });
  }
  return rows;
}

function failedCheckLine({ check, note }) {
  const name = CHECK_NAME.test(check) ? check : '(a check with an unexpected name)';
  const log = note.match(/(?:^|; )log (\S+)$/)?.[1];
  return LOG_PATH.test(log ?? '') ? `- ${name} (log ${log})` : `- ${name}`;
}

// Keeps a list within the line budget, ending with a count of the rest.
function capped(lines, budget) {
  if (lines.length <= budget) return lines;
  return [...lines.slice(0, budget - 1), `- and ${lines.length - budget + 1} more`];
}

function reasonFor(head, items, tail) {
  return ['push test gate: ' + head, ...capped(items, MAX_REASON_LINES - 2), tail].join('\n');
}

// Replaces environment values in a reason with "[redacted]": every value of
// at least 8 characters that is not a path (paths such as TMPDIR form the
// log paths the reason must show).
export function redactEnvironment(reason, env = process.env) {
  const values = Object.values(env)
    .filter((value) => typeof value === 'string' && value.length >= 8 && !value.startsWith('/'))
    .sort((a, b) => b.length - a.length);
  return values.reduce((text, value) => text.replaceAll(value, '[redacted]'), reason);
}

export function decide(result) {
  if (result.timedOut) return { allow: false, reason: 'push test gate: Tests did not finish within 8 minutes.' };
  if (result.error) {
    const what = /^[A-Z0-9_]{1,40}$/.test(result.error.code ?? '') ? result.error.code : oneLine(result.error.message ?? result.error);
    return { allow: false, reason: `push test gate: ${VERIFY} could not start (${what}).` };
  }
  if (result.signal) return { allow: false, reason: `push test gate: ${VERIFY} was ended by signal ${oneLine(result.signal)}.` };
  if (result.code === 0) return { allow: true };
  if (result.code === 1) {
    const failed = summaryRows(result.output).filter((row) => row.result === 'FAIL');
    if (failed.length === 0) {
      return { allow: false, reason: `push test gate: ${VERIFY} failed (exit 1); no failed check found in its summary table.` };
    }
    return {
      allow: false,
      reason: reasonFor(`${VERIFY} failed (exit 1). Failed checks:`, failed.map(failedCheckLine), 'Fix them, then push again.'),
    };
  }
  if (result.code === 3) {
    const commands = [
      ...new Set(
        summaryRows(result.output)
          .filter((row) => row.result === 'SETUP')
          .map((row) => row.note.match(/; run `([^`]+)`$/)?.[1])
          .filter((command) => INSTALL_COMMAND.test(command ?? '')),
      ),
    ];
    const head = `a package that ${VERIFY} needs is not installed (exit 3)`;
    if (commands.length === 0) return { allow: false, reason: `push test gate: ${head}; no install command found in its summary table.` };
    return {
      allow: false,
      reason: reasonFor(`${head}. Run:`, commands.map((command) => `- ${command}`), 'Then push again.'),
    };
  }
  return { allow: false, reason: `push test gate: ${VERIFY} exited with code ${result.code}.` };
}
