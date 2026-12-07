import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkLayout, checkPackageJson, checkSource } from './support/architecture-rules.js';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const srcDir = join(pkgDir, 'src');
const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
};
const deps = Object.keys(pkg.dependencies);

type Case = [name: string, file: string, source: string, rule: string];
type Clean = [name: string, file: string, source: string];

const violating: Case[] = [
  // Import directions.
  ['application imports api', 'application/x.ts', `import { DevDigestApi } from '../api/client.js';`, 'layers'],
  ['application imports tools', 'application/x.ts', `export * from '../tools/result.js';`, 'layers'],
  ['application imports the MCP SDK', 'application/x.ts', `import type { McpServer } from '@modelcontextprotocol/server';`, 'layers'],
  ['application imports zod', 'application/x.ts', `import { z } from 'zod';`, 'layers'],
  ['application imports a node: builtin', 'application/x.ts', `import { readFile } from 'node:fs/promises';`, 'layers'],
  ['application imports a bare builtin', 'application/x.ts', `import path from 'path';`, 'layers'],
  ['application dynamically imports a builtin', 'application/x.ts', `const m = await import('os');`, 'layers'],
  ['api imports tools', 'api/x.ts', `import { ok } from '../tools/result.js';`, 'layers'],
  ['api imports the MCP SDK', 'api/x.ts', `import { McpServer } from '@modelcontextprotocol/server';`, 'layers'],
  ['tools import api', 'tools/x.ts', `import '../api/client.js';`, 'layers'],
  ['tools import type from api', 'tools/x.ts', `import type { DevDigestApi } from '../api/client.js';`, 'layers'],
  ['a layer imports composition wiring', 'tools/x.ts', `import { createServerFactory } from '../composition.js';`, 'layers'],
  // Imports resolving outside src or the declared dependencies.
  ['import from server/', 'api/x.ts', `import { buildApp } from '../../../server/src/app.js';`, 'external'],
  ['import from reviewer-core/', 'tools/x.ts', `export { x } from '../../../reviewer-core/src/x.js';`, 'external'],
  ['import from a test file', 'api/x.ts', `import { fake } from '../../test/fake-api.js';`, 'external'],
  ['import of a dev dependency', 'tools/x.ts', `import { Client } from '@modelcontextprotocol/client';`, 'external'],
  ['import of an undeclared package', 'api/x.ts', `import pino from 'pino';`, 'external'],
  ['import type of a dev dependency', 'tools/x.ts', `import type { Client } from '@modelcontextprotocol/client';`, 'external'],
  ['dynamic import outside src', 'api/x.ts', `const m = await import('../../../server/src/app.js');`, 'external'],
  ['import() type outside src', 'api/x.ts', `let a: import('../../../client/src/a.js').A;`, 'external'],
  ['non-literal dynamic import', 'api/x.ts', `const m = await import(name);`, 'external'],
  ['templated dynamic import', 'api/x.ts', 'const m = await import(`./${name}.js`);', 'external'],
  ['non-literal require', 'api/x.ts', `const m = require(name);`, 'external'],
  ['require outside src', 'api/x.ts', `const m = require('../../../server/x.js');`, 'external'],
  ['import = require outside src', 'api/x.ts', `import x = require('../../../server/x');`, 'external'],
  // Stdout.
  ['console.log', 'tools/x.ts', `console.log('x');`, 'stdout'],
  ['console.info', 'tools/x.ts', `console.info('x');`, 'stdout'],
  ['console.debug', 'tools/x.ts', `console.debug('x');`, 'stdout'],
  ['console["log"]', 'tools/x.ts', `console['log']('x');`, 'stdout'],
  ['aliased console', 'tools/x.ts', `const c = console; c.log('x');`, 'stdout'],
  ['destructured console.log', 'tools/x.ts', `const { log } = console;`, 'stdout'],
  ['globalThis.console.log', 'tools/x.ts', `globalThis.console.log('x');`, 'stdout'],
  ['process.stdout.write', 'index.ts', `process.stdout.write('x');`, 'stdout'],
  ['process["stdout"]', 'index.ts', `process['stdout'].write('x');`, 'stdout'],
  ['computed process access', 'index.ts', `process['std' + 'out'].write('x');`, 'stdout'],
  ['destructured stdout', 'index.ts', `const { stdout } = process;`, 'stdout'],
  ['renamed destructured stdout', 'index.ts', `const { stdout: out } = process;`, 'stdout'],
  ['stdout from node:process', 'index.ts', `import { stdout } from 'node:process';`, 'stdout'],
  ['renamed stdout from process', 'index.ts', `import { stdout as out } from 'process';`, 'stdout'],
  // Fetch and HTTP modules outside api. Global fetch and the global agent are banned in api too.
  ['fetch inside api', 'api/client.ts', `await fetch('http://x');`, 'transport'],
  ['globalThis.fetch inside api', 'api/x.ts', `await globalThis.fetch('http://x');`, 'transport'],
  ['globalThis["fetch"] inside api', 'api/x.ts', `await globalThis['fetch']('http://x');`, 'transport'],
  ['aliased fetch inside api', 'api/x.ts', `const f = fetch;`, 'transport'],
  ['destructured fetch inside api', 'api/x.ts', `const { fetch: f } = globalThis;`, 'transport'],
  ['http.globalAgent inside api', 'api/client.ts', `import http from 'node:http'; http.request(u, { agent: http.globalAgent });`, 'transport'],
  ['imported globalAgent inside api', 'api/client.ts', `import { globalAgent } from 'node:http';`, 'transport'],
  ['renamed globalAgent import', 'api/x.ts', `import { globalAgent as agent } from 'node:http';`, 'transport'],
  ['globalAgent by element access', 'api/x.ts', `const a = http['globalAgent'];`, 'transport'],
  ['destructured globalAgent', 'api/x.ts', `const { globalAgent: a } = http;`, 'transport'],
  ['globalAgent outside api', 'composition.ts', `const a = http.globalAgent;`, 'transport'],
  // api may import exactly node:http of the builtins.
  ['api imports bare http', 'api/x.ts', `import { request } from 'http';`, 'layers'],
  ['api imports node:https', 'api/x.ts', `import { request } from 'node:https';`, 'layers'],
  ['api imports node:http2', 'api/x.ts', `import { connect } from 'node:http2';`, 'layers'],
  ['api imports node:net', 'api/x.ts', `import net from 'node:net';`, 'layers'],
  ['api imports types of node:net', 'api/x.ts', `import type { Socket } from 'node:net';`, 'layers'],
  ['api imports node:tls', 'api/x.ts', `import tls from 'node:tls';`, 'layers'],
  ['api dynamically imports node:https', 'api/x.ts', `const h = await import('node:https');`, 'layers'],
  ['api imports undici', 'api/x.ts', `import { request } from 'undici';`, 'external'],
  ['fetch outside api', 'tools/x.ts', `await fetch('http://x');`, 'transport'],
  ['globalThis.fetch outside api', 'application/x.ts', `await globalThis.fetch('http://x');`, 'transport'],
  ['globalThis["fetch"] outside api', 'tools/x.ts', `await globalThis['fetch']('http://x');`, 'transport'],
  ['aliased fetch outside api', 'tools/x.ts', `const f = fetch;`, 'transport'],
  ['destructured fetch outside api', 'tools/x.ts', `const { fetch: f } = globalThis;`, 'transport'],
  ['node:http outside api', 'tools/x.ts', `import http from 'node:http';`, 'transport'],
  ['bare https outside api', 'index.ts', `import { request } from 'https';`, 'transport'],
  ['http2 outside api', 'composition.ts', `const h = await import('node:http2');`, 'transport'],
  // Generic request method on the client.
  ['generic request()', 'api/client.ts', `export class DevDigestApi { async request(path: string) {} }`, 'client'],
  ['unlisted public method', 'api/client.ts', `export class DevDigestApi { get(path: string) {} }`, 'client'],
  ['public arrow property', 'api/client.ts', `export class DevDigestApi { fetchJson = (u: string) => u; }`, 'client'],
  ['public getter', 'api/client.ts', `export class DevDigestApi { get base() { return ''; } }`, 'client'],
  ['static public method', 'api/client.ts', `export class DevDigestApi { static send() {} }`, 'client'],
  ['protected method', 'api/client.ts', `export class DevDigestApi { protected request() {} }`, 'client'],
  ['public parameter property', 'api/client.ts', `export class DevDigestApi { constructor(public url: string) {} }`, 'client'],
  ['public member of a second class', 'api/client.ts', `class A { listAgents() {} } class B { request() {} }`, 'client'],
  ['string-named method', 'api/client.ts', `export class DevDigestApi { 'request'() {} }`, 'client'],
  ['undici outside api', 'tools/x.ts', `import { request } from 'undici';`, 'transport'],
  ['undici subpath outside api', 'tools/x.ts', `import { x } from 'undici/types';`, 'transport'],
  ['node:net outside api', 'tools/x.ts', `import net from 'node:net';`, 'transport'],
  ['node:tls outside api', 'index.ts', `import tls from 'tls';`, 'transport'],
  ['node:dgram outside api', 'index.ts', `import dgram from 'node:dgram';`, 'transport'],
  ['node:child_process outside api', 'index.ts', `import { spawn } from 'node:child_process';`, 'transport'],
  ['child_process inside api', 'api/x.ts', `import { spawn } from 'child_process';`, 'transport'],
  ['dynamic child_process in src', 'config.ts', `const c = await import('node:child_process');`, 'transport'],
  ['WebSocket outside api', 'tools/x.ts', `const s = new WebSocket('ws://x');`, 'transport'],
  ['EventSource outside api', 'tools/x.ts', `const s = new EventSource('http://x');`, 'transport'],
  ['XMLHttpRequest outside api', 'application/x.ts', `const r = new XMLHttpRequest();`, 'transport'],
  ['globalThis.WebSocket outside api', 'tools/x.ts', `new globalThis.WebSocket('ws://x');`, 'transport'],
  // Runtime exports of the client file other than the class.
  ['exported request function', 'api/client.ts', `export class DevDigestApi {} export function request(path: string) {}`, 'client'],
  ['exported const', 'api/client.ts', `export class DevDigestApi {} export const get = () => 1;`, 'client'],
  ['default export class', 'api/client.ts', `export default class Other {}`, 'client'],
  ['default export function', 'api/client.ts', `export class DevDigestApi {} export default function () {}`, 'client'],
  ['default export expression', 'api/client.ts', `export class DevDigestApi {} export default request;`, 'client'],
  ['named re-export', 'api/client.ts', `export class DevDigestApi {} export { request } from './http.js';`, 'client'],
  ['local export list', 'api/client.ts', `function request() {} export { request };`, 'client'],
  ['export star', 'api/client.ts', `export class DevDigestApi {} export * from './http.js';`, 'client'],
  ['exported runtime enum', 'api/client.ts', `export class DevDigestApi {} export enum Verb { Get }`, 'client'],
  ['second exported class', 'api/client.ts', `export class DevDigestApi {} export class Other {}`, 'client'],
  // Allowlist of imports per location.
  ['api imports a node: builtin', 'api/x.ts', `import { URL } from 'node:url';`, 'layers'],
  ['index imports server', 'index.ts', `import { createServer } from './server.js';`, 'layers'],
  ['index imports the SDK root', 'index.ts', `import { McpServer } from '@modelcontextprotocol/server';`, 'layers'],
  ['index imports node:process', 'index.ts', `import process from 'node:process';`, 'layers'],
  ['config imports zod', 'config.ts', `import { z } from 'zod';`, 'layers'],
  ['config imports application', 'config.ts', `import type { AgentRecord } from './application/ports.js';`, 'layers'],
  ['server imports api', 'server.ts', `import { DevDigestApi } from './api/client.js';`, 'layers'],
  ['server imports zod', 'server.ts', `import { z } from 'zod';`, 'layers'],
  ['server imports a value from application', 'server.ts', `import { Failure } from './application/failures.js';`, 'layers'],
  ['server imports composition', 'server.ts', `import { createServerFactory } from './composition.js';`, 'layers'],
  ['composition imports tools', 'composition.ts', `import { x } from './tools/x.js';`, 'layers'],
  ['composition imports the SDK as a value', 'composition.ts', `import { McpServer } from '@modelcontextprotocol/server';`, 'layers'],
  ['composition imports zod', 'composition.ts', `import { z } from 'zod';`, 'layers'],
  ['tools import the SDK stdio entry', 'tools/x.ts', `import { serveStdio } from '@modelcontextprotocol/server/stdio';`, 'layers'],
  ['tools import a zod subpath', 'tools/x.ts', `import { z } from 'zod/v4';`, 'layers'],
  ['tools import config', 'tools/x.ts', `import { loadConfig } from '../config.js';`, 'layers'],
  ['api imports config', 'api/x.ts', `import { loadConfig } from '../config.js';`, 'layers'],
  ['application imports config', 'application/x.ts', `import type { Config } from '../config.js';`, 'layers'],
  // Bans everywhere in src.
  ['node:module', 'api/x.ts', `import { createRequire } from 'node:module';`, 'banned'],
  ['bare module', 'config.ts', `import m from 'module';`, 'banned'],
  ['createRequire call', 'config.ts', `const r = createRequire(import.meta.url);`, 'banned'],
  ['process.getBuiltinModule', 'config.ts', `const fs = process.getBuiltinModule('fs');`, 'banned'],
  ['node:console', 'tools/x.ts', `import { Console } from 'node:console';`, 'banned'],
  ['worker_threads', 'tools/x.ts', `import { Worker } from 'node:worker_threads';`, 'banned'],
  ['cluster', 'tools/x.ts', `import cluster from 'cluster';`, 'banned'],
  ['inspector', 'tools/x.ts', `import inspector from 'node:inspector';`, 'banned'],
  ['vm', 'tools/x.ts', `import vm from 'node:vm';`, 'banned'],
  ['child_process', 'tools/x.ts', `import { exec } from 'node:child_process';`, 'banned'],
  ['triple-slash reference', 'config.ts', `/// <reference types="node" />\nexport {};`, 'banned'],
  ['fs.writeSync', 'index.ts', `fs.writeSync(1, 'x');`, 'banned'],
  ['writeSync import', 'index.ts', `import { writeSync } from 'node:fs';`, 'banned'],
  ['globalThis', 'config.ts', `const g = globalThis;`, 'banned'],
  ['global', 'tools/x.ts', `global.x = 1;`, 'banned'],
  ['application uses process', 'application/x.ts', `const a = process.argv;`, 'banned'],
  ['application uses console.error', 'application/x.ts', `console.error('x');`, 'banned'],
  ['application uses Buffer', 'application/x.ts', `const b = Buffer.from('x');`, 'banned'],
  ['application uses fetch', 'application/x.ts', `await fetch('x');`, 'banned'],
  ['StdioServerTransport in index', 'index.ts', `new StdioServerTransport();`, 'banned'],
  ['StdioServerTransport import', 'tools/x.ts', `import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';`, 'banned'],
  ['serveStdio outside index', 'server.ts', `serveStdio(f);`, 'banned'],
  ['ReviewStarter in run-agent-on-pr tool', 'tools/run-agent-on-pr.ts', `import type { ReviewStarter } from '../application/ports.js';`, 'banned'],
  ['ReviewStarter in server.ts', 'server.ts', `import type { ReviewStarter } from './application/ports.js';`, 'banned'],
  ['ReviewStarter in index.ts', 'index.ts', `let x: ReviewStarter;`, 'banned'],
  ['qualified ports.ReviewStarter in a tool', 'tools/x.ts', `import type * as ports from '../application/ports.js'; let s: ports.ReviewStarter;`, 'banned'],
  ['property access on ReviewStarter', 'tools/x.ts', `const s = ports.ReviewStarter;`, 'banned'],
  ['namespace import of ports in a tool', 'tools/x.ts', `import * as ports from '../application/ports.js';`, 'banned'],
  ['type namespace import of ports in a tool', 'tools/x.ts', `import type * as ports from '../application/ports.js';`, 'banned'],
  ['namespace import of ports in server.ts', 'server.ts', `import * as ports from './application/ports.js';`, 'banned'],
  ['export star of ports from a tool', 'tools/x.ts', `export * from '../application/ports.js';`, 'banned'],
  ['ReviewStarter in another tool', 'tools/list-agents.ts', `import type { ReviewStarter } from '../application/ports.js';`, 'banned'],
  ['ReviewStarter in another application file', 'application/resolve.ts', `import type { ReviewStarter } from './ports.js';`, 'banned'],
  // ReviewRunPorts holds the starter, so only its declaration and the wiring may name it.
  ['ReviewRunPorts in the run tool', 'tools/run-agent-on-pr.ts', `import type { ReviewRunPorts } from '../application/review-run.js';`, 'banned'],
  ['ReviewRunPorts under another name in a tool', 'tools/x.ts', `import type { ReviewRunPorts as Ports } from '../application/review-run.js';`, 'banned'],
  ['ReviewRunPorts in server.ts', 'server.ts', `import type { ReviewRunPorts } from './application/review-run.js';`, 'banned'],
  ['ReviewRunPorts by an import() type in server.ts', 'server.ts', `let p: import('./application/review-run.js').ReviewRunPorts;`, 'banned'],
  ['qualified ReviewRunPorts in a tool', 'tools/x.ts', `import type * as run from '../application/review-run.js'; let p: run.ReviewRunPorts;`, 'banned'],
  ['ReviewRunPorts re-exported by a tool', 'tools/x.ts', `export type { ReviewRunPorts } from '../application/review-run.js';`, 'banned'],
  ['ReviewRunPorts in index.ts', 'index.ts', `let p: ReviewRunPorts;`, 'banned'],
  ['ReviewRunPorts in the adapter', 'api/client.ts', `import type { ReviewRunPorts } from '../application/review-run.js'; export class DevDigestApi {}`, 'banned'],
  ['ReviewRunPorts in another application file', 'application/findings.ts', `import type { ReviewRunPorts } from './review-run.js';`, 'banned'],
  // The API folder: no inheritance, no TS private, runtime exports, parameter names.
  ['client extends a class', 'api/client.ts', `export class DevDigestApi extends Base {}`, 'client'],
  ['TS private method', 'api/client.ts', `export class DevDigestApi { private send() {} }`, 'client'],
  ['TS private property', 'api/client.ts', `export class DevDigestApi { private url = ''; }`, 'client'],
  ['extends in another api file', 'api/other.ts', `class A extends B {}`, 'client'],
  ['TS protected in another api file', 'api/other.ts', `class A { protected x = 1; }`, 'client'],
  ['runtime export from another api file', 'api/other.ts', `export const x = 1;`, 'client'],
  ['listAgents with another parameter name', 'api/client.ts', `export class DevDigestApi { listAgents(s: AbortSignal) {} }`, 'client'],
  ['listAgents with an extra parameter', 'api/client.ts', `export class DevDigestApi { listAgents(signal: AbortSignal, path: string) {} }`, 'client'],
  ['listAgents without parameters', 'api/client.ts', `export class DevDigestApi { listAgents() {} }`, 'client'],
  ['listAgents as a property', 'api/client.ts', `export class DevDigestApi { listAgents = (signal: AbortSignal) => 1; }`, 'client'],
  // The write operation is never named where tools are defined or registered.
  ['startReview called on a port in a tool', 'tools/list-agents.ts', `agents.startReview(pullId, agentId);`, 'banned'],
  ['startReview through a cast', 'tools/x.ts', `(agents as any).startReview(pullId, agentId);`, 'banned'],
  ['optional startReview call in server.ts', 'server.ts', `deps.agents?.startReview?.(pullId, agentId);`, 'banned'],
  ['startReview by element access', 'tools/x.ts', `deps['startReview'](pullId, agentId);`, 'banned'],
  ['destructured startReview', 'tools/x.ts', `const { startReview } = deps.agents;`, 'banned'],
  ['renamed destructured startReview', 'server.ts', `const { startReview: go } = api;`, 'banned'],
  ['a function named startReview in a tool', 'tools/x.ts', `export const f = (startReview: () => void) => startReview();`, 'banned'],
  ['probing for startReview', 'server.ts', `if ('startReview' in deps.agents) {}`, 'banned'],
  ['a read operation that takes a path', 'api/client.ts', `export class DevDigestApi { listPulls(path: string, signal: AbortSignal) {} }`, 'client'],
  ['a read operation with swapped parameters', 'api/client.ts', `export class DevDigestApi { getPull(signal: AbortSignal, pullId: string) {} }`, 'client'],
  ['the write operation with an abort signal', 'api/client.ts', `export class DevDigestApi { startReview(pullId: string, agentId: string, signal: AbortSignal) {} }`, 'client'],
  ['schemas export a function', 'api/schemas.ts', `export function parse() {}`, 'client'],
  ['schemas export a non-schema const', 'api/schemas.ts', `export const helper = 1;`, 'client'],
  ['schemas default export', 'api/schemas.ts', `export default z.string();`, 'client'],
  ['schemas export a class', 'api/schemas.ts', `export class AgentSchema {}`, 'client'],
  ['schemas runtime re-export', 'api/schemas.ts', `export { x } from './x.js';`, 'client'],
];

