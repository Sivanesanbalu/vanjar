import { describe, expect, it } from 'vitest';
import {
  isPrivateIp,
  UrlPolicyError,
  validateNavigationUrl,
  validateUrlSyntaxAndHost,
  type UrlPolicyOptions,
} from '../../src/security/urlPolicy.js';

const defaultPolicy: UrlPolicyOptions = {
  allowLocalhost: false,
  allowedHosts: [],
  blockedHosts: ['evil.example'],
};

describe('urlPolicy', () => {
  it('allows valid http and https public URLs', () => {
    expect(validateUrlSyntaxAndHost('https://example.com/path?q=1', defaultPolicy).hostname).toBe(
      'example.com'
    );
    expect(validateUrlSyntaxAndHost('http://iana.org', defaultPolicy).protocol).toBe('http:');
  });

  it('blocks disallowed URL schemes', () => {
    for (const bad of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.com/file',
      'about:blank',
    ]) {
      expect(() => validateUrlSyntaxAndHost(bad, defaultPolicy)).toThrowError(UrlPolicyError);
    }
  });

  it('blocks localhost and private/loopback/metadata IPs by default', () => {
    for (const url of [
      'http://localhost:3000',
      'http://127.0.0.1:8080',
      'http://10.0.0.1',
      'http://172.16.5.4',
      'http://192.168.1.1',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:8080',
      'http://[::ffff:127.0.0.1]/',
    ]) {
      expect(() => validateUrlSyntaxAndHost(url, defaultPolicy)).toThrowError(UrlPolicyError);
    }
  });

  it('identifies private IPv4 and IPv6 addresses', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.20.30.40')).toBe(true);
    expect(isPrivateIp('192.168.0.10')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('fe80::1')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('93.184.216.34')).toBe(false);
    expect(isPrivateIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });

  it('blocks domains whose DNS resolves to a private IP (SSRF protection)', async () => {
    await expect(
      validateNavigationUrl('https://rebind.example.com', defaultPolicy, async () => [
        { address: '127.0.0.1', family: 4 },
      ])
    ).rejects.toThrowError(/SSRF policy/);
  });

  it('allows localhost when explicitly enabled', async () => {
    const devPolicy: UrlPolicyOptions = {
      allowLocalhost: true,
      allowedHosts: [],
      blockedHosts: [],
    };
    const parsed = await validateNavigationUrl('http://127.0.0.1:4321/test', devPolicy);
    expect(parsed.hostname).toBe('127.0.0.1');
  });

  it('blocks explicitly blocked hosts', () => {
    expect(() =>
      validateUrlSyntaxAndHost('https://evil.example/login', defaultPolicy)
    ).toThrowError(/explicitly blocked/);
  });
});
