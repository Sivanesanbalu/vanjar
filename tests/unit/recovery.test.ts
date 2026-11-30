import { describe, expect, it, vi } from 'vitest';
import { InvalidElementIndexError, StaleObservationError } from '../../src/browser/observer.js';
import { isTransientError, withBoundedRetry } from '../../src/browser/recovery.js';
import { TaskCancelledError } from '../../src/browser/sessionManager.js';
import { UrlPolicyError } from '../../src/security/urlPolicy.js';

describe('recovery & bounded retry', () => {
  it('identifies transient vs non-retryable errors', () => {
    const timeoutErr = new Error('Navigation timeout of 15000ms exceeded');
    timeoutErr.name = 'TimeoutError';
    expect(isTransientError(timeoutErr)).toBe(true);
    expect(isTransientError(new Error('net::ERR_CONNECTION_RESET'))).toBe(true);
    expect(isTransientError(new Error('Element is not attached to the DOM'))).toBe(true);

    expect(isTransientError(new UrlPolicyError('blocked', 'DISALLOWED_SCHEME'))).toBe(false);
    expect(isTransientError(new StaleObservationError('stale'))).toBe(false);
    expect(isTransientError(new InvalidElementIndexError('bad index'))).toBe(false);
    expect(isTransientError(new TaskCancelledError())).toBe(false);
  });

  it('retries transient errors up to maxRetries and succeeds', async () => {
    let calls = 0;
    const onRetry = vi.fn();

    const outcome = await withBoundedRetry({
      actionName: 'browser_open',
      maxRetries: 2,
      baseDelayMs: 10,
      onRetry,
      fn: async () => {
        calls++;
        if (calls < 3) {
          const err = new Error('Timeout 5000ms exceeded');
          err.name = 'TimeoutError';
          throw err;
        }
        return 'ok';
      },
    });

    expect(outcome.value).toBe('ok');
    expect(outcome.retryCount).toBe(2);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('enforces maxRetries limit when transient errors persist', async () => {
    let calls = 0;
    await expect(
      withBoundedRetry({
        actionName: 'browser_open',
        maxRetries: 1,
        baseDelayMs: 10,
        fn: async () => {
          calls++;
          throw new Error('net::ERR_TIMED_OUT');
        },
      })
    ).rejects.toThrowError(/ERR_TIMED_OUT/);
    expect(calls).toBe(2);
  });

  it('never retries security errors or destructive/external actions', async () => {
    let secCalls = 0;
    await expect(
      withBoundedRetry({
        actionName: 'browser_open',
        maxRetries: 3,
        baseDelayMs: 10,
        fn: async () => {
          secCalls++;
          throw new UrlPolicyError('SSRF blocked', 'PRIVATE_NETWORK_BLOCKED');
        },
      })
    ).rejects.toThrowError(UrlPolicyError);
    expect(secCalls).toBe(1);

    let extCalls = 0;
    await expect(
      withBoundedRetry({
        actionName: 'external_submit',
        maxRetries: 3,
        baseDelayMs: 10,
        isDestructiveOrExternal: true,
        fn: async () => {
          extCalls++;
          throw new Error('Timeout 5000ms exceeded');
        },
      })
    ).rejects.toThrowError(/Timeout/);
    expect(extCalls).toBe(1);
  });
});
