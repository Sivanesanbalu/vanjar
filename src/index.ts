#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { runCli } from './cli/commands.js';
import { loadConfig } from './config/env.js';
import { createVanjarServer, VANJAR_VERSION } from './server.js';
import { resolveOrCreateHttpToken, VanjarHttpMcpServer } from './transport/httpServer.js';

function parseMcpTransportArgs(args: string[]): {
  transport?: 'stdio' | 'http';
  host?: string;
  port?: number;
} {
  const transportIdx = args.indexOf('--transport');
  const hostIdx = args.indexOf('--host');
  const portIdx = args.indexOf('--port');

  const rawTransport = transportIdx !== -1 ? args[transportIdx + 1] : undefined;
  const transport =
    rawTransport === 'http' || rawTransport === 'stdio' ? rawTransport : undefined;
  const host = hostIdx !== -1 ? args[hostIdx + 1] : undefined;
  const rawPort = portIdx !== -1 ? Number(args[portIdx + 1]) : undefined;
  const port = rawPort !== undefined && Number.isInteger(rawPort) ? rawPort : undefined;

  return { transport, host, port };
}

async function startMcpServer(args: string[]): Promise<void> {
  const parsedArgs = parseMcpTransportArgs(args);
  const envOverrides: NodeJS.ProcessEnv = { ...process.env };
  if (parsedArgs.transport) envOverrides.VANJAR_MCP_TRANSPORT = parsedArgs.transport;
  if (parsedArgs.host) envOverrides.VANJAR_HTTP_HOST = parsedArgs.host;
  if (parsedArgs.port !== undefined) envOverrides.VANJAR_HTTP_PORT = String(parsedArgs.port);

  const config = loadConfig(envOverrides);
  const ctx = createVanjarServer(config);

  let httpServer: VanjarHttpMcpServer | null = null;

  const handleSignal = async (signal: string) => {
    ctx.logger.info('Received shutdown signal', { signal });
    if (httpServer) {
      await httpServer.stop().catch(() => {});
    }
    await ctx.shutdown();
    process.exit(0);
  };

  process.once('SIGINT', () => void handleSignal('SIGINT'));
  process.once('SIGTERM', () => void handleSignal('SIGTERM'));

  const bridgeInfo = await ctx.startBridge().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.logger.warn('VANJAR local bridge failed to start; MCP server will still run', {
      error: msg,
    });
    return null;
  });

  if (config.VANJAR_MCP_TRANSPORT === 'http') {
    const auth = await resolveOrCreateHttpToken({
      configuredToken: config.VANJAR_HTTP_TOKEN,
      homeDir: ctx.paths.homeDir,
      persistEnabled: config.VANJAR_PERSIST_ENABLED,
    });

    httpServer = new VanjarHttpMcpServer({
      host: config.VANJAR_HTTP_HOST,
      port: config.VANJAR_HTTP_PORT,
      token: auth.token,
      allowedOrigins: config.VANJAR_HTTP_ALLOWED_ORIGINS,
      version: VANJAR_VERSION,
      logger: ctx.logger,
      createProtocolServer: ctx.createProtocolServer,
    });

    const info = await httpServer.start();
    process.stderr.write(
      `VANJAR Streamable HTTP MCP server listening at ${info.endpointUrl} (Bearer auth required${auth.tokenFilePath ? `, token stored at ${auth.tokenFilePath}` : ''})\n`
    );
    return;
  }

  const transport = new StdioServerTransport();
  await ctx.server.connect(transport);
  ctx.logger.info('VANJAR MCP server connected via stdio', {
    headless: config.WEBPILOT_HEADLESS,
    allowLocalhost: config.WEBPILOT_ALLOW_LOCALHOST,
    bridgePort: bridgeInfo?.port ?? null,
    dbPath: ctx.db?.dbPath ?? 'memory',
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const isDirectMcpFlag = args[0] === 'mcp' || args[0] === '--transport';
  if (args.length > 0 && !isDirectMcpFlag) {
    const exitCode = await runCli(args);
    if (exitCode !== -1) {
      process.exit(exitCode);
    }
  }
  await startMcpServer(args);
}

main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`Fatal VANJAR MCP startup error: ${message}\n`);
  process.exit(1);
});
