import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets, sanitizeLogMeta } from '../security/redaction.js';
import type { ActionHistoryEntry } from '../tasks/actionHistory.js';
import type { ApprovalRequest, ApprovalStatus } from '../tasks/approvalManager.js';
import type {
  PlanStep,
  TaskCheckpointInfo,
  TaskRecord,
  TaskStatus,
} from '../tasks/taskManager.js';
import type {
  ApprovalRepository,
  HistoryRepository,
  PersistedMemoryRow,
  PersistedSessionRecord,
  RestartEventRecord,
  RestartRepository,
  SessionRepository,
  TaskMemoryRepository,
  TaskRepository,
} from './repositories.js';

export class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly db: DatabaseSync) {}

  saveTask(task: TaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO tasks (
          task_id, description, status, current_step, total_steps, max_steps,
          deadline_at, last_action, current_url, session_id, retry_count,
          error_details, checkpoint_json, interrupted_by_restart,
          created_at, updated_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET
          description = excluded.description,
          status = excluded.status,
          current_step = excluded.current_step,
          total_steps = excluded.total_steps,
          max_steps = excluded.max_steps,
          deadline_at = excluded.deadline_at,
          last_action = excluded.last_action,
          current_url = excluded.current_url,
          session_id = excluded.session_id,
          retry_count = excluded.retry_count,
          error_details = excluded.error_details,
          checkpoint_json = excluded.checkpoint_json,
          interrupted_by_restart = excluded.interrupted_by_restart,
          updated_at = excluded.updated_at,
          ended_at = excluded.ended_at;`
      )
      .run(
        task.taskId,
        redactSecrets(task.description),
        task.status,
        task.currentStep,
        task.totalSteps ?? null,
        task.maxSteps,
        task.deadlineAt,
        task.lastAction ?? null,
        task.currentUrl ? redactSecrets(task.currentUrl) : null,
        task.sessionId ?? null,
        task.retryCount,
        task.errorDetails ? redactSecrets(task.errorDetails) : null,
        task.checkpoint ? JSON.stringify(sanitizeLogMeta(task.checkpoint)) : null,
        task.interruptedByRestart ? 1 : 0,
        task.createdAt,
        task.updatedAt,
        task.endedAt ?? null
      );
  }

  savePlan(taskId: string, steps: PlanStep[]): void {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db.prepare('DELETE FROM task_plans WHERE task_id = ?;').run(taskId);
      const now = new Date().toISOString();
      const stmt = this.db.prepare(
        `INSERT INTO task_plans (
          task_id, plan_version, step_number, description, action_type, target,
          expected_result, verification_requirement, status, risk_level,
          requires_approval, created_at, updated_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      );
      for (const step of steps) {
        stmt.run(
          taskId,
          step.stepNumber,
          redactSecrets(step.description),
          step.actionType,
          redactSecrets(step.target),
          redactSecrets(step.expectedResult),
          step.verificationRequirement
            ? redactSecrets(step.verificationRequirement)
            : null,
          step.status,
          step.riskLevel,
          step.requiresApproval ? 1 : 0,
          now,
          now
        );
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  saveReport(taskId: string, outcomeLabel: string, report: unknown): void {
    const now = new Date().toISOString();
    const safeReport = JSON.stringify(sanitizeLogMeta(report));
    this.db
      .prepare(
        `INSERT INTO task_reports (task_id, outcome_label, report_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           outcome_label = excluded.outcome_label,
           report_json = excluded.report_json,
           updated_at = excluded.updated_at;`
      )
      .run(taskId, outcomeLabel, safeReport, now, now);
  }

  getTask(taskId: string): TaskRecord | null {
    const row = this.db
      .prepare('SELECT * FROM tasks WHERE task_id = ?;')
      .get(taskId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.hydrateTask(row);
  }

  listTasks(options?: { limit?: number; offset?: number }): TaskRecord[] {
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 1000);
    const offset = Math.max(options?.offset ?? 0, 0);
    const rows = this.db
      .prepare('SELECT * FROM tasks ORDER BY created_at ASC LIMIT ? OFFSET ?;')
      .all(limit, offset) as Array<Record<string, unknown>>;
    return rows.map((r) => this.hydrateTask(r));
  }

  getReport(taskId: string): unknown | null {
    const row = this.db
      .prepare('SELECT report_json FROM task_reports WHERE task_id = ?;')
      .get(taskId) as { report_json: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.report_json);
    } catch {
      return null;
    }
  }

  deleteTask(taskId: string): boolean {
    const res = this.db.prepare('DELETE FROM tasks WHERE task_id = ?;').run(taskId);
    return Number(res.changes) > 0;
  }

  deleteNonActiveTasks(): number {
    const res = this.db
      .prepare(
        `DELETE FROM tasks WHERE status IN ('completed', 'failed', 'cancelled');`
      )
      .run();
    return Number(res.changes);
  }

  reconcileInterruptedTasks(reason: string): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE tasks
         SET status = 'failed',
             interrupted_by_restart = 1,
             error_details = ?,
             updated_at = ?,
             ended_at = COALESCE(ended_at, ?)
         WHERE status IN ('running', 'planning', 'verifying', 'waiting_for_approval', 'paused', 'pending', 'created');`
      )
      .run(redactSecrets(reason), now, now);
    return Number(res.changes);
  }

  private hydrateTask(row: Record<string, unknown>): TaskRecord {
    const taskId = String(row.task_id);
    const planRows = this.db
      .prepare(
        'SELECT * FROM task_plans WHERE task_id = ? ORDER BY step_number ASC;'
      )
      .all(taskId) as Array<Record<string, unknown>>;

    const plan: PlanStep[] = planRows.map((p) => ({
      stepNumber: Number(p.step_number),
      description: String(p.description),
      actionType: String(p.action_type),
      target: String(p.target),
      expectedResult: String(p.expected_result),
      verificationRequirement: p.verification_requirement
        ? String(p.verification_requirement)
        : undefined,
      status: String(p.status) as PlanStep['status'],
      riskLevel: String(p.risk_level) as PlanStep['riskLevel'],
      requiresApproval: Number(p.requires_approval) === 1,
    }));

    let checkpoint: TaskCheckpointInfo | undefined;
    if (typeof row.checkpoint_json === 'string' && row.checkpoint_json.length > 0) {
      try {
        checkpoint = JSON.parse(row.checkpoint_json) as TaskCheckpointInfo;
      } catch {
        checkpoint = undefined;
      }
    }

    return {
      taskId,
      description: String(row.description),
      status: String(row.status) as TaskStatus,
      currentStep: Number(row.current_step),
      totalSteps: row.total_steps !== null ? Number(row.total_steps) : undefined,
      maxSteps: Number(row.max_steps),
      deadlineAt: String(row.deadline_at),
      lastAction: row.last_action ? String(row.last_action) : undefined,
      currentUrl: row.current_url ? String(row.current_url) : undefined,
      sessionId: row.session_id ? String(row.session_id) : undefined,
      retryCount: Number(row.retry_count),
      errorDetails: row.error_details ? String(row.error_details) : undefined,
      checkpoint,
      interruptedByRestart: Number(row.interrupted_by_restart) === 1,
      plan,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      endedAt: row.ended_at ? String(row.ended_at) : undefined,
    };
  }
}

export class SqliteTaskMemoryRepository implements TaskMemoryRepository {
  constructor(private readonly db: DatabaseSync) {}

  appendItem(
    taskId: string,
    category: string,
    payload: unknown,
    maxPerTask = 30
  ): void {
    const safeJson = JSON.stringify(sanitizeLogMeta(payload));
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO task_memory (task_id, category, payload_json, created_at) VALUES (?, ?, ?, ?);'
      )
      .run(taskId, category, safeJson, now);

    // Enforce bounded rows per task+category
    this.db
      .prepare(
        `DELETE FROM task_memory
         WHERE task_id = ? AND category = ?
           AND id NOT IN (
             SELECT id FROM task_memory
             WHERE task_id = ? AND category = ?
             ORDER BY id DESC LIMIT ?
           );`
      )
      .run(taskId, category, taskId, category, maxPerTask);
  }

  getItems(taskId: string): PersistedMemoryRow[] {
    const rows = this.db
      .prepare(
        'SELECT category, payload_json, created_at FROM task_memory WHERE task_id = ? ORDER BY id ASC;'
      )
      .all(taskId) as Array<{ category: string; payload_json: string; created_at: string }>;
    return rows.map((r) => ({
      category: r.category,
      payload: JSON.parse(r.payload_json) as unknown,
      createdAt: r.created_at,
    }));
  }

  clearTaskMemory(taskId: string): void {
    this.db.prepare('DELETE FROM task_memory WHERE task_id = ?;').run(taskId);
  }
}

export class SqliteHistoryRepository implements HistoryRepository {
  constructor(private readonly db: DatabaseSync) {}

  append(entry: ActionHistoryEntry): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO action_history (
          id, task_id, session_id, action_type, timestamp, url,
          target_description, success, duration_ms, error_code, retry_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        entry.id,
        entry.taskId ?? null,
        entry.sessionId,
        entry.actionType,
        entry.timestamp,
        redactSecrets(entry.url),
        redactSecrets(entry.targetDescription),
        entry.success ? 1 : 0,
        entry.durationMs,
        entry.errorCode ?? null,
        entry.retryCount
      );
  }

  query(options?: {
    taskId?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
  }): ActionHistoryEntry[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options?.taskId) {
      clauses.push('task_id = ?');
      params.push(options.taskId);
    }
    if (options?.sessionId) {
      clauses.push('session_id = ?');
      params.push(options.sessionId);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), 1000);
    const offset = Math.max(options?.offset ?? 0, 0);

    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM action_history ${where}
           ORDER BY timestamp DESC LIMIT ? OFFSET ?
         ) sub ORDER BY timestamp ASC;`
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      taskId: r.task_id ? String(r.task_id) : undefined,
      sessionId: String(r.session_id),
      actionType: String(r.action_type),
      timestamp: String(r.timestamp),
      url: String(r.url),
      targetDescription: String(r.target_description),
      success: Number(r.success) === 1,
      durationMs: Number(r.duration_ms),
      errorCode: r.error_code ? String(r.error_code) : undefined,
      retryCount: Number(r.retry_count),
    }));
  }

  pruneOlderThan(isoCutoff: string): number {
    const res = this.db
      .prepare('DELETE FROM action_history WHERE timestamp < ?;')
      .run(isoCutoff);
    return Number(res.changes);
  }

  clearAll(): number {
    const res = this.db.prepare('DELETE FROM action_history;').run();
    return Number(res.changes);
  }
}

