import crypto from 'node:crypto';
import type http from 'node:http';

const CHROME_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;

export function generateBridgeToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function generatePairingCode(): string {
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractBearerToken(req: http.IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

/**
 * Validates request Origin against strict Chrome Extension rules.
 * Rejects any http://, https://, file://, or null origin so websites
 * cannot call the local bridge.
 */
export function validateBridgeOrigin(
  origin: string | undefined,
  allowedOrigins: string[]
): { allowed: boolean; corsOrigin: string | null } {
  if (!origin) {
    // Requests without an Origin header (e.g. non-browser/extension background or test client)
    // still require Bearer token authentication.
    return { allowed: true, corsOrigin: null };
  }

  const normalized = origin.trim().toLowerCase();
  if (allowedOrigins.length > 0) {
    const match = allowedOrigins.includes(normalized);
    return { allowed: match, corsOrigin: match ? origin : null };
  }

  const isValidExt = CHROME_EXTENSION_ORIGIN_RE.test(normalized);
  return { allowed: isValidExt, corsOrigin: isValidExt ? origin : null };
}

export class SlidingWindowRateLimiter {
  private readonly timestamps: number[] = [];

  constructor(
    private readonly maxRequests: number = 60,
    private readonly windowMs: number = 60_000
  ) {}

  allow(): boolean {
    const now = Date.now();
    while (this.timestamps.length > 0 && now - this.timestamps[0]! >= this.windowMs) {
      this.timestamps.shift();
    }
    if (this.timestamps.length >= this.maxRequests) {
      return false;
    }
    this.timestamps.push(now);
    return true;
  }
}

export function maskIdForDisplay(id: string): string {
  if (id === 'default' || id.length <= 10) return id;
  return `${id.slice(0, 8)}…${id.slice(-3)}`;
}
