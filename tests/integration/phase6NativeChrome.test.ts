import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import {
  executeNativeAction,
  observeNativeDom,
  verifyNativeDom,
} from '../../extension/src/native/domExecutor.js';
import { VanjarBridgeClient } from '../../extension/src/services/bridgeClient.js';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer, type VanjarServerContext } from '../../src/server.js';

let fixtureServer: http.Server;
let fixtureUrl: string;
let vanjarCtx: VanjarServerContext;
let bridgePort: number;
let chromeBrowser: Browser;
let chromeTabPage: Page;

beforeAll(async () => {
  fixtureServer = http.createServer((req, res) => {
    if (req.url === '/navigated') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Navigated Native</title></head><body><h1>Done</h1></body></html>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <!doctype html>
      <html>
        <head><title>Native Chrome Fixture</title></head>
        <body>
          <h1>Native Portal</h1>
          <p id="status">Initial</p>
          <label for="note">Note</label>
          <input id="note" type="text" placeholder="Enter note" />
          <label for="pwd">Password</label>
          <input id="pwd" type="password" value="never-leak-this" />
          <button id="update-btn" onclick="document.getElementById('status').textContent='Updated:' + document.getElementById('note').value">Update Preview</button>
          <button id="submit-btn" onclick="document.getElementById('status').textContent='Submitted'">Submit Order</button>
        </body>
      </html>
    `);
  });
  await new Promise<void>((r) => fixtureServer.listen(0, '127.0.0.1', () => r()));
  const addr = fixtureServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  fixtureUrl = `http://127.0.0.1:${addr.port}`;

  const config = loadConfig({
    VANJAR_PERSIST_ENABLED: 'false',
    VANJAR_HEADLESS: 'true',
    VANJAR_ALLOW_LOCALHOST: 'true',
    VANJAR_LOG_LEVEL: 'error',
    VANJAR_BRIDGE_ENABLED: 'true',
    VANJAR_BRIDGE_PORT: '0',
  });
  vanjarCtx = createVanjarServer(config);
  const started = await vanjarCtx.startBridge();
  bridgePort = started!.port;

  chromeBrowser = await chromium.launch({ headless: true });
  chromeTabPage = await chromeBrowser.newPage();
  await chromeTabPage.goto(fixtureUrl, { waitUntil: 'domcontentloaded' });
});

afterAll(async () => {
  await chromeBrowser.close();
  await vanjarCtx.shutdown();
  await new Promise<void>((r) => fixtureServer.close(() => r()));
});

/**
 * Simulates the extension background worker polling /api/native/commands/pending
 * and executing domExecutor functions inside the real Chromium tab.
 */
async function pumpNativeCommands(baseUrl: string, token: string) {
  const res = await fetch(`${baseUrl}/api/native/commands/pending`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const { commands } = (await res.json()) as {
    commands: Array<{ commandId: string; kind: string; payload: Record<string, unknown> }>;
  };

  for (const cmd of commands) {
    let data: unknown;
    if (cmd.kind === 'observe') {
      data = await chromeTabPage.evaluate(observeNativeDom, 60);
    } else if (cmd.kind === 'action') {
      data = await chromeTabPage.evaluate(executeNativeAction, cmd.payload as Parameters<typeof executeNativeAction>[0]);
    } else if (cmd.kind === 'verify') {
      data = await chromeTabPage.evaluate(verifyNativeDom, cmd.payload as Parameters<typeof verifyNativeDom>[0]);
    }

    const r = data as { error?: string; code?: string } | undefined;
    await fetch(`${baseUrl}/api/native/commands/${cmd.commandId}/result`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify(r?.error ? { ok: false, error: r.error, code: r.code } : { ok: true, data }),
    });
  }
}

describe('Phase 6 Integration: Native Chrome Mode + Consent + Real Chromium', () => {
  it('completes observe_only -> interactive -> verify -> approval -> takeover -> close flow', async () => {
    const baseUrl = `http://127.0.0.1:${bridgePort}`;
    const token = vanjarCtx.bridge!.token;
    const extClient = new VanjarBridgeClient({ baseUrl, token });

    // 1. Sync eligible tab from extension
    await fetch(`${baseUrl}/api/native/tabs/sync`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify({
        tabs: [{ tabId: 101, url: fixtureUrl, title: 'Native Chrome Fixture', active: true }],
      }),
    });

    const nativeTabs = await extClient.getNativeTabs();
    expect(nativeTabs.tabs.length).toBe(1);
    const displayTabId = nativeTabs.tabs[0]!.displayTabId;

    const task = vanjarCtx.taskManager.createTask({ description: 'Native Chrome E2E' });
    vanjarCtx.nativeManager.selectTab(displayTabId);
    vanjarCtx.taskManager.setNativeTabContext(task.taskId, {
      displayTabId,
      domain: nativeTabs.tabs[0]!.domain,
      permissionLevel: 'none',
      userTakeoverOccurred: false,
    });

    const provider = vanjarCtx.router.getProvider('native_chrome', task.taskId);

    // 2. Without consent -> blocked
    await expect(provider.observe({ taskId: task.taskId })).rejects.toThrowError(/consent/i);

    // 3. Grant observe_only -> observe works, password never leaked, interact blocked
    await extClient.grantNativeConsent(displayTabId, 'observe_only', 30);
    const obsPromise = provider.observe({ taskId: task.taskId });
    await new Promise((r) => setTimeout(r, 30));
    await pumpNativeCommands(baseUrl, token);
    const obs = await obsPromise;
    expect(obs.title).toBe('Native Chrome Fixture');
    expect(JSON.stringify(obs)).not.toContain('never-leak-this');

    await expect(
      provider.act({ taskId: task.taskId, action: 'click', element_index: 2 })
    ).rejects.toThrowError(/Interactive permission/);

    // 4. Upgrade to interactive -> fill non-sensitive field & click Update Preview & verify
    await extClient.grantNativeConsent(displayTabId, 'interactive', 30);
    const noteIdx = obs.elements.find((e) => e.accessibleName.includes('Enter note'))!.index;
    const updIdx = obs.elements.find((e) => e.accessibleName === 'Update Preview')!.index;

    const fillPromise = provider.act({
      taskId: task.taskId,
      action: 'fill',
      element_index: noteIdx,
      value: 'hello-native',
      observation_id: obs.observationId,
    });
    await new Promise((r) => setTimeout(r, 30));
    await pumpNativeCommands(baseUrl, token);
    await fillPromise;

    const clickPromise = provider.act({
      taskId: task.taskId,
      action: 'click',
      element_index: updIdx,
      observation_id: obs.observationId,
    });
    await new Promise((r) => setTimeout(r, 30));
    await pumpNativeCommands(baseUrl, token);
    await clickPromise;

    const verifyPromise = provider.verify({
      taskId: task.taskId,
      expectedTextPresent: 'Updated:hello-native',
    });
    await new Promise((r) => setTimeout(r, 30));
    await pumpNativeCommands(baseUrl, token);
    const ver = await verifyPromise;
    expect(ver.status).toBe('verified');

    // 5. Approval-gated Submit Order via ApprovalManager
    const submitIdx = obs.elements.find((e) => e.accessibleName === 'Submit Order')!.index;
    const prop = await vanjarCtx.actions.proposeAction({
      task_id: task.taskId,
      actionType: 'native_chrome_action',
      target: 'Submit Order',
      args: { action: 'click', element_index: submitIdx, observation_id: obs.observationId },
    });
    expect(prop.approvalRequired).toBe(true);

    const approvePromise = vanjarCtx.actions.approveAndExecute({
      approval_id: prop.approvalId!,
    });
    await new Promise((r) => setTimeout(r, 30));
    await pumpNativeCommands(baseUrl, token);
    const approved = await approvePromise;
    expect(approved.executed).toBe(true);

    // 6. Task report reflects browserMode = native_chrome
    vanjarCtx.taskManager.controlTask(task.taskId, 'complete');
    const report = vanjarCtx.taskManager.buildSummaryAndReport(task.taskId);
    expect(report.browserMode).toBe('native_chrome');
    expect(report.nativeTabContext?.displayTabId).toBe(displayTabId);
  });
});
