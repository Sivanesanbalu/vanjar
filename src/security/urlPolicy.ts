import dns from 'node:dns/promises';
import net from 'node:net';

export interface UrlPolicyOptions {
  allowLocalhost: boolean;
  allowedHosts: string[];
  blockedHosts: string[];
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export class UrlPolicyError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'INVALID_URL'
      | 'DISALLOWED_SCHEME'
      | 'BLOCKED_HOST'
      | 'PRIVATE_NETWORK_BLOCKED'
      | 'DNS_RESOLUTION_FAILED'
  ) {
    super(message);
    this.name = 'UrlPolicyError';
  }
}

const ALLOWED_SCHEMES = new Set(['http:', 'https:']);

const LOCALHOST_NAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
]);

/**
 * Normalizes a hostname by lowercasing and stripping IPv6 brackets / trailing dots.
 */
export function normalizeHost(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host.endsWith('.')) {
    host = host.slice(0, -1);
  }
  return host;
}

/**
 * Checks whether an IPv4 address belongs to loopback, private, link-local,
 * carrier-grade NAT, unspecified, or reserved ranges.
 */
export function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];

  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && parts[2] === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 198 && b === 51 && parts[2] === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && parts[2] === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // Multicast & reserved

  return false;
}

/**
 * Parses an IPv6 address (optionally with an embedded IPv4 tail or zone id)
 * into 16 bytes. Returns null when the string is not valid IPv6.
 */
export function parseIPv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0] ?? '';
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  if (net.isIP(addr) !== 6) return null;

  let tail: number[] = [];
  const lastColon = addr.lastIndexOf(':');
  const lastPart = addr.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    const v4 = lastPart.split('.').map(Number);
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    let prefix = addr.slice(0, lastColon);
    // "::1.2.3.4" -> prefix ":" ; "a::1.2.3.4" -> "a:" : restore the "::".
    if (prefix.endsWith(':')) prefix += ':';
    addr = prefix;
  }

  const toGroups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((g) => parseInt(g, 16));
  let groups: number[];
  const want = 8 - tail.length;
  if (addr.includes('::')) {
    const [head = '', rest = ''] = addr.split('::');
    const h = toGroups(head);
    const r = toGroups(rest);
    groups = [...h, ...new Array(Math.max(0, want - h.length - r.length)).fill(0), ...r];
  } else {
    groups = toGroups(addr);
  }
  groups = [...groups, ...tail];
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) {
    return null;
  }
  return groups.flatMap((g) => [(g >> 8) & 0xff, g & 0xff]);
}

function ipv4FromBytes(b: number[], offset: number): string {
  return `${b[offset]}.${b[offset + 1]}.${b[offset + 2]}.${b[offset + 3]}`;
}

function allZero(b: number[], from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (b[i] !== 0) return false;
  return true;
}

/**
 * Checks whether an IPv6 address is loopback, unspecified, private, link-local,
 * multicast, documentation, or a transition address (IPv4-mapped/compatible,
 * NAT64, 6to4, Teredo) that could reach a private IPv4 host.
 */
export function isPrivateOrReservedIPv6(ip: string): boolean {
  const b = parseIPv6(ip);
  if (!b) return true;

  // ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped)
  if (allZero(b, 0, 12)) return isPrivateOrReservedIPv4(ipv4FromBytes(b, 12));
  if (allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) {
    return isPrivateOrReservedIPv4(ipv4FromBytes(b, 12));
  }
  // 64:ff9b::/96 NAT64 well-known prefix embeds an IPv4 address
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (allZero(b, 4, 12)) return isPrivateOrReservedIPv4(ipv4FromBytes(b, 12));
    return true; // 64:ff9b:1::/48 local-use NAT64 and other forms
  }
  // 2002::/16 6to4 embeds an IPv4 address in bytes 2..5
  if (b[0] === 0x20 && b[1] === 0x02) return isPrivateOrReservedIPv4(ipv4FromBytes(b, 2));
  // 2001::/32 Teredo (client IPv4 is obfuscated) and 2001:db8::/32 documentation
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  // 100::/64 discard
  if (b[0] === 0x01 && allZero(b, 1, 8)) return true;
  // fc00::/7 unique local
  if ((b[0]! & 0xfe) === 0xfc) return true;
  // fe80::/10 link-local and fec0::/10 deprecated site-local
  if (b[0] === 0xfe && (b[1]! & 0xc0) >= 0x80) return true;
  // ff00::/8 multicast
  if (b[0] === 0xff) return true;

  return false;
}

