import { builtinModules } from 'node:module';
import { dirname, posix } from 'node:path';
import ts from 'typescript';

/**
 * Architecture rules as pure functions over paths and source text. `file` is a
 * posix path relative to mcp/src, for example `api/client.ts`. Everything is an
 * allowlist: what is not listed here is a violation.
 */
export interface Violation {
  readonly rule: 'layout' | 'layers' | 'external' | 'package' | 'stdout' | 'transport' | 'client' | 'banned';
  readonly file: string;
  readonly message: string;
}

const SDK = '@modelcontextprotocol/server';
export const RUNTIME_DEPS: readonly string[] = [SDK, 'zod'];
const EXACT_DEPENDENCIES = { [SDK]: '2.4.0', zod: '4.6.7' };

/** Public operations the API client may ever have, with their exact parameter names. */
export const ALLOWED_CLIENT_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  listAgents: ['signal'],
  listRepos: ['signal'],
  listPulls: ['repoId', 'signal'],
  getPull: ['pullId', 'signal'],
  listRuns: ['pullId', 'signal'],
  listReviews: ['pullId', 'signal'],
  listConventions: ['repoId', 'signal'],
  getBlastRadius: ['pullId', 'signal'],
  startReview: ['pullId', 'agentId'],
};

type Location = 'index' | 'server' | 'composition' | 'config' | 'tools' | 'application' | 'api';
const DIRECTORIES = ['tools', 'application', 'api'];
const ROOT_FILES = ['index', 'server', 'composition', 'config'];

/**
 * What each location may import: relative targets (a directory or a root file), packages and Node
 * builtins by exact specifier.
 */
const ALLOWED_IMPORTS: Record<Location, { local: string[]; packages: string[]; typeOnly?: string[]; builtins?: string[] }> = {
  application: { local: ['application'], packages: [] },
  api: { local: ['api', 'application'], packages: ['zod'], builtins: ['node:http'] },
  tools: { local: ['tools', 'application'], packages: ['zod', SDK] },
  server: { local: ['tools', 'application'], packages: [SDK], typeOnly: ['application'] },
  composition: { local: ['api', 'server', 'config', 'application'], packages: [SDK], typeOnly: [SDK] },
  config: { local: [], packages: [] },
  index: { local: ['composition', 'config'], packages: [`${SDK}/stdio`] },
};

const BUILTINS = new Set(builtinModules);
const BANNED_MODULES = new Set(['module', 'console', 'worker_threads', 'cluster', 'inspector', 'vm', 'child_process']);
const NETWORK_MODULES = new Set(['http', 'https', 'http2', 'net', 'tls', 'dgram', 'undici']);
const NETWORK_GLOBALS = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'self', 'window']);
const APPLICATION_GLOBALS = new Set(['process', 'console', 'Buffer', 'fetch']);
/** The only files that may mention ReviewStarter. Tools and server.ts never do. */
const REVIEW_STARTER_FILES = new Set(['application/ports.ts', 'application/review-run.ts', 'api/client.ts', 'composition.ts']);
/** ReviewRunPorts holds the starter, so only its declaration and the wiring may mention it. */
const REVIEW_RUN_PORTS_FILES = new Set(['application/review-run.ts', 'composition.ts']);

const layerOf = (file: string): string => (file.includes('/') ? file.split('/')[0]! : '.');
const isString = (n: ts.Node | undefined): n is ts.StringLiteralLike =>
  n !== undefined && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n));
const isNodeBuiltin = (spec: string): boolean => spec.startsWith('node:') || BUILTINS.has(spec);
const bareName = (spec: string): string => spec.replace(/^node:/, '');

export function locationOf(file: string): Location | undefined {
  if (!file.includes('/')) {
    const m = /^(index|server|composition|config)\.ts$/.exec(file);
    return m ? (m[1] as Location) : undefined;
  }
  const top = file.split('/')[0]!;
  return DIRECTORIES.includes(top) && /\.ts$/.test(file) && !/\.d\.ts$/.test(file) ? (top as Location) : undefined;
}

