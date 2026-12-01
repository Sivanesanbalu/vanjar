import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runDoctor } from '../../src/cli/commands.js';
import { loadConfig } from '../../src/config/env.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function startServer(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('bind failed');
  return addr.port;
}

async function doctorWithPort(port: number) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-doctor-'));
  cleanups.push(() => fs.rm(homeDir, { recursive: true, force: true }));
  const config = loadConfig({ VANJAR_HOME_DIR: homeDir, VANJAR_BRIDGE_PORT: String(port) });
  return runDoctor(config, { launchChromium: false });
}

describe('vanjar doctor', () => {
  it('requires Node.js 22.5+ (node:sqlite), matching package.json engines', async () => {
    const result = await doctorWithPort(0);
    const check = result.checks.find((c) => c.name === 'node_version')!;
    expect(check.detail).toContain('>=22.5.0');
  });

  it('passes bridge_port when the port is held by a running VANJAR bridge', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'vanjar-bridge', version: '9.9.9' }));
    });
    const check = (await doctorWithPort(port)).checks.find((c) => c.name === 'bridge_port')!;
    expect(check.ok).toBe(true);
    expect(check.detail).toContain('running VANJAR bridge (v9.9.9)');
  });

  it('fails bridge_port when another program holds the port', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(404);
      res.end('not vanjar');
    });
    const check = (await doctorWithPort(port)).checks.find((c) => c.name === 'bridge_port')!;
    expect(check.ok).toBe(false);
    expect(check.detail).toContain('VANJAR_BRIDGE_PORT');
  });
});

describe('config error messages', () => {
  it('names the VANJAR_* setting the user set, not the internal WEBPILOT_* key', () => {
    expect(() => loadConfig({ VANJAR_LOG_LEVEL: 'verbose' })).toThrowError(/VANJAR_LOG_LEVEL/);
    expect(() => loadConfig({ VANJAR_LOG_LEVEL: 'verbose' })).not.toThrowError(/WEBPILOT_/);
  });

  it('still names the legacy WEBPILOT_* setting when that is what was set', () => {
    expect(() => loadConfig({ WEBPILOT_LOG_LEVEL: 'verbose' })).toThrowError(/WEBPILOT_LOG_LEVEL/);
  });
});
