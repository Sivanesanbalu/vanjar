import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_core_schema',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tasks (
          task_id TEXT PRIMARY KEY,
          description TEXT NOT NULL,
          status TEXT NOT NULL,
          current_step INTEGER NOT NULL DEFAULT 0,
          total_steps INTEGER,
          max_steps INTEGER NOT NULL,
          deadline_at TEXT NOT NULL,
          last_action TEXT,
          current_url TEXT,
          session_id TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0,
          error_details TEXT,
          checkpoint_json TEXT,
          interrupted_by_restart INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          ended_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
        CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at);

        CREATE TABLE IF NOT EXISTS task_plans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          plan_version INTEGER NOT NULL DEFAULT 1,
          step_number INTEGER NOT NULL,
          description TEXT NOT NULL,
          action_type TEXT NOT NULL,
          target TEXT NOT NULL,
          expected_result TEXT NOT NULL,
          verification_requirement TEXT,
          status TEXT NOT NULL,
          risk_level TEXT NOT NULL,
          requires_approval INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_plans_task ON task_plans(task_id, plan_version, step_number);

        CREATE TABLE IF NOT EXISTS task_memory (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id TEXT NOT NULL,
          category TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_memory_task ON task_memory(task_id, category, id);

        CREATE TABLE IF NOT EXISTS action_history (
          id TEXT PRIMARY KEY,
          task_id TEXT,
          session_id TEXT NOT NULL,
          action_type TEXT NOT NULL,
          timestamp TEXT NOT NULL,
          url TEXT NOT NULL,
          target_description TEXT NOT NULL,
          success INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL,
          error_code TEXT,
          retry_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_history_task ON action_history(task_id, timestamp);
        CREATE INDEX IF NOT EXISTS idx_history_ts ON action_history(timestamp);

        CREATE TABLE IF NOT EXISTS approval_history (
          approval_id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          action_type TEXT NOT NULL,
          target TEXT NOT NULL,
          url TEXT NOT NULL,
          risk_level TEXT NOT NULL,
          reason TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          decided_at TEXT,
          decision_note TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_approvals_task ON approval_history(task_id, status);

        CREATE TABLE IF NOT EXISTS session_records (
          session_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          status TEXT NOT NULL,
          headless INTEGER NOT NULL,
          persistent INTEGER NOT NULL,
          active_url TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS restart_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          restarted_at TEXT NOT NULL,
          interrupted_tasks INTEGER NOT NULL,
          invalidated_approvals INTEGER NOT NULL,
          unavailable_sessions INTEGER NOT NULL
        );
      `);
    },
  },
  {
    version: 2,
    name: 'task_reports_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS task_reports (
          task_id TEXT PRIMARY KEY,
          outcome_label TEXT NOT NULL,
          report_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_reports_outcome ON task_reports(outcome_label);
      `);
    },
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
