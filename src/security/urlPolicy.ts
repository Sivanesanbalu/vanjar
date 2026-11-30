import dns from 'node:dns/promises';
import net from 'node:net';

export interface UrlPolicyOptions {
  allowLocalhost: boolean;
  allowedHosts: string[];
  blockedHosts: string[];
}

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
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // Multicast & reserved

  return false;
}

/**
 * Checks whether an IPv6 address belongs to loopback, unspecified, ULA,
 * link-local, or IPv4-mapped private IPv4 ranges.
 */
export function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0] ?? '';
  if (normalized === '::' || normalized === '::1') return true;

  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1
  if (normalized.startsWith('::ffff:')) {
    const rest = normalized.slice('::ffff:'.length);
    if (net.isIPv4(rest)) {
      return isPrivateOrReservedIPv4(rest);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIPv4(ipv4);
    }
  }

  // Unique local addresses fc00::/7 (fc00..fdff)
  if (/^f[cd][0-9a-f]{2}:/i.test(normalized) || /^f[cd][0-9a-f]{0,2}$/i.test(normalized)) {
    return true;
  }

  // Link-local fe80::/10 (fe80..febf)
  if (/^fe[89ab][0-9a-f]:/i.test(normalized)) {
    return true;
  }

  return false;
}

export function isPrivateIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIPv4(ip);
  if (version === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

function isHostExplicitlyAllowed(host: string, options: UrlPolicyOptions): boolean {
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
      `Access to localhost/local host "${host}" is blocked by default. Set WEBPILOT_ALLOW_LOCALHOST=true or WEBPILOT_ALLOWED_HOSTS to allow it.`,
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
  lookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (h) =>
    dns.lookup(h, { all: true })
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
