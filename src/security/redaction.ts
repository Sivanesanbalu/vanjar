const SENSITIVE_FIELD_PATTERNS = [
  /pass(word|wd|code|phrase)?/i,
  /secret/i,
  /token/i,
  /api[-_]?key/i,
  /auth(orization)?/i,
  /bearer/i,
  /cookie/i,
  /session[-_]?(token|key|secret|cookie|data)/i,
  /credential/i,
  /cvv|cvc/i,
  /ssn|social[-_]?security/i,
  /card[-_]?number|credit[-_]?card|cc[-_]?num/i,
  /\bpin\b/i,
  /\botp\b/i,
  /private[-_]?key/i,
];

const SECRET_VALUE_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  {
    pattern: /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: 'Bearer [REDACTED]',
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    pattern: /\b(?:sk|pk|rk|ak|ghp|gho|ghu|ghs|xoxb|xoxp|AIza)[-_A-Za-z0-9]{12,}\b/g,
    replacement: '[REDACTED_TOKEN]',
  },
  {
    pattern: /(password|passwd|secret|token|api_key|apikey|authorization|cookie)\s*[:=]\s*["']?([^\s"',;}{]+)["']?/gi,
    replacement: '$1=[REDACTED]',
  },
];

/**
 * Checks whether a selector, field label, or attribute name looks sensitive.
 */
export function isSensitiveFieldHint(hint: string | undefined): boolean {
  if (!hint) return false;
  return SENSITIVE_FIELD_PATTERNS.some((re) => re.test(hint));
}

/**
 * Scrubs common secret/token/credential patterns from text before returning or logging.
 */
export function redactSecrets(input: string): string {
  let result = input;
  for (const { pattern, replacement } of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

/**
 * Masks an input value if it targets a sensitive field.
 */
export function maskIfSensitive(
  value: string,
  ...hints: Array<string | undefined>
): { displayValue: string; isSensitive: boolean } {
  const sensitive = hints.some((h) => isSensitiveFieldHint(h));
  if (sensitive) {
    return { displayValue: '[REDACTED]', isSensitive: true };
  }
  return { displayValue: redactSecrets(value), isSensitive: false };
}

/**
 * Recursively redacts sensitive keys in structured log metadata.
 */
export function sanitizeLogMeta(meta: unknown): unknown {
  if (meta === null || meta === undefined) return meta;
  if (typeof meta === 'string') return redactSecrets(meta);
  if (typeof meta !== 'object') return meta;
  if (Array.isArray(meta)) return meta.map((item) => sanitizeLogMeta(item));

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(meta as Record<string, unknown>)) {
    if (isSensitiveFieldHint(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = sanitizeLogMeta(val);
    }
  }
  return out;
}
