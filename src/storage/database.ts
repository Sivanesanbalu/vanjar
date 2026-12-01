import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from './migrations.js';

export interface MigrationRecord {
  version: number;
  name: string;
  appliedAt: string;
}

export class DatabaseMigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseMigrationError';
  }
}

export class VanjarDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(
    dbPath: string,
    options?: { migrations?: Migration[]; skipAutoMigrate?: boolean }
  ) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    this.verifyIntegrity();

    if (!options?.skipAutoMigrate) {
      this.runMigrations(options?.migrations ?? MIGRATIONS);
    }
  }

  verifyIntegrity(): void {
    const row = this.db.prepare('PRAGMA integrity_check;').get() as
      | { integrity_check: string }
      | undefined;
    if (!row || row.integrity_check !== 'ok') {
      throw new DatabaseMigrationError(
        `SQLite integrity check failed: ${row?.integrity_check ?? 'unknown'}`
      );
    }
  }

  getSchemaVersion(): number {
    this.ensureMigrationsTable();
    const row = this.db
      .prepare('SELECT COALESCE(MAX(version), 0) AS ver FROM schema_migrations;')
      .get() as { ver: number };
    return row.ver;
  }

  getAppliedMigrations(): MigrationRecord[] {
    this.ensureMigrationsTable();
    return this.db
      .prepare(
        'SELECT version, name, applied_at AS appliedAt FROM schema_migrations ORDER BY version ASC;'
      )
      .all() as unknown as MigrationRecord[];
  }

  runMigrations(migrations: Migration[] = MIGRATIONS): MigrationRecord[] {
    this.ensureMigrationsTable();
    const currentVersion = this.getSchemaVersion();
    const pending = migrations
      .filter((m) => m.version > currentVersion)
      .sort((a, b) => a.version - b.version);

    if (pending.length === 0) {
      return [];
    }

    // Create automatic pre-migration backup when upgrading an existing non-memory DB
    if (currentVersion > 0 && this.dbPath !== ':memory:' && fs.existsSync(this.dbPath)) {
      const bakPath = `${this.dbPath}.pre-v${currentVersion}-backup`;
      try {
        fs.copyFileSync(this.dbPath, bakPath);
      } catch {
        // Best-effort pre-migration backup
      }
    }

    const appliedNow: MigrationRecord[] = [];
    for (const migration of pending) {
      this.db.exec('BEGIN IMMEDIATE;');
      try {
        // Another VANJAR process may have applied this migration between our
        // version read and acquiring the write lock (e.g. two MCP clients
        // starting at once on a fresh install). Re-check under the lock.
        const alreadyApplied = this.db
          .prepare('SELECT 1 AS applied FROM schema_migrations WHERE version = ?;')
          .get(migration.version);
        if (alreadyApplied) {
          this.db.exec('COMMIT;');
          continue;
        }
        migration.up(this.db);
        const appliedAt = new Date().toISOString();
        this.db
          .prepare(
            'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);'
          )
          .run(migration.version, migration.name, appliedAt);
        this.db.exec('COMMIT;');
        appliedNow.push({
          version: migration.version,
          name: migration.name,
          appliedAt,
        });
      } catch (err) {
        this.db.exec('ROLLBACK;');
        const msg = err instanceof Error ? err.message : String(err);
        throw new DatabaseMigrationError(
          `Migration v${migration.version} (${migration.name}) failed and was rolled back: ${msg}`
        );
      }
    }

    return appliedNow;
  }

  getLatestTargetVersion(): number {
    return LATEST_SCHEMA_VERSION;
  }

  close(): void {
    this.db.close();
  }

  private ensureMigrationsTable(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
  }
}