/** Only index/server/composition/config and `.ts` files under tools/, application/, api/. */
export function checkLayout(paths: readonly string[]): Violation[] {
  return paths
    .filter((p) => locationOf(p) === undefined)
    .map((file) => ({ rule: 'layout' as const, file, message: 'not an allowed location or extension in src' }));
}

/** Runtime dependencies are exactly the two pinned ones; the package keeps its name and engine. */
export function checkPackageJson(pkg: unknown): Violation[] {
  const p = (pkg ?? {}) as Record<string, any>;
  const out: string[] = [];
  const deps = (p.dependencies ?? {}) as Record<string, string>;
  if (JSON.stringify(Object.entries(deps).sort()) !== JSON.stringify(Object.entries(EXACT_DEPENDENCIES).sort())) {
    out.push(`dependencies must be exactly ${JSON.stringify(EXACT_DEPENDENCIES)}, found ${JSON.stringify(deps)}`);
  }
  for (const key of ['peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
    if (p[key] !== undefined) out.push(`${key} must not exist`);
  }
  if (p.engines?.node !== '>=22') out.push('engines.node must be ">=22"');
  if (p.name !== 'devdigest-mcp') out.push('name must be "devdigest-mcp"');
  return out.map((message) => ({ rule: 'package' as const, file: 'package.json', message }));
}

interface ImportRef {
  /** null: the specifier is not a string literal. */
  readonly specifier: string | null;
  readonly typeOnly: boolean;
  /** Imported names, for the name-based rules. */
  readonly names: string[];
}

/** Static, export-from, import type, import(), import()-type, require, import = require. */
function collectImports(sf: ts.SourceFile): ImportRef[] {
  const refs: ImportRef[] = [];
  const add = (arg: ts.Node | undefined, typeOnly: boolean, names: string[] = []): void =>
    void refs.push({ specifier: isString(arg) ? arg.text : null, typeOnly, names });
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) {
      const clause = n.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : [];
      const typeOnly = !!clause && (clause.isTypeOnly || (!clause.name && named.length > 0 && named.every((e) => e.isTypeOnly)));
      add(n.moduleSpecifier, typeOnly, named.map((e) => (e.propertyName ?? e.name).text));
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
      const named = n.exportClause && ts.isNamedExports(n.exportClause) ? n.exportClause.elements : [];
      add(n.moduleSpecifier, n.isTypeOnly || (named.length > 0 && named.every((e) => e.isTypeOnly)));
    } else if (ts.isExternalModuleReference(n)) add(n.expression, false);
    else if (ts.isImportTypeNode(n)) add(ts.isLiteralTypeNode(n.argument) ? n.argument.literal : undefined, true);
    else if (ts.isCallExpression(n)) {
      const callee = n.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) add(n.arguments[0], false);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return refs;
}

function packageName(spec: string): string {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

function checkImports(file: string, refs: ImportRef[], runtimeDeps: readonly string[]): Violation[] {
  const out: Violation[] = [];
  const loc = locationOf(file);
  const fail = (rule: Violation['rule'], message: string): void => void out.push({ rule, file, message });

  for (const { specifier: spec, typeOnly } of refs) {
    if (spec === null) {
      fail('external', 'dynamic import or require with a non-literal specifier');
      continue;
    }
    const allowed = loc ? ALLOWED_IMPORTS[loc] : undefined;
    const needsType = (target: string): boolean => !!allowed?.typeOnly?.includes(target) && !typeOnly;
    if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('#')) {
      const target = spec.startsWith('.') ? posix.join(dirname(file), spec) : '../' + spec;
      if (target.startsWith('..')) {
        fail('external', `${spec} resolves outside src`);
        continue;
      }
      const key = target.includes('/') ? target.split('/')[0]! : target.replace(/\.[cm]?[jt]s$/, '');
      if (!allowed) continue;
      if (!allowed.local.includes(key)) fail('layers', `${loc} may not import ${key} (${spec})`);
      else if (needsType(key)) fail('layers', `${loc} may import ${key} as types only (${spec})`);
    } else if (isNodeBuiltin(spec)) {
      if (allowed && !allowed.builtins?.includes(spec)) fail('layers', `${loc} may not import the Node builtin ${spec}`);
    } else if (!runtimeDeps.includes(packageName(spec))) {
      fail('external', `${spec} is not a declared runtime dependency`);
    } else if (allowed && !allowed.packages.includes(spec)) {
      fail('layers', `${loc} may not import ${spec}`);
    } else if (allowed && needsType(spec)) {
      fail('layers', `${loc} may import ${spec} as types only`);
    }
  }
  return out;
}

