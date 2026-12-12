import {
  composeServices,
  makefileTargets,
  packageManagerFor,
  packageScripts,
  type PackageManager,
} from './declared-targets.js';
import {
  COMPOSE_FILE_NAMES,
  ENV_EXAMPLE,
  inFolder,
  MAKEFILE_NAMES,
  PACKAGE_JSON,
  runFolderOf,
  type TreeFile,
} from './run-files.js';

/**
 * The run-step check (AC-42, AC-43): the model proposes run steps, and the
 * system keeps only those whose command a run file of the step's folder
 * states as a whole command or declares as a target. Model output is untrusted.
 */

/** A run file that was read, with its `runFileText` text. */
export interface ReadRunFile {
  path: string;
  text: string;
}

/** The root or a folder one level down that has at least one read run file. */
export interface RunFolder {
  /** `""` for the root. */
  folder: string;
  /** Its read run files, in run-file order. */
  files: ReadRunFile[];
  packageManager: PackageManager;
  /** The commit tree has `.env.example` in this folder. */
  hasEnvExample: boolean;
}

/** A run step as the model proposed it. */
export interface ModelRunStep {
  folder: string;
  command: string;
  note: string | null;
}

/** A kept run step and the run file that contains or declares its command. */
export interface RunStep {
  folder: string;
  command: string;
  note: string | null;
  sourcePath: string;
}

/**
 * Groups the read run files by folder, in the order the files are given, and
 * adds each folder's package manager and `.env.example` presence from the tree.
 */
export function runFolders(files: readonly ReadRunFile[], tree: readonly TreeFile[]): RunFolder[] {
  const treePaths = new Set(tree.map((file) => file.path));
  const byFolder = new Map<string, ReadRunFile[]>();
  for (const file of files) {
    const folder = runFolderOf(file.path);
    if (folder === null) continue;
    const list = byFolder.get(folder) ?? [];
    list.push(file);
    byFolder.set(folder, list);
  }
  return [...byFolder].map(([folder, folderFiles]) => ({
    folder,
    files: folderFiles,
    packageManager: packageManagerFor(folder, treePaths),
    hasEnvExample: treePaths.has(inFolder(folder, ENV_EXAMPLE)),
  }));
}

/**
 * Keeps the model's run steps that pass the check, in the model's order. A
 * step is kept when its folder (spaces and trailing slashes trimmed) is the
 * root or a one-level folder with run files, its trimmed command is not
 * empty, and either a run file of that folder states the command as a whole
 * command (`wholeCommands`) or the command runs a target the folder declares
 * (`declaredSource`).
 * Everything else is dropped, including steps for deeper folders and
 * commands that only another folder declares.
 */
export function keepRunSteps(steps: readonly ModelRunStep[], folders: readonly RunFolder[]): RunStep[] {
  const byFolder = new Map(folders.map((folder) => [folder.folder, folder]));
  const kept: RunStep[] = [];
  for (const step of steps) {
    const folder = byFolder.get(normalizeFolder(step.folder));
    const command = step.command.trim();
    if (folder === undefined || command === '') continue;
    const sourcePath = literalSource(folder, command) ?? declaredSource(folder, command);
    if (sourcePath === null) continue;
    const note = step.note?.trim() ?? '';
    kept.push({ folder: folder.folder, command, note: note === '' ? null : note, sourcePath });
  }
  return kept;
}

/** Trims spaces and trailing slashes: `" client/ "` → `client`. */
function normalizeFolder(folder: string): string {
  const trimmed = folder.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed[end - 1] === '/') end -= 1;
  return trimmed.slice(0, end);
}

/** The first run file of the folder that has the command as a whole command. */
function literalSource(folder: RunFolder, command: string): string | null {
  return folder.files.find((file) => cachedWholeCommands(file).has(command))?.path ?? null;
}

/** Each run file is split once, however many steps the model proposes. */
const wholeCommandCache = new WeakMap<ReadRunFile, Set<string>>();

