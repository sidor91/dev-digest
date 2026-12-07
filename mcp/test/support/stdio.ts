import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

export const PKG_DIR = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
export const DIST_ENTRY = join(PKG_DIR, 'dist', 'index.js');
export const DEADLINE_MS = 5000;

const cleanups: (() => void)[] = [];
/** Kills every child and removes every temp directory made through this module. */
export function cleanupAll(): void {
  for (const fn of cleanups.splice(0)) fn();
}

/** A fresh working directory outside the repository. */
export function tempDir(name = 'cwd'): string {
  const root = mkdtempSync(join(tmpdir(), 'devdigest-mcp-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export interface ExitInfo { code: number | null; signal: NodeJS.Signals | null }
type Json = Record<string, any>;

/** A child process speaking raw JSON-RPC lines over stdio. */
export class RawServer {
  readonly child: ChildProcessWithoutNullStreams;
  stdout = '';
  stderr = '';
  exit: ExitInfo | undefined;
  #nextId = 1;

  constructor(command: string, args: string[], options: { cwd: string; env: Record<string, string> }) {
    this.child = spawn(command, args, { ...options, stdio: 'pipe' });
    this.child.stdout.setEncoding('utf8').on('data', (d: string) => (this.stdout += d));
    this.child.stderr.setEncoding('utf8').on('data', (d: string) => (this.stderr += d));
    this.child.stdin.on('error', () => undefined);
    this.child.on('error', (e) => (this.stderr += `[spawn error] ${e.message}`));
    this.child.on('close', (code, signal) => (this.exit = { code, signal }));
    cleanups.push(() => this.child.kill('SIGKILL'));
  }

  /** Complete stdout lines, parsed when possible. */
  get lines(): string[] {
    return this.stdout.split('\n').slice(0, -1);
  }

  send(message: Json | string): void {
    this.child.stdin.write((typeof message === 'string' ? message : JSON.stringify(message)) + '\n');
  }

  /** Waits for a condition, or for the process to exit. Returns whether it held. */
  async until(condition: () => boolean, ms = DEADLINE_MS): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (condition()) return true;
      if (this.exit) return condition();
      await new Promise((r) => setTimeout(r, 10));
    }
    return condition();
  }

  /** The response to request `id`; an assertion failure with the process state if none arrives. */
  async response(id: number, ms = DEADLINE_MS): Promise<Json> {
    const find = () => this.lines.map(tryParse).find((m) => m && m.id === id && ('result' in m || 'error' in m));
    await this.until(() => find() !== undefined, ms);
    const found = find();
    if (!found) {
      expect.fail(`no response to request ${id}; exit=${JSON.stringify(this.exit)} stdout=${JSON.stringify(this.stdout)} stderr=${JSON.stringify(this.stderr)}`);
    }
    return found as Json;
  }

  async request(method: string, params: Json = {}): Promise<Json> {
    const id = this.#nextId++;
    this.send({ jsonrpc: '2.0', id, method, params });
    return this.response(id);
  }

  /** Legacy initialize handshake. Returns the initialize response. */
  async initialize(protocolVersion = '2025-06-18'): Promise<Json> {
    const res = await this.request('initialize', {
      protocolVersion, capabilities: {}, clientInfo: { name: 'stdio-test', version: '0' },
    });
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return res;
  }

  callTool(name: string, args: Json = {}): Promise<Json> {
    return this.request('tools/call', { name, arguments: args });
  }

  async waitForExit(ms = 2000): Promise<ExitInfo | undefined> {
    await this.until(() => this.exit !== undefined, ms);
    return this.exit;
  }

  /** Every stdout byte must belong to a complete JSON-RPC 2.0 line. */
  expectCleanStdout(): void {
    expect(this.stdout === '' || this.stdout.endsWith('\n'), 'stdout ends mid-line').toBe(true);
    for (const line of this.lines) {
      const message = tryParse(line);
      expect(message, `not JSON on stdout: ${line}`).toBeDefined();
      expect(message!.jsonrpc, `not JSON-RPC 2.0: ${line}`).toBe('2.0');
    }
  }
}

const tryParse = (line: string): Json | undefined => {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === 'object' ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
};

/** Starts `node <entry>` with exactly the given environment. `node` defaults to the one running the tests. */
export function startNode(env: Record<string, string>, options: { cwd?: string; entry?: string; node?: string } = {}): RawServer {
  const entry = options.entry ?? DIST_ENTRY;
  expect(existsSync(entry), `${entry} is missing: run npm run build (npm test does it)`).toBe(true);
  return new RawServer(options.node ?? process.execPath, [entry], { cwd: options.cwd ?? tempDir(), env });
}
