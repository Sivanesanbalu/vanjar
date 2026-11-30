import type { ActionHistoryEntry } from '../tasks/actionHistory.js';
import type { ApprovalRequest } from '../tasks/approvalManager.js';
import type { PlanStep, TaskRecord } from '../tasks/taskManager.js';

export interface PersistedMemoryRow {
  category: string;
  payload: unknown;
  createdAt: string;
}

export interface PersistedSessionRecord {
  sessionId: string;
  name: string;
  status: 'active' | 'closed' | 'unavailable';
  headless: boolean;
  persistent: boolean;
  activeUrl: string;
  createdAt: string;
  lastActivityAt: string;
}

export interface RestartEventRecord {
  restartedAt: string;
  interruptedTasks: number;
  invalidatedApprovals: number;
  unavailableSessions: number;
}

export interface TaskRepository {
  saveTask(task: TaskRecord): void;
  savePlan(taskId: string, steps: PlanStep[]): void;
  saveReport(taskId: string, outcomeLabel: string, report: unknown): void;
  getTask(taskId: string): TaskRecord | null;
  listTasks(options?: { limit?: number; offset?: number }): TaskRecord[];
  getReport(taskId: string): unknown | null;
  deleteTask(taskId: string): boolean;
  deleteNonActiveTasks(): number;
  reconcileInterruptedTasks(reason: string): number;
}

export interface TaskMemoryRepository {
  appendItem(taskId: string, category: string, payload: unknown, maxPerTask?: number): void;
  getItems(taskId: string): PersistedMemoryRow[];
  clearTaskMemory(taskId: string): void;
}

export interface HistoryRepository {
  append(entry: ActionHistoryEntry): void;
  query(options?: {
    taskId?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
  }): ActionHistoryEntry[];
  pruneOlderThan(isoCutoff: string): number;
  clearAll(): number;
}

export interface ApprovalRepository {
  saveMetadata(approval: ApprovalRequest): void;
  listForTask(taskId: string): Array<Omit<ApprovalRequest, 'proposalHash' | 'args'>>;
  invalidatePendingOnRestart(): number;
}

export interface SessionRepository {
  saveSession(record: PersistedSessionRecord): void;
  listSessions(): PersistedSessionRecord[];
  markActiveUnavailableOnRestart(): number;
}

export interface RestartRepository {
  recordRestart(event: RestartEventRecord): void;
  getLatestRestart(): RestartEventRecord | null;
}