const literalName = (n: ts.Expression | undefined): string | undefined => (isString(n) ? n.text : undefined);

/** Property or element access on `object` with a name, if the name is a literal. */
function accessedName(n: ts.Node): { object: ts.Expression; name: string | undefined } | undefined {
  if (ts.isPropertyAccessExpression(n)) return { object: n.expression, name: n.name.text };
  if (ts.isElementAccessExpression(n)) return { object: n.expression, name: literalName(n.argumentExpression) };
  return undefined;
}

/** An identifier that refers to a variable, not one that names a member. */
function isReference(n: ts.Identifier): boolean {
  const p = n.parent;
  if (ts.isPropertyAccessExpression(p) && p.name === n) return false;
  if ((ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p)) && p.name === n) return false;
  return true;
}

function checkStdout(file: string, sf: ts.SourceFile): Violation[] {
  const out: Violation[] = [];
  const fail = (n: ts.Node, what: string): void =>
    void out.push({ rule: 'stdout', file, message: `${what}: ${n.getText(sf)}` });
  const visit = (n: ts.Node): void => {
    const access = accessedName(n);
    if (access?.name === 'stdout') fail(n, 'stdout access');
    if (access && access.name === undefined && ts.isIdentifier(access.object) && access.object.text === 'process') {
      fail(n, 'computed process access');
    }
    if (ts.isBindingElement(n) && ((n.propertyName ?? n.name) as ts.Node).getText(sf) === 'stdout') fail(n, 'stdout binding');
    if (ts.isImportSpecifier(n) && (n.propertyName ?? n.name).text === 'stdout') fail(n, 'stdout import');
    // Any use of `console` other than console.error/warn can write to stdout.
    const isConsole = ts.isPropertyAccessExpression(n) ? n.name.text === 'console' : ts.isIdentifier(n) && n.text === 'console' &&
      !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n);
    if (isConsole) {
      const used = accessedName(n.parent);
      if (!(used && used.object === n && used.name !== undefined && ['error', 'warn'].includes(used.name))) fail(n, 'console use');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function checkTransport(file: string, sf: ts.SourceFile, refs: ImportRef[]): Violation[] {
  const inApi = layerOf(file) === 'api';
  const out: Violation[] = [];
  const fail = (message: string): void => void out.push({ rule: 'transport', file, message });
  for (const { specifier } of refs) {
    if (specifier === null) continue;
    const bare = bareName(specifier);
    if (bare === 'child_process') fail(`${specifier}: child processes are never allowed`);
    else if (!inApi && NETWORK_MODULES.has(bare.split('/')[0]!)) fail(`${specifier} outside api`);
  }
  // Global fetch and the global agent follow process-wide settings such as a proxy, so no
  // file may use them. The other network globals are for api only.
  const banned = (name: string): boolean => NETWORK_GLOBALS.has(name) && (!inApi || name === 'fetch');
  const why = (name: string): string => (name === 'fetch' ? 'is never allowed' : 'outside api');
  const visit = (n: ts.Node): void => {
    const access = accessedName(n);
    // Any mention: a member, an import, a binding or the name in a string.
    if ((ts.isIdentifier(n) || isString(n)) && n.text === 'globalAgent') fail('globalAgent is never allowed: use an own Agent');
    if (access?.name && banned(access.name) && ts.isIdentifier(access.object) && GLOBAL_OBJECTS.has(access.object.text)) {
      fail(`global ${access.name} ${why(access.name)}: ${n.getText(sf)}`);
    } else if (ts.isIdentifier(n) && banned(n.text)) {
      const fromGlobal = ts.isBindingElement(n.parent) && n.parent.propertyName === n;
      if (isReference(n) || fromGlobal) fail(`${n.text} ${why(n.text)}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function checkBanned(file: string, source: string, sf: ts.SourceFile, refs: ImportRef[]): Violation[] {
  const out: Violation[] = [];
  const fail = (message: string): void => void out.push({ rule: 'banned', file, message });
  const loc = locationOf(file);
  for (const { specifier, names } of refs) {
    if (specifier !== null && BANNED_MODULES.has(bareName(specifier))) fail(`${specifier} is banned`);
    if (names.includes('writeSync')) fail('writeSync import');
  }
  if (/^\s*\/\/\/\s*</m.test(source)) fail('triple-slash directive');
  const visit = (n: ts.Node): void => {
    const access = accessedName(n);
    if (access?.name === 'getBuiltinModule') fail('process.getBuiltinModule');
    if (access?.name === 'writeSync') fail('writeSync');
    if (ts.isIdentifier(n) && isReference(n)) {
      const t = n.text;
      if (t === 'createRequire') fail('createRequire');
      if (t === 'writeSync') fail('writeSync');
      if (t === 'globalThis' || t === 'global') fail(`${t} is banned`);
      if (loc === 'application' && APPLICATION_GLOBALS.has(t)) fail(`application may not use ${t}`);
      if (t === 'StdioServerTransport') fail('StdioServerTransport: use serveStdio in index.ts');
      if (t === 'serveStdio' && file !== 'index.ts') fail('serveStdio belongs in index.ts only');
    }
    // Any mention, including `ports.ReviewStarter` and `ports['ReviewStarter']`.
    if (!REVIEW_STARTER_FILES.has(file) && ((ts.isIdentifier(n) && n.text === 'ReviewStarter') || (isString(n) && n.text === 'ReviewStarter'))) {
      fail('ReviewStarter may only be mentioned in ports.ts, review-run.ts, api/client.ts and composition.ts');
    }
    if (!REVIEW_RUN_PORTS_FILES.has(file) && (ts.isIdentifier(n) || isString(n)) && n.text === 'ReviewRunPorts') {
      fail('ReviewRunPorts may only be mentioned in review-run.ts and composition.ts: a tool gets the bound use case');
    }
    // The one write: a member access, a binding or the name in a string.
    if ((loc === 'tools' || loc === 'server') && (ts.isIdentifier(n) || isString(n)) && n.text === 'startReview') {
      fail('startReview may not appear in tools/ or server.ts: a tool reaches a run only through its use case');
    }
    if (ts.isImportSpecifier(n)) {
      const t = (n.propertyName ?? n.name).text;
      if (t === 'StdioServerTransport') fail('StdioServerTransport: use serveStdio in index.ts');
      if (t === 'serveStdio' && file !== 'index.ts') fail('serveStdio belongs in index.ts only');
    }
    // A namespace import or star re-export of the ports module would reach ReviewStarter unseen.
    if ((loc === 'tools' || loc === 'server') && (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && isString(n.moduleSpecifier)) {
      const target = posix.join(dirname(file), n.moduleSpecifier.text).replace(/\.[cm]?[jt]s$/, '');
      const namespaced = ts.isImportDeclaration(n)
        ? !!n.importClause?.namedBindings && ts.isNamespaceImport(n.importClause.namedBindings)
        : !n.exportClause || ts.isNamespaceExport(n.exportClause);
      if (target === 'application/ports' && namespaced) fail('namespace import or star re-export of application/ports');
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return [...new Map(out.map((v) => [v.message, v])).values()];
}

function checkApi(file: string, sf: ts.SourceFile): Violation[] {
  if (layerOf(file) !== 'api') return [];
  const out: Violation[] = [];
  const fail = (message: string): void => void out.push({ rule: 'client', file, message });
  const isClient = file === 'api/client.ts';
  const isSchemas = file === 'api/schemas.ts';

  // Runtime exports: the class DevDigestApi in client.ts, `*Schema` consts in schemas.ts, none elsewhere.
  for (const st of sf.statements) {
    const mods = ts.canHaveModifiers(st) ? (ts.getModifiers(st) ?? []) : [];
    const exported = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isExportAssignment(st)) fail('default export');
    else if (ts.isExportDeclaration(st)) {
      const typeOnly = st.isTypeOnly || (st.exportClause !== undefined && ts.isNamedExports(st.exportClause) &&
        st.exportClause.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) fail(`runtime re-export or export list: ${st.getText(sf)}`);
    } else if (exported && isDefault) fail('default export');
    else if (exported && ts.isVariableStatement(st)) {
      const names = st.declarationList.declarations.map((d) => d.name.getText(sf));
      const ok = isSchemas && (st.declarationList.flags & ts.NodeFlags.Const) !== 0 && names.every((n) => /Schema$/.test(n));
      if (!ok) fail(`exported variable ${names.join(', ')}`);
    } else if (exported && ts.isClassDeclaration(st)) {
      if (!(isClient && st.name?.text === 'DevDigestApi')) fail(`exported class ${st.name?.text}`);
    } else if (exported && (ts.isFunctionDeclaration(st) || ts.isEnumDeclaration(st) || ts.isModuleDeclaration(st))) {
      fail(`runtime export ${(st as ts.FunctionDeclaration).name?.getText(sf) ?? ''}`);
    }
  }

  const visit = (n: ts.Node): void => {
    if (ts.isClassLike(n)) {
      if (n.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword)) fail('api classes do not extend');
      for (const m of n.members) {
        const flags = ts.canHaveModifiers(m) ? ts.getCombinedModifierFlags(m as ts.Declaration) : 0;
        if (ts.isConstructorDeclaration(m)) {
          for (const p of m.parameters) {
            const f = ts.getCombinedModifierFlags(p);
            if (f & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) fail(`TS private or protected parameter ${p.name.getText(sf)}: use #`);
            else if (f & (ts.ModifierFlags.Public | ts.ModifierFlags.Readonly)) fail(`public parameter property ${p.name.getText(sf)}`);
          }
        } else if (m.name && !ts.isPrivateIdentifier(m.name)) {
          const name = ts.isComputedPropertyName(m.name) ? m.name.getText(sf) : (m.name as ts.Identifier | ts.StringLiteral).text;
          if (flags & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) fail(`TS private or protected member ${name}: use #`);
          else if (isClient) {
            const params = ALLOWED_CLIENT_OPERATIONS[name];
            if (!params) fail(`public member ${name} is not an allowed operation`);
            else if (!ts.isMethodDeclaration(m)) fail(`${name} must be a method`);
            else if (m.parameters.map((p) => p.name.getText(sf)).join(',') !== params.join(',')) {
              fail(`${name} parameters must be (${params.join(', ')})`);
            }
          }
        } else if (!m.name && !ts.isClassStaticBlockDeclaration(m) && isClient) fail('unnamed public member');
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

export function checkSource(file: string, source: string, runtimeDeps: readonly string[] = RUNTIME_DEPS): Violation[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const refs = collectImports(sf);
  return [
    ...checkImports(file, refs, runtimeDeps),
    ...checkStdout(file, sf),
    ...checkTransport(file, sf, refs),
    ...checkBanned(file, source, sf, refs),
    ...checkApi(file, sf),
  ];
}
