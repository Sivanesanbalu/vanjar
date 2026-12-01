import { describe, expect, it } from 'vitest';
import {
  assertConnectedAddressAllowed,
  createCachedLookup,
  isPrivateIp,
  parseIPv6,
  UrlPolicyError,
  type UrlPolicyOptions,
} from '../../src/security/urlPolicy.js';

const policy: UrlPolicyOptions = { allowLocalhost: false, allowedHosts: [], blockedHosts: [] };

describe('IPv6 transition and reserved ranges', () => {
  it.each([
    ['64:ff9b::a9fe:a9fe', 'NAT64 to 169.254.169.254 (cloud metadata)'],
    ['64:ff9b::169.254.169.254', 'NAT64 with dotted IPv4 tail'],
    ['64:ff9b:1::1', 'local-use NAT64'],
    ['2002:c0a8:0101::1', '6to4 wrapping 192.168.1.1'],
    ['2002:7f00:0001::', '6to4 wrapping 127.0.0.1'],
    ['2001:0:4136:e378::1', 'Teredo'],
    ['2001:db8::1', 'documentation'],
    ['0:0:0:0:0:ffff:7f00:1', 'expanded IPv4-mapped loopback'],
    ['::127.0.0.1', 'IPv4-compatible loopback'],
    ['ff02::1', 'multicast'],
    ['fec0::1', 'site-local'],
    ['100::1', 'discard prefix'],
  ])('blocks %s (%s)', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it.each([
    ['64:ff9b::808:808', 'NAT64 to public 8.8.8.8'],
    ['2002:0808:0808::1', '6to4 wrapping public 8.8.8.8'],
    ['2606:4700:4700::1111', 'public Cloudflare DNS'],
    ['::ffff:8.8.8.8', 'IPv4-mapped public'],
  ])('allows %s (%s)', (ip) => {
    expect(isPrivateIp(ip)).toBe(false);
  });

  it.each(['192.0.2.1', '198.51.100.7', '203.0.113.9', '192.88.99.1'])(
    'blocks reserved IPv4 %s',
    (ip) => {
      expect(isPrivateIp(ip)).toBe(true);
    }
  );

  it('parses IPv6 into 16 bytes and rejects garbage', () => {
    expect(parseIPv6('::1')).toEqual([...new Array(15).fill(0), 1]);
    expect(parseIPv6('[::ffff:1.2.3.4]')?.slice(10)).toEqual([0xff, 0xff, 1, 2, 3, 4]);
    expect(parseIPv6('not-an-ip')).toBeNull();
  });
});

describe('assertConnectedAddressAllowed (DNS rebinding check)', () => {
  it('throws when a public hostname was actually served from a private IP', () => {
    expect(() =>
      assertConnectedAddressAllowed('https://rebind.example/', '127.0.0.1', policy)
    ).toThrowError(UrlPolicyError);
    expect(() =>
      assertConnectedAddressAllowed('https://rebind.example/', '[::1]', policy)
    ).toThrowError(UrlPolicyError);
  });

  it('allows public IPs, unknown addresses, and explicitly allowed hosts', () => {
    expect(() =>
      assertConnectedAddressAllowed('https://example.com/', '93.184.216.34', policy)
    ).not.toThrow();
    expect(() => assertConnectedAddressAllowed('https://example.com/', null, policy)).not.toThrow();
    expect(() =>
      assertConnectedAddressAllowed('https://intranet.test/', '10.0.0.5', {
        ...policy,
        allowedHosts: ['intranet.test'],
      })
    ).not.toThrow();
  });
});

describe('createCachedLookup', () => {
  it('caches per host until the TTL expires', async () => {
    let calls = 0;
    const lookup = createCachedLookup(60_000, async () => {
      calls++;
      return [{ address: '93.184.216.34', family: 4 }];
    });
    await lookup('a.example');
    await lookup('a.example');
    await lookup('b.example');
    expect(calls).toBe(2);
  });
});
