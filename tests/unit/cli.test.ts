import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../../src/cli/commands.js';

describe('Phase 5 CLI (setup, doctor, version, status, backup, export)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('runs version, setup, doctor, status, backup, and export in isolated VANJAR_HOME_DIR', async () => {
    const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-cli-'));
    tempDirs.push(homeDir);

    const prevHome = process.env.VANJAR_HOME_DIR;
    const prevPort = process.env.VANJAR_BRIDGE_PORT;
    process.env.VANJAR_HOME_DIR = homeDir;
    process.env.VANJAR_BRIDGE_PORT = '0';

    try {
      expect(await runCli(['version'])).toBe(0);
      expect(await runCli(['setup'])).toBe(0);
      expect(await runCli(['doctor', '--no-browser-launch'])).toBe(0);
      expect(await runCli(['status'])).toBe(0);

      const backupFile = path.join(homeDir, 'manual-backup.db');
      expect(await runCli(['backup', '--out', backupFile])).toBe(0);
      expect((await fs.stat(backupFile)).size).toBeGreaterThan(0);

      const exportFile = path.join(homeDir, 'export.json');
      expect(await runCli(['export', '--out', exportFile])).toBe(0);
      expect((await fs.stat(exportFile)).size).toBeGreaterThan(0);

      // Invalid command returns exit code 1
      expect(await runCli(['nonexistent_cmd'])).toBe(1);
    } finally {
      if (prevHome === undefined) delete process.env.VANJAR_HOME_DIR;
      else process.env.VANJAR_HOME_DIR = prevHome;
      if (prevPort === undefined) delete process.env.VANJAR_BRIDGE_PORT;
      else process.env.VANJAR_BRIDGE_PORT = prevPort;
    }
  });
});
