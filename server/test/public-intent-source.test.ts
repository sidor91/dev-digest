import { describe, expect, it, vi } from 'vitest';
import { matchesPublicPeer, readPublicSource, validatePublicTarget, type PublicTransport } from '../src/modules/reviews/infrastructure/public-source.js';

describe('public Intent source transport', () => {
  it.each(['https://127.0.0.1/','https://[::1]/','https://192.168.0.1/','https://[fc00::1]/','https://169.254.0.1/','https://198.51.100.1/','https://example.org:8443/','https://user@example.org/'])('blocks %s before connecting', async (url) => {
    await expect(validatePublicTarget(new URL(url), async () => [])).rejects.toThrow();
  });

  it('rejects mixed DNS answers and rechecks redirect targets', async () => {
    const request = vi.fn<PublicTransport['request']>(async () => ({ redirect: 'https://internal.example.org/page' }));
    const resolve: PublicTransport['resolve'] = async (host) => host === 'public.example.org'
      ? [{ address: '93.184.215.14', family: 4 }]
      : [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.3', family: 4 }];
    expect(await readPublicSource('https://public.example.org/', { resolve, request })).toEqual({ status: 'blocked', reason: 'Destination blocked' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('accepts only the approved socket address', () => {
    const destination = { address: '93.184.215.14', family: 4 };
    expect(matchesPublicPeer(destination, destination.address)).toBe(true);
    expect(matchesPublicPeer(destination, '93.184.215.15')).toBe(false);
    expect(matchesPublicPeer(destination, '127.0.0.1')).toBe(false);
    expect(matchesPublicPeer(destination, '::ffff:93.184.215.14')).toBe(false);
  });

  it('bounds redirects, time and response size and reports empty HTML', async () => {
    const resolve = async () => [{ address: '93.184.215.14', family: 4 }];
    const url = 'https://public.example.org/';
    const redirect = vi.fn<PublicTransport['request']>(async () => ({ redirect: '/another' }));
    expect((await readPublicSource(url, { resolve, request: redirect })).status).toBe('limit');
    expect(redirect).toHaveBeenCalledTimes(3);
    expect((await readPublicSource(url, {
      resolve, request: async () => ({ contentType: 'text/plain', body: 'x'.repeat(128 * 1024 + 1) }),
    })).status).toBe('limit');
    expect((await readPublicSource(url, {
      resolve, request: async () => ({ contentType: 'text/html', body: '<script>hidden text</script>' }),
    })).status).toBe('empty');
    expect((await readPublicSource(url, {
      resolve, request: () => new Promise((resolve) => setTimeout(() => resolve({ contentType: 'text/plain', body: 'late' }), 30)),
    }, 5)).status).toBe('limit');
  });

  it('extracts static text without following links and ignores script and template content', async () => {
    const request = vi.fn<PublicTransport['request']>(async () => ({
      contentType: 'text/html',
      body: '<html><body><h1>Plan &amp; requirements</h1><script>private script</script><template>private template</template><p>Change <a href="/other">the setting</a>.</p></body></html>',
    }));
    const result = await readPublicSource('https://public.example.org/', {
      resolve: async () => [{ address: '93.184.215.14', family: 4 }],
      request,
    });
    expect(result).toMatchObject({ status: 'read', text: 'Plan & requirements\nChange the setting.' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not use attachments as sources even when the media type is text', async () => {
    const response = { contentType: 'text/markdown', contentDisposition: 'attachment; filename="spec.md"', body: 'Attached document' };
    expect(await readPublicSource('https://public.example.org/', {
      resolve: async () => [{ address: '93.184.215.14', family: 4 }],
      request: async () => response,
    })).toEqual({ status: 'unavailable', reason: 'Unsupported source format' });
  });
});
