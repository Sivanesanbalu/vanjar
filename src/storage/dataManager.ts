import fs from 'node:fs/promises';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { sanitizeLogMeta } from '../security/redaction.js';
import type { VanjarDatabase } from './database.js';
import type {
  HistoryRepository,
  TaskMemoryRepository,
  TaskRepository,
} from './repositories.js';

export interface StorageStats {
  dbPath: string;
  schemaVersion: number;
  dbSizeBytes: number;
  tasksCount: number;
  actionHistoryCount: number;
  approvalHistoryCount: number;
  reportsCount: number;
}

export class VanjarDataManager {
  constructor(
    private readonly vanjarDb: VanjarDatabase,
    private readonly taskRepo: TaskRepository,
    private readonly memoryRepo: TaskMemoryRepository,
    private readonly historyRepo: HistoryRepository,
    private readonly backupsDir: string
  ) {}

  async getStorageStats(): Promise<StorageStats> {
    let dbSizeBytes = 0;
    if (this.vanjarDb.dbPath !== ':memory:') {
      const stat = await fs.stat(this.vanjarDb.dbPath).catch(() => null);
      dbSizeBytes = stat?.size ?? 0;
    }

    const count = (table: string): number => {
      const row = this.vanjarDb.db
        .prepare(`SELECT COUNT(*) AS c FROM ${table};`)
        .get() as { c: number };
      return row.c;
    };

    return {
      dbPath: this.vanjarDb.dbPath,
      schemaVersion: this.vanjarDb.getSchemaVersion(),
      dbSizeBytes,
      tasksCount: count('tasks'),
      actionHistoryCount: count('action_history'),
      approvalHistoryCount: count('approval_history'),
      reportsCount: count('task_reports'),
    };
  }

  deleteTask(taskId: string): { deleted: boolean; reason?: string } {
    const task = this.taskRepo.getTask(taskId);
    if (!task) {
      return { deleted: false, reason: `Task "${taskId}" not found.` };
    }
    if (!['completed', 'failed', 'cancelled'].includes(task.status)) {
      return {
        deleted: false,
        reason: `Cannot delete active task "${taskId}" in state "${task.status}". Cancel it first.`,
      };
    }
    const deleted = this.taskRepo.deleteTask(taskId);
    return { deleted };
  }

  deleteAllCompletedHistory(): { deletedTasks: number; deletedHistory: number } {
    const deletedTasks = this.taskRepo.deleteNonActiveTasks();
    const deletedHistory = this.historyRepo.clearAll();
    return { deletedTasks, deletedHistory };
  }

  clearTaskMemory(taskId: string): void {
    this.memoryRepo.clearTaskMemory(taskId);
  }

  exportData(options?: { taskId?: string }) {
    if (options?.taskId) {
      const task = this.taskRepo.getTask(options.taskId);
      if (!task) {
        throw new Error(`Task "${options.taskId}" not found.`);
      }
      return sanitizeLogMeta({
        exportedAt: new Date().toISOString(),
        schemaVersion: this.vanjarDb.getSchemaVersion(),
        tasks: [task],
        history: this.historyRepo.query({ taskId: options.taskId, limit: 1000 }),
        memory: this.memoryRepo.getItems(options.taskId),
        report: this.taskRepo.getReport(options.taskId),
      });
    }

    const tasks = this.taskRepo.listTasks({ limit: 1000 });
    return sanitizeLogMeta({
      exportedAt: new Date().toISOString(),
      schemaVersion: this.vanjarDb.getSchemaVersion(),
      tasks,
      history: this.historyRepo.query({ limit: 1000 }),
      reports: tasks
        .map((t) => ({ taskId: t.taskId, report: this.taskRepo.getReport(t.taskId) }))
        .filter((r) => r.report !== null),
    });
  }

  async createBackup(destPath?: string): Promise<{ backupPath: string; sizeBytes: number }> {
    if (this.vanjarDb.dbPath === ':memory:') {
      throw new Error('Cannot create file backup from an in-memory database.');
    }

    const target = destPath
      ? path.resolve(destPath)
      : path.join(
          this.backupsDir,
          `vanjar-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`
        );

    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await backup(this.vanjarDb.db, target);
    const stat = await fs.stat(target);
    return { backupPath: target, sizeBytes: stat.size };
  }

  async validateAndRestoreBackup(srcPath: string): Promise<{ restoredFrom: string }> {
    if (this.vanjarDb.dbPath === ':memory:') {
      throw new Error('Cannot restore into an in-memory database.');
    }

    const resolvedSrc = path.resolve(srcPath);
    const stat = await fs.stat(resolvedSrc).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new Error(`Backup file not found: "${resolvedSrc}"`);
    }

    // Verify SQLite integrity & schema_migrations table before touching live DB
    const testDb = new DatabaseSync(resolvedSrc, { readOnly: true });
    try {
      const check = testDb.prepare('PRAGMA integrity_check;').get() as
        | { integrity_check: string }
        | undefined;
      if (!check || check.integrity_check !== 'ok') {
        throw new Error(`Backup integrity check failed: ${check?.integrity_check ?? 'invalid'}`);
      }
      const hasMigrations = testDb
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations';`
        )
        .get();
      if (!hasMigrations) {
        throw new Error('Backup file is not a valid VANJAR database.');
      }
    } finally {
      testDb.close();
    }

    this.vanjarDb.close();
    await fs.copyFile(resolvedSrc, this.vanjarDb.dbPath);
    return { restoredFrom: resolvedSrc };
  }
}
