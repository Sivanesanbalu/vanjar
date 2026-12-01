import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer, VANJAR_VERSION } from '../../src/server.js';
import { VanjarHttpMcpServer } from '../../src/transport/httpServer.js';

const EXPECTED_TOOLS = [
  'browser_open',
  'browser_read_page',
  'browser_observe',
  'browser_action',
  'browser_click',
  'browser_type',
  'browser_fill',
  'browser_scroll',
  'browser_screenshot',
  'browser_get_tabs',
  'browser_switch_tab',
  'browser_extract',
  'browser_wait',
  'browser_upload',
  'browser_back',
  'browser_stop',
  'session_create',
  'session_list',
  'session_close',
  'session_switch',
  'task_create',
  'task_status',
  'task_history',
  'task_control',
  'task_plan',
  'task_next_step',
  'task_propose_action',
  'task_approve_action',
  'task_reject_action',
  'task_checkpoint',
  'task_resume',
  'task_summary',
  'browser_verify',
  'native_chrome_tabs',
  'native_chrome_select_tab',
  'native_chrome_permissions',
  'native_chrome_observe',
  'native_chrome_action',
  'native_chrome_verify',
  'native_chrome_deselect',
] as const;

describe('All 40 MCP Tools Protocol & Concurrency QA', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('exposes all 40 tools with valid schemas and handles concurrent & error calls over Streamable HTTP', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-39tools-'));
    tempDirs.push(homeDir);

    const config = loadConfig({
      ...process.env,
      VANJAR_HOME_DIR: homeDir,
      VANJAR_PERSIST_ENABLED: 'false',
      VANJAR_BRIDGE_ENABLED: 'false',
      VANJAR_LOG_LEVEL: 'error',
    });
    const ctx = createVanjarServer(config);
    const token = 'test-bearer-token-0123456789abcdef0123456789abcdef';
    const httpMcp = new VanjarHttpMcpServer({
      host: '127.0.0.1',
      port: 0,
      token,
      allowedOrigins: [],
      version: VANJAR_VERSION,
      logger: ctx.logger,
      createProtocolServer: ctx.createProtocolServer,
    });

    try {
      const info = await httpMcp.start();
      const transport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${info.port}/mcp`),
        { requestInit: { headers: { Authorization: `Bearer ${token}` } } }
      );
      const client = new Client({ name: 'qa-39-client', version: '1.0.0' }, { capabilities: {} });
      await client.connect(transport);

      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name);
      expect(names.length).toBe(EXPECTED_TOOLS.length);
      for (const expected of EXPECTED_TOOLS) {
        expect(names).toContain(expected);
      }

      // Concurrent read-only calls
      const [sessList, natTabs] = await Promise.all([
        client.callTool({ name: 'session_list', arguments: {} }),
        client.callTool({ name: 'native_chrome_tabs', arguments: {} }),
      ]);
      expect(sessList.isError).not.toBe(true);
      expect(natTabs.isError).not.toBe(true);

      // Task lifecycle via MCP protocol
      const createdTask = await client.callTool({
        name: 'task_create',
        arguments: { description: 'MCP protocol QA task', totalSteps: 3 },
      });
      const taskData = JSON.parse((createdTask.content as Array<{ text: string }>)[0].text) as {
        taskId: string;
      };
      expect(taskData.taskId).toBeTruthy();

      const planned = await client.callTool({
        name: 'task_plan',
        arguments: {
          task_id: taskData.taskId,
          operation: 'set',
          steps: [
            {
              description: 'Verify MCP task engine',
              actionType: 'browser_verify',
              target: 'page',
              expectedResult: 'verified',
            },
          ],
        },
      });
      expect(planned.isError).not.toBe(true);

      const summary = await client.callTool({
        name: 'task_summary',
        arguments: { task_id: taskData.taskId },
      });
      expect(summary.isError).not.toBe(true);

      // Invalid SSRF URL handled cleanly as tool error without crashing server
      const badOpen = await client.callTool({
        name: 'browser_open',
        arguments: { url: 'http://127.0.0.1:80/' },
      });
      expect(badOpen.isError).toBe(true);

      await client.close();
    } finally {
      await httpMcp.stop();
      await ctx.shutdown();
    }
  });
});
