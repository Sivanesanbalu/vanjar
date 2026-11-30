import { describe, expect, it, vi } from 'vitest';
import { BridgeApiError, VanjarBridgeClient } from '../../extension/src/services/bridgeClient.js';

describe('VanjarBridgeClient (Extension service)', () => {
  it('pairs, fetches overview/tasks/approvals/sessions, and executes controls', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/pair')) {
        return new Response(JSON.stringify({ paired: true, token: 'tok_abc' }), { status: 200 });
      }
      if (url.endsWith('/api/overview')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok_abc');
        return new Response(
          JSON.stringify({
            bridgeStatus: 'connected',
            mcpStatus: 'running',
            activeTaskCount: 1,
            activeSessionCount: 1,
            pendingApprovalCount: 1,
            recentTasks: [],
            recentActivity: [],
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/approvals/apr_1/approve')) {
        expect((init?.headers as Record<string, string>)['X-Vanjar-Client']).toBe('extension');
        return new Response(JSON.stringify({ approved: true, executed: true }), { status: 200 });
      }
      if (url.endsWith('/api/tasks/task_1/cancel')) {
        return new Response(JSON.stringify({ taskId: 'task_1', status: 'cancelled' }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Not found', code: 'NOT_FOUND' }), { status: 404 });
    });

    const client = new VanjarBridgeClient(
      { baseUrl: 'http://127.0.0.1:47821', token: '' },
      fetchMock as unknown as typeof fetch
    );

    const token = await client.pair('PAIR123');
    expect(token).toBe('tok_abc');

    const overview = await client.getOverview();
    expect(overview.activeTaskCount).toBe(1);

    const approveRes = await client.approveAction('apr_1');
    expect(approveRes.executed).toBe(true);

    const cancelRes = await client.cancelTask('task_1');
    expect(cancelRes.status).toBe('cancelled');
  });

  it('surfaces auth errors cleanly as BridgeApiError', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'Unauthorized', code: 'UNAUTHORIZED' }), {
        status: 401,
      });
    });
    const client = new VanjarBridgeClient(
      { baseUrl: 'http://127.0.0.1:47821', token: 'bad' },
      fetchMock as unknown as typeof fetch
    );

    await expect(client.getOverview()).rejects.toThrowError(BridgeApiError);
  });
});
