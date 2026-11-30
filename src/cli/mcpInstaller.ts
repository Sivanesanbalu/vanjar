import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type CanonicalMcpClient =
  | 'antigravity'
  | 'claude-desktop'
  | 'claude-code'
  | 'chatgpt'
  | 'codex'
  | 'cursor'
  | 'generic';

export type SupportedMcpClient = CanonicalMcpClient | 'claude';

export const CANONICAL_MCP_CLIENTS: readonly CanonicalMcpClient[] = [
  'antigravity',
  'claude-desktop',
  'claude-code',
  'chatgpt',
  'codex',
  'cursor',
  'generic',
] as const;

export interface ClientMetadata {
  id: CanonicalMcpClient;
  displayName: string;
  transport: 'stdio' | 'streamable-http' | 'stdio | streamable-http';
  autoConfigurable: boolean;
  configFormat: 'json' | 'toml' | 'manual';
  restartInstruction: string;
  notes: string;
}

export const CLIENT_METADATA: Record<CanonicalMcpClient, ClientMetadata> = {
  antigravity: {
    id: 'antigravity',
    displayName: 'Google Antigravity',
    transport: 'stdio',
    autoConfigurable: true,
    configFormat: 'json',
    restartInstruction:
      'Reload Antigravity or start a new conversation to load VANJAR tools.',
    notes: 'Primary local STDIO integration (~/.gemini/config/mcp_config.json).',
  },
  'claude-desktop': {
    id: 'claude-desktop',
    displayName: 'Claude Desktop',
    transport: 'stdio',
    autoConfigurable: true,
    configFormat: 'json',
    restartInstruction:
      'Quit Claude Desktop completely (Cmd+Q on macOS) and reopen it, then check the MCP tools menu.',
    notes: 'Local STDIO integration via claude_desktop_config.json.',
  },
  'claude-code': {
    id: 'claude-code',
    displayName: 'Claude Code',
    transport: 'stdio',
    autoConfigurable: true,
    configFormat: 'json',
    restartInstruction:
      'Restart your Claude Code session or run `claude mcp list` to verify VANJAR is connected.',
    notes: 'User-scope config at ~/.claude.json (or project-scope .mcp.json).',
  },
  chatgpt: {
    id: 'chatgpt',
    displayName: 'ChatGPT (Custom MCP)',
    transport: 'streamable-http',
    autoConfigurable: false,
    configFormat: 'manual',
    restartInstruction:
      'Start VANJAR in Streamable HTTP mode behind HTTPS, then add the remote MCP URL and Bearer token in ChatGPT Connector / Developer settings.',
    notes:
      'Requires remote Streamable HTTP over HTTPS; local STDIO is not supported in ChatGPT web. Availability depends on ChatGPT plan/workspace.',
  },
  codex: {
    id: 'codex',
    displayName: 'OpenAI Codex CLI',
    transport: 'stdio',
    autoConfigurable: true,
    configFormat: 'toml',
    restartInstruction:
      'Start a new Codex CLI session and run `/mcp` or `codex mcp list` to verify VANJAR.',
    notes: 'Local STDIO integration via ~/.codex/config.toml ([mcp_servers.vanjar]).',
  },
  cursor: {
    id: 'cursor',
    displayName: 'Cursor',
    transport: 'stdio',
    autoConfigurable: true,
    configFormat: 'json',
    restartInstruction:
      'Open Cursor Settings -> MCP and click Refresh (or restart Cursor).',
    notes: 'Project config at .cursor/mcp.json (or global ~/.cursor/mcp.json).',
  },
  generic: {
    id: 'generic',
    displayName: 'Generic MCP Client',
    transport: 'stdio | streamable-http',
    autoConfigurable: false,
    configFormat: 'manual',
    restartInstruction:
      'Copy the generated STDIO or Streamable HTTP configuration into your MCP client and reload it.',
    notes: 'Standard MCP SDK configuration template for any compatible client.',
  },
};

export function normalizeMcpClient(input: string): CanonicalMcpClient | null {
  const normalized = input.trim().toLowerCase();
  if (normalized === 'claude') return 'claude-desktop';
  if ((CANONICAL_MCP_CLIENTS as readonly string[]).includes(normalized)) {
    return normalized as CanonicalMcpClient;
  }
  return null;
}

