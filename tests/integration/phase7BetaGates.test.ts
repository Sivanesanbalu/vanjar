import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/commands.js';
import { Logger } from '../../src/utils/logger.js';

let homeDir: string;

beforeAll(async () => {
  homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-p7-'));
});

afterAll(async () => {
  await fs.rm(homeDir, { recursive: true, force: true });
});

describe('Phase 7 Beta Quality Gates: Demo, Diagnostics, Logs & MCP Compatibility', () => {
  it('runs vanjar demo, doctor --json, and rotating secret-redacted logs', async () => {
    const prevHome = process.env.VANJAR_HOME_DIR;
    const prevPort = process.env.VANJAR_BRIDGE_PORT;
    process.env.VANJAR_HOME_DIR = homeDir;
    process.env.VANJAR_BRIDGE_PORT = '0';

    try {
      const demoExit = await runCli(['demo']);
      expect(demoExit).toBe(0);

      const doctorExit = await runCli(['doctor', '--json', '--no-browser-launch']);
      expect(doctorExit).toBe(0);

      const logFile = path.join(homeDir, 'logs', 'vanjar.log');
      const logger = new Logger('info', logFile);
      logger.info('Beta diagnostic check', { apiKey: 'sk-secret123456789012345' });

      const logContent = await fs.readFile(logFile, 'utf8');
      expect(logContent).toContain('Beta diagnostic check');
      expect(logContent).not.toContain('sk-secret123456789012345');

      expect(await runCli(['logs', '--lines', '10'])).toBe(0);
    } finally {
      if (prevHome === undefined) delete process.env.VANJAR_HOME_DIR;
      else process.env.VANJAR_HOME_DIR = prevHome;
      if (prevPort === undefined) delete process.env.VANJAR_BRIDGE_PORT;
      else process.env.VANJAR_BRIDGE_PORT = prevPort;
    }
  });

  it('passes MCP client compatibility handshake and schema validation for all 40 tools', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.resolve(process.cwd(), 'dist/index.js'), 'mcp'],
      env: {
        ...process.env,
        VANJAR_HOME_DIR: homeDir,
        VANJAR_BRIDGE_ENABLED: 'false',
        VANJAR_LOG_LEVEL: 'error',
      },
    });
    const client = new Client({ name: 'compat-client', version: '1.0.0' });
    await client.connect(transport);

    const listed = await client.listTools();
    expect(listed.tools.length).toBe(40);
    for (const tool of listed.tools) {
      expect(tool.inputSchema.type).toBe('object');
    }

    const taskRes = await client.callTool({
      name: 'task_create',
      arguments: { description: 'Compatibility check task' },
    });
    const task = JSON.parse((taskRes.content[0] as { type: 'text'; text: string }).text);

    const summaryRes = await client.callTool({
      name: 'task_summary',
      arguments: { task_id: task.taskId },
    });
    expect(summaryRes.isError).not.toBe(true);

    await client.close();
  });
});
