import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let httpServer: http.Server;
let baseUrl: string;
let client: Client;
let transport: StdioClientTransport;

beforeAll(async () => {
  httpServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<html><head><title>MCP E2E Page</title></head><body><h1>Hello MCP</h1><button>Go</button></body></html>'
    );
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind HTTP server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const projectRoot = path.resolve(process.cwd());
  transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(projectRoot, 'dist/index.js')],
    env: {
      ...process.env,
      VANJAR_HEADLESS: 'true',
      VANJAR_ALLOW_LOCALHOST: 'true',
      VANJAR_LOG_LEVEL: 'error',
      // Own database and bridge port: tests run in parallel.
      VANJAR_HOME_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'vanjar-mcp-')),
      VANJAR_BRIDGE_PORT: '0',
    },
  });

  client = new Client({ name: 'vanjar-test-client', version: '0.2.0' });
  await client.connect(transport);
});

afterAll(async () => {
  await client.close().catch(() => {});
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('VANJAR MCP stdio server E2E', () => {
  it('exposes all 40 browser automation tools', async () => {
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'browser_action',
      'browser_back',
      'browser_click',
      'browser_extract',
      'browser_fill',
      'browser_get_tabs',
      'browser_observe',
      'browser_open',
      'browser_read_page',
      'browser_screenshot',
      'browser_scroll',
      'browser_stop',
      'browser_switch_tab',
      'browser_type',
      'browser_upload',
      'browser_verify',
      'browser_wait',
      'native_chrome_action',
      'native_chrome_deselect',
      'native_chrome_observe',
      'native_chrome_permissions',
      'native_chrome_select_tab',
      'native_chrome_tabs',
      'native_chrome_verify',
      'session_close',
      'session_create',
      'session_list',
      'session_switch',
      'task_approve_action',
      'task_checkpoint',
      'task_control',
      'task_create',
      'task_history',
      'task_next_step',
      'task_plan',
      'task_propose_action',
      'task_reject_action',
      'task_resume',
      'task_status',
      'task_summary',
    ]);
  });

  it('executes Phase 1 & Phase 2 tools over MCP stdio and rejects invalid URL schemes', async () => {
    const sessRes = await client.callTool({
      name: 'session_create',
      arguments: { name: 'e2e-sess', makeDefault: true },
    });
    expect(sessRes.isError).not.toBe(true);
    const sessData = JSON.parse((sessRes.content[0] as { type: 'text'; text: string }).text);

    const taskRes = await client.callTool({
      name: 'task_create',
      arguments: { description: 'E2E test task', session_id: sessData.sessionId },
    });
    const taskData = JSON.parse((taskRes.content[0] as { type: 'text'; text: string }).text);

    const openRes = await client.callTool({
      name: 'browser_open',
      arguments: { url: baseUrl, task_id: taskData.taskId },
    });
    expect(openRes.isError).not.toBe(true);
    const openText = (openRes.content[0] as { type: 'text'; text: string }).text;
    expect(openText).toContain('MCP E2E Page');
    expect(openText).toContain('Hello MCP');

    const obsRes = await client.callTool({
      name: 'browser_observe',
      arguments: { task_id: taskData.taskId },
    });
    expect(obsRes.isError).not.toBe(true);
    const obsData = JSON.parse((obsRes.content[0] as { type: 'text'; text: string }).text);
    expect(obsData.formattedElements.some((l: string) => l.includes('Button: Go'))).toBe(true);

    const shotRes = await client.callTool({
      name: 'browser_screenshot',
      arguments: {},
    });
    expect(shotRes.isError).not.toBe(true);
    expect(shotRes.content[0]?.type).toBe('image');

    const badRes = await client.callTool({
      name: 'browser_open',
      arguments: { url: 'file:///etc/passwd' },
    });
    expect(badRes.isError).toBe(true);
    const badText = (badRes.content[0] as { type: 'text'; text: string }).text;
    expect(badText).toContain('DISALLOWED_SCHEME');

    await client.callTool({
      name: 'session_close',
      arguments: { session_id: sessData.sessionId },
    });
  });
});