export function resolveMcpClientConfigPath(
  client: SupportedMcpClient,
  options?: {
    homeDir?: string;
    cwd?: string;
    vanjarHomeDir?: string;
    platform?: NodeJS.Platform;
    appDataDir?: string;
  }
): string {
  const canonical = normalizeMcpClient(client);
  if (!canonical) {
    throw new Error(`Unsupported MCP client: "${client}"`);
  }

  const home = options?.homeDir ?? os.homedir();
  const cwd = options?.cwd ?? process.cwd();
  const vanjarHome = options?.vanjarHomeDir ?? path.join(home, '.vanjar');
  const platform = options?.platform ?? process.platform;

  switch (canonical) {
    case 'antigravity':
      return path.join(home, '.gemini', 'config', 'mcp_config.json');
    case 'claude-desktop':
      if (platform === 'darwin') {
        return path.join(
          home,
          'Library',
          'Application Support',
          'Claude',
          'claude_desktop_config.json'
        );
      }
      if (platform === 'win32') {
        const appData = options?.appDataDir ?? process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
        return path.join(appData, 'Claude', 'claude_desktop_config.json');
      }
      return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
    case 'claude-code':
      return path.join(home, '.claude.json');
    case 'codex':
      return path.join(home, '.codex', 'config.toml');
    case 'cursor':
      return path.join(cwd, '.cursor', 'mcp.json');
    case 'chatgpt':
      return path.join(vanjarHome, 'clients', 'chatgpt-mcp.json');
    case 'generic':
      return path.join(vanjarHome, 'clients', 'generic-mcp.json');
  }
}

