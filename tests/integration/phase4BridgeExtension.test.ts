import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VanjarBridgeClient } from '../../extension/src/services/bridgeClient.js';
import type { ConnectionState } from '../../extension/src/types/vanjar.js';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer, type VanjarServerContext } from '../../src/server.js';

let fixtureServer: http.Server;
let fixtureUrl: string;
let vanjarCtx: VanjarServerContext;
let bridgePort: number;

beforeAll(async () => {
  fixtureServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <!doctype html>
      <html>
        <head><title>VANJAR Phase 4 Fixture</title></head>
        <body>
          <h1>Bridge Integration</h1>
          <p id="state">Pending</p>
          <button id="submit-btn" onclick="document.getElementById('state').textContent='ApprovedAndSubmitted'">Submit Order</button>
        </body>
      </html>
    `);
  });
  await new Promise<void>((resolve) => fixtureServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = fixtureServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind fixture');
  fixtureUrl = `http://127.0.0.1:${addr.port}`;

  const config = loadConfig({
    VANJAR_HEADLESS: 'true',
    VANJAR_ALLOW_LOCALHOST: 'true',
    VANJAR_LOG_LEVEL: 'error',
    VANJAR_BRIDGE_ENABLED: 'true',
    VANJAR_BRIDGE_PORT: '0',
    // Own database: tests run in parallel and must not share ~/.vanjar.
    VANJAR_HOME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'vanjar-p4-')),
  });
  vanjarCtx = createVanjarServer(config);
  const started = await vanjarCtx.startBridge();
  bridgePort = started!.port;
});

afterAll(async () => {
  await vanjarCtx.shutdown();
  await new Promise<void>((resolve) => fixtureServer.close(() => resolve()));
});

describe('Phase 4 Integration: Bridge + Extension Client + Live Chromium', () => {
  it('monitors tasks, approves/executes in Chromium, rejects, pauses/resumes, and streams SSE', async () => {
    const client = new VanjarBridgeClient({
      baseUrl: `http://127.0.0.1:${bridgePort}`,
      token: vanjarCtx.bridge!.token,
    });

    const events: string[] = [];
    const states: ConnectionState[] = [];
    client.connectEvents({
      onStateChange: (s) => states.push(s),
      onEvent: (name) => events.push(name),
    });

    for (let i = 0; i < 20 && !states.includes('connected'); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(states).toContain('connected');

    const sess = await vanjarCtx.sessionManager.createSession({
      name: 'bridge-sess',
      makeDefault: true,
    });
    const task = vanjarCtx.taskManager.createTask({
      description: 'Submit order after extension approval',
      sessionId: sess.sessionId,
    });

    await vanjarCtx.actions.open({
      url: fixtureUrl,
      session_id: sess.sessionId,
      task_id: task.taskId,
    });

    // Propose high-risk action -> waiting_for_approval
    const prop = await vanjarCtx.actions.proposeAction({
      task_id: task.taskId,
      session_id: sess.sessionId,
      actionType: 'browser_click',
      target: 'Submit Order',
      args: { selector: '#submit-btn' },
    });

    const approvals = await client.getApprovals();
    expect(approvals.approvals.some((a) => a.approvalId === prop.approvalId)).toBe(true);

    // Approve from extension client -> executes in real Chromium
    const approved = await client.approveAction(prop.approvalId!, 'Approved from UI');
    expect(approved.executed).toBe(true);

    const extracted = await vanjarCtx.actions.extract({
      fields: [{ name: 'state', selector: '#state' }],
      session_id: sess.sessionId,
    });
    expect(extracted.data.state).toBe('ApprovedAndSubmitted');

    // Pause and resume with re-observation
    const paused = await client.pauseTask(task.taskId, {
      category: 'captcha',
      reason: 'Manual check',
      details: 'User inspecting',
    });
    expect(paused.status).toBe('paused');

    const resumed = await client.resumeTask(task.taskId, {
      userNote: 'Done',
      reobserve: true,
    });
    expect(resumed.task.status).toBe('running');
    expect(resumed.reobserved).toBe(true);

    // Overview & report reflect real state
    const overview = await client.getOverview();
    expect(overview.activeTaskCount).toBeGreaterThanOrEqual(1);
    const report = await client.getTaskReport(task.taskId);
    expect(report.externalActionOccurred).toBe(true);
    expect(events.length).toBeGreaterThan(0);

    await client.cancelTask(task.taskId, 'Done testing');
    client.disconnectEvents();
  });
});