export function isPrivateIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIPv4(ip);
  if (version === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

export function isHostExplicitlyAllowed(host: string, options: UrlPolicyOptions): boolean {
  if (options.allowedHosts.includes(host)) return true;
  if (
    options.allowLocalhost &&
    (LOCALHOST_NAMES.has(host) || host === '127.0.0.1' || host === '::1')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates URL syntax, scheme, and host rules synchronously (used both for
 * initial validation and inside Playwright request interception).
 */
export function validateUrlSyntaxAndHost(rawUrl: string, options: UrlPolicyOptions): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UrlPolicyError(`Invalid URL: "${rawUrl}"`, 'INVALID_URL');
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new UrlPolicyError(
      `Blocked URL scheme "${parsed.protocol}". Only http:// and https:// are permitted.`,
      'DISALLOWED_SCHEME'
    );
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    throw new UrlPolicyError(`URL is missing a valid hostname: "${rawUrl}"`, 'INVALID_URL');
  }

  if (options.blockedHosts.includes(host)) {
    throw new UrlPolicyError(`Host "${host}" is explicitly blocked by policy.`, 'BLOCKED_HOST');
  }

  if (isHostExplicitlyAllowed(host, options)) {
    return parsed;
  }

  if (LOCALHOST_NAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new UrlPolicyError(
      `Access to localhost/local host "${host}" is blocked by default. Set VANJAR_ALLOW_LOCALHOST=true or VANJAR_ALLOWED_HOSTS to allow it.`,
      'PRIVATE_NETWORK_BLOCKED'
    );
  }

  if (net.isIP(host) !== 0 && isPrivateIp(host)) {
    throw new UrlPolicyError(
      `Access to private or loopback IP "${host}" is blocked by SSRF policy.`,
      'PRIVATE_NETWORK_BLOCKED'
    );
  }

  return parsed;
}

/**
 * Full pre-navigation validation including DNS resolution to prevent SSRF via
 * domains that resolve to private/loopback/metadata IPs.
 */
export async function validateNavigationUrl(
  rawUrl: string,
  options: UrlPolicyOptions,
  lookupFn: DnsLookupFn = (h) => dns.lookup(h, { all: true })
): Promise<URL> {
  const parsed = validateUrlSyntaxAndHost(rawUrl, options);
  const host = normalizeHost(parsed.hostname);

  if (isHostExplicitlyAllowed(host, options)) {
    return parsed;
  }

  // If host is already a public IP literal, syntax check already verified it.
  if (net.isIP(host) !== 0) {
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UrlPolicyError(
      `Could not resolve hostname "${host}": ${message}`,
      'DNS_RESOLUTION_FAILED'
    );
  }

  if (!records || records.length === 0) {
    throw new UrlPolicyError(
      `DNS lookup returned no addresses for "${host}".`,
      'DNS_RESOLUTION_FAILED'
    );
  }

  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new UrlPolicyError(
        `Host "${host}" resolved to private/loopback IP "${record.address}", which is blocked by SSRF policy.`,
        'PRIVATE_NETWORK_BLOCKED'
      );
    }
  }

  return parsed;
}

/**
 * Post-connection check against DNS rebinding: given the IP address the
 * browser actually connected to, throws if it is private/reserved and the
 * host was not explicitly allowed.
 */
export function assertConnectedAddressAllowed(
  rawUrl: string,
  connectedIp: string | null | undefined,
  options: UrlPolicyOptions
): void {
  if (!connectedIp) return;
  let host: string;
  try {
    host = normalizeHost(new URL(rawUrl).hostname);
  } catch {
    return;
  }
  if (isHostExplicitlyAllowed(host, options)) return;
  const ip = normalizeHost(connectedIp);
  if (isPrivateIp(ip)) {
    throw new UrlPolicyError(
      `Host "${host}" was served from private/loopback IP "${ip}" (possible DNS rebinding); blocked by SSRF policy.`,
      'PRIVATE_NETWORK_BLOCKED'
    );
  }
}

/**
 * Wraps a DNS lookup with a short per-host cache so subresource checks do not
 * add a DNS round-trip for every image or script on a page.
 */
export function createCachedLookup(
  ttlMs = 30_000,
  lookupFn: DnsLookupFn = (h) => dns.lookup(h, { all: true })
): DnsLookupFn {
  const cache = new Map<string, { expires: number; records: Array<{ address: string; family: number }> }>();
  return async (hostname: string) => {
    const now = Date.now();
    const hit = cache.get(hostname);
    if (hit && hit.expires > now) return hit.records;
    const records = await lookupFn(hostname);
    if (cache.size > 500) cache.clear();
    cache.set(hostname, { expires: now + ttlMs, records });
    return records;
  };
}
