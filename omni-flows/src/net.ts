import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, request as undiciRequest, type Dispatcher } from 'undici';

/**
 * Outbound URL and IP validation, mirroring omni-ai/app/net.py.
 *
 * - checkPublicHttps validates admin-supplied URLs at save time (https + public IP).
 * - PublicOnlyHttpClient resolves DNS once per call, refuses any non-public address,
 *   pins the checked IP while preserving Host and TLS SNI, refuses redirects, and
 *   enforces a 10 s timeout and 1 MB response cap.
 */

export const UNRESOLVED_MESSAGE = 'The address could not be resolved';
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;

export type DnsResolver = (hostname: string) => Promise<string[]>;

export class PublicUrlError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = 'PublicUrlError';
    this.statusCode = statusCode;
  }
}

function parseIpv4Part(part: string): number | null {
  if (/^0x[0-9a-f]+$/i.test(part)) {
    return Number.parseInt(part.slice(2), 16);
  }
  if (/^0[0-7]+$/.test(part)) {
    return Number.parseInt(part, 8);
  }
  if (/^[0-9]+$/.test(part)) {
    return Number.parseInt(part, 10);
  }
  return null;
}

function ipv4IntToString(val: number): string {
  return [
    (val >>> 24) & 0xff,
    (val >>> 16) & 0xff,
    (val >>> 8) & 0xff,
    val & 0xff,
  ].join('.');
}

/**
 * Parses standard IPv4/IPv6 literals as well as inet_aton-style short/hex/octal
 * IPv4 forms (e.g. "127.1", "0x7f.1", "10.1").
 */
export function parseIpLiteral(host: string): string | null {
  const stripped = host.trim().replace(/^\[|\]$/g, '');
  if (!stripped) return null;

  const zoneIdx = stripped.indexOf('%');
  const clean = zoneIdx >= 0 ? stripped.slice(0, zoneIdx) : stripped;

  if (isIP(clean) !== 0) {
    return clean.toLowerCase();
  }

  // inet_aton-style 1..4 part IPv4
  const parts = clean.split('.');
  if (parts.length >= 1 && parts.length <= 4) {
    const nums: number[] = [];
    for (const part of parts) {
      const n = parseIpv4Part(part);
      if (n === null || !Number.isFinite(n) || n < 0) return null;
      nums.push(n);
    }
    let val = 0;
    if (nums.length === 1) {
      if (nums[0] > 0xffffffff) return null;
      val = nums[0];
    } else if (nums.length === 2) {
      if (nums[0] > 0xff || nums[1] > 0xffffff) return null;
      val = (nums[0] << 24) | nums[1];
    } else if (nums.length === 3) {
      if (nums[0] > 0xff || nums[1] > 0xff || nums[2] > 0xffff) return null;
      val = (nums[0] << 24) | (nums[1] << 16) | nums[2];
    } else {
      if (nums.some((n) => n > 0xff)) return null;
      val = (nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3];
    }
    return ipv4IntToString(val >>> 0);
  }

  return null;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^[0-9]+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

function isPublicIpv4(ip: string): boolean {
  const n = ipv4ToUint32(ip);
  if (n === null) return false;
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;

  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return false; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return true;
}

function expandIpv6(ip: string): number[] | null {
  const zoneIdx = ip.indexOf('%');
  const clean = (zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip).toLowerCase();

  // Handle embedded IPv4 suffix (e.g. ::ffff:10.0.0.1)
  let normalized = clean;
  const lastColon = clean.lastIndexOf(':');
  if (lastColon >= 0 && clean.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4ToUint32(clean.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;

  const full = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(Number.parseInt(g, 16));
  }
  return groups;
}

export function isPublicIp(address: string): boolean {
  const clean = address.trim().replace(/^\[|\]$/g, '');
  const kind = isIP(clean);
  if (kind === 4) {
    return isPublicIpv4(clean);
  }
  if (kind !== 6) {
    return false;
  }

  const g = expandIpv6(clean);
  if (!g) return false;

  // IPv4-mapped ::ffff:0:0/96 -> delegate to IPv4 public check
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0xffff) {
    const v4 = ((g[6] << 16) | g[7]) >>> 0;
    return isPublicIpv4(ipv4IntToString(v4));
  }

  // Allowlist: only Global Unicast 2000::/3 (first 3 bits === 001 -> 0x2000..0x3fff)
  // This automatically rejects ::/96, ::1, ::ffff:0:0:0/96, 64:ff9b::/96, 64:ff9b:1::/48,
  // 100::/64, fc00::/7, fe80::/10, fec0::/10, ff00::/8, etc.
  if ((g[0] & 0xe000) !== 0x2000) {
    return false;
  }

  // Exclude 2001::/23 (IETF protocol assignments: Teredo 2001::/32, benchmarking 2001:2::/48, etc.)
  if (g[0] === 0x2001 && (g[1] & 0xfe00) === 0x0000) {
    return false;
  }

  // Exclude 2001:db8::/32 (documentation)
  if (g[0] === 0x2001 && g[1] === 0x0db8) {
    return false;
  }

  // Exclude 2002::/16 (6to4 tunnel)
  if (g[0] === 0x2002) {
    return false;
  }

  return true;
}

export function isLocalName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, '');
  return (
    name === 'localhost' ||
    !name.includes('.') ||
    name.endsWith('.local') ||
    name.endsWith('.internal') ||
    name.endsWith('.localhost')
  );
}

async function defaultResolver(hostname: string): Promise<string[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new Error(UNRESOLVED_MESSAGE);
  }
  return records.map((r) => r.address);
}

