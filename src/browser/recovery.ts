import { UrlPolicyError } from '../security/urlPolicy.js';
import { InvalidElementIndexError, StaleObservationError } from './observer.js';

export interface RetryOptions<T> {
  actionName: string;
  maxRetries: number;
  baseDelayMs: number;
  isDestructiveOrExternal?: boolean;
  signal?: AbortSignal;
  onRetry?: (attempt: number, error: Error, delayMs: number) => Promise<void> | void;
  fn: () => Promise<T>;
}

export interface RetryOutcome<T> {
  value: T;
  retryCount: number;
  retryReasons: string[];
}

/**
 * Determines whether an error is a transient navigation, network, or
 * detached-element failure safe for bounded retry.
 */
export function isTransientError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;

  // Never retry policy, validation, cancellation, or stale observation errors
  if (
    err instanceof UrlPolicyError ||
    err instanceof StaleObservationError ||
    err instanceof InvalidElementIndexError ||
    err.name === 'TaskCancelledError' ||
    err.name === 'ZodError'
  ) {
    return false;
  }

  const msg = err.message.toLowerCase();
  if (
    msg.includes('accessdenied') ||
    msg.includes('permission') ||
    msg.includes('blocked') ||
    msg.includes('invalid url')
  ) {
    return false;
  }

  if (err.name === 'TimeoutError' || msg.includes('timeout')) {
    return true;
  }

  if (
    msg.includes('net::err_') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    msg.includes('element is not attached to the dom') ||
    msg.includes('execution context was destroyed') ||
    msg.includes('frame was detached')
  ) {
    return true;
  }

  return false;
}

/**
 * Executes an operation with conservative bounded exponential backoff retries.
 * Never retries security rejections, invalid inputs, cancellations, or
 * destructive/external actions.
 */
export async function withBoundedRetry<T>(options: RetryOptions<T>): Promise<RetryOutcome<T>> {
  const effectiveMax = options.isDestructiveOrExternal ? 0 : Math.max(0, options.maxRetries);
  const retryReasons: string[] = [];

  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Operation cancelled');
    }

    try {
      const value = await options.fn();
      return { value, retryCount: attempt, retryReasons };
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (attempt >= effectiveMax || !isTransientError(error)) {
        throw error;
      }

      const delayMs = options.baseDelayMs * Math.pow(2, attempt);
      retryReasons.push(`attempt ${attempt + 1}: ${error.message}`);
      await options.onRetry?.(attempt + 1, error, delayMs);
      await abortableDelay(delayMs, options.signal);
    }
  }
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error('Operation cancelled')
    );
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('Operation cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
