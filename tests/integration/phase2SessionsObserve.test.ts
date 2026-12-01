import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserActions } from '../../src/browser/actions.js';
import { InvalidElementIndexError, StaleObservationError } from '../../src/browser/observer.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import { TaskBlockedError, TaskManager } from '../../src/tasks/taskManager.js';
import { Logger } from '../../src/utils/logger.js';

let server: http.Server;
let baseUrl: string;
let sessionManager: BrowserSessionManager;
let history: ActionHistory;
let taskManager: TaskManager;
let actions: BrowserActions;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/next') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!doctype html>
        <html>
          <head><title>Next Page</title></head>
          <body><h1>Arrived at Next Page</h1></body>
        </html>
      `);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <!doctype html>
      <html>
        <head><title>VANJAR Phase 2 Fixture</title></head>
        <body>
          <main>
            <h1>Control Panel</h1>
            <p id="result">Idle</p>
            <label for="search-box">Search jobs</label>
            <input id="search-box" type="text" placeholder="Search jobs" />
            <label for="secret-pin">Secret Pin</label>
            <input id="secret-pin" type="password" value="hidden-val" />
            <label for="role-select">Role</label>
            <select id="role-select">
              <option value="eng">Engineer</option>
              <option value="arch">Architect</option>
            </select>
            <label><input id="agree-cb" type="checkbox" /> Remember choice</label>
            <button id="apply-btn" onclick="document.getElementById('result').textContent = document.getElementById('search-box').value + ':' + document.getElementById('role-select').value + ':' + document.getElementById('agree-cb').checked">Run Search</button>
            <button id="disabled-btn" disabled>Disabled Action</button>
            <a id="next-link" href="/next">Go Next</a>
            <button id="set-storage" onclick="localStorage.setItem('who', window.location.search)">Store</button>
          </main>
        </body>
      </html>
    `);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const config = loadConfig({
    VANJAR_HEADLESS: 'true',
    VANJAR_ALLOW_LOCALHOST: 'true',
    VANJAR_LOG_LEVEL: 'error',
    VANJAR_DEFAULT_TIMEOUT_MS: '10000',
  });
  const logger = new Logger(config.WEBPILOT_LOG_LEVEL);
  sessionManager = new BrowserSessionManager(config, logger);
  history = new ActionHistory(config.VANJAR_HISTORY_LIMIT);
  taskManager = new TaskManager(history);
  actions = new BrowserActions(sessionManager, config, logger, history, taskManager);
});

afterAll(async () => {
  await sessionManager.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Phase 2: Multi-session, Observe, Indexed Actions, Tasks', () => {
  it('creates isolated sessions, switches default, and closes cleanly', async () => {
    const s1 = await sessionManager.createSession({ name: 'alpha', makeDefault: true });
    const s2 = await sessionManager.createSession({ name: 'beta' });

    await actions.open({ url: `${baseUrl}/?user=alpha`, session_id: s1.sessionId });
    await actions.click({ selector: '#set-storage', session_id: s1.sessionId });

    await actions.open({ url: `${baseUrl}/?user=beta`, session_id: s2.sessionId });

    // Verify localStorage in s2 does NOT contain s1's value
    const s2Page = await sessionManager.getActivePage(await sessionManager.resolveSession(s2.sessionId));
    const s2Val = await s2Page.evaluate(() => localStorage.getItem('who'));
    expect(s2Val).toBeNull();

    const list = await sessionManager.listSessions();
    expect(list.length).toBeGreaterThanOrEqual(2);

    const switched = sessionManager.switchDefaultSession(s2.sessionId);
    expect(switched.isDefault).toBe(true);

    const closed = await sessionManager.closeSession(s1.sessionId);
    expect(closed.closed).toBe(true);
    await sessionManager.closeSession(s2.sessionId);
  });

  it('observes interactive elements, executes indexed browser_action, and detects stale/invalid indices', async () => {
    const sess = await sessionManager.createSession({ name: 'obs-test', makeDefault: true });
    await actions.open({ url: baseUrl, session_id: sess.sessionId });

    const obs = await actions.observe({ session_id: sess.sessionId });
    expect(obs.title).toBe('VANJAR Phase 2 Fixture');
    expect(obs.headings).toContain('Control Panel');
    expect(obs.formattedElements.length).toBeGreaterThanOrEqual(6);

    // Sensitive password field is marked sensitive and never exposes value
    const pinEl = obs.elements.find((e) => e.inputType === 'password');
    expect(pinEl?.isSensitive).toBe(true);
    expect(JSON.stringify(obs)).not.toContain('hidden-val');

    // Truncation works
    const truncatedObs = await actions.observe({ session_id: sess.sessionId, maxElements: 2 });
    expect(truncatedObs.elements.length).toBe(2);
    expect(truncatedObs.elementsTruncated).toBe(true);

    // Re-observe full list for indexed actions
    const fullObs = await actions.observe({ session_id: sess.sessionId });
    const searchIdx = fullObs.elements.find((e) => e.accessibleName.includes('Search jobs'))!.index;
    const roleIdx = fullObs.elements.find((e) => e.kind === 'select')!.index;
    const cbIdx = fullObs.elements.find((e) => e.kind === 'checkbox')!.index;
    const applyIdx = fullObs.elements.find((e) => e.accessibleName === 'Run Search')!.index;
    const nextIdx = fullObs.elements.find((e) => e.accessibleName === 'Go Next')!.index;

    await actions.actByObservation({ action: 'fill', element_index: searchIdx, value: 'AI Engineer' });
    await actions.actByObservation({ action: 'select', element_index: roleIdx, value: 'arch' });
    await actions.actByObservation({ action: 'check', element_index: cbIdx });
    await actions.actByObservation({ action: 'click', element_index: applyIdx });

    const extracted = await actions.extract({
      fields: [{ name: 'result', selector: '#result' }],
    });
    expect(extracted.data.result).toBe('AI Engineer:arch:true');

    // Out-of-range index rejected on a fresh observation
    await actions.observe({ session_id: sess.sessionId });
    await expect(
      actions.actByObservation({ action: 'click', element_index: 999 })
    ).rejects.toThrowError(InvalidElementIndexError);

    // Re-observe, navigate via Go Next, then verify old observation_id is rejected as stale
    const beforeNavObs = await actions.observe({ session_id: sess.sessionId });
    await actions.actByObservation({
      action: 'click',
      element_index: nextIdx,
      observation_id: beforeNavObs.observationId,
    });

    await expect(
      actions.actByObservation({
        action: 'click',
        element_index: applyIdx,
        observation_id: beforeNavObs.observationId,
      })
    ).rejects.toThrowError(StaleObservationError);

    await sessionManager.closeSession(sess.sessionId);
  });

  it('tracks tasks across actions and enforces cancellation', async () => {
    const task = taskManager.createTask({ description: 'Tracked navigation', totalSteps: 2 });
    await actions.open({ url: baseUrl, task_id: task.taskId });

    const status = taskManager.getTaskStatusWithActivity(task.taskId);
    expect(status.currentStep).toBe(1);
    expect(status.lastAction).toBe('browser_open');
    expect(status.recentActivity.length).toBe(1);

    taskManager.controlTask(task.taskId, 'cancel', 'Aborted in test');
    await expect(actions.readPage({ task_id: task.taskId })).rejects.toThrowError(
      TaskBlockedError
    );
  });
});
