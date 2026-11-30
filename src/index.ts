#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { runCli } from './cli/commands.js';
import { loadConfig } from './config/env.js';
import { createVanjarServer } from './server.js';

async function startMcpServer(): Promise<void> {
  const config = loadConfig();
  const ctx = createVanjarServer(config);

  const handleSignal = async (signal: string) => {
    ctx.logger.info('Received shutdown signal', { signal });
    await ctx.shutdown();
    process.exit(0);
  };

  process.once('SIGINT', () => void handleSignal('SIGINT'));
  process.once('SIGTERM', () => void handleSignal('SIGTERM'));

  const bridgeInfo = await ctx.startBridge().catch((err) => {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.logger.warn('VANJAR local bridge failed to start; MCP stdio will still run', {
      error: msg,
    });
    return null;
  });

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
  if (args.length > 0 && args[0] !== 'mcp') {
    const exitCode = await runCli(args);
    if (exitCode !== -1) {
      process.exit(exitCode);
    }
  }
  await startMcpServer();
}

main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`Fatal VANJAR MCP startup error: ${message}\n`);
  process.exit(1);
});
