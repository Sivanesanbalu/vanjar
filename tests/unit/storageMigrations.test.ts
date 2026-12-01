import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseMigrationError, VanjarDatabase } from '../../src/storage/database.js';
import { VanjarDataManager } from '../../src/storage/dataManager.js';
import { MIGRATIONS } from '../../src/storage/migrations.js';
import {
  SqliteHistoryRepository,
  SqliteTaskMemoryRepository,
  SqliteTaskRepository,
} from '../../src/storage/sqliteRepositories.js';
import { ActionHistory } from '../../src/tasks/actionHistory.js';
import { TaskManager } from '../../src/tasks/taskManager.js';

describe('Phase 5 Storage, Migrations, Backup & Restore', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function makeTempDir() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vanjar-p5-'));
    tempDirs.push(dir);
    return dir;
  }

  it('skips a migration another process applied after our version read (concurrent startup)', async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, 'vanjar.db');

    // Process A opens the file but has not migrated yet.
    const dbA = new VanjarDatabase(dbPath, { skipAutoMigrate: true });
    // Process B starts and migrates fully.
    const dbB = new VanjarDatabase(dbPath);
    // Process A read the version before B finished (stale read of 0).
    dbA.getSchemaVersion = () => 0;

    expect(() => dbA.runMigrations()).not.toThrow();
    expect(dbB.getSchemaVersion()).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    dbA.db.close();
    dbB.db.close();
  });

  it('runs transactional migrations, upgrades v1 -> v2 with backup, and rolls back failed migrations', async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, 'vanjar.db');

    // Initialize at v1 only
    const dbV1 = new VanjarDatabase(dbPath, { migrations: [MIGRATIONS[0]!] });
    expect(dbV1.getSchemaVersion()).toBe(1);
    const taskRepoV1 = new SqliteTaskRepository(dbV1.db);
    const tmV1 = new TaskManager(new ActionHistory(10), undefined, undefined, {
      taskRepo: taskRepoV1,
    });
    const t = tmV1.createTask({ description: 'Persisted in v1' });
    tmV1.controlTask(t.taskId, 'complete');
    dbV1.close();

    // Upgrade to v2
    const dbV2 = new VanjarDatabase(dbPath);
    expect(dbV2.getSchemaVersion()).toBe(2);
    expect(await fs.stat(`${dbPath}.pre-v1-backup`).catch(() => null)).not.toBeNull();

    // Verify v1 task survived upgrade intact
    const hydrated = new SqliteTaskRepository(dbV2.db).getTask(t.taskId);
    expect(hydrated?.status).toBe('completed');
    expect(hydrated?.description).toBe('Persisted in v1');

    // Failed v3 migration rolls back cleanly without corrupting v2
    expect(() =>
      dbV2.runMigrations([
        ...MIGRATIONS,
        {
          version: 3,
          name: 'broken_migration',
          up: (db) => {
            db.exec('CREATE TABLE temp_ok (id INTEGER);');
            db.exec('THIS IS INVALID SQL SYNTAX;');
          },
        },
      ])
    ).toThrowError(DatabaseMigrationError);
    expect(dbV2.getSchemaVersion()).toBe(2);
    dbV2.close();
  });

  it('supports storage stats, task deletion guards, secret-redacted export, backup, and restore', async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, 'vanjar.db');
    const backupsDir = path.join(dir, 'backups');

    const db = new VanjarDatabase(dbPath);
    const taskRepo = new SqliteTaskRepository(db.db);
    const memoryRepo = new SqliteTaskMemoryRepository(db.db);
    const historyRepo = new SqliteHistoryRepository(db.db);
    const dm = new VanjarDataManager(db, taskRepo, memoryRepo, historyRepo, backupsDir);

    const history = new ActionHistory(50, historyRepo);
    const tm = new TaskManager(history, undefined, undefined, { taskRepo, memoryRepo });

    const activeTask = tm.createTask({ description: 'Active task' });
    const doneTask = tm.createTask({ description: 'Done task with Bearer secretTok12345' });
    tm.controlTask(doneTask.taskId, 'complete');

    // Cannot delete active task
    const delActive = dm.deleteTask(activeTask.taskId);
    expect(delActive.deleted).toBe(false);

    // Export redacts secrets
    const exported = dm.exportData() as { tasks: Array<{ description: string }> };
    expect(JSON.stringify(exported)).not.toContain('secretTok12345');

    // Create hot SQLite backup
    const bak = await dm.createBackup();
    expect(bak.sizeBytes).toBeGreaterThan(0);

    // Delete completed task, then restore from backup and verify it returns
    expect(dm.deleteTask(doneTask.taskId).deleted).toBe(true);
    expect(taskRepo.getTask(doneTask.taskId)).toBeNull();

    await dm.validateAndRestoreBackup(bak.backupPath);
    const dbRestored = new VanjarDatabase(dbPath);
    expect(new SqliteTaskRepository(dbRestored.db).getTask(doneTask.taskId)?.status).toBe(
      'completed'
    );

    // Reject restoring invalid non-SQLite file
    const badFile = path.join(dir, 'not-a-db.txt');
    await fs.writeFile(badFile, 'corrupt');
    const dmRestored = new VanjarDataManager(
      dbRestored,
      new SqliteTaskRepository(dbRestored.db),
      new SqliteTaskMemoryRepository(dbRestored.db),
      new SqliteHistoryRepository(dbRestored.db),
      backupsDir
    );
    await expect(dmRestored.validateAndRestoreBackup(badFile)).rejects.toThrowError();
    dbRestored.close();
  });
});
