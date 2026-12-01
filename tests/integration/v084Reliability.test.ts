import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserActions } from '../../src/browser/actions.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { FilePolicyError } from '../../src/security/filePolicy.js';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import { ApprovalManager, ApprovalRequiredError } from '../../src/tasks/approvalManager.js';
import { TaskManager } from '../../src/tasks/taskManager.js';
import { Logger } from '../../src/utils/logger.js';

let server: http.Server;
let baseUrl: string;
let uploadDir: string;
let sessionManager: BrowserSessionManager;
let taskManager: TaskManager;
let actions: BrowserActions;

const PAGES: Record<string, string> = {
  '/form': `<!doctype html><title>Form</title>
    <input id="name" value="original default">
    <input id="card" autocomplete="cc-number" value="">
    <input id="file" type="file">
    <p id="picked">none</p>
    <script>document.getElementById('file').addEventListener('change', e =>
      document.getElementById('picked').textContent = Array.from(e.target.files).map(f => f.name).join(','));</script>`,
  // Keeps the network busy forever, like a live feed.
  '/busy': `<!doctype html><title>Busy</title><h1>Live feed</h1>
    <script>setInterval(() => fetch('/ping?' + Date.now()).catch(() => {}), 200);</script>`,
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const page = PAGES[(req.url ?? '').split('?')[0] ?? ''];
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page ?? 'ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('bind failed');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  uploadDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vanjar-upload-')));
  fs.writeFileSync(path.join(uploadDir, 'resume.pdf'), '%PDF-1.4 test');

  const config = loadConfig({
    VANJAR_HEADLESS: 'true',
    VANJAR_ALLOW_LOCALHOST: 'true',
    VANJAR_LOG_LEVEL: 'error',
    VANJAR_UPLOAD_DIRS: uploadDir,
    VANJAR_HOME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'vanjar-v084-')),
  });
  const logger = new Logger(config.WEBPILOT_LOG_LEVEL);
  sessionManager = new BrowserSessionManager(config, logger);
  const history = new ActionHistory(config.VANJAR_HISTORY_LIMIT);
  taskManager = new TaskManager(history, {
    maxSteps: config.VANJAR_MAX_TASK_STEPS,
    maxDurationMs: config.VANJAR_MAX_TASK_DURATION_MS,
    defaultDurationMs: config.VANJAR_DEFAULT_TASK_DURATION_MS,
    maxActiveTasks: config.VANJAR_MAX_ACTIVE_TASKS,
    maxActionsPerMinute: config.VANJAR_MAX_ACTIONS_PER_MINUTE,
    maxMemoryItems: config.VANJAR_MAX_TASK_MEMORY_ITEMS,
  });
  actions = new BrowserActions(sessionManager, config, logger, history, taskManager, new ApprovalManager());
});

afterAll(async () => {
  await sessionManager.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(uploadDir, { recursive: true, force: true });
});

describe('v0.8.4 reliability fixes (real Chromium)', () => {
  it('browser_extract reads the live value of inputs and reports unmatched selectors', async () => {
    const sess = await sessionManager.createSession({ name: 'extract', makeDefault: true });
    await actions.open({ url: `${baseUrl}/form`, session_id: sess.sessionId });
    await actions.fill({
      fields: [
        { selector: '#name', value: 'Typed by agent' },
        { selector: '#card', value: '4111111111111111' },
      ],
      session_id: sess.sessionId,
    });
    const out = await actions.extract({
      fields: [
        { name: 'name', selector: '#name', attribute: 'value' },
        { name: 'card', selector: '#card', attribute: 'value' },
        { name: 'missing', selector: '.does-not-exist' },
      ],
      session_id: sess.sessionId,
    });
    expect(out.data.name).toBe('Typed by agent'); // not the stale "original default"
    expect(out.data.card).toBe('[REDACTED_SENSITIVE_FIELD]');
    expect(out.notFound).toEqual(['missing']);
    expect(out.hint).toMatch(/browser_observe/);
  });

  it('browser_wait networkidle on a busy page reports networkIdle:false instead of failing', async () => {
    const sess = await sessionManager.createSession({ name: 'busy' });
    await actions.open({ url: `${baseUrl}/busy`, session_id: sess.sessionId });
    const out = await actions.wait({ loadState: 'networkidle', timeoutMs: 2000, session_id: sess.sessionId });
    expect(out.networkIdle).toBe(false);
    expect(out.reachedLoadState).toBe('load');
  });

  it('tasks default to 30 minutes and can ask for a different limit', () => {
    const t1 = taskManager.createTask({ description: 'default' });
    const ms1 = Date.parse(t1.deadlineAt) - Date.parse(t1.createdAt);
    expect(ms1).toBeGreaterThanOrEqual(29 * 60_000);
    expect(ms1).toBeLessThanOrEqual(30 * 60_000 + 1000);
    const t2 = taskManager.createTask({ description: 'short', maxDurationMs: 2 * 60_000 });
    expect(Date.parse(t2.deadlineAt) - Date.parse(t2.createdAt)).toBeLessThanOrEqual(2 * 60_000 + 1000);
  });

  it('browser_upload always needs approval, then attaches the file', async () => {
    const sess = await sessionManager.createSession({ name: 'upload' });
    await actions.open({ url: `${baseUrl}/form`, session_id: sess.sessionId });
    const file = path.join(uploadDir, 'resume.pdf');

    await expect(
      actions.uploadFiles({ selector: '#file', file_paths: [file], session_id: sess.sessionId })
    ).rejects.toThrowError(ApprovalRequiredError);

    const task = taskManager.createTask({ description: 'upload test', sessionId: sess.sessionId });
    const pending = await actions.uploadFiles({
      selector: '#file',
      file_paths: [file],
      session_id: sess.sessionId,
      task_id: task.taskId,
    });
    expect(pending.status).toBe('waiting_for_approval');
    const page = await sessionManager.getActivePage(await sessionManager.resolveSession(sess.sessionId));
    expect(await page.textContent('#picked')).toBe('none');

    const done = await actions.approveAndExecute({ approval_id: pending.approvalId as string });
    expect(done.executed).toBe(true);
    expect(await page.textContent('#picked')).toBe('resume.pdf');
  });

  it('browser_upload refuses files outside the allowed folders before asking', async () => {
    const sess = await sessionManager.createSession({ name: 'upload-deny' });
    await actions.open({ url: `${baseUrl}/form`, session_id: sess.sessionId });
    await expect(
      actions.uploadFiles({ selector: '#file', file_paths: ['/etc/hosts'], session_id: sess.sessionId })
    ).rejects.toThrowError(FilePolicyError);
  });
});
