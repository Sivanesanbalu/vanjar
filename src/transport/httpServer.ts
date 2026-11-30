import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { Logger } from '../utils/logger.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

export interface VanjarHttpMcpOptions {
  host: string;
  port: number;
  token: string;
  allowedOrigins: string[];
  version: string;
  logger: Logger;
  createProtocolServer: () => McpServer;
}

interface ActiveHttpSession {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
}

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const providedHash = crypto.createHash('sha256').update(provided).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function isLoopbackHost(host: string): boolean {
  const lower = host.trim().toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

function isLoopbackHeaderHost(headerHost: string): boolean {
  const lower = headerHost.trim().toLowerCase();
  return (
    /^127\.0\.0\.1(:\d+)?$/.test(lower) ||
    /^localhost(:\d+)?$/.test(lower) ||
    /^\[::1\](:\d+)?$/.test(lower)
  );
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let total = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        req.pause();
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/**
 * Resolves or creates a persistent 256-bit Bearer token for HTTP MCP mode
 * without ever writing the token to stdout logs.
 */
export async function resolveOrCreateHttpToken(params: {
  configuredToken?: string;
  homeDir: string;
  persistEnabled: boolean;
}): Promise<{ token: string; tokenFilePath: string | null; generated: boolean }> {
  if (params.configuredToken) {
    return { token: params.configuredToken, tokenFilePath: null, generated: false };
  }

  const tokenFilePath = path.join(params.homeDir, 'http-auth.json');
  if (params.persistEnabled) {
    try {
      const raw = await fs.readFile(tokenFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { token?: string };
      if (parsed.token && parsed.token.length >= 32) {
        return { token: parsed.token, tokenFilePath, generated: false };
      }
    } catch {
      // Generate a fresh token below
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  if (params.persistEnabled) {
    await fs.mkdir(params.homeDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(
      tokenFilePath,
      `${JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2)}\n`,
      { mode: 0o600 }
    );
  }
  return { token, tokenFilePath: params.persistEnabled ? tokenFilePath : null, generated: true };
}

export class VanjarHttpMcpServer {
  private server: http.Server | null = null;
  private sessions = new Map<string, ActiveHttpSession>();
  private boundPort = 0;

  constructor(private readonly options: VanjarHttpMcpOptions) {}

  get port(): number {
    return this.boundPort;
  }

  async start(): Promise<{ host: string; port: number; endpointUrl: string }> {
    if (this.server) {
      return {
        host: this.options.host,
        port: this.boundPort,
        endpointUrl: `http://${this.options.host}:${this.boundPort}/mcp`,
      };
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.options.port, this.options.host, () => {
        const addr = this.server!.address();
        if (addr && typeof addr !== 'string') {
          this.boundPort = addr.port;
        }
        resolve();
      });
    });

    this.options.logger.info('VANJAR Streamable HTTP MCP server listening', {
      host: this.options.host,
      port: this.boundPort,
      endpoint: '/mcp',
      authRequired: true,
    });

    return {
      host: this.options.host,
      port: this.boundPort,
      endpointUrl: `http://${this.options.host}:${this.boundPort}/mcp`,
    };
  }

  async stop(): Promise<void> {
    for (const [sid, session] of this.sessions.entries()) {
      this.sessions.delete(sid);
      await session.transport.close().catch(() => {});
      await session.server.close().catch(() => {});
    }
    if (!this.server) return;
    await new Promise<void>((resolve) => {
      this.server!.close(() => resolve());
    });
    this.server = null;
    this.boundPort = 0;
  }

  private validateOriginAndHost(req: http.IncomingMessage): { ok: boolean; status: number; error?: string } {
    const hostHeader = req.headers.host;
    if (
      isLoopbackHost(this.options.host) &&
      this.options.allowedOrigins.length === 0 &&
      hostHeader &&
      !isLoopbackHeaderHost(hostHeader)
    ) {
      return { ok: false, status: 403, error: 'Forbidden Host header for loopback MCP server' };
    }

    const originHeader = req.headers.origin;
    if (originHeader) {
      const normalizedOrigin = originHeader.trim().toLowerCase();
      if (this.options.allowedOrigins.length > 0) {
        if (!this.options.allowedOrigins.includes(normalizedOrigin)) {
          return { ok: false, status: 403, error: 'Origin not in VANJAR_HTTP_ALLOWED_ORIGINS' };
        }
      } else if (!isLoopbackOrigin(originHeader)) {
        return { ok: false, status: 403, error: 'Cross-origin browser requests are disabled' };
      }
    }

    return { ok: true, status: 200 };
  }

  private authenticate(req: http.IncomingMessage): boolean {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return false;
    }
    const provided = authHeader.slice('Bearer '.length).trim();
    if (!provided) return false;
    return timingSafeTokenMatch(provided, this.options.token);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const urlPath = (req.url ?? '/').split('?')[0];

    const hostCheck = this.validateOriginAndHost(req);
    if (!hostCheck.ok) {
      res.writeHead(hostCheck.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: hostCheck.error }));
      return;
    }

    if (urlPath === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          product: 'VANJAR',
          version: this.options.version,
          transport: 'streamable-http',
          authRequired: true,
        })
      );
      return;
    }

    if (urlPath !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not Found' }));
      return;
    }

    if (!this.authenticate(req)) {
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'Bearer realm="vanjar-mcp"',
      });
      res.end(JSON.stringify({ error: 'Unauthorized: valid Bearer token required' }));
      return;
    }

    try {
      const sessionIdHeader = req.headers['mcp-session-id'];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (sessionId && this.sessions.has(sessionId)) {
          const existing = this.sessions.get(sessionId)!;
          await existing.transport.handleRequest(req, res, body);
          return;
        }

        if (!sessionId && isInitializeRequest(body)) {
          const mcpServer = this.options.createProtocolServer();
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            onsessioninitialized: (newSessionId) => {
              this.sessions.set(newSessionId, { server: mcpServer, transport });
            },
          });
          transport.onclose = () => {
            if (transport.sessionId) {
              this.sessions.delete(transport.sessionId);
            }
          };
          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }

        res.writeHead(sessionId ? 404 : 400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: {
              code: -32000,
              message: sessionId
                ? 'Unknown or expired MCP session ID'
                : 'Bad Request: missing mcp-session-id or initialize payload',
            },
            id: null,
          })
        );
        return;
      }

      if (req.method === 'GET' || req.method === 'DELETE') {
        if (!sessionId || !this.sessions.has(sessionId)) {
          res.writeHead(sessionId ? 404 : 400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid or missing mcp-session-id' }));
          return;
        }
        const existing = this.sessions.get(sessionId)!;
        await existing.transport.handleRequest(req, res);
        if (req.method === 'DELETE') {
          this.sessions.delete(sessionId);
          await existing.server.close().catch(() => {});
        }
        return;
      }

      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode ?? 500;
      const message = err instanceof Error ? err.message : String(err);
      this.options.logger.error('HTTP MCP request error', { statusCode, error: message });
      if (!res.headersSent) {
        res.writeHead(statusCode, {
          'Content-Type': 'application/json',
          ...(statusCode === 413 ? { Connection: 'close' } : {}),
        });
        res.end(JSON.stringify({ error: message }));
      }
    }
  }
}
