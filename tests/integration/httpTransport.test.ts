import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../../src/config/env.js';
import { createVanjarServer, VANJAR_VERSION } from '../../src/server.js';
import {
  resolveOrCreateHttpToken,
  VanjarHttpMcpServer,
} from '../../src/transport/httpServer.js';

describe('Streamable HTTP MCP Transport & Security', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('enforces Bearer auth, rejects untrusted origins, and exposes all 39 MCP tools over Streamable HTTP', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-http-'));
    tempDirs.push(homeDir);

    const auth = await resolveOrCreateHttpToken({
      homeDir,
      persistEnabled: true,
    });
    expect(auth.generated).toBe(true);
    expect(auth.token.length).toBeGreaterThanOrEqual(64);

    // Second call reuses persisted token
    const auth2 = await resolveOrCreateHttpToken({
      homeDir,
      persistEnabled: true,
    });
    expect(auth2.generated).toBe(false);
    expect(auth2.token).toBe(auth.token);

    const config = loadConfig({
      ...process.env,
      VANJAR_HOME_DIR: homeDir,
      VANJAR_PERSIST_ENABLED: 'false',
      VANJAR_BRIDGE_ENABLED: 'false',
      VANJAR_LOG_LEVEL: 'error',
    });
    const ctx = createVanjarServer(config);
    const httpMcp = new VanjarHttpMcpServer({
      host: '127.0.0.1',
      port: 0,
      token: auth.token,
      allowedOrigins: [],
      version: VANJAR_VERSION,
      logger: ctx.logger,
      createProtocolServer: ctx.createProtocolServer,
    });

    try {
      const info = await httpMcp.start();
      const baseUrl = `http://127.0.0.1:${info.port}`;

      // 1. Health endpoint
      const healthRes = await fetch(`${baseUrl}/health`);
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as { status: string; authRequired: boolean };
      expect(healthJson.status).toBe('ok');
      expect(healthJson.authRequired).toBe(true);

      // 2. Unauthenticated /mcp rejected with 401
      const unauthRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      expect(unauthRes.status).toBe(401);

      // 3. Invalid Bearer token rejected with 401
      const badAuthRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer wrong-token',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      expect(badAuthRes.status).toBe(401);

      // 4. Cross-origin request rejected with 403
      const badOriginRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.com',
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      });
      expect(badOriginRes.status).toBe(403);

      // 4b. Oversized body (> 1 MB) rejected with 413
      const bigRes = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${auth.token}`,
        },
        body: JSON.stringify({ pad: 'a'.repeat(1024 * 1024 + 100) }),
      });
      expect(bigRes.status).toBe(413);

      // 5. Authenticated MCP SDK client connects and lists all 40 tools
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${auth.token}`,
          },
        },
      });
      const client = new Client(
        { name: 'vanjar-http-test-client', version: '1.0.0' },
        { capabilities: {} }
      );
      await client.connect(transport);
      const listed = await client.listTools();
      expect(listed.tools.length).toBe(40);
      await client.close();
    } finally {
      await httpMcp.stop();
      await ctx.shutdown();
    }
  });
});
