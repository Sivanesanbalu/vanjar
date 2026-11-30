import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer, type VanjarServerContext } from '../../src/server.js';

describe('browser_type & browser_fill comprehensive QA (real Chromium)', () => {
  let srv: http.Server;
  let baseUrl: string;
  let ctx: VanjarServerContext;
  let sessionId: string;

  beforeAll(async () => {
    srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>VANJAR Input QA</title></head>
  <body>
    <h1>Input &amp; Form QA</h1>
    <form id="qa-form" data-submitted="0" onsubmit="this.setAttribute('data-submitted', '1'); return false;">
      <label for="txt-input">Search Box</label>
      <input id="txt-input" type="text" placeholder="Enter query..." />

      <label for="area-input">Notes</label>
      <textarea id="area-input" placeholder="Write notes"></textarea>

      <label for="pwd-input">Password</label>
      <input id="pwd-input" type="password" placeholder="Secret" />

      <label for="sel-input">Language</label>
      <select id="sel-input">
        <option value="en">English</option>
        <option value="ta">Tamil</option>
      </select>

      <input id="hidden-input" type="text" style="display:none" />
      <input id="disabled-input" type="text" disabled />
      <button type="submit">Submit Form</button>
    </form>
  </body>
</html>`);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const config = loadConfig({
      ...process.env,
      VANJAR_HEADLESS: 'true',
      VANJAR_ALLOW_LOCALHOST: 'true',
      VANJAR_PERSIST_ENABLED: 'false',
      VANJAR_BRIDGE_ENABLED: 'false',
      VANJAR_LOG_LEVEL: 'error',
    });
    ctx = createVanjarServer(config);
    const sess = await ctx.sessionManager.createSession({ name: 'type-qa', makeDefault: true });
    sessionId = sess.sessionId;
    await ctx.actions.open({ url: baseUrl, session_id: sessionId });
  });

  afterAll(async () => {
    await ctx.shutdown();
    await new Promise<void>((r) => srv.close(() => r()));
  });

  it('types into text input by selector without triggering getByText regression', async () => {
    const res = await ctx.actions.type({
      selector: '#txt-input',
      text: 'Artificial Intelligence',
      clearFirst: true,
      session_id: sessionId,
    });
    expect(res.submitted).toBe(false);
    expect(res.typedInto).toBe('selector="#txt-input"');

    const verify = await ctx.actions.verify({
      inputCheck: { selector: '#txt-input', expectedValue: 'Artificial Intelligence' },
      session_id: sessionId,
    });
    expect(verify.status).toBe('verified');
  });

  it('types using accessible locators (label, placeholder, role+name) and into textarea', async () => {
    await ctx.actions.type({
      label: 'Search Box',
      text: 'By Label',
      session_id: sessionId,
    });
    const v1 = await ctx.actions.verify({
      inputCheck: { selector: '#txt-input', expectedValue: 'By Label' },
      session_id: sessionId,
    });
    expect(v1.status).toBe('verified');

    await ctx.actions.type({
      placeholder: 'Write notes',
      text: 'Textarea line 1',
      session_id: sessionId,
    });
    const v2 = await ctx.actions.verify({
      inputCheck: { selector: '#area-input', expectedValue: 'Textarea line 1' },
      session_id: sessionId,
    });
    expect(v2.status).toBe('verified');
  });

  it('handles Unicode, Tamil text, spaces, and special characters without auto-submitting', async () => {
    const tamilText = 'செயற்கை நுண்ணறிவு — a + b = c & "test" <ok>';
    await ctx.actions.type({
      selector: '#txt-input',
      text: tamilText,
      session_id: sessionId,
    });

    const v = await ctx.actions.verify({
      inputCheck: { selector: '#txt-input', expectedValue: tamilText },
      session_id: sessionId,
    });
    expect(v.status).toBe('verified');

    const ext = await ctx.actions.extract({
      fields: [{ name: 'submitted', selector: '#qa-form', attribute: 'data-submitted' }],
      session_id: sessionId,
    });
    expect(ext.data.submitted).toBe('0');
  });

  it('redacts password values in browser_type and browser_fill responses and history', async () => {
    const secret = 'SuperSecretPass!99';
    const typeRes = await ctx.actions.type({
      selector: '#pwd-input',
      text: secret,
      session_id: sessionId,
    });
    expect(typeRes.valueLogged).toBe('[REDACTED]');
    expect(JSON.stringify(typeRes)).not.toContain(secret);

    const fillRes = await ctx.actions.fill({
      fields: [{ selector: '#pwd-input', value: secret }],
      session_id: sessionId,
    });
    expect(JSON.stringify(fillRes)).not.toContain(secret);
    expect(JSON.stringify(ctx.history.query({}))).not.toContain(secret);
  });

  it('handles dropdown selection via observe + browser_action + verify', async () => {
    const obs = await ctx.actions.observe({ session_id: sessionId });
    const selEl = obs.elements.find((e) => e.tagName === 'select');
    expect(selEl).toBeDefined();

    await ctx.actions.actByObservation({
      action: 'select',
      element_index: selEl!.index,
      value: 'ta',
      session_id: sessionId,
    });

    const v = await ctx.actions.verify({
      selectCheck: { selector: '#sel-input', expectedValue: 'ta' },
      session_id: sessionId,
    });
    expect(v.status).toBe('verified');
  });

  it('rejects missing, hidden, and disabled selectors cleanly within timeout', async () => {
    await expect(
      ctx.actions.type({
        selector: '#does-not-exist',
        text: 'hello',
        timeoutMs: 500,
        session_id: sessionId,
      })
    ).rejects.toThrow();

    await expect(
      ctx.actions.type({
        selector: '#hidden-input',
        text: 'hello',
        timeoutMs: 500,
        session_id: sessionId,
      })
    ).rejects.toThrow();

    await expect(
      ctx.actions.type({
        selector: '#disabled-input',
        text: 'hello',
        timeoutMs: 500,
        session_id: sessionId,
      })
    ).rejects.toThrow();
  });
});
