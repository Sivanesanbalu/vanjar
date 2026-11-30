import { afterEach, describe, expect, it } from 'vitest';
import { VanjarBridgeServer } from '../../src/bridge/bridgeServer.js';
import { BrowserActions } from '../../src/browser/actions.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { VanjarEventBus } from '../../src/events/eventBus.js';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import { ApprovalManager } from '../../src/tasks/approvalManager.js';
import { TaskManager } from '../../src/tasks/taskManager.js';
import { Logger } from '../../src/utils/logger.js';

function createTestBridge(rateLimitPerMinute = 60) {
  const config = loadConfig({ VANJAR_LOG_LEVEL: 'error', VANJAR_BRIDGE_ENABLED: 'false' });
  const logger = new Logger('error');
  const eventBus = new VanjarEventBus();
  const sessionManager = new BrowserSessionManager(config, logger, eventBus);
  const history = new ActionHistory(50);
  const taskManager = new TaskManager(history, undefined, eventBus);
  const approvalManager = new ApprovalManager();
  const actions = new BrowserActions(
    sessionManager,
    config,
    logger,
    history,
    taskManager,
    approvalManager,
    eventBus
  );

  const bridge = new VanjarBridgeServer(
    { taskManager, sessionManager, approvalManager, history, actions, eventBus, logger },
    { port: 0, allowedOrigins: [], rateLimitPerMinute, writeStateFile: false }
  );
  return { bridge, taskManager };
}

describe('VanjarBridgeServer security', () => {
  const bridges: VanjarBridgeServer[] = [];

  afterEach(async () => {
    while (bridges.length > 0) {
      await bridges.pop()!.stop();
    }
  });

  it('binds to 127.0.0.1, requires Bearer auth, and enforces single-use pairing', async () => {
    const { bridge } = createTestBridge();
    bridges.push(bridge);
    const { port } = await bridge.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Unauthenticated health is minimal
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);

    // Unauthenticated /api/overview fails with 401
    const unauth = await fetch(`${baseUrl}/api/overview`);
    expect(unauth.status).toBe(401);

    // Invalid pairing code fails
    const badPair = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'WRONG' }),
    });
    expect(badPair.status).toBe(401);

    // Valid pairing code succeeds once
    const goodPair = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: bridge.currentPairingCode }),
    });
    expect(goodPair.status).toBe(200);
    const { token } = (await goodPair.json()) as { token: string };
    expect(token).toBe(bridge.token);

    // Reuse of pairing code fails
    const reusePair = await fetch(`${baseUrl}/api/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: bridge.currentPairingCode }),
    });
    expect(reusePair.status).toBe(401);
  });

  it('blocks website origins, enforces strict extension CORS, and requires CSRF header on POST', async () => {
    const { bridge, taskManager } = createTestBridge();
    bridges.push(bridge);
    const { port } = await bridge.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const task = taskManager.createTask({ description: 'Security test' });

    // Website origin rejected with 403
    const evilRes = await fetch(`${baseUrl}/api/overview`, {
      headers: {
        Origin: 'https://evil-website.example',
        Authorization: `Bearer ${bridge.token}`,
      },
    });
    expect(evilRes.status).toBe(403);
    expect(evilRes.headers.get('access-control-allow-origin')).toBeNull();

    // Valid chrome-extension origin allowed with exact origin (never *)
    const extOrigin = 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const extRes = await fetch(`${baseUrl}/api/overview`, {
      headers: {
        Origin: extOrigin,
        Authorization: `Bearer ${bridge.token}`,
      },
    });
    expect(extRes.status).toBe(200);
    expect(extRes.headers.get('access-control-allow-origin')).toBe(extOrigin);

    // Missing X-Vanjar-Client CSRF header on POST -> 403
    const noCsrf = await fetch(`${baseUrl}/api/tasks/${task.taskId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(noCsrf.status).toBe(403);
  });

  it('enforces Zod validation (400), body size limit (413), and rate limit (429)', async () => {
    const { bridge, taskManager } = createTestBridge(2);
    bridges.push(bridge);
    const { port } = await bridge.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const task = taskManager.createTask({ description: 'Bounds test' });

    // Oversized body (>32KB) -> 413
    const bigRes = await fetch(`${baseUrl}/api/tasks/${task.taskId}/pause`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify({ reason: 'x'.repeat(40_000) }),
    });
    expect(bigRes.status).toBe(413);

    // Invalid Zod schema -> 400
    const badSchema = await fetch(`${baseUrl}/api/tasks/${task.taskId}/pause`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify({ category: 'not_a_valid_category' }),
    });
    expect(badSchema.status).toBe(400);

    // 3rd POST within window -> 429 (limit = 2)
    const rateLimited = await fetch(`${baseUrl}/api/tasks/${task.taskId}/cancel`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bridge.token}`,
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify({}),
    });
    expect(rateLimited.status).toBe(429);
  });
});
