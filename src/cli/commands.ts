import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright';
import { generateBridgeToken, generatePairingCode } from '../bridge/security.js';
import { type AppConfig, loadConfig } from '../config/env.js';
import { ensureVanjarDirectories, resolveVanjarPaths } from '../config/paths.js';
import { createVanjarServer, VANJAR_VERSION } from '../server.js';
import {
  CANONICAL_MCP_CLIENTS,
  detectMcpClients,
  getCompatibilityMatrix,
  installMcpClientConfig,
  normalizeMcpClient,
  type SupportedMcpClient,
} from './mcpInstaller.js';
import { VanjarDatabase } from '../storage/database.js';
import { VanjarDataManager } from '../storage/dataManager.js';
import { LATEST_SCHEMA_VERSION } from '../storage/migrations.js';
import {
  SqliteHistoryRepository,
  SqliteTaskMemoryRepository,
  SqliteTaskRepository,
} from '../storage/sqliteRepositories.js';
import { isProcessAlive, readPidFile, startDaemon, stopDaemon } from './daemon.js';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runDoctor(
  config: AppConfig,
  options?: { launchChromium?: boolean; repoRoot?: string }
): Promise<{ ok: boolean; checks: DoctorCheck[] }> {
  const checks: DoctorCheck[] = [];
  const paths = resolveVanjarPaths({
    homeDir: config.VANJAR_HOME_DIR,
    dbPath: config.VANJAR_DB_PATH,
  });

  // 1. Node.js version
  // node:sqlite (used for persistence) needs Node.js 22.5+, matching package.json engines.
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  checks.push({
    name: 'node_version',
    ok: major > 22 || (major === 22 && minor >= 5),
    detail: `Node.js ${process.version} (requires >=22.5.0)`,
  });

  // 2. Application directories
  try {
    await ensureVanjarDirectories(paths);
    checks.push({
      name: 'app_directories',
      ok: true,
      detail: `Writable home at ${paths.homeDir}`,
    });
  } catch (err) {
    checks.push({
      name: 'app_directories',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Database & integrity
  try {
    const db = new VanjarDatabase(paths.dbPath);
    const schemaVersion = db.getSchemaVersion();
    db.close();
    checks.push({
      name: 'sqlite_database',
      ok: schemaVersion === LATEST_SCHEMA_VERSION,
      detail: `Integrity OK, schema v${schemaVersion} at ${paths.dbPath}`,
    });
  } catch (err) {
    checks.push({
      name: 'sqlite_database',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Playwright Chromium executable & optional launch
  try {
    const exePath = chromium.executablePath();
    const exists = fs.existsSync(exePath);
    if (exists && (options?.launchChromium ?? true)) {
      const browser = await chromium.launch({ headless: true });
      await browser.close();
    }
    checks.push({
      name: 'playwright_chromium',
      ok: exists,
      detail: exists ? `Chromium ready at ${exePath}` : `Chromium binary missing at ${exePath}`,
    });
  } catch (err) {
    checks.push({
      name: 'playwright_chromium',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. Bridge port availability
  if (config.VANJAR_BRIDGE_ENABLED) {
    const port = config.VANJAR_BRIDGE_PORT;
    const portFree = await checkPortAvailable(port);
    if (portFree) {
      checks.push({ name: 'bridge_port', ok: true, detail: `127.0.0.1:${port} available` });
    } else {
      // Busy is fine only when the occupant is a VANJAR bridge (e.g. started by an MCP client).
      const occupant = await probeVanjarBridge(port);
      checks.push({
        name: 'bridge_port',
        ok: occupant !== null,
        detail: occupant
          ? `127.0.0.1:${port} in use by a running VANJAR bridge (v${occupant})`
          : `127.0.0.1:${port} is in use by another program. Stop it or set VANJAR_BRIDGE_PORT to a free port.`,
      });
    }
  }

  // 6. Chrome Extension dist manifest
  const repoRoot = options?.repoRoot ?? path.resolve(import.meta.dirname, '..', '..');
  const extManifestPath = path.join(repoRoot, 'extension', 'dist', 'manifest.json');
  const extBuilt = fs.existsSync(extManifestPath);
  checks.push({
    name: 'extension_build',
    ok: extBuilt,
    detail: extBuilt
      ? `Manifest V3 built at ${extManifestPath}`
      : 'Extension not built yet (run: npm run build:extension)',
  });

  // 7. Security defaults
  checks.push({
    name: 'security_defaults',
    ok: !config.WEBPILOT_ALLOW_LOCALHOST,
    detail: config.WEBPILOT_ALLOW_LOCALHOST
      ? 'WARNING: VANJAR_ALLOW_LOCALHOST=true (dev mode)'
      : 'Localhost/private-IP SSRF protection active',
  });

  // 8. MCP Transport configuration
  const httpAuthFile = path.join(paths.homeDir, 'http-auth.json');
  const hasHttpToken = Boolean(config.VANJAR_HTTP_TOKEN) || fs.existsSync(httpAuthFile);
  const nonLoopbackHttp =
    config.VANJAR_MCP_TRANSPORT === 'http' &&
    !['127.0.0.1', 'localhost', '::1'].includes(config.VANJAR_HTTP_HOST);
  checks.push({
    name: 'mcp_transport',
    ok: !(nonLoopbackHttp && !config.VANJAR_HTTP_TOKEN),
    detail:
      config.VANJAR_MCP_TRANSPORT === 'http'
        ? `Streamable HTTP (${config.VANJAR_HTTP_HOST}:${config.VANJAR_HTTP_PORT}/mcp, auth=${hasHttpToken ? 'configured' : 'auto-on-start'})`
        : 'STDIO (default local MCP transport; Streamable HTTP available via --transport http)',
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}

export async function runCli(
  argv: string[],
  options?: { entrypointPath?: string; repoRoot?: string }
): Promise<number> {
  const cmd = argv[0];
  const args = argv.slice(1);
  const config = loadConfig();
  const paths = resolveVanjarPaths({
    homeDir: config.VANJAR_HOME_DIR,
    dbPath: config.VANJAR_DB_PATH,
  });
  const repoRoot = options?.repoRoot ?? path.resolve(import.meta.dirname, '..', '..');

  switch (cmd) {
    case '--help':
    case '-h':
    case 'help': {
      printMainHelp();
      return 0;
    }

    case 'version':
    case '--version':
    case '-v': {
      let schemaVersion = LATEST_SCHEMA_VERSION;
      if (fs.existsSync(paths.dbPath)) {
        const db = new VanjarDatabase(paths.dbPath, { skipAutoMigrate: true });
        schemaVersion = db.getSchemaVersion();
        db.close();
      }
      let extVersion = VANJAR_VERSION;
      const extManifest = path.join(repoRoot, 'extension', 'dist', 'manifest.json');
      if (fs.existsSync(extManifest)) {
        const parsed = JSON.parse(fs.readFileSync(extManifest, 'utf8')) as { version?: string };
        if (parsed.version) extVersion = parsed.version;
      }
      process.stdout.write(
        `${JSON.stringify(
          {
            product: 'VANJAR',
            version: VANJAR_VERSION,
            nodeVersion: process.version,
            dbSchemaVersion: schemaVersion,
            extensionVersion: extVersion,
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    case 'setup': {
      if (args.includes('--help') || args.includes('-h')) {
        printSetupHelp();
        return 0;
      }

      await ensureVanjarDirectories(paths);
      const db = new VanjarDatabase(paths.dbPath);
      const schemaVersion = db.getSchemaVersion();
      db.close();

      if (!fs.existsSync(paths.stateFilePath)) {
        await fsp.writeFile(
          paths.stateFilePath,
          JSON.stringify(
            {
              url: `http://127.0.0.1:${config.VANJAR_BRIDGE_PORT}`,
              port: config.VANJAR_BRIDGE_PORT,
              pairingCode: generatePairingCode(),
              token: generateBridgeToken(),
              initializedAt: new Date().toISOString(),
            },
            null,
            2
          ),
          { mode: 0o600 }
        );
      }

      const clientIdx = args.indexOf('--client');
      const rawClient = clientIdx !== -1 ? args[clientIdx + 1] : undefined;
      if (clientIdx !== -1 && (!rawClient || rawClient.startsWith('-'))) {
        process.stderr.write(
          `Missing value for --client. Choose: ${CANONICAL_MCP_CLIENTS.join(', ')}.\n`
        );
        return 1;
      }

      let installedClientMsg = '';
      let manualSnippetBlock = '';
      let restartMsg = '';

      if (rawClient) {
        const canonical = normalizeMcpClient(rawClient);
        if (!canonical) {
          process.stderr.write(
            `Unsupported --client "${rawClient}". Choose: ${CANONICAL_MCP_CLIENTS.join(', ')} (alias: claude).\n`
          );
          return 1;
        }
        const entrypoint =
          options?.entrypointPath ?? path.resolve(repoRoot, 'dist', 'index.js');
        const res = await installMcpClientConfig({
          client: canonical as SupportedMcpClient,
          entrypointPath: entrypoint,
          bridgePort: config.VANJAR_BRIDGE_PORT,
          httpPort: config.VANJAR_HTTP_PORT,
          vanjarHomeDir: paths.homeDir,
        });
        if (res.autoConfigured) {
          installedClientMsg = `- MCP client (${res.displayName}): configured at ${res.configPath}${res.backupPath ? ` (backup: ${res.backupPath})` : ''} [validated=${res.validated}]\n`;
        } else {
          installedClientMsg = `- MCP client (${res.displayName}): manual setup required — generated template at ${res.configPath} (client NOT auto-configured)\n`;
          manualSnippetBlock = `\nGenerated configuration template (${res.configPath}):\n${res.generatedSnippet}`;
        }
        restartMsg = `- Next step: ${res.restartInstruction}\n`;
      }

      const doctor = await runDoctor(config, { launchChromium: false, repoRoot });
      process.stdout.write(`VANJAR Setup Complete (v${VANJAR_VERSION})\n`);
      process.stdout.write(`- Home directory: ${paths.homeDir}\n`);
      process.stdout.write(`- SQLite DB: ${paths.dbPath} (schema v${schemaVersion})\n`);
      process.stdout.write(`- Bridge state: ${paths.stateFilePath} (credentials stored securely, not echoed)\n`);
      if (installedClientMsg) process.stdout.write(installedClientMsg);
      if (restartMsg) process.stdout.write(restartMsg);
      for (const c of doctor.checks) {
        process.stdout.write(`- [${c.ok ? 'OK' : 'WARN'}] ${c.name}: ${c.detail}\n`);
      }
      if (manualSnippetBlock) process.stdout.write(manualSnippetBlock);
      return doctor.ok ? 0 : 1;
    }

    case 'clients': {
      const asJson = args.includes('--json');
      const detected = detectMcpClients({ vanjarHomeDir: paths.homeDir });
      if (asJson) {
        process.stdout.write(`${JSON.stringify({ version: VANJAR_VERSION, clients: detected }, null, 2)}\n`);
      } else {
        process.stdout.write(`VANJAR Supported MCP Clients (v${VANJAR_VERSION})\n\n`);
        for (const item of detected) {
          const badge =
            item.status === 'configured'
              ? 'CONFIGURED'
              : item.status === 'manual_only'
                ? 'MANUAL'
                : 'NOT_CONFIGURED';
          process.stdout.write(
            `- [${badge}] ${item.displayName} (${item.client}) | transport: ${item.transport}\n  ${item.detail}\n`
          );
        }
      }
      return 0;
    }

    case 'compatibility': {
      const asJson = args.includes('--json');
      const matrix = getCompatibilityMatrix();
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify(
            {
              version: VANJAR_VERSION,
              toolsCount: 39,
              transports: ['stdio', 'streamable-http'],
              clients: matrix,
            },
            null,
            2
          )}\n`
        );
      } else {
        process.stdout.write(`VANJAR Universal MCP Compatibility Matrix (v${VANJAR_VERSION})\n`);
        process.stdout.write(`Tools: 39 | Transports: stdio, streamable-http\n\n`);
        for (const row of matrix) {
          process.stdout.write(
            `- ${row.displayName} (${row.client})\n  Transport: ${row.transport} | Auto-setup: ${row.autoSetup ? 'Yes' : 'No (template)'} | Command: ${row.setupCommand}\n  Notes: ${row.notes}\n`
          );
        }
      }
      return 0;
    }

    case 'doctor': {
      const noLaunch = args.includes('--no-browser-launch');
      const asJson = args.includes('--json');
      const doctor = await runDoctor(config, { launchChromium: !noLaunch, repoRoot });
      if (asJson) {
        process.stdout.write(
          `${JSON.stringify(
            {
              version: VANJAR_VERSION,
              nodeVersion: process.version,
              ok: doctor.ok,
              checks: doctor.checks,
            },
            null,
            2
          )}\n`
        );
      } else {
        for (const c of doctor.checks) {
          process.stdout.write(`[${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.detail}\n`);
        }
      }
      return doctor.ok ? 0 : 1;
    }

    case 'status': {
      const pid = await readPidFile(paths.pidFilePath);
      const running = pid ? isProcessAlive(pid) : false;
      let dbStats: unknown = null;
      if (fs.existsSync(paths.dbPath)) {
        const db = new VanjarDatabase(paths.dbPath);
        const dm = new VanjarDataManager(
          db,
          new SqliteTaskRepository(db.db),
          new SqliteTaskMemoryRepository(db.db),
          new SqliteHistoryRepository(db.db),
          paths.backupsDir
        );
        dbStats = await dm.getStorageStats();
        db.close();
      }
      process.stdout.write(
        `${JSON.stringify(
          {
            version: VANJAR_VERSION,
            daemonRunning: running,
            pid: running ? pid : null,
            bridgeUrl: `http://127.0.0.1:${config.VANJAR_BRIDGE_PORT}`,
            storage: dbStats,
          },
          null,
          2
        )}\n`
      );
      return 0;
    }

    case 'start': {
      if (!args.includes('--daemon')) {
        return -1; // Signal caller to run foreground MCP stdio server
      }
      const entrypoint =
        options?.entrypointPath ?? path.resolve(repoRoot, 'dist', 'index.js');
      const started = await startDaemon({ entrypointPath: entrypoint, paths });
      process.stdout.write(
        `VANJAR background server started (PID ${started.pid}). Logs: ${started.logPath}\n`
      );
      return 0;
    }

    case 'stop': {
      const res = await stopDaemon(paths.pidFilePath);
      if (res.stopped) {
        process.stdout.write(`Stopped VANJAR daemon (PID ${res.pid}).\n`);
      } else if (res.staleCleaned) {
        process.stdout.write(`Cleaned stale PID file (PID ${res.pid} was not running).\n`);
      } else {
        process.stdout.write('No running VANJAR daemon found.\n');
      }
      return 0;
    }

    case 'export': {
      const taskIdx = args.indexOf('--task');
      const outIdx = args.indexOf('--out');
      const taskId = taskIdx !== -1 ? args[taskIdx + 1] : undefined;
      const outFile = outIdx !== -1 ? args[outIdx + 1] : undefined;

      const db = new VanjarDatabase(paths.dbPath);
      const dm = new VanjarDataManager(
        db,
        new SqliteTaskRepository(db.db),
        new SqliteTaskMemoryRepository(db.db),
        new SqliteHistoryRepository(db.db),
        paths.backupsDir
      );
      try {
        const data = dm.exportData({ taskId });
        const json = `${JSON.stringify(data, null, 2)}\n`;
        if (outFile) {
          await fsp.writeFile(path.resolve(outFile), json, { mode: 0o600 });
          process.stdout.write(`Exported VANJAR data to ${path.resolve(outFile)}\n`);
        } else {
          process.stdout.write(json);
        }
        return 0;
      } finally {
        db.close();
      }
    }

    case 'backup': {
      const outIdx = args.indexOf('--out');
      const outFile = outIdx !== -1 ? args[outIdx + 1] : undefined;
      const db = new VanjarDatabase(paths.dbPath);
      const dm = new VanjarDataManager(
        db,
        new SqliteTaskRepository(db.db),
        new SqliteTaskMemoryRepository(db.db),
        new SqliteHistoryRepository(db.db),
        paths.backupsDir
      );
      try {
        const res = await dm.createBackup(outFile);
        process.stdout.write(`Backup created: ${res.backupPath} (${res.sizeBytes} bytes)\n`);
        return 0;
      } finally {
        db.close();
      }
    }

    case 'restore': {
      const src = args[0];
      if (!src) {
        process.stderr.write('Usage: vanjar restore <backup-file>\n');
        return 1;
      }
      const db = new VanjarDatabase(paths.dbPath);
      const dm = new VanjarDataManager(
        db,
        new SqliteTaskRepository(db.db),
        new SqliteTaskMemoryRepository(db.db),
        new SqliteHistoryRepository(db.db),
        paths.backupsDir
      );
      try {
        const res = await dm.validateAndRestoreBackup(src);
        process.stdout.write(`Database restored safely from ${res.restoredFrom}\n`);
        return 0;
      } catch (err) {
        db.close();
        process.stderr.write(
          `Restore failed: ${err instanceof Error ? err.message : String(err)}\n`
        );
        return 1;
      }
    }

    case 'logs': {
      const linesIdx = args.indexOf('--lines');
      const limit = linesIdx !== -1 ? Math.min(Math.max(Number(args[linesIdx + 1] ?? 50), 1), 500) : 50;
      const logFile = path.join(paths.logsDir, 'vanjar.log');
      if (!fs.existsSync(logFile)) {
        process.stdout.write(`No log file found at ${logFile}\n`);
        return 0;
      }
      const lines = (await fsp.readFile(logFile, 'utf8')).trim().split('\n');
      process.stdout.write(`${lines.slice(-limit).join('\n')}\n`);
      return 0;
    }

    case 'demo': {
      const srv = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`
          <!doctype html>
          <html>
            <head><title>VANJAR Demo Portal</title></head>
            <body>
              <h1>VANJAR Local Demo</h1>
              <label for="demo-query">Query</label>
              <input id="demo-query" type="text" placeholder="Type query" />
              <p id="demo-out">Ready</p>
              <button id="demo-btn" onclick="document.getElementById('demo-out').textContent='Done:' + document.getElementById('demo-query').value">Run Demo</button>
            </body>
          </html>
        `);
      });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
      const addr = srv.address();
      if (!addr || typeof addr === 'string') throw new Error('Demo server failed to bind');
      const demoUrl = `http://127.0.0.1:${addr.port}`;

      const demoConfig = loadConfig({
        ...process.env,
        VANJAR_HEADLESS: 'true',
        VANJAR_ALLOW_LOCALHOST: 'true',
        VANJAR_BRIDGE_ENABLED: 'false',
        VANJAR_LOG_LEVEL: 'error',
      });
      const ctx = createVanjarServer(demoConfig);
      try {
        const sess = await ctx.sessionManager.createSession({ name: 'demo', makeDefault: true });
        const task = ctx.taskManager.createTask({
          description: 'VANJAR self-test demo workflow',
          sessionId: sess.sessionId,
        });
        await ctx.actions.open({ url: demoUrl, session_id: sess.sessionId, task_id: task.taskId });
        const obs = await ctx.actions.observe({ session_id: sess.sessionId, task_id: task.taskId });
        const inputIdx = obs.elements.find((e) => e.accessibleName.includes('Query'))!.index;
        const btnIdx = obs.elements.find((e) => e.accessibleName === 'Run Demo')!.index;
        await ctx.actions.actByObservation({
          action: 'fill',
          element_index: inputIdx,
          value: 'hello-vanjar',
          session_id: sess.sessionId,
          task_id: task.taskId,
        });
        await ctx.actions.actByObservation({
          action: 'click',
          element_index: btnIdx,
          session_id: sess.sessionId,
          task_id: task.taskId,
        });
        const verify = await ctx.actions.verify({
          expectedTextPresent: 'Done:hello-vanjar',
          session_id: sess.sessionId,
          task_id: task.taskId,
        });
        ctx.taskManager.controlTask(task.taskId, 'complete');
        const report = ctx.taskManager.buildSummaryAndReport(task.taskId);
        process.stdout.write(
          `${JSON.stringify(
            {
              demo: 'passed',
              taskId: report.taskId,
              outcome: report.outcomeLabel,
              verified: verify.status,
              stepsExecuted: report.stepsExecuted,
            },
            null,
            2
          )}\n`
        );
        return verify.status === 'verified' ? 0 : 1;
      } finally {
        await ctx.shutdown();
        await new Promise<void>((r) => srv.close(() => r()));
      }
    }

    default:
      process.stderr.write(
        `Unknown VANJAR command "${cmd}". Run \`vanjar --help\` for usage.\n`
      );
      return 1;
  }
}

function printMainHelp(): void {
  process.stdout.write(
    [
      `VANJAR v${VANJAR_VERSION} — Universal AI Browser Automation MCP Server`,
      '',
      'Usage:',
      '  vanjar [command] [options]',
      '',
      'MCP Server Commands:',
      '  mcp [--transport stdio|http] [--host 127.0.0.1] [--port 47822]',
      '                        Start the VANJAR MCP server (default: stdio)',
      '  start --daemon        Start VANJAR background daemon',
      '  stop                  Stop VANJAR background daemon',
      '',
      'Setup & Compatibility:',
      '  setup [--client <name>]  Initialize VANJAR and configure an MCP client',
      '  setup --help             Show supported clients and setup options',
      '  clients [--json]         List supported MCP clients and detected status',
      '  compatibility [--json]   Show the universal client compatibility matrix',
      '',
      'Diagnostics & Data:',
      '  doctor [--no-browser-launch] [--json]  Run environment & security checks',
      '  demo                  Run an isolated local browser self-test',
      '  status                Show daemon, bridge, and SQLite storage status',
      '  version               Print version and schema metadata',
      '  backup [--out <file>] Create a hot SQLite backup',
      '  restore <backup-file> Validate and restore a SQLite backup',
      '  export [--task <id>] [--out <file>]  Export task/history data as JSON',
      '  logs [--lines <n>]    Show recent VANJAR log lines',
      '',
    ].join('\n')
  );
}

function printSetupHelp(): void {
  process.stdout.write(
    [
      `VANJAR Setup (v${VANJAR_VERSION})`,
      '',
      'Usage:',
      '  vanjar setup [--client <client>]',
      '',
      'Supported --client values:',
      '  antigravity     Google Antigravity (~/.gemini/config/mcp_config.json)',
      '  claude-desktop  Claude Desktop (claude_desktop_config.json; alias: claude)',
      '  claude-code     Claude Code (~/.claude.json)',
      '  codex           OpenAI Codex CLI (~/.codex/config.toml)',
      '  cursor          Cursor (.cursor/mcp.json)',
      '  chatgpt         ChatGPT Custom MCP (generates Streamable HTTP template)',
      '  generic         Generic MCP client (generates STDIO + HTTP template)',
      '',
      'Safety guarantees:',
      '  - Merges into existing client configs without overwriting other servers',
      '  - Preserves unrelated user settings',
      '  - Creates a timestamped .bak-* backup before modifying existing files',
      '  - Validates the generated configuration file',
      '',
    ].join('\n')
  );
}

function checkPortAvailable(port: number): Promise<boolean> {
  if (port === 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const tester = net
      .createServer()
      .once('error', () => resolve(false))
      .once('listening', () => {
        tester.close(() => resolve(true));
      })
      .listen(port, '127.0.0.1');
  });
}

/**
 * Returns the VANJAR version if a VANJAR bridge answers /health on the port,
 * otherwise null.
 */
async function probeVanjarBridge(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { service?: string; version?: string };
    return body.service === 'vanjar-bridge' ? String(body.version ?? 'unknown') : null;
  } catch {
    return null;
  }
}
