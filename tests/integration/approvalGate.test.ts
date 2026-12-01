import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserActions } from '../../src/browser/actions.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import {
  ApprovalManager,
  ApprovalRequiredError,
  classifyActionRisk,
} from '../../src/tasks/approvalManager.js';
import { TaskManager } from '../../src/tasks/taskManager.js';
import { Logger } from '../../src/utils/logger.js';

// Regression: before this fix, browser_click / browser_action executed
// high-risk clicks directly; approval was only enforced if the agent chose
// to call task_propose_action first.

let server: http.Server;
let baseUrl: string;
let sessionManager: BrowserSessionManager;
let taskManager: TaskManager;
let actions: BrowserActions;

const PAGE = `<!doctype html><html><head><title>Approval Gate Fixture</title></head><body>
  <p id="status">idle</p>
  <button id="next" onclick="document.getElementById('status').textContent='next'">Next</button>
  <button id="danger" onclick="document.getElementById('status').textContent='deleted'">Delete my account</button>
  <form action="/account/delete" onsubmit="event.preventDefault(); document.getElementById('status').textContent='form-deleted'">
    <button id="disguised" type="submit">Continue</button>
  </form>
</body></html>`;

beforeAll(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const config = loadConfig({
    VANJAR_HEADLESS: 'true',
    VANJAR_ALLOW_LOCALHOST: 'true',
    VANJAR_LOG_LEVEL: 'error',
  });
  const logger = new Logger(config.WEBPILOT_LOG_LEVEL);
  sessionManager = new BrowserSessionManager(config, logger);
  const history = new ActionHistory(config.VANJAR_HISTORY_LIMIT);
  taskManager = new TaskManager(history);
  actions = new BrowserActions(
    sessionManager,
    config,
    logger,
    history,
    taskManager,
    new ApprovalManager()
  );
});

afterAll(async () => {
  await sessionManager.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function status(sessionId: string): Promise<string> {
  const session = await sessionManager.resolveSession(sessionId);
  const page = await sessionManager.getActivePage(session);
  return (await page.textContent('#status')) ?? '';
}

describe('Approval gate on Playwright action tools', () => {
  it('lets low-risk clicks through without a task', async () => {
    const sess = await sessionManager.createSession({ name: 'gate-low', makeDefault: true });
    await actions.open({ url: baseUrl, session_id: sess.sessionId });
    await actions.click({ selector: '#next', session_id: sess.sessionId });
    expect(await status(sess.sessionId)).toBe('next');
  });

  it('refuses a high-risk click without a task, even when the agent only gives a selector', async () => {
    const sess = await sessionManager.createSession({ name: 'gate-notask' });
    await actions.open({ url: baseUrl, session_id: sess.sessionId });
    await expect(
      actions.click({ selector: '#danger', session_id: sess.sessionId })
    ).rejects.toThrowError(ApprovalRequiredError);
    expect(await status(sess.sessionId)).toBe('idle');
  });

  it('raises an approval instead of clicking, then executes only after approval', async () => {
    const sess = await sessionManager.createSession({ name: 'gate-task' });
    const task = taskManager.createTask({ description: 'gate test', sessionId: sess.sessionId });
    await actions.open({ url: baseUrl, session_id: sess.sessionId, task_id: task.taskId });

    const pending = (await actions.click({
      selector: '#danger',
      session_id: sess.sessionId,
      task_id: task.taskId,
    })) as unknown as Record<string, unknown>;

    expect(pending.status).toBe('waiting_for_approval');
    expect(pending.executed).toBe(false);
    expect(typeof pending.approvalId).toBe('string');
    expect(await status(sess.sessionId)).toBe('idle');
    expect(taskManager.getTask(task.taskId).status).toBe('waiting_for_approval');

    const result = await actions.approveAndExecute({ approval_id: pending.approvalId as string });
    expect(result.executed).toBe(true);
    expect(await status(sess.sessionId)).toBe('deleted');
  });

  it('detects risk from the form action when the button label is harmless', async () => {
    const sess = await sessionManager.createSession({ name: 'gate-disguised' });
    await actions.open({ url: baseUrl, session_id: sess.sessionId });
    await expect(
      actions.click({ role: 'button', name: 'Continue', session_id: sess.sessionId })
    ).rejects.toThrowError(ApprovalRequiredError);
    expect(await status(sess.sessionId)).toBe('idle');
  });

  it('gates browser_action clicks on observed elements', async () => {
    const sess = await sessionManager.createSession({ name: 'gate-observe' });
    const task = taskManager.createTask({ description: 'observe gate', sessionId: sess.sessionId });
    await actions.open({ url: baseUrl, session_id: sess.sessionId, task_id: task.taskId });
    const obs = await actions.observe({ session_id: sess.sessionId });
    const danger = obs.elements.find((e) => e.accessibleName.includes('Delete'));
    expect(danger).toBeDefined();

    const pending = (await actions.actByObservation({
      action: 'click',
      element_index: danger!.index,
      observation_id: obs.observationId,
      session_id: sess.sessionId,
      task_id: task.taskId,
    })) as Record<string, unknown>;
    expect(pending.status).toBe('waiting_for_approval');
    expect(await status(sess.sessionId)).toBe('idle');

    const result = await actions.approveAndExecute({ approval_id: pending.approvalId as string });
    expect(result.executed).toBe(true);
    expect(await status(sess.sessionId)).toBe('deleted');
  });
});

describe('classifyActionRisk keyword tuning', () => {
  it('does not treat sign in / sign out as a legal agreement', () => {
    expect(classifyActionRisk({ actionType: 'browser_click', target: 'Sign in' }).requiresApproval).toBe(false);
    expect(classifyActionRisk({ actionType: 'browser_click', target: 'Sign out' }).requiresApproval).toBe(false);
  });

  it('still gates signing documents and signing up', () => {
    expect(classifyActionRisk({ actionType: 'browser_click', target: 'Sign contract' }).requiresApproval).toBe(true);
    expect(classifyActionRisk({ actionType: 'browser_click', target: 'Sign up' }).requiresApproval).toBe(true);
  });
});
