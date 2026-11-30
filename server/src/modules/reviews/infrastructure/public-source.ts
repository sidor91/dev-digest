import { lookup } from 'node:dns/promises';
import { Agent, request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { checkServerIdentity, connect } from 'node:tls';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import type { SourceRead } from '../application/prepare-intent.js';
import { SOURCE_TEXT_LIMIT } from '../application/prepare-intent.js';
import { digest } from './intent-fingerprint.js';

interface Address {
  address: string;
  family: number;
}

type Response = { redirect: string } | { contentType: string; contentDisposition?: string; body: string };
export interface PublicTransport {
  resolve: (host: string) => Promise<Address[]>;
  request: (url: URL, destination: Address, signal: AbortSignal) => Promise<Response>;
}

class SourceError extends Error {
  constructor(readonly status: 'blocked' | 'unavailable' | 'limit', message: string) {
    super(message);
  }
}

const MAX_BYTES = 128 * 1024;
const MAX_REDIRECTS = 2;
const TIMEOUT_MS = 4_000;

const deny = new BlockList();
// IANA special-use registries. Reject entire special-use allocations,
// including exceptions that happen to be globally reachable.
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3], ['168.63.129.16', 32],
] as const) deny.addSubnet(network, prefix, 'ipv4');

const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['2620:4f:8000::', 48], ['3fff::', 20],
] as const) deny.addSubnet(network, prefix, 'ipv6');

function isPublic({ address, family }: Address): boolean {
  if (isIP(address) !== family || address.includes('%')) return false;
  if (family === 4) return !deny.check(address, 'ipv4');
  return family === 6 && ipv6Global.check(address, 'ipv6') && !deny.check(address, 'ipv6');
}

function hostname(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

export async function validatePublicTarget(url: URL, resolve: PublicTransport['resolve']): Promise<Address> {
  const host = hostname(url);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      (!isIP(host) && (!host.includes('.') || /\.(?:localhost|local|internal|home\.arpa|onion|invalid|test)$/i.test(host)))) {
    throw new SourceError('blocked', 'Destination blocked');
  }
  const family = isIP(host);
  const destinations = family ? [{ address: host, family }] : await resolve(host);
  if (!destinations.length || destinations.some((address) => !isPublic(address))) {
    throw new SourceError('blocked', 'Destination blocked');
  }
  return destinations.find(({ family: version }) => version === 4) ?? destinations[0]!;
}

export function matchesPublicPeer(destination: Address, peer: string | undefined): boolean {
  if (!peer || !isPublic(destination)) return false;
  const family = destination.family === 4 ? 'ipv4' : 'ipv6';
  const pinned = new BlockList();
  pinned.addAddress(destination.address, family);
  return isPublic({ address: peer, family: destination.family }) && pinned.check(peer, family);
}

