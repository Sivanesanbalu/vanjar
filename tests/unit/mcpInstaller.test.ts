import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installMcpClientConfig,
  resolveMcpClientConfigPath,
} from '../../src/cli/mcpInstaller.js';

describe('Phase 7 MCP Client Config Installer', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('resolves client config paths and safely updates config with backup', async () => {
    expect(resolveMcpClientConfigPath('antigravity', { homeDir: '/tmp/h' })).toBe(
      '/tmp/h/.gemini/config/mcp_config.json'
    );
    expect(resolveMcpClientConfigPath('cursor', { cwd: '/tmp/proj' })).toBe(
      '/tmp/proj/.cursor/mcp.json'
    );

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-mcp-inst-'));
    tempDirs.push(dir);
    const cfgPath = path.join(dir, 'mcp_config.json');

    await fs.writeFile(
      cfgPath,
      JSON.stringify({ mcpServers: { existingTool: { command: 'echo' } } }, null, 2)
    );

    const res = await installMcpClientConfig({
      client: 'antigravity',
      entrypointPath: '/path/to/dist/index.js',
      configPath: cfgPath,
      bridgePort: 47821,
    });

    expect(res.backupPath).not.toBeNull();
    expect(await fs.stat(res.backupPath!).catch(() => null)).not.toBeNull();

    const updated = JSON.parse(await fs.readFile(cfgPath, 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(updated.mcpServers.existingTool?.command).toBe('echo');
    expect(updated.mcpServers.vanjar?.command).toBe('node');
    expect(updated.mcpServers.vanjar?.args).toEqual(['/path/to/dist/index.js']);
  });
});