export interface VanjarStdioServerEntry {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function buildVanjarStdioEntry(params: {
  entrypointPath: string;
  bridgePort?: number;
}): VanjarStdioServerEntry {
  return {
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
}

export interface InstallMcpClientResult {
  client: CanonicalMcpClient;
  displayName: string;
  autoConfigured: boolean;
  manualSetupRequired: boolean;
  configPath: string;
  backupPath: string | null;
  validated: boolean;
  restartInstruction: string;
  generatedSnippet: string;
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildCodexTomlBlock(entry: VanjarStdioServerEntry): string {
  const argsList = entry.args.map((a) => `"${escapeTomlString(a)}"`).join(', ');
  const envLines = Object.entries(entry.env).map(
    ([k, v]) => `${k} = "${escapeTomlString(v)}"`
  );
  return [
    '[mcp_servers.vanjar]',
    `command = "${escapeTomlString(entry.command)}"`,
    `args = [${argsList}]`,
    '',
    '[mcp_servers.vanjar.env]',
    ...envLines,
  ].join('\n');
}

/**
 * Replaces or appends `[mcp_servers.vanjar]` and `[mcp_servers.vanjar.env]`
 * in a TOML file without disturbing other `[mcp_servers.*]` or top-level settings.
 */
export function mergeCodexTomlConfig(rawToml: string, entry: VanjarStdioServerEntry): string {
  const lines = rawToml.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const headerMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (headerMatch && headerMatch[1]) {
      const section = headerMatch[1].trim();
      if (section === 'mcp_servers.vanjar' || section === 'mcp_servers.vanjar.env') {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) {
      kept.push(line);
    }
  }

  const base = kept.join('\n').trimEnd();
  const block = buildCodexTomlBlock(entry);
  return base.length > 0 ? `${base}\n\n${block}\n` : `${block}\n`;
}

function validateCodexTomlConfig(rawToml: string, entrypointPath: string): boolean {
  return (
    rawToml.includes('[mcp_servers.vanjar]') &&
    rawToml.includes('[mcp_servers.vanjar.env]') &&
    rawToml.includes('command = "node"') &&
    rawToml.includes(escapeTomlString(entrypointPath))
  );
}

/**
 * Safely installs or updates the `vanjar` entry in an MCP client's config file,
 * creating a timestamped backup before modifying any existing file, preserving
 * other configured MCP servers and unrelated settings, and validating output.
 *
 * For manual-only clients (`chatgpt`, `generic`), generates a ready-to-copy
 * configuration template without claiming the client itself is auto-configured.
 */
export async function installMcpClientConfig(params: {
  client: SupportedMcpClient;
  entrypointPath: string;
  configPath?: string;
  bridgePort?: number;
  httpPort?: number;
  homeDir?: string;
  cwd?: string;
  vanjarHomeDir?: string;
}): Promise<InstallMcpClientResult> {
  const canonical = normalizeMcpClient(params.client);
  if (!canonical) {
    throw new Error(
      `Unsupported --client "${params.client}". Choose: ${CANONICAL_MCP_CLIENTS.join(', ')}.`
    );
  }

  const meta = CLIENT_METADATA[canonical];
  const configPath =
    params.configPath ??
    resolveMcpClientConfigPath(canonical, {
      homeDir: params.homeDir,
      cwd: params.cwd,
      vanjarHomeDir: params.vanjarHomeDir,
    });
  await fs.mkdir(path.dirname(configPath), { recursive: true });

  const stdioEntry = buildVanjarStdioEntry({
    entrypointPath: params.entrypointPath,
    bridgePort: params.bridgePort,
  });

  if (canonical === 'chatgpt') {
    const httpPort = params.httpPort ?? 47822;
    const template = {
      _note:
        'ChatGPT custom MCP requires a remote Streamable HTTP endpoint over HTTPS with Bearer/OAuth authentication. Local STDIO cannot be used directly in ChatGPT web.',
      transport: 'streamable-http',
      localServerCommand: `node ${params.entrypointPath} --transport http --port ${httpPort}`,
      endpointPath: '/mcp',
      authentication: {
        type: 'bearer',
        header: 'Authorization: Bearer <VANJAR_HTTP_TOKEN>',
      },
      remoteUrlExample: 'https://<your-https-tunnel-or-host>/mcp',
    };
    const snippet = `${JSON.stringify(template, null, 2)}\n`;
    await fs.writeFile(configPath, snippet, { mode: 0o600 });
    const parsed = JSON.parse(await fs.readFile(configPath, 'utf8')) as { transport?: string };
    return {
      client: canonical,
      displayName: meta.displayName,
      autoConfigured: false,
      manualSetupRequired: true,
      configPath,
      backupPath: null,
      validated: parsed.transport === 'streamable-http',
      restartInstruction: meta.restartInstruction,
      generatedSnippet: snippet,
    };
  }

  if (canonical === 'generic') {
    const httpPort = params.httpPort ?? 47822;
    const template = {
      mcpServers: {
        vanjar: stdioEntry,
      },
      streamableHttpExample: {
        url: `http://127.0.0.1:${httpPort}/mcp`,
        headers: {
          Authorization: 'Bearer <VANJAR_HTTP_TOKEN>',
        },
      },
    };
    const snippet = `${JSON.stringify(template, null, 2)}\n`;
    await fs.writeFile(configPath, snippet, { mode: 0o600 });
    const parsed = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
      mcpServers?: { vanjar?: { command?: string } };
    };
    return {
      client: canonical,
      displayName: meta.displayName,
      autoConfigured: false,
      manualSetupRequired: true,
      configPath,
      backupPath: null,
      validated: parsed.mcpServers?.vanjar?.command === 'node',
      restartInstruction: meta.restartInstruction,
      generatedSnippet: snippet,
    };
  }

  let backupPath: string | null = null;

  if (meta.configFormat === 'toml') {
    let existingRaw = '';
    try {
      existingRaw = await fs.readFile(configPath, 'utf8');
      backupPath = `${configPath}.bak-${Date.now()}`;
      await fs.writeFile(backupPath, existingRaw, { mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }

    const nextToml = mergeCodexTomlConfig(existingRaw, stdioEntry);
    await fs.writeFile(configPath, nextToml, { mode: 0o600 });
    const written = await fs.readFile(configPath, 'utf8');
    const validated = validateCodexTomlConfig(written, params.entrypointPath);
    if (!validated) {
      throw new Error(`Generated Codex TOML config failed validation at ${configPath}`);
    }

    return {
      client: canonical,
      displayName: meta.displayName,
      autoConfigured: true,
      manualSetupRequired: false,
      configPath,
      backupPath,
      validated,
      restartInstruction: meta.restartInstruction,
      generatedSnippet: buildCodexTomlBlock(stdioEntry),
    };
  }

  // JSON-based MCP clients: antigravity, claude-desktop, claude-code, cursor
  let existing: Record<string, unknown> = {};
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Root JSON value must be an object');
      }
      existing = parsed as Record<string, unknown>;
    } catch (parseErr) {
      throw new Error(
        `Existing config at ${configPath} is not valid JSON; aborting to avoid data loss (${parseErr instanceof Error ? parseErr.message : String(parseErr)})`
      );
    }
    backupPath = `${configPath}.bak-${Date.now()}`;
    await fs.writeFile(backupPath, raw, { mode: 0o600 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
    existing = {};
  }

  const mcpServers =
    existing.mcpServers &&
    typeof existing.mcpServers === 'object' &&
    !Array.isArray(existing.mcpServers)
      ? { ...(existing.mcpServers as Record<string, unknown>) }
      : {};

  mcpServers.vanjar = stdioEntry;
  const next = { ...existing, mcpServers };
  const serialized = `${JSON.stringify(next, null, 2)}\n`;
  await fs.writeFile(configPath, serialized, { mode: 0o600 });

  const written = JSON.parse(await fs.readFile(configPath, 'utf8')) as {
    mcpServers?: Record<string, { command?: string; args?: unknown[] }>;
  };
  const validated =
    written.mcpServers?.vanjar?.command === 'node' &&
    Array.isArray(written.mcpServers?.vanjar?.args) &&
    written.mcpServers.vanjar.args[0] === params.entrypointPath;

  if (!validated) {
    throw new Error(`Generated MCP JSON config failed validation at ${configPath}`);
  }

  return {
    client: canonical,
    displayName: meta.displayName,
    autoConfigured: true,
    manualSetupRequired: false,
    configPath,
    backupPath,
    validated,
    restartInstruction: meta.restartInstruction,
    generatedSnippet: `${JSON.stringify({ mcpServers: { vanjar: stdioEntry } }, null, 2)}\n`,
  };
}

export interface DetectedClientStatus {
  client: CanonicalMcpClient;
  displayName: string;
  transport: string;
  configPath: string;
  status: 'configured' | 'not_configured' | 'manual_only';
  detail: string;
}

export function detectMcpClients(options?: {
  homeDir?: string;
  cwd?: string;
  vanjarHomeDir?: string;
  platform?: NodeJS.Platform;
}): DetectedClientStatus[] {
  const results: DetectedClientStatus[] = [];

  for (const client of CANONICAL_MCP_CLIENTS) {
    const meta = CLIENT_METADATA[client];
    const configPath = resolveMcpClientConfigPath(client, options);

    if (!meta.autoConfigurable) {
      const templateExists = fsSync.existsSync(configPath);
      results.push({
        client,
        displayName: meta.displayName,
        transport: meta.transport,
        configPath,
        status: 'manual_only',
        detail: templateExists
          ? `Template generated at ${configPath} (manual client setup required)`
          : 'Manual setup required (run `vanjar setup --client ' + client + '` to generate template)',
      });
      continue;
    }

    if (!fsSync.existsSync(configPath)) {
      results.push({
        client,
        displayName: meta.displayName,
        transport: meta.transport,
        configPath,
        status: 'not_configured',
        detail: `Config file not found at ${configPath}`,
      });
      continue;
    }

    try {
      const raw = fsSync.readFileSync(configPath, 'utf8');
      if (meta.configFormat === 'toml') {
        const hasVanjar = raw.includes('[mcp_servers.vanjar]');
        results.push({
          client,
          displayName: meta.displayName,
          transport: meta.transport,
          configPath,
          status: hasVanjar ? 'configured' : 'not_configured',
          detail: hasVanjar
            ? `VANJAR configured in ${configPath}`
            : `Config exists at ${configPath}, but [mcp_servers.vanjar] is not present`,
        });
      } else {
        const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> };
        const hasVanjar = Boolean(
          parsed?.mcpServers && Object.prototype.hasOwnProperty.call(parsed.mcpServers, 'vanjar')
        );
        results.push({
          client,
          displayName: meta.displayName,
          transport: meta.transport,
          configPath,
          status: hasVanjar ? 'configured' : 'not_configured',
          detail: hasVanjar
            ? `VANJAR configured in ${configPath}`
            : `Config exists at ${configPath}, but "vanjar" entry is not present`,
        });
      }
    } catch (err) {
      results.push({
        client,
        displayName: meta.displayName,
        transport: meta.transport,
        configPath,
        status: 'not_configured',
        detail: `Unable to parse ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  return results;
}

export interface CompatibilityMatrixEntry {
  client: CanonicalMcpClient;
  displayName: string;
  transport: string;
  setupCommand: string;
  autoSetup: boolean;
  notes: string;
}

export function getCompatibilityMatrix(): CompatibilityMatrixEntry[] {
  return CANONICAL_MCP_CLIENTS.map((client) => {
    const meta = CLIENT_METADATA[client];
    return {
      client,
      displayName: meta.displayName,
      transport: meta.transport,
      setupCommand: `vanjar setup --client ${client}`,
      autoSetup: meta.autoConfigurable,
      notes: meta.notes,
    };
  });
}
