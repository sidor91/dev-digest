import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What the fake answers for one route. `handler` takes over the response entirely. */
export interface Scripted {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  /** Serialised as JSON with a JSON content type. */
  readonly json?: unknown;
  /** Sent as is. Wins over `json`. */
  readonly body?: string;
  /** Wait this long before answering. */
  readonly delayMs?: number;
  readonly handler?: (req: IncomingMessage, res: ServerResponse) => void;
}

export interface RecordedRequest {
  readonly method: string;
  /** Path with the query string, as sent. */
  readonly path: string;
  /** Header names are lower-case, as Node reports them. */
  readonly headers: IncomingMessage['headers'];
  readonly body: string;
}

const errorEnvelope = (code: string, message: string) => ({ error: { code, message } });

/**
 * A real HTTP server on 127.0.0.1 (or the address given to `start`) and an ephemeral port that records every
 * request. Routes are keyed `METHOD /path`; `:name` matches one path segment,
 * for example `GET /pulls/:id/runs`. Unscripted routes answer 404 in the real
 * API's error envelope.
 */
export class FakeApi {
  readonly requests: RecordedRequest[] = [];
  readonly #routes = new Map<string, Scripted>();
  readonly #server: Server;
  readonly #timers = new Set<NodeJS.Timeout>();
  #url = '';

  constructor() {
    this.#server = createServer((req, res) => void this.#serve(req, res));
  }

  /** Origin without a trailing slash. Valid after `start()`. */
  get url(): string {
    return this.#url;
  }

  on(route: string, scripted: Scripted): this {
    this.#routes.set(route, scripted);
    return this;
  }

  async start(host: '127.0.0.1' | '::1' = '127.0.0.1'): Promise<this> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, host, resolve);
    });
    this.#url = `http://${host === '::1' ? '[::1]' : host}:${(this.#server.address() as AddressInfo).port}`;
    return this;
  }

  /** Drops open sockets so that a hung or delayed request cannot block shutdown. */
  async close(): Promise<void> {
    for (const t of this.#timers) clearTimeout(t);
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #match(method: string, pathname: string): Scripted | undefined {
    for (const [route, scripted] of this.#routes) {
      const [m, pattern] = route.split(' ') as [string, string];
      if (m !== method) continue;
      const want = pattern.split('/');
      const got = pathname.split('/');
      if (want.length === got.length && want.every((w, i) => w.startsWith(':') || w === got[i])) return scripted;
    }
    return undefined;
  }

  async #serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const path = req.url ?? '/';
    this.requests.push({ method: req.method ?? '', path, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });

    const scripted = this.#match(req.method ?? '', path.split('?')[0]!) ?? {
      status: 404,
      json: errorEnvelope('not_found', 'Not found'),
    };
    const respond = (): void => {
      if (scripted.handler) return scripted.handler(req, res);
      const raw = scripted.body ?? (scripted.json === undefined ? '' : JSON.stringify(scripted.json));
      const type = scripted.body === undefined && scripted.json !== undefined ? { 'content-type': 'application/json' } : {};
      res.writeHead(scripted.status ?? 200, { ...type, ...scripted.headers });
      res.end(raw);
    };
    if (scripted.delayMs) this.#timers.add(setTimeout(respond, scripted.delayMs));
    else respond();
  }
}