function cachedWholeCommands(file: ReadRunFile): Set<string> {
  let commands = wholeCommandCache.get(file);
  if (commands === undefined) {
    commands = wholeCommands(file);
    wholeCommandCache.set(file, commands);
  }
  return commands;
}

/**
 * The whole commands a run file states (review fix P5), each trimmed, with a
 * leading `$ ` prompt removed: for `package.json` every string value of its
 * `scripts` object (the `runFileText` JSON); for any other run file every
 * line, including lines inside fenced code blocks, and every full inline
 * code span between a pair of backticks on one line. A part of a line or a
 * part of a span is not a whole command.
 */
export function wholeCommands(file: ReadRunFile): Set<string> {
  const commands = new Set<string>();
  const add = (text: string) => {
    const command = withoutPrompt(text.trim());
    if (command !== '') commands.add(command);
  };
  if (baseName(file.path) === PACKAGE_JSON) {
    for (const value of Object.values(scriptsOf(file.text))) if (typeof value === 'string') add(value);
    return commands;
  }
  for (const rawLine of file.text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    add(line);
    const parts = line.split('`');
    // Odd parts lie between a pair of backticks; a last odd part without its closing backtick is no span.
    for (let index = 1; index < parts.length - 1; index += 2) add(parts[index]!);
  }
  return commands;
}

function withoutPrompt(text: string): string {
  return text.startsWith('$ ') ? text.slice(2).trim() : text;
}

function scriptsOf(scriptsText: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(scriptsText);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function baseName(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? path : path.slice(slash + 1);
}

/** Bare `<pm> <script>` is accepted for these managers only (AC-43). */
const BARE_SCRIPT_MANAGERS: ReadonlySet<PackageManager> = new Set(['pnpm', 'yarn', 'bun']);

/**
 * The run file that declares the target the command runs (AC-43), or null.
 * The command is split on whitespace and must be exactly one of:
 * `<pm> install`, `<pm> run <script>`, `<pm> <script>` (pnpm, yarn, bun),
 * `make <target>`, `docker compose up -d [service…]`, `cp .env.example .env`.
 */
function declaredSource(folder: RunFolder, command: string): string | null {
  const words = command.split(/\s+/);
  const [first, second, ...rest] = words;

  if (first === folder.packageManager) {
    const pkg = fileNamed(folder, [PACKAGE_JSON]);
    if (pkg === undefined) return null;
    if (words.length === 2 && second === 'install') return pkg.path;
    const scripts = new Set(packageScripts(pkg.text));
    if (words.length === 3 && second === 'run' && scripts.has(rest[0]!)) return pkg.path;
    if (words.length === 2 && BARE_SCRIPT_MANAGERS.has(folder.packageManager) && scripts.has(second!)) return pkg.path;
    return null;
  }

  if (first === 'make' && words.length === 2) {
    const makefile = fileNamed(folder, MAKEFILE_NAMES);
    return makefile !== undefined && makefileTargets(makefile.text).includes(second!) ? makefile.path : null;
  }

  if (first === 'docker' && second === 'compose' && rest[0] === 'up' && rest[1] === '-d') {
    const compose = fileNamed(folder, COMPOSE_FILE_NAMES);
    if (compose === undefined) return null;
    const services = new Set(composeServices(compose.text));
    return rest.slice(2).every((service) => services.has(service)) ? compose.path : null;
  }

  if (first === 'cp' && second === ENV_EXAMPLE && rest.length === 1 && rest[0] === '.env' && folder.hasEnvExample) {
    return inFolder(folder.folder, ENV_EXAMPLE);
  }

  return null;
}

function fileNamed(folder: RunFolder, names: readonly string[]): ReadRunFile | undefined {
  const paths = new Set(names.map((name) => inFolder(folder.folder, name)));
  return folder.files.find((file) => paths.has(file.path));
}
