import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserActions } from '../../src/browser/actions.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { UrlPolicyError } from '../../src/security/urlPolicy.js';
import { Logger } from '../../src/utils/logger.js';

let server: http.Server;
let baseUrl: string;
let session: BrowserSessionManager;
let actions: BrowserActions;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/page2') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <!doctype html>
        <html>
          <head><title>Page Two</title></head>
          <body>
            <main>
              <h1>Second Page</h1>
              <p class="summary">Navigated successfully to page two.</p>
              <ul id="items">
                <li data-id="1">Alpha</li>
                <li data-id="2">Beta</li>
              </ul>
            </main>
          </body>
        </html>
      `);
      return;
    }

    if (req.url === '/redirect-ssrf') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`
      <!doctype html>
      <html>
        <head><title>WebPilot Test Fixture</title></head>
        <body>
          <main>
            <h1>Welcome to WebPilot Fixture</h1>
            <p id="status">Ready</p>
            <button id="action-btn" onclick="document.getElementById('status').textContent='Clicked!'">Run Action</button>
            <a href="/page2">Go to Page 2</a>
            <a href="/page2" target="_blank" id="new-tab-link">Open Page 2 in Tab</a>
            <form id="demo-form" onsubmit="document.getElementById('status').textContent='SUBMITTED'; return false;">
              <label for="username">Username</label>
              <input id="username" name="username" type="text" placeholder="Enter username" />
              <label for="password">Password</label>
              <input id="password" name="password" type="password" />
              <button type="submit">Submit</button>
            </form>
            <div style="height: 1800px">Spacer for scroll</div>
          </main>
        </body>
      </html>
    `);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test HTTP server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const config = loadConfig({
    WEBPILOT_HEADLESS: 'true',
    WEBPILOT_ALLOW_LOCALHOST: 'true',
    WEBPILOT_LOG_LEVEL: 'error',
    WEBPILOT_DEFAULT_TIMEOUT_MS: '10000',
  });
  const logger = new Logger(config.WEBPILOT_LOG_LEVEL);
  session = new BrowserSessionManager(config, logger);
  actions = new BrowserActions(session, config, logger);
});

afterAll(async () => {
  await session.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('BrowserActions integration (real Chromium)', () => {
  it('opens a webpage, reads content, and takes a PNG screenshot', async () => {
    const opened = await actions.open({ url: baseUrl });
    expect(opened.status).toBe(200);
    expect(opened.title).toBe('WebPilot Test Fixture');
    expect(opened.content).toContain('Welcome to WebPilot Fixture');

    const read = await actions.readPage();
    expect(read.content).toContain('Run Action');

    const shot = await actions.screenshot({ fullPage: false });
    expect(shot.mimeType).toBe('image/png');
    expect(Buffer.from(shot.base64, 'base64').subarray(0, 8).toString('hex')).toBe(
      '89504e470d0a1a0a'
    );
  });

  it('clicks accessible button, types/fills without auto-submitting, and redacts passwords', async () => {
    await actions.open({ url: baseUrl });

    const clickRes = await actions.click({ role: 'button', name: 'Run Action' });
    expect(clickRes.clicked).toContain('Run Action');

    const statusAfterClick = await actions.extract({
      fields: [{ name: 'status', selector: '#status' }],
    });
    expect(statusAfterClick.data.status).toBe('Clicked!');

    const typeRes = await actions.type({
      label: 'Password',
      text: 'SuperSecretPass123!',
    });
    expect(typeRes.valueLogged).toBe('[REDACTED]');
    expect(typeRes.submitted).toBe(false);

    const fillRes = await actions.fill({
      fields: [{ selector: '#username', value: 'alice' }],
    });
    expect(fillRes.filledCount).toBe(1);
    expect(fillRes.submitted).toBe(false);

    const statusAfterFill = await actions.extract({
      fields: [{ name: 'status', selector: '#status' }],
    });
    expect(statusAfterFill.data.status).toBe('Clicked!');
  });

  it('navigates, extracts structured JSON, scrolls, waits, and navigates back', async () => {
    await actions.open({ url: baseUrl });
    await actions.click({ text: 'Go to Page 2' });
    await actions.wait({ urlContains: '/page2', timeoutMs: 5000 });

    const extracted = await actions.extract({
      fields: [
        { name: 'heading', selector: 'h1' },
        { name: 'items', selector: '#items li', multiple: true },
        { name: 'ids', selector: '#items li', attribute: 'data-id', multiple: true },
      ],
    });
    expect(extracted.data.heading).toBe('Second Page');
    expect(extracted.data.items).toEqual(['Alpha', 'Beta']);
    expect(extracted.data.ids).toEqual(['1', '2']);

    const backRes = await actions.back({});
    expect(backRes.navigatedBack).toBe(true);
    expect(backRes.title).toBe('WebPilot Test Fixture');

    const scrollRes = await actions.scroll({ direction: 'down', amount: 400 });
    expect(scrollRes.scrollY).toBeGreaterThan(0);
  });

  it('lists and switches browser tabs', async () => {
    await actions.open({ url: baseUrl });
    await actions.click({ selector: '#new-tab-link' });
    await actions.wait({ urlContains: '/page2', timeoutMs: 5000 });

    const tabs = await actions.getTabs();
    expect(tabs.tabs.length).toBeGreaterThanOrEqual(2);

    const switched = await actions.switchTab({ index: 0 });
    expect(switched.index).toBe(0);
    expect(switched.isActive).toBe(true);
  });

  it('rejects invalid schemes, SSRF redirects, and missing selectors cleanly', async () => {
    await expect(actions.open({ url: 'file:///etc/passwd' })).rejects.toThrowError(
      UrlPolicyError
    );
    await expect(actions.open({ url: 'javascript:alert(1)' })).rejects.toThrowError(
      UrlPolicyError
    );
    await expect(
      actions.open({ url: `${baseUrl}/redirect-ssrf` })
    ).rejects.toThrowError();
    await expect(
      actions.click({ selector: '#does-not-exist', timeoutMs: 1000 })
    ).rejects.toThrowError();
  });

  it('reports stop cleanly when no task is active', () => {
    const res = actions.stop();
    expect(res.stopped).toBe(false);
  });
});
