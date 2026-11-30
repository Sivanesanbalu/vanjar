import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureVanjarDirectories, type VanjarPaths } from '../config/paths.js';

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function readPidFile(pidFilePath: string): Promise<number | null> {
  try {
    const raw = (await fsp.readFile(pidFilePath, 'utf8')).trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function startDaemon(params: {
  entrypointPath: string;
  paths: VanjarPaths;
  env?: NodeJS.ProcessEnv;
}): Promise<{ pid: number; logPath: string }> {
  await ensureVanjarDirectories(params.paths);
  const existingPid = await readPidFile(params.paths.pidFilePath);
  if (existingPid && isProcessAlive(existingPid)) {
    throw new Error(`VANJAR daemon is already running (PID ${existingPid}).`);
  }

  // Clean up stale PID file if present
  await fsp.rm(params.paths.pidFilePath, { force: true });

  const logPath = path.join(params.paths.logsDir, 'vanjar.log');
  const outFd = fs.openSync(logPath, 'a', 0o600);

  const child = spawn(process.execPath, [params.entrypointPath, 'mcp'], {
    detached: true,
    stdio: ['ignore', outFd, outFd],
    env: { ...process.env, ...params.env },
  });
  child.unref();
  fs.closeSync(outFd);

  if (!child.pid) {
    throw new Error('Failed to spawn VANJAR background process.');
  }

  await fsp.writeFile(params.paths.pidFilePath, String(child.pid), { mode: 0o600 });
  return { pid: child.pid, logPath };
}

export async function stopDaemon(pidFilePath: string): Promise<{
  stopped: boolean;
  pid: number | null;
  staleCleaned: boolean;
}> {
  const pid = await readPidFile(pidFilePath);
  if (!pid) {
    return { stopped: false, pid: null, staleCleaned: false };
  }

  if (!isProcessAlive(pid)) {
    await fsp.rm(pidFilePath, { force: true });
    return { stopped: false, pid, staleCleaned: true };
  }

  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && isProcessAlive(pid)) {
    await new Promise((r) => setTimeout(r, 100));
  }

  if (isProcessAlive(pid)) {
    process.kill(pid, 'SIGKILL');
  }

  await fsp.rm(pidFilePath, { force: true });
  return { stopped: true, pid, staleCleaned: false };
}
