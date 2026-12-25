import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  isPublicIp,
  parseIpLiteral,
  pinnedTransport,
  PublicOnlyHttpClient,
  PublicUrlError,
  type DnsResolver,
} from '../src/net.js';

const DNS_TABLE: Record<string, string[]> = {
  'shop.example.com': ['93.184.216.34'],
  'inside.example.com': ['10.1.2.3'],
  'mixed.example.com': ['93.184.216.34', '192.168.1.5'],
  'v6.example.com': ['2606:2800:220:1:248:1893:25c8:1946'],
  'nat64.example.com': ['64:ff9b::a00:1'],
};

function createFakeDns() {
  const asked: string[] = [];
  const resolver: DnsResolver = async (host) => {
    asked.push(host);
    const ips = DNS_TABLE[host];
    if (!ips) {
      throw new Error(`ENOTFOUND ${host}`);
    }
    return ips;
  };
  return { asked, resolver };
}

describe('net (public-only outbound HTTP matching omni-ai case table)', () => {
  const blockedUrls = [
    'http://shop.example.com',
    'https://127.0.0.1',
    'https://127.1',
    'https://0x7f.1',
    'https://localhost.',
    'https://inside.example.com',
    'https://mixed.example.com',
    'https://nat64.example.com',
    'https://intranet',
    'https://service.local',
    'https://db.internal',
    'https://[::1]/',
    'https://[::ffff:10.0.0.1]/',
    'https://[64:ff9b::a00:1]/',
    'https://[2002:a00:1::1]/',
  ];

  // HTTPS is required unless a caller turns it off: no option is passed here.
  it.each(blockedUrls)('refuses internal or plain HTTP URL by default: %s', async (url) => {
    const { resolver } = createFakeDns();
    const transport = vi.fn(async () => ({ status: 200, headers: {}, body: '' }));
    const client = new PublicOnlyHttpClient({ resolver, transport });
    await expect(client.request(url)).rejects.toThrow(PublicUrlError);
    expect(transport).not.toHaveBeenCalled();
  });

  it('reports unresolved hostnames with the exact error message', async () => {
    const { resolver } = createFakeDns();
    const client = new PublicOnlyHttpClient({ resolver });
    await expect(client.request('https://unknown.example.com')).rejects.toThrow(
      'The address could not be resolved',
    );
  });

  it('counts the DNS lookup against the request deadline', async () => {
    const transport = vi.fn(async () => ({ status: 200, headers: {}, body: '' }));
    const client = new PublicOnlyHttpClient({
      resolver: () => new Promise<string[]>(() => {}),
      transport,
      timeoutMs: 50,
    });
    await expect(client.request('https://shop.example.com/')).rejects.toThrow(/timed out/i);
    expect(transport).not.toHaveBeenCalled();
  });

  it('hands the transport only the time left after the DNS lookup', async () => {
    let remaining = 0;
    const client = new PublicOnlyHttpClient({
      resolver: () => new Promise((r) => setTimeout(() => r(['93.184.216.34']), 60)),
      transport: async (req) => {
        remaining = req.timeoutMs;
        return { status: 200, headers: {}, body: '' };
      },
      timeoutMs: 1_000,
    });
    await client.request('https://shop.example.com/');
    expect(remaining).toBeLessThan(960);
  });

  const ipCases: Array<[string, boolean]> = [
    ['93.184.216.34', true],
    ['2606:2800:220:1:248:1893:25c8:1946', true],
    ['10.0.0.1', false],
    ['100.64.0.1', false],
    ['169.254.169.254', false],
    ['172.16.5.1', false],
    ['192.168.1.1', false],
    ['::ffff:10.0.0.1', false],
    ['::ffff:93.184.216.34', true],
    ['64:ff9b::808:808', false],
    ['64:ff9b:1::a00:1', false],
    ['2002:5db8:d822::1', false],
    ['fd00::1', false],
    ['fe80::1', false],
    ['fec0::1', false],
    ['::127.0.0.1', false],
    ['::169.254.169.254', false],
    ['100::1', false],
    ['2001:2::1', false],
    ['::1', false],
  ];

  it.each(ipCases)('isPublicIp(%s) === %s', (address, expected) => {
    expect(isPublicIp(address)).toBe(expected);
  });

  it('parses short and hex IPv4 literals', () => {
    expect(parseIpLiteral('127.1')).toBe('127.0.0.1');
    expect(parseIpLiteral('0x7f.1')).toBe('127.0.0.1');
    expect(parseIpLiteral('10.1')).toBe('10.0.0.1');
    expect(parseIpLiteral('shop.example.com')).toBeNull();
  });

  it('resolves once, pins checked IP, preserves Host/SNI, and blocks internal targets', async () => {
    const { asked, resolver } = createFakeDns();
    const seen: Array<{ ip: string; host: string; sni?: string; url: string }> = [];

    const transport = vi.fn(
      async (req: { url: URL; pinnedIp: string; hostHeader: string; sniHostname?: string }) => {
        seen.push({
          ip: req.pinnedIp,
          host: req.hostHeader,
          sni: req.sniHostname,
          url: req.url.toString(),
        });
        return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' };
      },
    );

    const client = new PublicOnlyHttpClient({ resolver, transport, requireHttps: false });
    const res1 = await client.request('https://shop.example.com/products.json?page=2');
    expect(res1.status).toBe(200);
    expect(res1.body).toBe('{"ok":true}');

    await client.request('http://shop.example.com:8080/x');

    expect(seen[0]).toEqual({
      ip: '93.184.216.34',
      host: 'shop.example.com',
      sni: 'shop.example.com',
      url: 'https://shop.example.com/products.json?page=2',
    });
    expect(seen[1]).toEqual({
      ip: '93.184.216.34',
      host: 'shop.example.com:8080',
      sni: undefined,
      url: 'http://shop.example.com:8080/x',
    });
    expect(asked).toEqual(['shop.example.com', 'shop.example.com']);

    for (const blocked of [
      'https://inside.example.com/',
      'https://mixed.example.com/',
      'https://unknown.example.com/',
      'https://10.0.0.1/',
      'https://[::ffff:127.0.0.1]/',
    ]) {
      await expect(client.request(blocked)).rejects.toThrow(PublicUrlError);
    }
    expect(transport).toHaveBeenCalledTimes(2);

    // HTTPS only unless switched off
    const httpsOnlyClient = new PublicOnlyHttpClient({ resolver, transport });
    await expect(httpsOnlyClient.request('http://shop.example.com/x')).rejects.toThrow(/https/i);
  });
});

