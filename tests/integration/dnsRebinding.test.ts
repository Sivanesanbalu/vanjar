import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserActions } from '../../src/browser/actions.js';
import { BrowserSessionManager } from '../../src/browser/sessionManager.js';
import { loadConfig } from '../../src/config/env.js';
import { UrlPolicyError } from '../../src/security/urlPolicy.js';
import { Logger } from '../../src/utils/logger.js';

// Simulates DNS rebinding: VANJAR's own DNS check sees a public IP for
// rebind.test, but Chromium is told (via --host-resolver-rules) that it lives
// on 127.0.0.1. The page must not be loaded or read.

let server: http.Server;
let port: number;
let sessionManager: BrowserSessionManager;
let actions: BrowserActions;
let subresourceHits = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith('/pixel')) subresourceHits++;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Internal Admin</title><h1>SECRET INTERNAL PAGE</h1>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
  port = addr.port;

  const config = loadConfig({ VANJAR_HEADLESS: 'true', VANJAR_LOG_LEVEL: 'error' });
  const logger = new Logger(config.WEBPILOT_LOG_LEVEL);
  sessionManager = new BrowserSessionManager(config, logger, undefined, undefined, {
    // VANJAR's pre-check: rebind.test and private.test look public / private respectively.
    dnsLookup: async (host) =>
      host === 'private.test'
        ? [{ address: '10.0.0.7', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }],
    // What Chromium actually connects to.
    extraChromiumArgs: ['--host-resolver-rules=MAP rebind.test 127.0.0.1, MAP private.test 127.0.0.1'],
  });
  actions = new BrowserActions(sessionManager, config, logger);
});

afterAll(async () => {
  await sessionManager.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('DNS rebinding defence (real Chromium)', () => {
  it('refuses a page whose hostname passed DNS checks but was served from 127.0.0.1', async () => {
    const sess = await sessionManager.createSession({ name: 'rebind', makeDefault: true });
    await expect(
      actions.open({ url: `http://rebind.test:${port}/`, session_id: sess.sessionId })
    ).rejects.toThrowError(UrlPolicyError);

    const session = await sessionManager.resolveSession(sess.sessionId);
    const page = await sessionManager.getActivePage(session);
    expect(page.url()).toBe('about:blank');
    expect(await page.content()).not.toContain('SECRET INTERNAL PAGE');
  });

  it('blocks subresources whose hostname resolves to a private IP', async () => {
    const sess = await sessionManager.createSession({ name: 'subresource' });
    const session = await sessionManager.resolveSession(sess.sessionId);
    const page = await sessionManager.getActivePage(session);
    subresourceHits = 0;
    // A page that tries to load an image from a host that resolves privately.
    await page.setContent(
      `<img src="http://private.test:${port}/pixel.png"><p>public page</p>`
    );
    await page.waitForTimeout(500);
    expect(subresourceHits).toBe(0);
  });
});
