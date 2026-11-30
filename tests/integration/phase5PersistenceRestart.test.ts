import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VanjarBridgeClient } from '../../extension/src/services/bridgeClient.js';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer } from '../../src/server.js';

let fixtureServer: http.Server;
let fixtureUrl: string;
let homeDir: string;

beforeAll(async () => {
  homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-p5-restart-'));
  fixtureServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html><head><title>Restart Fixture</title></head><body><h1>OK</h1><button id="submit-btn">Submit</button></body></html>');
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = fixtureServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  fixtureUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
  await fs.rm(homeDir, { recursive: true, force: true });
});

describe('Phase 5 Integration: Persistence, Restart Recovery & 100-Task Load', () => {
  it('persists completed tasks, reconciles interrupted tasks, invalidates approvals, and marks dead sessions unavailable', async () => {
    const config1 = loadConfig({
      VANJAR_HOME_DIR: homeDir,
      VANJAR_HEADLESS: 'true',
      VANJAR_ALLOW_LOCALHOST: 'true',
      VANJAR_LOG_LEVEL: 'error',
      VANJAR_BRIDGE_ENABLED: 'true',
      VANJAR_BRIDGE_PORT: '0',
      VANJAR_MAX_ACTIVE_TASKS: '100',
    });

    const ctx1 = createVanjarServer(config1);
    await ctx1.startBridge();

    const sess = await ctx1.sessionManager.createSession({ name: 'p5-sess', makeDefault: true });

    // 1. Completed task with plan, observation, verification, and report
    const completedTask = ctx1.taskManager.createTask({
      description: 'Complete navigation & verify',
      sessionId: sess.sessionId,
    });
    await ctx1.actions.open({
      url: fixtureUrl,
      session_id: sess.sessionId,
      task_id: completedTask.taskId,
    });
    const ver = await ctx1.actions.verify({
      expectedTitleContains: 'Restart Fixture',
      session_id: sess.sessionId,
      task_id: completedTask.taskId,
    });
    expect(ver.status).toBe('verified');
    ctx1.taskManager.controlTask(completedTask.taskId, 'complete');
    ctx1.taskManager.buildSummaryAndReport(completedTask.taskId);

    // 2. Interrupted task left waiting_for_approval with pending approval
    const interruptedTask = ctx1.taskManager.createTask({
      description: 'Pending approval before crash',
      sessionId: sess.sessionId,
    });
    const prop = await ctx1.actions.proposeAction({
      task_id: interruptedTask.taskId,
      session_id: sess.sessionId,
      actionType: 'browser_click',
      target: 'Submit',
      args: { selector: '#submit-btn' },
    });
    expect(prop.approvalRequired).toBe(true);

    // 3. Also seed 100 completed tasks to verify workload & pagination
    for (let i = 0; i < 100; i++) {
      const t = ctx1.taskManager.createTask({ description: `Batch task ${i}` });
      ctx1.taskManager.controlTask(t.taskId, 'complete');
    }

    // Simulate abrupt process crash: close bridge & DB BEFORE closing Playwright sessions
    // so session_records still has status='active' on disk when ctx2 starts.
    await ctx1.bridge?.stop();
    ctx1.db?.close();
    await ctx1.server.close().catch(() => {});

    // --- Restart VANJAR with same VANJAR_HOME_DIR ---
    const config2 = loadConfig({
      VANJAR_HOME_DIR: homeDir,
      VANJAR_HEADLESS: 'true',
      VANJAR_ALLOW_LOCALHOST: 'true',
      VANJAR_LOG_LEVEL: 'error',
      VANJAR_BRIDGE_ENABLED: 'true',
      VANJAR_BRIDGE_PORT: '0',
    });

    const ctx2 = createVanjarServer(config2);
    const bridge2 = await ctx2.startBridge();

    expect(ctx2.recoverySummary.interruptedTasks).toBe(1);
    expect(ctx2.recoverySummary.invalidatedApprovals).toBe(1);
    expect(ctx2.recoverySummary.unavailableSessions).toBe(1);

    // Completed task remains completed with report & history
    const restoredCompleted = ctx2.taskManager.getTask(completedTask.taskId);
    expect(restoredCompleted.status).toBe('completed');
    expect(ctx2.history.query({ taskId: completedTask.taskId }).length).toBeGreaterThanOrEqual(2);

    // Interrupted task is marked failed, NOT completed
    const restoredInterrupted = ctx2.taskManager.getTask(interruptedTask.taskId);
    expect(restoredInterrupted.status).toBe('failed');
    expect(restoredInterrupted.interruptedByRestart).toBe(true);

    // Pending approval cannot be executed after restart
    await expect(
      ctx2.actions.approveAndExecute({ approval_id: prop.approvalId! })
    ).rejects.toThrowError();

    // Bridge reflects DB status, restart event, unavailable session, and paginated tasks
    const client = new VanjarBridgeClient({
      baseUrl: `http://127.0.0.1:${bridge2!.port}`,
      token: ctx2.bridge!.token,
    });
    const overview = await client.getOverview();
    expect(overview.dbStatus).toBe('connected');
    expect(overview.schemaVersion).toBe(2);
    expect(overview.latestRestart?.interruptedTasks).toBe(1);
    expect(overview.unavailableSessionsCount).toBe(1);

    const sessions = await client.getSessions();
    expect(sessions.unavailableSessions?.length).toBe(1);

    const page1 = await client.getTasks();
    expect(page1.tasks.length).toBeLessThanOrEqual(50);

    // Pairing revocation rotates token
    await client.revokePairing();
    await expect(client.getOverview()).rejects.toThrowError();

    await ctx2.shutdown();
  });
});