export interface CheckPublicHttpsOptions {
  production: boolean;
  label?: string;
  resolver?: DnsResolver;
}

export async function checkPublicHttps(
  url: string | null | undefined,
  options: CheckPublicHttpsOptions,
): Promise<void> {
  if (!url || !options.production) {
    return;
  }
  const label = options.label ?? 'Base URL';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PublicUrlError(`${label} must use https`, 422);
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || !host) {
    throw new PublicUrlError(`${label} must use https`, 422);
  }

  const literal = parseIpLiteral(host);
  let isPublic: boolean;
  if (literal !== null) {
    isPublic = isPublicIp(literal);
  } else if (isLocalName(host)) {
    isPublic = false;
  } else {
    const resolver = options.resolver ?? defaultResolver;
    let addresses: string[];
    try {
      addresses = await resolver(host.replace(/\.+$/, ''));
    } catch {
      throw new PublicUrlError(UNRESOLVED_MESSAGE, 422);
    }
    if (addresses.length === 0) {
      throw new PublicUrlError(UNRESOLVED_MESSAGE, 422);
    }
    isPublic = addresses.every((ip) => isPublicIp(ip));
  }

  if (!isPublic) {
    throw new PublicUrlError(`${label} must be a public https address`, 422);
  }
}

export interface PinnedTransportRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  pinnedIp: string;
  hostHeader: string;
  sniHostname?: string;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface PublicHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export type PinnedTransport = (req: PinnedTransportRequest) => Promise<PublicHttpResponse>;

export interface PublicOnlyHttpClientOptions {
  resolver?: DnsResolver;
  transport?: PinnedTransport;
  timeoutMs?: number;
  maxResponseBytes?: number;
  requireHttps?: boolean;
}

function sanitizeHeaders(
  input: Record<string, string>,
  hostHeader: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (k.toLowerCase() !== 'host') {
      out[k] = v;
    }
  }
  out['host'] = hostHeader;
  return out;
}

async function defaultPinnedTransport(req: PinnedTransportRequest): Promise<PublicHttpResponse> {
  const family = isIP(req.pinnedIp) === 6 ? 6 : 4;
  const agent = new Agent({
    connectTimeout: req.timeoutMs,
    connect: {
      servername: req.sniHostname,
      lookup: (_hostname, opts, cb) => {
        if (opts && opts.all) {
          cb(null, [{ address: req.pinnedIp, family }]);
        } else {
          cb(null, req.pinnedIp, family);
        }
      },
    },
  });

  let aborted = false;
  try {
    const res = await undiciRequest(req.url.toString(), {
      method: req.method as Dispatcher.HttpMethod,
      headers: sanitizeHeaders(req.headers, req.hostHeader),
      body: req.body,
      dispatcher: agent,
      maxRedirections: 0,
      headersTimeout: req.timeoutMs,
      bodyTimeout: req.timeoutMs,
      signal: AbortSignal.timeout(req.timeoutMs),
    });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      totalBytes += buf.length;
      if (totalBytes > req.maxResponseBytes) {
        aborted = true;
        res.body.destroy();
        throw new PublicUrlError('Response exceeded maximum allowed size', 502);
      }
      chunks.push(buf);
    }

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) {
      if (typeof v === 'string') {
        headers[k.toLowerCase()] = v;
      } else if (Array.isArray(v)) {
        headers[k.toLowerCase()] = v.join(', ');
      }
    }

    return {
      status: res.statusCode,
      headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
  } catch (err) {
    aborted = true;
    throw err;
  } finally {
    if (aborted) {
      await agent.destroy();
    } else {
      await agent.close();
    }
  }
}

export class PublicOnlyHttpClient {
  private readonly resolver: DnsResolver;
  private readonly transport: PinnedTransport;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly requireHttps: boolean;

  constructor(options: PublicOnlyHttpClientOptions = {}) {
    this.resolver = options.resolver ?? defaultResolver;
    this.transport = options.transport ?? defaultPinnedTransport;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.requireHttps = options.requireHttps ?? false;
  }

  async request(
    rawUrl: string,
    init: { method?: string; headers?: Record<string, string>; body?: string } = {},
  ): Promise<PublicHttpResponse> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new PublicUrlError('Invalid URL', 422);
    }

    if (this.requireHttps && parsed.protocol !== 'https:') {
      throw new PublicUrlError('URL must use https', 422);
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new PublicUrlError('Unsupported URL scheme', 422);
    }

    const host = parsed.hostname.toLowerCase();
    const literal = parseIpLiteral(host);
    let addresses: string[];

    if (literal !== null) {
      addresses = [literal];
    } else if (isLocalName(host)) {
      throw new PublicUrlError('The address is not a public address', 422);
    } else {
      try {
        addresses = await this.resolver(host.replace(/\.+$/, ''));
      } catch {
        throw new PublicUrlError(UNRESOLVED_MESSAGE, 502);
      }
    }

    if (addresses.length === 0 || !addresses.every((ip) => isPublicIp(ip))) {
      throw new PublicUrlError('The address is not a public address', 422);
    }

    const pinnedIp = addresses[0];
    const sniHostname = parsed.protocol === 'https:' && literal === null ? host : undefined;

    return this.transport({
      url: parsed,
      method: (init.method ?? 'GET').toUpperCase(),
      headers: init.headers ?? {},
      body: init.body,
      pinnedIp,
      hostHeader: parsed.host,
      sniHostname,
      timeoutMs: this.timeoutMs,
      maxResponseBytes: this.maxResponseBytes,
    });
  }
}
