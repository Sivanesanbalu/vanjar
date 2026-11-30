import { describe, expect, it } from 'vitest';
import {
  isSensitiveFieldHint,
  maskIfSensitive,
  redactSecrets,
  sanitizeLogMeta,
} from '../../src/security/redaction.js';

describe('redaction', () => {
  it('detects sensitive field hints', () => {
    expect(isSensitiveFieldHint('input[name="password"]')).toBe(true);
    expect(isSensitiveFieldHint('api_key')).toBe(true);
    expect(isSensitiveFieldHint('cvv')).toBe(true);
    expect(isSensitiveFieldHint('search_query')).toBe(false);
  });

  it('redacts tokens and JWTs from strings', () => {
    const raw =
      'Authorization: Bearer abc123.def456 token=supersecret123 jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const scrubbed = redactSecrets(raw);
    expect(scrubbed).not.toContain('abc123.def456');
    expect(scrubbed).not.toContain('supersecret123');
    expect(scrubbed).toContain('[REDACTED]');
    expect(scrubbed).toContain('[REDACTED_JWT]');
  });

  it('masks sensitive field values', () => {
    const masked = maskIfSensitive('my-secret-pass', 'input[type="password"]');
    expect(masked.isSensitive).toBe(true);
    expect(masked.displayValue).toBe('[REDACTED]');

    const normal = maskIfSensitive('playwright mcp', '#search');
    expect(normal.isSensitive).toBe(false);
    expect(normal.displayValue).toBe('playwright mcp');
  });

  it('sanitizes nested log metadata', () => {
    const out = sanitizeLogMeta({
      selector: '#login',
      password: 'hunter2',
      nested: { apiKey: 'sk-12345678901234567890' },
    }) as Record<string, unknown>;
    expect(out.password).toBe('[REDACTED]');
    expect((out.nested as Record<string, unknown>).apiKey).toBe('[REDACTED]');
    expect(out.selector).toBe('#login');
  });
});
