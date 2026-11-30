import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface VanjarPaths {
  homeDir: string;
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  logsDir: string;
  stateFilePath: string;
  pidFilePath: string;
  configFilePath: string;
}

export function resolveVanjarPaths(options?: {
  homeDir?: string;
  dbPath?: string;
}): VanjarPaths {
  const homeDir = options?.homeDir
    ? path.resolve(options.homeDir)
    : path.join(os.homedir(), '.vanjar');
  const dataDir = path.join(homeDir, 'data');
  const dbPath = options?.dbPath
    ? path.resolve(options.dbPath)
    : path.join(dataDir, 'vanjar.db');

  return {
    homeDir,
    dataDir,
    dbPath,
    backupsDir: path.join(homeDir, 'backups'),
    logsDir: path.join(homeDir, 'logs'),
    stateFilePath: path.join(homeDir, 'bridge-state.json'),
    pidFilePath: path.join(homeDir, 'vanjar.pid'),
    configFilePath: path.join(homeDir, 'config.json'),
  };
}

export async function ensureVanjarDirectories(paths: VanjarPaths): Promise<void> {
  await fs.mkdir(paths.homeDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.dataDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.backupsDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.logsDir, { recursive: true, mode: 0o700 });
}
