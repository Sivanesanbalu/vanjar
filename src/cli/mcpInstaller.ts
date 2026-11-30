import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type SupportedMcpClient = 'antigravity' | 'claude' | 'cursor';

export function resolveMcpClientConfigPath(
  client: SupportedMcpClient,
  options?: { homeDir?: string; cwd?: string }
): string {
  const home = options?.homeDir ?? os.homedir();
  const cwd = options?.cwd ?? process.cwd();

  switch (client) {
    case 'antigravity':
      return path.join(home, '.gemini', 'config', 'mcp_config.json');
    case 'claude':
      if (process.platform === 'darwin') {
        return path.join(
          home,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json'
        );
      }
      return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    case 'cursor':
      return path.join(cwd, '.cursor', 'mcp.json');
  }
}

/**
 * Safely installs or updates the `vanjar` entry in an MCP client's config file,
 * creating a timestamped backup before modifying any existing file and never
 * overwriting other configured MCP servers.
 */
export async function installMcpClientConfig(params: {
  client: SupportedMcpClient;
  entrypointPath: string;
  configPath?: string;
  bridgePort?: number;
}): Promise<{ configPath: string; backupPath: string | null }> {
  const configPath = params.configPath ?? resolveMcpClientConfigPath(params.client);
  await fs.mkdir(path.dirname(configPath), { recursive: true });

  let existing: Record<string, unknown> = {};
  let backupPath: string | null = null;

  try {
    const raw = await fs.readFile(configPath, 'utf8');
    existing = JSON.parse(raw) as Record<string, unknown>;
    backupPath = `${configPath}.bak-${Date.now()}`;
    await fs.writeFile(backupPath, raw, { mode: 0o600 });
  } catch {
    existing = {};
  }

  const mcpServers =
    existing.mcpServers && typeof existing.mcpServers === 'object'
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};

  mcpServers.vanjar = {
    command: 'node',
    args: [params.entrypointPath],
    env: {
      VANJAR_HEADLESS: 'true',
      VANJAR_ALLOW_LOCALHOST: 'false',
      VANJAR_BRIDGE_ENABLED: 'true',
      VANJAR_BRIDGE_PORT: String(params.bridgePort ?? 47821),
      VANJAR_LOG_LEVEL: 'info',
    },
  };

  const next = { ...existing, mcpServers };
  await fs.writeFile(configPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return { configPath, backupPath };
}
