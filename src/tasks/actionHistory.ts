import crypto from 'node:crypto';
import { redactSecrets } from '../security/redaction.js';
import type { HistoryRepository } from '../storage/repositories.js';

export interface ActionHistoryEntry {
  id: string;
  taskId?: string;
  sessionId: string;
  actionType: string;
  timestamp: string;
  url: string;
  targetDescription: string;
  success: boolean;
  durationMs: number;
  errorCode?: string;
  retryCount: number;
}

export class ActionHistory {
  private readonly entries: ActionHistoryEntry[] = [];

  constructor(
    private readonly maxEntries: number = 200,
    private readonly repo?: HistoryRepository
  ) {}

  record(entry: Omit<ActionHistoryEntry, 'id' | 'timestamp'>): ActionHistoryEntry {
    const sanitized: ActionHistoryEntry = {
      id: `act_${crypto.randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      taskId: entry.taskId,
      sessionId: entry.sessionId,
      actionType: entry.actionType,
      url: redactSecrets(entry.url),
      targetDescription: redactSecrets(entry.targetDescription),
      success: entry.success,
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      errorCode: entry.errorCode,
      retryCount: entry.retryCount,
    };

    this.entries.push(sanitized);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }

    this.repo?.append(sanitized);
    return sanitized;
  }

  query(options?: {
    taskId?: string;
    sessionId?: string;
    limit?: number;
    offset?: number;
  }): ActionHistoryEntry[] {
    if (this.repo) {
      return this.repo.query(options);
    }

    let filtered = this.entries;
    if (options?.taskId) {
      filtered = filtered.filter((e) => e.taskId === options.taskId);
    }
    if (options?.sessionId) {
      filtered = filtered.filter((e) => e.sessionId === options.sessionId);
    }
    const limit = Math.min(Math.max(options?.limit ?? 50, 1), this.maxEntries);
    const offset = Math.max(options?.offset ?? 0, 0);
    if (offset > 0) {
      const end = Math.max(0, filtered.length - offset);
      const start = Math.max(0, end - limit);
      return filtered.slice(start, end);
    }
    return filtered.slice(-limit);
  }

  size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }
}