describe('pinned transport against a local server', () => {
  let server: Server;
  let port = 0;
  const hits: Array<{ url: string; host: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push({ url: req.url ?? '', host: req.headers.host ?? '' });
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/target' });
        res.end();
      } else if (req.url === '/big') {
        res.end('x'.repeat(4096));
      } else if (req.url !== '/slow') {
        res.setHeader('x-many', ['a', 'b']);
        res.end('hello');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  // The name does not resolve anywhere: the request can only arrive through the pin.
  const send = (path: string, extra: { timeoutMs?: number; maxResponseBytes?: number } = {}) =>
    pinnedTransport({
      url: new URL(`http://pinned.invalid:${port}${path}`),
      method: 'GET',
      headers: { Host: 'evil.example.com' },
      pinnedIp: '127.0.0.1',
      hostHeader: `pinned.invalid:${port}`,
      timeoutMs: extra.timeoutMs ?? 2_000,
      maxResponseBytes: extra.maxResponseBytes ?? 1_024,
    });

  it('connects to the pinned IP and keeps the original Host', async () => {
    const res = await send('/ok');
    expect(res).toMatchObject({ status: 200, body: 'hello' });
    expect(res.headers['x-many']).toBe('a, b');
    expect(hits.at(-1)).toEqual({ url: '/ok', host: `pinned.invalid:${port}` });
  });

  it('never follows a redirect', async () => {
    hits.length = 0;
    expect((await send('/redirect')).status).toBe(302);
    expect(hits.map((h) => h.url)).toEqual(['/redirect']);
  });

  it('caps the response size', async () => {
    await expect(send('/big')).rejects.toThrow(/maximum allowed size/);
  });

  it('times out a server that never answers', async () => {
    await expect(send('/slow', { timeoutMs: 100 })).rejects.toThrow();
  });
});
