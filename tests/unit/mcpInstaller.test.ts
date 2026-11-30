import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CANONICAL_MCP_CLIENTS,
  detectMcpClients,
  getCompatibilityMatrix,
  installMcpClientConfig,
  normalizeMcpClient,
  resolveMcpClientConfigPath,
  type SupportedMcpClient,
} from '../../src/cli/mcpInstaller.js';

describe('Universal MCP Client Config Installer', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('resolves config paths for all supported clients and platforms', () => {
    expect(resolveMcpClientConfigPath('antigravity', { homeDir: '/tmp/h' })).toBe(
      '/tmp/h/.gemini/config/mcp_config.json'
    );
    expect(
      resolveMcpClientConfigPath('claude-desktop', { homeDir: '/tmp/h', platform: 'darwin' })
    ).toBe('/tmp/h/Library/Application Support/Claude/claude_desktop_config.json');
    expect(
      resolveMcpClientConfigPath('claude', { homeDir: '/tmp/h', platform: 'linux' })
    ).toBe('/tmp/h/.config/Claude/claude_desktop_config.json');
    expect(
      resolveMcpClientConfigPath('claude-desktop', {
        homeDir: '/tmp/h',
        platform: 'win32',
        appDataDir: 'C:\\Users\\test\\AppData\\Roaming',
      })
    ).toContain('claude_desktop_config.json');
    expect(resolveMcpClientConfigPath('claude-code', { homeDir: '/tmp/h' })).toBe(
      '/tmp/h/.claude.json'
    );
    expect(resolveMcpClientConfigPath('codex', { homeDir: '/tmp/h' })).toBe(
      '/tmp/h/.codex/config.toml'
    );
    expect(resolveMcpClientConfigPath('cursor', { cwd: '/tmp/proj' })).toBe(
      '/tmp/proj/.cursor/mcp.json'
    );
    expect(resolveMcpClientConfigPath('chatgpt', { vanjarHomeDir: '/tmp/v' })).toBe(
      '/tmp/v/clients/chatgpt-mcp.json'
    );
    expect(resolveMcpClientConfigPath('generic', { vanjarHomeDir: '/tmp/v' })).toBe(
      '/tmp/v/clients/generic-mcp.json'
    );
  });

  it('merges JSON client configs with backup, preserving existing servers and unrelated settings', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-mcp-json-'));
    tempDirs.push(dir);

    for (const client of ['antigravity', 'claude-desktop', 'claude-code', 'cursor'] as const) {
      const cfgPath = path.join(dir, `${client}.json`);
      await fs.writeFile(
        cfgPath,
        JSON.stringify(
          {
            theme: 'dark',
            autoApprove: false,
            mcpServers: {
              existingTool: { command: 'npx', args: ['-y', 'other-mcp'] },
            },
          },
          null,
          2
        )
      );

      const res = await installMcpClientConfig({
        client,
        entrypointPath: '/opt/vanjar/dist/index.js',
        configPath: cfgPath,
        bridgePort: 47821,
      });

      expect(res.autoConfigured).toBe(true);
      expect(res.manualSetupRequired).toBe(false);
      expect(res.validated).toBe(true);
      expect(res.backupPath).not.toBeNull();
      expect(await fs.stat(res.backupPath!).catch(() => null)).not.toBeNull();

      const updated = JSON.parse(await fs.readFile(cfgPath, 'utf8')) as {
        theme: string;
        autoApprove: boolean;
        mcpServers: Record<string, { command: string; args: string[] }>;
      };
      expect(updated.theme).toBe('dark');
      expect(updated.autoApprove).toBe(false);
      expect(updated.mcpServers.existingTool?.command).toBe('npx');
      expect(updated.mcpServers.vanjar?.command).toBe('node');
      expect(updated.mcpServers.vanjar?.args).toEqual(['/opt/vanjar/dist/index.js']);
    }
  });

  it('merges Codex TOML config safely with backup and preserves other servers/settings', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-mcp-toml-'));
    tempDirs.push(dir);
    const tomlPath = path.join(dir, 'config.toml');

    await fs.writeFile(
      tomlPath,
      [
        'model = "gpt-5-codex"',
        '',
        '[mcp_servers.other]',
        'command = "uvx"',
        'args = ["other-server"]',
        '',
        '[mcp_servers.vanjar]',
        'command = "old-node"',
        'args = ["/old/path.js"]',
        '',
        '[mcp_servers.vanjar.env]',
        'VANJAR_HEADLESS = "false"',
        '',
      ].join('\n')
    );

    const res = await installMcpClientConfig({
      client: 'codex',
      entrypointPath: '/opt/vanjar/dist/index.js',
      configPath: tomlPath,
    });

    expect(res.autoConfigured).toBe(true);
    expect(res.validated).toBe(true);
    expect(res.backupPath).not.toBeNull();

    const updated = await fs.readFile(tomlPath, 'utf8');
    expect(updated).toContain('model = "gpt-5-codex"');
    expect(updated).toContain('[mcp_servers.other]');
    expect(updated).toContain('command = "uvx"');
    expect(updated).not.toContain('old-node');
    expect(updated).toContain('[mcp_servers.vanjar]');
    expect(updated).toContain('args = ["/opt/vanjar/dist/index.js"]');
    expect(updated).toContain('[mcp_servers.vanjar.env]');
  });

  it('generates manual templates for chatgpt and generic without claiming auto-configuration', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-mcp-manual-'));
    tempDirs.push(dir);

    const chatgptRes = await installMcpClientConfig({
      client: 'chatgpt',
      entrypointPath: '/opt/vanjar/dist/index.js',
      vanjarHomeDir: dir,
      httpPort: 47822,
    });
    expect(chatgptRes.autoConfigured).toBe(false);
    expect(chatgptRes.manualSetupRequired).toBe(true);
    expect(chatgptRes.validated).toBe(true);
    const chatgptJson = JSON.parse(await fs.readFile(chatgptRes.configPath, 'utf8')) as {
      transport: string;
    };
    expect(chatgptJson.transport).toBe('streamable-http');

    const genericRes = await installMcpClientConfig({
      client: 'generic',
      entrypointPath: '/opt/vanjar/dist/index.js',
      vanjarHomeDir: dir,
    });
    expect(genericRes.autoConfigured).toBe(false);
    expect(genericRes.manualSetupRequired).toBe(true);
    expect(genericRes.validated).toBe(true);
  });

  it('rejects invalid clients and aborts safely on malformed JSON configs', async () => {
    expect(normalizeMcpClient('unknown-client')).toBeNull();
    await expect(
      installMcpClientConfig({
        client: 'unknown-client' as SupportedMcpClient,
        entrypointPath: '/opt/vanjar/dist/index.js',
      })
    ).rejects.toThrow(/Unsupported --client/);

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-mcp-bad-'));
    tempDirs.push(dir);
    const badPath = path.join(dir, 'bad.json');
    await fs.writeFile(badPath, '{not valid json');

    await expect(
      installMcpClientConfig({
        client: 'antigravity',
        entrypointPath: '/opt/vanjar/dist/index.js',
        configPath: badPath,
      })
    ).rejects.toThrow(/not valid JSON/);
    expect(await fs.readFile(badPath, 'utf8')).toBe('{not valid json');
  });

  it('detects configured vs unconfigured clients and builds compatibility matrix', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-detect-home-'));
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-detect-cwd-'));
    tempDirs.push(homeDir, cwd);

    await installMcpClientConfig({
      client: 'antigravity',
      entrypointPath: '/opt/vanjar/dist/index.js',
      homeDir,
      cwd,
    });

    const detected = detectMcpClients({ homeDir, cwd, vanjarHomeDir: path.join(homeDir, '.vanjar') });
    expect(detected.length).toBe(CANONICAL_MCP_CLIENTS.length);
    expect(detected.find((d) => d.client === 'antigravity')?.status).toBe('configured');
    expect(detected.find((d) => d.client === 'codex')?.status).toBe('not_configured');
    expect(detected.find((d) => d.client === 'chatgpt')?.status).toBe('manual_only');

    const matrix = getCompatibilityMatrix();
    expect(matrix.map((m) => m.client)).toEqual([...CANONICAL_MCP_CLIENTS]);
  });

  it('is idempotent on repeated setup runs and handles spaces in paths for JSON and TOML', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar spaces dir-'));
    tempDirs.push(baseDir);

    const spacedEntry = path.join(baseDir, 'my app', 'dist', 'index.js');
    const jsonCfg = path.join(baseDir, 'Application Support', 'mcp_config.json');
    const tomlCfg = path.join(baseDir, 'Codex Config', 'config.toml');

    // Run twice on JSON
    await installMcpClientConfig({ client: 'claude-desktop', entrypointPath: spacedEntry, configPath: jsonCfg });
    await installMcpClientConfig({ client: 'claude-desktop', entrypointPath: spacedEntry, configPath: jsonCfg });
    const parsedJson = JSON.parse(await fs.readFile(jsonCfg, 'utf8')) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    expect(Object.keys(parsedJson.mcpServers)).toEqual(['vanjar']);
    expect(parsedJson.mcpServers.vanjar?.args).toEqual([spacedEntry]);

    // Run twice on Codex TOML
    await installMcpClientConfig({ client: 'codex', entrypointPath: spacedEntry, configPath: tomlCfg });
    await installMcpClientConfig({ client: 'codex', entrypointPath: spacedEntry, configPath: tomlCfg });
    const rawToml = await fs.readFile(tomlCfg, 'utf8');
    expect(rawToml.match(/\[mcp_servers\.vanjar\]/g)?.length).toBe(1);
    expect(rawToml.match(/\[mcp_servers\.vanjar\.env\]/g)?.length).toBe(1);
    expect(rawToml).toContain(spacedEntry);
  });
});
