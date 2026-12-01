import crypto from 'node:crypto';
import { redactSecrets, sanitizeLogMeta } from '../security/redaction.js';
import type { ApprovalRepository } from '../storage/repositories.js';

export type RiskLevel = 'low' | 'medium' | 'high';

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'consumed';

export interface RiskAssessment {
  riskLevel: RiskLevel;
  requiresApproval: boolean;
  reason?: string;
  category?: string;
}

export interface ActionProposalInput {
  taskId: string;
  sessionId: string;
  actionType: string;
  target: string;
  args?: Record<string, unknown>;
  url: string;
  expectedOutcome?: string;
  requiresApproval?: boolean;
  isExternal?: boolean;
}

export interface ApprovalRequest {
  approvalId: string;
  taskId: string;
  sessionId: string;
  proposalHash: string;
  actionType: string;
  target: string;
  args: Record<string, unknown>;
  url: string;
  expectedOutcome?: string;
  riskLevel: RiskLevel;
  reason: string;
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  decisionNote?: string;
}

export class ApprovalRequiredError extends Error {
  readonly code = 'APPROVAL_REQUIRED';
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalRequiredError';
  }
}

export class ApprovalNotFoundError extends Error {
  readonly code = 'APPROVAL_NOT_FOUND';
  constructor(approvalId: string) {
    super(`Approval request "${approvalId}" was not found.`);
    this.name = 'ApprovalNotFoundError';
  }
}

export class ApprovalInvalidStateError extends Error {
  readonly code = 'APPROVAL_INVALID_STATE';
  constructor(message: string) {
    super(message);
    this.name = 'ApprovalInvalidStateError';
  }
}

const HIGH_RISK_KEYWORDS: Array<{ pattern: RegExp; category: string }> = [
  { pattern: /\b(submit|send|post|publish|reply|comment)\b/i, category: 'external_submission' },
  { pattern: /\b(email|message|dm|chat|tweet)\b/i, category: 'messaging' },
  { pattern: /\b(pay|payment|checkout|purchase|buy|order|subscribe)\b/i, category: 'financial' },
  { pattern: /\b(book|reserve|reservation|confirm\s+booking)\b/i, category: 'booking' },
  { pattern: /\b(apply|application|submit\s+application)\b/i, category: 'job_application' },
  { pattern: /\b(delete|remove|erase|destroy|deactivate|close\s+account)\b/i, category: 'destructive' },
  { pattern: /\b(upload|attach\s+file)\b/i, category: 'file_upload' },
  {
    // "sign" alone (signing a document, "sign up") is gated; "sign in/out/on" is routine login.
    pattern: /\b(agree|accept\s+terms|legal|consent|sign(?![\s-]*(?:in|out|on)\b))\b/i,
    category: 'legal_agreement',
  },
  { pattern: /\b(password|security\s+settings|2fa|mfa|api\s*key)\b/i, category: 'account_security' },
];

/**
 * Common harmless UI phrases that contain risky keywords ("Apply filters",
 * "Order history", "201 comments"). They are removed before the keyword scan,
 * so anything else in the same text (e.g. a "/checkout" link) still counts.
 */
const BENIGN_PHRASES: RegExp[] = [
  /\b(apply|clear|reset|remove)\s+(all\s+)?filters?\b/gi,
  /\b(sort|filter)\s+(order|by)\b/gi,
  /\b(order\s+(history|status|details)|(your|my|past|view|track)\s+orders?)\b/gi,
  /\b(\d+\s+comments?|(view|show|see|hide|read)\s+(all\s+)?comments?)\b/gi,
  /\b(email|message)\s+(address|preferences)\b/gi,
];

function stripBenignPhrases(text: string): string {
  return BENIGN_PHRASES.reduce((acc, re) => acc.replace(re, ' '), text);
}

const READ_ONLY_ACTIONS = new Set([
  'browser_read_page',
  'browser_observe',
  'browser_screenshot',
  'browser_get_tabs',
  'browser_extract',
  'browser_wait',
  'browser_verify',
  'scroll',
  'read',
  'observe',
]);

/**
 * Classifies the risk level of a proposed browser action and determines
 * whether explicit user approval is mandatory before execution.
 */
export function classifyActionRisk(params: {
  actionType: string;
  target: string;
  url?: string;
  expectedOutcome?: string;
  requiresApproval?: boolean;
  isExternal?: boolean;
}): RiskAssessment {
  if (params.requiresApproval || params.isExternal) {
    return {
      riskLevel: 'high',
      requiresApproval: true,
      category: 'explicit_external',
      reason: 'Action is marked as externally visible or irreversible.',
    };
  }

  const combined = stripBenignPhrases(
    `${params.actionType} ${params.target} ${params.expectedOutcome ?? ''}`
  );
  for (const { pattern, category } of HIGH_RISK_KEYWORDS) {
    if (pattern.test(combined)) {
      return {
        riskLevel: 'high',
        requiresApproval: true,
        category,
        reason: `High-risk ${category} action detected ("${redactSecrets(params.target)}"). Explicit user approval is required.`,
      };
    }
  }

  if (READ_ONLY_ACTIONS.has(params.actionType.toLowerCase())) {
    return { riskLevel: 'low', requiresApproval: false };
  }

  return { riskLevel: 'medium', requiresApproval: false };
}