const clean: Clean[] = [
  ['tools import application', 'tools/x.ts', `import type { AgentDirectory } from '../application/ports.js';`],
  ['api imports application and zod', 'api/x.ts', `import type { AgentRecord } from '../application/ports.js'; import { z } from 'zod';`],
  ['wiring imports every layer', 'composition.ts', `import { DevDigestApi } from './api/client.js'; import { createServer } from './server.js';`],
  ['literal dynamic import inside src', 'index.ts', `const m = await import('./config.js');`],
  ['console.error and console.warn', 'index.ts', `console.error('x'); console.warn('y'); console['error']('z');`],
  ['process.stderr', 'index.ts', `process.stderr.write('x');`],
  ['api imports node:http and owns its agent', 'api/client.ts', `import { Agent, request } from 'node:http'; const agent = new Agent(); export class DevDigestApi { listAgents(signal: AbortSignal) { request('http://x', { agent, signal }); } }`],
  ['api imports types of node:http', 'api/x.ts', `import type { IncomingMessage } from 'node:http';`],
  ['unrelated .fetch member', 'server.ts', `handler.fetch(req);`],
  ['client with type-only exports and an unexported helper', 'api/client.ts', `function helper() {} export type A = 1; export interface B {} export type { C } from './c.js'; export { type D } from './d.js'; export class DevDigestApi { async listAgents(signal: AbortSignal) { helper(); } }`],
  ['named operation and private members', 'api/client.ts', `export class DevDigestApi { readonly #url: string; constructor(u: string) { this.#url = u; } async listAgents(signal: AbortSignal) {} async #get() {} }`],
  ['startReview in the use case', 'application/review-run.ts', `import type { ReviewStarter } from './ports.js'; export const run = (s: ReviewStarter) => s.startReview('a', 'b');`],
  ['startReview in the wiring', 'composition.ts', `api.startReview('a', 'b');`],
  ['a longer name and prose in a tool', 'tools/x.ts', `const startReviewHint = 'Never call startReview twice.';`],
  ['every named operation', 'api/client.ts', `export class DevDigestApi { listAgents(signal: AbortSignal) {} listRepos(signal: AbortSignal) {} listPulls(repoId: string, signal: AbortSignal) {} getPull(pullId: string, signal: AbortSignal) {} listRuns(pullId: string, signal: AbortSignal) {} listReviews(pullId: string, signal: AbortSignal) {} listConventions(repoId: string, signal: AbortSignal) {} startReview(pullId: string, agentId: string) {} }`],
  ['server wires tools and application types', 'server.ts', `import { McpServer } from '@modelcontextprotocol/server'; import type { AgentDirectory } from './application/ports.js'; import { registerX } from './tools/x.js';`],
  ['composition wires the layers', 'composition.ts', `import type { McpServer } from '@modelcontextprotocol/server'; import { DevDigestApi } from './api/client.js'; import type { Config } from './config.js'; import { createServer } from './server.js';`],
  ['index starts the stdio server', 'index.ts', `import { serveStdio } from '@modelcontextprotocol/server/stdio'; import { createServerFactory } from './composition.js'; import { loadConfig } from './config.js'; serveStdio(createServerFactory(loadConfig(process.env)));`],
  ['tools use the SDK, zod and application', 'tools/x.ts', `import type { McpServer } from '@modelcontextprotocol/server'; import { z } from 'zod'; import { ok } from './result.js'; import type { AgentDirectory } from '../application/ports.js'; const b = Buffer.from('x');`],
  ['ReviewStarter in the adapter', 'api/client.ts', `import type { ReviewStarter } from '../application/ports.js'; export class DevDigestApi implements ReviewStarter {}`],
  ['ReviewStarter in composition', 'composition.ts', `import type { ReviewStarter } from './application/ports.js'; let s: ReviewStarter;`],
  ['named imports of ports in a tool', 'tools/x.ts', `import type { AgentDirectory } from '../application/ports.js';`],
  ['ReviewStarter in review-run and ports', 'application/review-run.ts', `import type { ReviewStarter } from './ports.js';`],
  ['ReviewStarter is declared in ports', 'application/ports.ts', `export interface ReviewStarter {}`],
  ['ReviewRunPorts where it is declared', 'application/review-run.ts', `export interface ReviewRunPorts {}`],
  ['ReviewRunPorts in composition', 'composition.ts', `import type { ReviewRunPorts } from './application/review-run.js'; let p: ReviewRunPorts;`],
  ['the bound use case in a tool', 'tools/x.ts', `import type { ReviewRun } from '../application/review-run.js';`],
  ['application with pure code', 'application/x.ts', `import type { AgentRecord } from './ports.js'; import { Failure } from './failures.js'; export const f = (a: AgentRecord) => new Failure('internal');`],
  ['schema consts and types in schemas.ts', 'api/schemas.ts', `import { z } from 'zod'; export const agentListSchema = z.array(z.string()); export type AgentList = z.infer<typeof agentListSchema>;`],
  ['a property named global or process', 'tools/x.ts', `const o = { global: 1 }; o.global; const p = { process: 2 }; p.process;`],
];

