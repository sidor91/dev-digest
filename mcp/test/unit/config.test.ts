import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const DEFAULT_URL = 'http://127.0.0.1:3001';
const load = (value: string | undefined) => loadConfig({ DEVDIGEST_API_URL: value });

describe('loadConfig: DEVDIGEST_API_URL', () => {
  it.each([undefined, '', '   ', '\t\n'])('defaults to the local API for %j', (value) => {
    expect(load(value).apiUrl).toBe(DEFAULT_URL);
  });

  it('defaults when the variable is absent from env', () => {
    expect(loadConfig({}).apiUrl).toBe(DEFAULT_URL);
  });

  it.each([
    ['http://127.0.0.1:3001', 'http://127.0.0.1:3001'],
    ['http://127.0.0.1', 'http://127.0.0.1'],
    ['http://localhost:4000/', 'http://localhost:4000'],
    ['http://localhost', 'http://localhost'],
    ['http://[::1]:8080', 'http://[::1]:8080'],
    ['http://[::1]:8080/', 'http://[::1]:8080'],
  ])('accepts loopback %s as %s', (input, origin) => {
    expect(load(input).apiUrl).toBe(origin);
  });

  it.each([
    'https://127.0.0.1:3001',
    'ftp://127.0.0.1',
    'ws://127.0.0.1:3001',
    'file:///etc/passwd',
    'http://0.0.0.0:3001',
    'http://127.0.0.1.evil.example',
    'http://localhost.evil.example',
    'http://evil.example',
    'http://192.168.0.1',
    'http://10.0.0.5:3001',
    'http://[::2]:3001',
    'http://localhost@evil.example/',
    'http://u:p@127.0.0.1:3001',
    'http://u@localhost:3001',
    'http://127.0.0.1:3001/api',
    'http://127.0.0.1:3001//',
    'http://127.0.0.1:3001/?x=1',
    'http://127.0.0.1:3001/#frag',
    'http://127.0.0.1:3001?x=1',
    'http://127.0.0.1:3001#frag',
    'http://127.0.0.1:3001?',
    'http://127.0.0.1:3001#',
    'not a url',
    '127.0.0.1:3001',
    'http://',
  ])('rejects %j', (value) => {
    expect(() => load(value)).toThrow();
  });

  it('accepts an upper-case scheme and host, returning the normalised origin', () => {
    expect(load('HTTP://LOCALHOST:4000').apiUrl).toBe('http://localhost:4000');
    expect(load('HTTP://LOCALHOST:4000/').apiUrl).toBe('http://localhost:4000');
  });

  it.each([
    'http://127.0.0.2:3001',
    'http://127.1',
    'http://127a0b0c1:3001',
    'http://127.0.0.1:99999',
    'http://127.0.0.1:0x50',
    'http://2130706433:3001',
  ])('rejects %s with a message that names DEVDIGEST_API_URL', (value) => {
    let message = '';
    try {
      load(value);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('DEVDIGEST_API_URL');
    expect(message).not.toContain(value);
  });

  it('names the variable in the error and never echoes the value', () => {
    const canary = 'CANARY-s3cret';
    const values = [
      `http://user:${canary}@127.0.0.1:3001`,
      `https://${canary}.example`,
      `http://127.0.0.1:3001/${canary}`,
      `http://127.0.0.1:3001/?token=${canary}`,
      `not a url ${canary}`,
    ];
    for (const value of values) {
      let message = '';
      try {
        load(value);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message, value).toContain('DEVDIGEST_API_URL');
      expect(message, value).not.toContain(canary);
    }
  });
});

describe('loadConfig: environment access', () => {
  it('reads only DEVDIGEST_API_URL', () => {
    const reads: PropertyKey[] = [];
    const env = new Proxy({ DEVDIGEST_API_URL: 'http://localhost:4000' } as Record<string, string | undefined>, {
      get: (target, key) => (reads.push(key), target[key as string]),
      has: (target, key) => (reads.push(key), key in target),
      ownKeys: (target) => (reads.push('<ownKeys>'), Reflect.ownKeys(target)),
      getOwnPropertyDescriptor: (target, key) => (reads.push(key), Reflect.getOwnPropertyDescriptor(target, key)),
    });
    loadConfig(env);
    expect(new Set(reads)).toEqual(new Set(['DEVDIGEST_API_URL']));
  });
});