export class SqliteApprovalRepository implements ApprovalRepository {
  constructor(private readonly db: DatabaseSync) {}

  saveMetadata(approval: ApprovalRequest): void {
    this.db
      .prepare(
        `INSERT INTO approval_history (
          approval_id, task_id, session_id, action_type, target, url,
          risk_level, reason, status, created_at, expires_at, decided_at, decision_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(approval_id) DO UPDATE SET
          status = excluded.status,
          decided_at = excluded.decided_at,
          decision_note = excluded.decision_note;`
      )
      .run(
        approval.approvalId,
        approval.taskId,
        approval.sessionId,
        approval.actionType,
        redactSecrets(approval.target),
        redactSecrets(approval.url),
        approval.riskLevel,
        redactSecrets(approval.reason),
        approval.status,
        approval.createdAt,
        approval.expiresAt,
        approval.decidedAt ?? null,
        approval.decisionNote ? redactSecrets(approval.decisionNote) : null
      );
  }

  listForTask(taskId: string): Array<Omit<ApprovalRequest, 'proposalHash' | 'args'>> {
    const rows = this.db
      .prepare('SELECT * FROM approval_history WHERE task_id = ? ORDER BY created_at ASC;')
      .all(taskId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      approvalId: String(r.approval_id),
      taskId: String(r.task_id),
      sessionId: String(r.session_id),
      actionType: String(r.action_type),
      target: String(r.target),
      url: String(r.url),
      riskLevel: String(r.risk_level) as ApprovalRequest['riskLevel'],
      reason: String(r.reason),
      status: String(r.status) as ApprovalStatus,
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      decidedAt: r.decided_at ? String(r.decided_at) : undefined,
      decisionNote: r.decision_note ? String(r.decision_note) : undefined,
    }));
  }

  invalidatePendingOnRestart(): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE approval_history
         SET status = 'expired',
             decided_at = COALESCE(decided_at, ?),
             decision_note = COALESCE(decision_note, 'Invalidated on process restart')
         WHERE status IN ('pending', 'approved');`
      )
      .run(now);
    return Number(res.changes);
  }
}

export class SqliteSessionRepository implements SessionRepository {
  constructor(private readonly db: DatabaseSync) {}

  saveSession(record: PersistedSessionRecord): void {
    this.db
      .prepare(
        `INSERT INTO session_records (
          session_id, name, status, headless, persistent, active_url, created_at, last_activity_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          name = excluded.name,
          status = excluded.status,
          active_url = excluded.active_url,
          last_activity_at = excluded.last_activity_at;`
      )
      .run(
        record.sessionId,
        redactSecrets(record.name),
        record.status,
        record.headless ? 1 : 0,
        record.persistent ? 1 : 0,
        redactSecrets(record.activeUrl),
        record.createdAt,
        record.lastActivityAt
      );
  }

  listSessions(): PersistedSessionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM session_records ORDER BY last_activity_at DESC LIMIT 50;')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      name: String(r.name),
      status: String(r.status) as PersistedSessionRecord['status'],
      headless: Number(r.headless) === 1,
      persistent: Number(r.persistent) === 1,
      activeUrl: String(r.active_url),
      createdAt: String(r.created_at),
      lastActivityAt: String(r.last_activity_at),
    }));
  }

  markActiveUnavailableOnRestart(): number {
    const res = this.db
      .prepare(`UPDATE session_records SET status = 'unavailable' WHERE status = 'active';`)
      .run();
    return Number(res.changes);
  }
}

export class SqliteRestartRepository implements RestartRepository {
  constructor(private readonly db: DatabaseSync) {}

  recordRestart(event: RestartEventRecord): void {
    this.db
      .prepare(
        `INSERT INTO restart_events (
          restarted_at, interrupted_tasks, invalidated_approvals, unavailable_sessions
        ) VALUES (?, ?, ?, ?);`
      )
      .run(
        event.restartedAt,
        event.interruptedTasks,
        event.invalidatedApprovals,
        event.unavailableSessions
      );
  }

  getLatestRestart(): RestartEventRecord | null {
    const row = this.db
      .prepare('SELECT * FROM restart_events ORDER BY id DESC LIMIT 1;')
      .get() as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      restartedAt: String(row.restarted_at),
      interruptedTasks: Number(row.interrupted_tasks),
      invalidatedApprovals: Number(row.invalidated_approvals),
      unavailableSessions: Number(row.unavailable_sessions),
    };
  }
}