describe('architecture rules catch synthetic violations', () => {
  it.each(violating)('%s', (_name, file, source, rule) => {
    const rules = checkSource(file, source, deps).map((v) => v.rule);
    expect(rules).toContain(rule);
  });

  it.each(clean)('accepts: %s', (_name, file, source) => {
    expect(checkSource(file, source, deps)).toEqual([]);
  });
});

describe('layout and package rules catch synthetic violations', () => {
  it.each([
    ['an unknown root file', ['helper.ts']],
    ['an unknown directory', ['util/x.ts']],
    ['a .js file', ['tools/x.js']],
    ['a .mts file', ['api/x.mts']],
    ['a .cts file', ['api/x.cts']],
    ['a .tsx file', ['tools/x.tsx']],
    ['a declaration file', ['api/x.d.ts']],
    ['a data file', ['application/data.json']],
    ['a file without extension', ['tools/Makefile']],
    ['a root script', ['run.js']],
  ])('layout: %s', (_name, paths) => {
    expect(checkLayout(paths).map((v) => v.rule)).toContain('layout');
  });

  it('layout: accepts the allowed locations', () => {
    expect(checkLayout(['index.ts', 'server.ts', 'composition.ts', 'config.ts', 'tools/a.ts', 'application/b.ts', 'api/c.ts', 'tools/deep/d.ts'])).toEqual([]);
  });

  const good = {
    name: 'devdigest-mcp',
    engines: { node: '>=22' },
    dependencies: { '@modelcontextprotocol/server': '2.4.0', zod: '4.6.7' },
    devDependencies: { vitest: '^2.1.9' },
  };
  it.each<[string, (p: any) => void]>([
    ['an extra dependency', (p) => (p.dependencies.pino = '1.0.0')],
    ['a missing dependency', (p) => delete p.dependencies.zod],
    ['a caret range', (p) => (p.dependencies.zod = '^4.6.7')],
    ['another exact version', (p) => (p.dependencies.zod = '4.6.8')],
    ['a file: dependency', (p) => (p.dependencies['@modelcontextprotocol/server'] = 'file:../server')],
    ['a link: dependency', (p) => (p.dependencies.zod = 'link:../zod')],
    ['a workspace: dependency', (p) => (p.dependencies.zod = 'workspace:*')],
    ['a git dependency', (p) => (p.dependencies.zod = 'git+https://example.com/zod.git')],
    ['peerDependencies', (p) => (p.peerDependencies = { react: '1' })],
    ['optionalDependencies', (p) => (p.optionalDependencies = { x: '1' })],
    ['another node range', (p) => (p.engines.node = '>=20')],
    ['no engines', (p) => delete p.engines],
    ['another name', (p) => (p.name = 'other')],
  ])('package.json: %s', (_name, mutate) => {
    const pkg = structuredClone(good) as any;
    mutate(pkg);
    expect(checkPackageJson(pkg).map((v) => v.rule)).toContain('package');
  });

  it('package.json: accepts the expected one', () => {
    expect(checkPackageJson(good)).toEqual([]);
  });
});

describe('the real src tree', () => {
  const all = (readdirSync(srcDir, { recursive: true }) as string[])
    .map((f) => f.split(sep).join('/'))
    .filter((f) => statSync(join(srcDir, f)).isFile());

  it('contains the skeleton files', () => {
    expect(all).toEqual(expect.arrayContaining(['api/client.ts', 'index.ts', 'composition.ts']));
  });

  it('has only allowed locations and extensions', () => {
    expect(checkLayout(all).map((v) => `${v.file}: ${v.message}`)).toEqual([]);
  });

  it('has no violations', () => {
    const found = all.flatMap((f) =>
      checkSource(f, readFileSync(join(srcDir, f), 'utf8'), deps).map((v) => `${v.rule}: ${v.file}: ${v.message}`),
    );
    expect(found).toEqual([]);
  });

  it('declares exactly the allowed runtime dependencies', () => {
    expect(checkPackageJson(pkg).map((v) => v.message)).toEqual([]);
  });
});
