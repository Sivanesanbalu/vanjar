import { redactSecrets, sanitizeLogMeta } from '../security/redaction.js';
import type { TaskMemoryRepository } from '../storage/repositories.js';

export interface MemoryObservationEntry {
  timestamp: string;
  url: string;
  title: string;
  elementCount: number;
  summary: string;
}

export interface MemoryActionEntry {
  timestamp: string;
  actionType: string;
  target: string;
  url: string;
  success: boolean;
  error?: string;
}

export interface MemoryVerificationEntry {
  timestamp: string;
  status: 'verified' | 'failed' | 'inconclusive';
  url: string;
  summary: string;
}

export interface MemoryApprovalEntry {
  timestamp: string;
  approvalId: string;
  actionType: string;
  decision: 'approved' | 'rejected' | 'expired' | 'consumed';
  note?: string;
}

export interface MemoryRecoveryEntry {
  timestamp: string;
  actionType: string;
  attempt: number;
  outcome: 'recovered' | 'failed';
  reason: string;
}

export class TaskMemory {
  private readonly observations: MemoryObservationEntry[] = [];
  private readonly actionResults: MemoryActionEntry[] = [];
  private readonly verifications: MemoryVerificationEntry[] = [];
  private readonly approvalDecisions: MemoryApprovalEntry[] = [];
  private readonly recoveryAttempts: MemoryRecoveryEntry[] = [];
  private readonly websitesVisited: string[] = [];
  private readonly extractedData: Array<{ key: string; value: unknown; timestamp: string }> = [];
  private readonly userNotes: string[] = [];
  private externalActionOccurred = false;

  constructor(
    private readonly maxItems: number = 30,
    private readonly repo?: TaskMemoryRepository,
    private readonly taskId?: string
  ) {
    if (repo && taskId) {
      for (const row of repo.getItems(taskId)) {
        const p = row.payload as Record<string, unknown>;
        if (row.category === 'observation') this.observations.push(p as unknown as MemoryObservationEntry);
        else if (row.category === 'action') this.actionResults.push(p as unknown as MemoryActionEntry);
        else if (row.category === 'verification') this.verifications.push(p as unknown as MemoryVerificationEntry);
        else if (row.category === 'approval') this.approvalDecisions.push(p as unknown as MemoryApprovalEntry);
        else if (row.category === 'recovery') this.recoveryAttempts.push(p as unknown as MemoryRecoveryEntry);
        else if (row.category === 'visited' && typeof p.url === 'string') this.websitesVisited.push(p.url);
        else if (row.category === 'extracted') this.extractedData.push(p as unknown as { key: string; value: unknown; timestamp: string });
        else if (row.category === 'note' && typeof p.note === 'string') this.userNotes.push(p.note);
      }
    }
  }

  addObservation(entry: Omit<MemoryObservationEntry, 'timestamp'>): void {
    const item: MemoryObservationEntry = {
      timestamp: new Date().toISOString(),
      url: redactSecrets(entry.url),
      title: redactSecrets(entry.title),
      elementCount: entry.elementCount,
      summary: redactSecrets(entry.summary).slice(0, 400),
    };
    this.pushBounded(this.observations, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'observation', item, this.maxItems);
    this.addVisitedUrl(entry.url);
  }

  addActionResult(
    entry: Omit<MemoryActionEntry, 'timestamp'> & { isExternal?: boolean }
  ): void {
    if (entry.isExternal && entry.success) {
      this.externalActionOccurred = true;
    }
    const item: MemoryActionEntry = {
      timestamp: new Date().toISOString(),
      actionType: entry.actionType,
      target: redactSecrets(entry.target),
      url: redactSecrets(entry.url),
      success: entry.success,
      error: entry.error ? redactSecrets(entry.error) : undefined,
    };
    this.pushBounded(this.actionResults, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'action', item, this.maxItems);
    this.addVisitedUrl(entry.url);
  }

  addVerification(entry: Omit<MemoryVerificationEntry, 'timestamp'>): void {
    const item: MemoryVerificationEntry = {
      timestamp: new Date().toISOString(),
      status: entry.status,
      url: redactSecrets(entry.url),
      summary: redactSecrets(entry.summary).slice(0, 300),
    };
    this.pushBounded(this.verifications, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'verification', item, this.maxItems);
  }

  addApprovalDecision(entry: Omit<MemoryApprovalEntry, 'timestamp'>): void {
    const item: MemoryApprovalEntry = {
      timestamp: new Date().toISOString(),
      approvalId: entry.approvalId,
      actionType: entry.actionType,
      decision: entry.decision,
      note: entry.note ? redactSecrets(entry.note) : undefined,
    };
    this.pushBounded(this.approvalDecisions, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'approval', item, this.maxItems);
  }

  addRecoveryAttempt(entry: Omit<MemoryRecoveryEntry, 'timestamp'>): void {
    const item: MemoryRecoveryEntry = {
      timestamp: new Date().toISOString(),
      actionType: entry.actionType,
      attempt: entry.attempt,
      outcome: entry.outcome,
      reason: redactSecrets(entry.reason).slice(0, 200),
    };
    this.pushBounded(this.recoveryAttempts, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'recovery', item, this.maxItems);
  }

  addExtractedData(key: string, value: unknown): void {
    const item = {
      key: redactSecrets(key),
      value: sanitizeLogMeta(value),
      timestamp: new Date().toISOString(),
    };
    this.pushBounded(this.extractedData, item);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'extracted', item, this.maxItems);
  }

  addUserNote(note: string): void {
    const clean = redactSecrets(note).slice(0, 400);
    this.pushBounded(this.userNotes, clean);
    if (this.taskId) this.repo?.appendItem(this.taskId, 'note', { note: clean }, this.maxItems);
  }

  private addVisitedUrl(url: string): void {
    if (!url || url === 'about:blank') return;
    const safeUrl = redactSecrets(url);
    if (this.websitesVisited[this.websitesVisited.length - 1] !== safeUrl) {
      this.pushBounded(this.websitesVisited, safeUrl);
      if (this.taskId) this.repo?.appendItem(this.taskId, 'visited', { url: safeUrl }, this.maxItems);
    }
  }

  private pushBounded<T>(arr: T[], item: T): void {
    arr.push(item);
    if (arr.length > this.maxItems) {
      arr.splice(0, arr.length - this.maxItems);
    }
  }

  getSnapshot() {
    return {
      observationsCount: this.observations.length,
      latestObservation: this.observations[this.observations.length - 1] ?? null,
      recentActions: this.actionResults.slice(-5),
      recentVerifications: this.verifications.slice(-5),
      approvalDecisions: this.approvalDecisions.slice(-10),
      recoveryAttempts: this.recoveryAttempts.slice(-5),
      websitesVisited: [...this.websitesVisited],
      extractedData: this.extractedData.slice(-10),
      userNotes: [...this.userNotes],
      externalActionOccurred: this.externalActionOccurred,
    };
  }
}