function requestPinned(url: URL, destination: Address, signal: AbortSignal): Promise<Response> {
  // A dedicated, non-reusing agent with a literal IP connection. The original
  // hostname is retained for certificate verification, SNI, and the Host header.
  const agent = new Agent({ keepAlive: false });
  const host = hostname(url);
  agent.createConnection = (_options, ready) => {
    const socket = connect({
      host: destination.address, port: 443,
      ...(isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: true,
      checkServerIdentity: (_name, certificate) => checkServerIdentity(host, certificate),
    });
    const abort = () => socket.destroy(new SourceError('limit', 'Source timed out'));
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
    const failed = (error: Error) => ready?.(error, socket);
    socket.once('error', failed);
    if (signal.aborted) abort();
    socket.once('secureConnect', () => {
      if (!matchesPublicPeer(destination, socket.remoteAddress)) {
        socket.destroy(new SourceError('blocked', 'Destination blocked'));
        return;
      }
      socket.removeListener('error', failed);
      ready?.(null, socket);
    });
    // The Agent does not send the HTTP request until the callback supplies the socket.
    return undefined;
  };

  return new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(url, {
      agent, signal, method: 'GET', maxHeaderSize: 16 * 1024,
      headers: { accept: 'text/html, text/plain, text/markdown', 'accept-encoding': 'identity' },
    }, async (res) => {
      try {
        const code = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
          resolve({ redirect: res.headers.location });
          return;
        }
        if (code < 200 || code >= 300) throw new SourceError('unavailable', `Source returned HTTP ${code}`);
        const contentType = res.headers['content-type'] ?? '';
        const contentDisposition = res.headers['content-disposition'];
        if (!readableType(contentType, contentDisposition) || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
          throw new SourceError('unavailable', 'Unsupported source format');
        }
        if (Number(res.headers['content-length']) > MAX_BYTES) throw new SourceError('limit', 'Source exceeded the size limit');
        let size = 0;
        const parts: Buffer[] = [];
        for await (const chunk of res) {
          size += chunk.length;
          if (size > MAX_BYTES) throw new SourceError('limit', 'Source exceeded the size limit');
          parts.push(chunk);
        }
        const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size));
        resolve({ contentType, body, contentDisposition });
      } catch (error) {
        reject(error);
      } finally {
        res.destroy();
      }
    });
    req.once('error', reject);
    req.end();
  }).finally(() => agent.destroy());
}

const transport: PublicTransport = { resolve: (host) => lookup(host, { all: true }), request: requestPinned };

function readableType(contentType: string, disposition?: string): boolean {
  return (!disposition || /^\s*inline\s*(?:;|$)/i.test(disposition)) &&
    /^text\/(?:plain|markdown|x-markdown|html)(?:\s*;|$)/i.test(contentType);
}

function extractText(html: string): string {
  const excluded = new Set(['head', 'script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object', 'nav', 'footer']);
  const blocks = /^(?:address|article|blockquote|br|div|h[1-6]|li|main|p|pre|section|td|th|tr)$/;
  const pending: (DefaultTreeAdapterTypes.Node | string)[] = [parse(html)];
  const output: string[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === 'string') output.push(node);
    else if ('value' in node) output.push(node.value);
    else if ('childNodes' in node) {
      const tag = 'tagName' in node ? node.tagName : '';
      if (excluded.has(tag) || ('attrs' in node && node.attrs.some((attr) => attr.name === 'hidden'))) continue;
      if (blocks.test(tag)) {
        output.push('\n');
        pending.push('\n');
      }
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]!);
    }
  }
  return output.join('').split('\n').map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

function withDeadline<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new SourceError('limit', 'Source timed out'));
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    void task.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export async function readPublicSource(address: string, io = transport, timeoutMs = TIMEOUT_MS): Promise<SourceRead> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let url = new URL(address);
    for (let step = 0; step <= MAX_REDIRECTS; step++) {
      const destination = await withDeadline(validatePublicTarget(url, io.resolve), signal);
      const response = await withDeadline(io.request(url, destination, signal), signal);
      if ('redirect' in response) {
        url = new URL(response.redirect, url);
        continue;
      }
      if (!readableType(response.contentType, response.contentDisposition)) return { status: 'unavailable', reason: 'Unsupported source format' };
      if (Buffer.byteLength(response.body) > MAX_BYTES) return { status: 'limit', reason: 'Source exceeded the size limit' };
      const text = (response.contentType.toLowerCase().startsWith('text/html') ? extractText(response.body) : response.body).trim();
      if (!text || text.includes('\0')) return { status: 'empty', reason: 'Source contained no readable text' };
      return { status: 'read', text: text.slice(0, SOURCE_TEXT_LIMIT), version: digest(text) };
    }
    return { status: 'limit', reason: 'Source exceeded the redirect limit' };
  } catch (error) {
    if (error instanceof SourceError) return { status: error.status, reason: error.message };
    return { status: 'unavailable', reason: 'Source could not be read' };
  }
}