export function computeProposalHash(proposal: {
  taskId: string;
  sessionId: string;
  actionType: string;
  target: string;
  args?: Record<string, unknown>;
  url: string;
}): string {
  const canonical = JSON.stringify({
    taskId: proposal.taskId,
    sessionId: proposal.sessionId,
    actionType: proposal.actionType,
    target: proposal.target,
    args: proposal.args ?? {},
    url: proposal.url,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export class ApprovalManager {
  private readonly approvals = new Map<string, ApprovalRequest>();

  constructor(
    private readonly defaultTtlMs = 5 * 60 * 1000,
    private readonly repo?: ApprovalRepository
  ) {}

  createApprovalRequest(
    proposal: ActionProposalInput,
    assessment: RiskAssessment
  ): ApprovalRequest {
    const now = Date.now();
    const approvalId = `apr_${crypto.randomUUID().slice(0, 8)}`;
    const sanitizedArgs = (sanitizeLogMeta(proposal.args ?? {}) ?? {}) as Record<
      string,
      unknown
    >;
    const proposalHash = computeProposalHash({
      taskId: proposal.taskId,
      sessionId: proposal.sessionId,
      actionType: proposal.actionType,
      target: proposal.target,
      args: sanitizedArgs,
      url: proposal.url,
    });

    const record: ApprovalRequest = {
      approvalId,
      taskId: proposal.taskId,
      sessionId: proposal.sessionId,
      proposalHash,
      actionType: proposal.actionType,
      target: redactSecrets(proposal.target),
      args: sanitizedArgs,
      url: redactSecrets(proposal.url),
      expectedOutcome: proposal.expectedOutcome
        ? redactSecrets(proposal.expectedOutcome)
        : undefined,
      riskLevel: assessment.riskLevel,
      reason: assessment.reason ?? 'Explicit user approval required for high-risk action.',
      status: 'pending',
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.defaultTtlMs).toISOString(),
    };

    this.approvals.set(approvalId, record);
    this.repo?.saveMetadata(record);
    return { ...record };
  }

  getApproval(approvalId: string): ApprovalRequest {
    const record = this.approvals.get(approvalId);
    if (!record) {
      throw new ApprovalNotFoundError(approvalId);
    }
    this.refreshExpiry(record);
    return { ...record };
  }

  approve(
    approvalId: string,
    options?: { modifiedArgs?: Record<string, unknown>; note?: string }
  ): ApprovalRequest {
    const record = this.approvals.get(approvalId);
    if (!record) throw new ApprovalNotFoundError(approvalId);
    this.refreshExpiry(record);

    if (record.status !== 'pending') {
      throw new ApprovalInvalidStateError(
        `Approval "${approvalId}" cannot be approved from state "${record.status}".`
      );
    }

    if (options?.modifiedArgs) {
      record.args = (sanitizeLogMeta({
        ...record.args,
        ...options.modifiedArgs,
      }) ?? {}) as Record<string, unknown>;
      record.proposalHash = computeProposalHash({
        taskId: record.taskId,
        sessionId: record.sessionId,
        actionType: record.actionType,
        target: record.target,
        args: record.args,
        url: record.url,
      });
    }

    record.status = 'approved';
    record.decidedAt = new Date().toISOString();
    if (options?.note) record.decisionNote = redactSecrets(options.note);
    this.repo?.saveMetadata(record);
    return { ...record };
  }

  reject(approvalId: string, reason?: string): ApprovalRequest {
    const record = this.approvals.get(approvalId);
    if (!record) throw new ApprovalNotFoundError(approvalId);
    this.refreshExpiry(record);

    if (record.status !== 'pending' && record.status !== 'approved') {
      throw new ApprovalInvalidStateError(
        `Approval "${approvalId}" cannot be rejected from state "${record.status}".`
      );
    }

    record.status = 'rejected';
    record.decidedAt = new Date().toISOString();
    if (reason) record.decisionNote = redactSecrets(reason);
    this.repo?.saveMetadata(record);
    return { ...record };
  }

  /**
   * Atomically validates and consumes a single-use approval. Rejects if
   * not approved, expired, already consumed, or if the proposal changed.
   */
  consume(approvalId: string, expectedProposalHash?: string): ApprovalRequest {
    const record = this.approvals.get(approvalId);
    if (!record) throw new ApprovalNotFoundError(approvalId);
    this.refreshExpiry(record);

    if (record.status === 'consumed') {
      throw new ApprovalInvalidStateError(
        `Approval "${approvalId}" has already been used and cannot be reused.`
      );
    }
    if (record.status !== 'approved') {
      throw new ApprovalInvalidStateError(
        `Approval "${approvalId}" is "${record.status}" and cannot be executed.`
      );
    }
    if (expectedProposalHash && record.proposalHash !== expectedProposalHash) {
      record.status = 'expired';
      throw new ApprovalInvalidStateError(
        `Approval "${approvalId}" expired because the underlying proposal changed.`
      );
    }

    record.status = 'consumed';
    this.repo?.saveMetadata(record);
    return { ...record };
  }

  expireForTask(taskId: string): void {
    for (const record of this.approvals.values()) {
      if (
        record.taskId === taskId &&
        (record.status === 'pending' || record.status === 'approved')
      ) {
        record.status = 'expired';
      }
    }
  }

  listForTask(taskId: string): ApprovalRequest[] {
    const out: ApprovalRequest[] = [];
    for (const record of this.approvals.values()) {
      if (record.taskId === taskId) {
        this.refreshExpiry(record);
        out.push({ ...record });
      }
    }
    return out;
  }

  private refreshExpiry(record: ApprovalRequest): void {
    if (
      (record.status === 'pending' || record.status === 'approved') &&
      Date.now() > Date.parse(record.expiresAt)
    ) {
      record.status = 'expired';
    }
  }
}
