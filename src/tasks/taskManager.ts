import crypto from 'node:crypto';
import type { VanjarEventBus } from '../events/eventBus.js';
import { redactSecrets } from '../security/redaction.js';
import type {
  ApprovalRepository,
  RestartRepository,
  SessionRepository,
  TaskMemoryRepository,
  TaskRepository,
} from '../storage/repositories.js';
import type { ActionHistory, ActionHistoryEntry } from './actionHistory.js';
import type { RiskLevel } from './approvalManager.js';
import { TaskMemory } from './taskMemory.js';

export type TaskStatus =
  | 'created'
  | 'pending'
  | 'planning'
  | 'running'
  | 'verifying'
  | 'waiting_for_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type PlanStepStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'awaiting_approval';

export interface PlanStep {
  stepNumber: number;
  description: string;
  actionType: string;
  target: string;
  expectedResult: string;
  verificationRequirement?: string;
  status: PlanStepStatus;
  riskLevel: RiskLevel;
  requiresApproval: boolean;
}

export interface TaskCheckpointInfo {
  reason: string;
  category:
    | 'approval_needed'
    | 'login_required'
    | 'captcha'
    | 'mfa'
    | 'blocked'
    | 'missing_info'
    | 'unexpected_state'
    | 'safety_decision';
  details: string;
  url?: string;
  createdAt: string;
}

export interface TaskRecord {
  taskId: string;
  description: string;
  status: TaskStatus;
  currentStep: number;
  totalSteps?: number;
  maxSteps: number;
  deadlineAt: string;
  lastAction?: string;
  currentUrl?: string;
  sessionId?: string;
  browserMode?: 'isolated_playwright' | 'native_chrome';
  nativeTabContext?: {
    displayTabId: string;
    domain: string;
    permissionLevel: string;
    userTakeoverOccurred: boolean;
  };
  retryCount: number;
  errorDetails?: string;
  checkpoint?: TaskCheckpointInfo;
  interruptedByRestart?: boolean;
  plan: PlanStep[];
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
}

export interface ExecutionBounds {
  maxSteps: number;
  /** Hard ceiling for any task's duration. */
  maxDurationMs: number;
  /** Duration used when task_create does not ask for one (capped by maxDurationMs). */
  defaultDurationMs?: number;
  maxActiveTasks: number;
  maxActionsPerMinute: number;
  maxMemoryItems: number;
}

const DEFAULT_BOUNDS: ExecutionBounds = {
  maxSteps: 30,
  maxDurationMs: 300000,
  maxActiveTasks: 10,
  maxActionsPerMinute: 60,
  maxMemoryItems: 30,
};

const TERMINAL_STATUSES = new Set<TaskStatus>(['completed', 'failed', 'cancelled']);

const ALLOWED_TRANSITIONS: Record<TaskStatus, Set<TaskStatus>> = {
  created: new Set(['pending', 'planning', 'running', 'waiting_for_approval', 'paused', 'completed', 'failed', 'cancelled']),
  pending: new Set(['planning', 'running', 'waiting_for_approval', 'paused', 'completed', 'failed', 'cancelled']),
  planning: new Set(['running', 'waiting_for_approval', 'paused', 'completed', 'failed', 'cancelled']),
  running: new Set(['planning', 'verifying', 'waiting_for_approval', 'paused', 'completed', 'failed', 'cancelled']),
  verifying: new Set(['running', 'planning', 'waiting_for_approval', 'paused', 'completed', 'failed', 'cancelled']),
  waiting_for_approval: new Set(['running', 'paused', 'completed', 'failed', 'cancelled']),
  paused: new Set(['running', 'planning', 'waiting_for_approval', 'completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export class TaskNotFoundError extends Error {
  readonly code = 'TASK_NOT_FOUND';
  constructor(taskId: string) {
    super(`Task "${taskId}" was not found.`);
    this.name = 'TaskNotFoundError';
  }
}

export class TaskBlockedError extends Error {
  readonly code = 'TASK_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'TaskBlockedError';
  }
}

export class InvalidTaskTransitionError extends Error {
  readonly code = 'INVALID_TASK_TRANSITION';
  constructor(from: TaskStatus, to: TaskStatus) {
    super(`Invalid task status transition from "${from}" to "${to}".`);
    this.name = 'InvalidTaskTransitionError';
  }
}

export class ExecutionBoundsError extends Error {
  readonly code = 'EXECUTION_BOUNDS_EXCEEDED';
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionBoundsError';
  }
}

export class TaskManager {
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly memories = new Map<string, TaskMemory>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly actionTimestamps = new Map<string, number[]>();

  constructor(
    private readonly history: ActionHistory,
    private readonly bounds: ExecutionBounds = DEFAULT_BOUNDS,
    private readonly eventBus?: VanjarEventBus,
    private readonly repos?: {
      taskRepo?: TaskRepository;
      memoryRepo?: TaskMemoryRepository;
      approvalRepo?: ApprovalRepository;
      sessionRepo?: SessionRepository;
      restartRepo?: RestartRepository;
    }
  ) {}

  /**
   * Reconciles any in-flight tasks, pending approvals, and active sessions
   * left behind by a prior process crash/restart, then hydrates task history.
   */
  hydrateAndRecoverOnRestart(): {
    interruptedTasks: number;
    invalidatedApprovals: number;
    unavailableSessions: number;
  } {
    const taskRepo = this.repos?.taskRepo;
    if (!taskRepo) {
      return { interruptedTasks: 0, invalidatedApprovals: 0, unavailableSessions: 0 };
    }

    const interruptedTasks = taskRepo.reconcileInterruptedTasks(
      'Interrupted by VANJAR process restart; browser context could not be resumed automatically.'
    );
    const invalidatedApprovals =
      this.repos?.approvalRepo?.invalidatePendingOnRestart() ?? 0;
    const unavailableSessions =
      this.repos?.sessionRepo?.markActiveUnavailableOnRestart() ?? 0;

    if (interruptedTasks > 0 || invalidatedApprovals > 0 || unavailableSessions > 0) {
      this.repos?.restartRepo?.recordRestart({
        restartedAt: new Date().toISOString(),
        interruptedTasks,
        invalidatedApprovals,
        unavailableSessions,
      });
    }

    const persistedTasks = taskRepo.listTasks({ limit: 500 });
    for (const t of persistedTasks) {
      this.tasks.set(t.taskId, t);
      this.memories.set(
        t.taskId,
        new TaskMemory(this.bounds.maxMemoryItems, this.repos?.memoryRepo, t.taskId)
      );
    }

    return { interruptedTasks, invalidatedApprovals, unavailableSessions };
  }

  createTask(params: {
    description: string;
    totalSteps?: number;
    maxSteps?: number;
    maxDurationMs?: number;
    sessionId?: string;
  }): TaskRecord {
    const activeCount = Array.from(this.tasks.values()).filter(
      (t) => !TERMINAL_STATUSES.has(t.status)
    ).length;
    if (activeCount >= this.bounds.maxActiveTasks) {
      throw new ExecutionBoundsError(
        `Maximum active tasks limit (${this.bounds.maxActiveTasks}) reached.`
      );
    }

    const taskId = `task_${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const maxSteps = Math.min(params.maxSteps ?? this.bounds.maxSteps, this.bounds.maxSteps);
    const maxDurationMs = Math.min(
      params.maxDurationMs ?? this.bounds.defaultDurationMs ?? this.bounds.maxDurationMs,
      this.bounds.maxDurationMs
    );

    const record: TaskRecord = {
      taskId,
      description: redactSecrets(params.description),
      status: 'pending',
      currentStep: 0,
      totalSteps: params.totalSteps,
      maxSteps,
      deadlineAt: new Date(now + maxDurationMs).toISOString(),
      sessionId: params.sessionId,
      retryCount: 0,
      plan: [],
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };

    this.tasks.set(taskId, record);
    this.memories.set(
      taskId,
      new TaskMemory(this.bounds.maxMemoryItems, this.repos?.memoryRepo, taskId)
    );
    this.controllers.set(taskId, new AbortController());
    this.actionTimestamps.set(taskId, []);
    this.repos?.taskRepo?.saveTask(record);
    this.eventBus?.emit('task_created', {
      taskId,
      sessionId: params.sessionId,
      payload: { description: record.description },
    });
    return this.cloneTask(record);
  }

  getTask(taskId: string): TaskRecord {
    const found = this.tasks.get(taskId);
    if (!found) {
      throw new TaskNotFoundError(taskId);
    }
    return this.cloneTask(found);
  }

  getMemory(taskId: string): TaskMemory {
    const mem = this.memories.get(taskId);
    if (!mem) {
      throw new TaskNotFoundError(taskId);
    }
    return mem;
  }

  getTaskStatusWithActivity(
    taskId: string,
    activityLimit = 10
  ): TaskRecord & { recentActivity: ActionHistoryEntry[] } {
    const task = this.getTask(taskId);
    const recentActivity = this.history.query({ taskId, limit: activityLimit });
    return { ...task, recentActivity };
  }

  /**
   * Locks a task to an explicit browser execution mode and rejects attempts to
   * silently switch between Isolated Playwright and Native Chrome mid-task.
   */
  assertAndLockBrowserMode(
    taskId: string,
    mode: 'isolated_playwright' | 'native_chrome'
  ): void {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    if (task.browserMode && task.browserMode !== mode) {
      throw new TaskBlockedError(
        `Task "${taskId}" is locked to browser mode "${task.browserMode}" and cannot switch to "${mode}".`
      );
    }
    if (!task.browserMode) {
      task.browserMode = mode;
      task.updatedAt = new Date().toISOString();
    }
  }

  setNativeTabContext(
    taskId: string,
    ctx: NonNullable<TaskRecord['nativeTabContext']>
  ): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    task.browserMode = 'native_chrome';
    task.nativeTabContext = { ...ctx };
    task.updatedAt = new Date().toISOString();
  }

  transitionStatus(taskId: string, nextStatus: TaskStatus): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    if (task.status === nextStatus) return this.cloneTask(task);

    if (!ALLOWED_TRANSITIONS[task.status].has(nextStatus)) {
      throw new InvalidTaskTransitionError(task.status, nextStatus);
    }

    task.status = nextStatus;
    task.updatedAt = new Date().toISOString();
    if (TERMINAL_STATUSES.has(nextStatus)) {
      task.endedAt = task.updatedAt;
    }
    this.repos?.taskRepo?.saveTask(task);

    if (nextStatus === 'running') {
      this.eventBus?.emit('task_started', { taskId, sessionId: task.sessionId });
    } else if (nextStatus === 'paused' || nextStatus === 'waiting_for_approval') {
      this.eventBus?.emit('task_paused', { taskId, sessionId: task.sessionId });
    } else if (nextStatus === 'completed') {
      this.eventBus?.emit('task_completed', { taskId, sessionId: task.sessionId });
    } else if (nextStatus === 'failed') {
      this.eventBus?.emit('task_failed', { taskId, sessionId: task.sessionId });
    } else if (nextStatus === 'cancelled') {
      this.eventBus?.emit('task_cancelled', { taskId, sessionId: task.sessionId });
    }

    return this.cloneTask(task);
  }

  /**
   * Verifies task is active, within step/deadline/rate bounds, and returns
   * its AbortSignal.
   */
  beginAction(taskId: string): AbortSignal {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);

    if (task.status === 'cancelled') {
      throw new TaskBlockedError(`Task "${taskId}" has been cancelled.`);
    }
    if (TERMINAL_STATUSES.has(task.status)) {
      throw new TaskBlockedError(
        `Task "${taskId}" is already in terminal state "${task.status}".`
      );
    }
    if (task.status === 'waiting_for_approval' || task.status === 'paused') {
      throw new TaskBlockedError(
        `Task "${taskId}" is in "${task.status}" state. Approve or resume it before running actions.`
      );
    }

    if (task.currentStep >= task.maxSteps) {
      this.transitionStatus(taskId, 'failed');
      task.errorDetails = `Maximum step limit (${task.maxSteps}) reached.`;
      throw new ExecutionBoundsError(task.errorDetails);
    }

    if (Date.now() > Date.parse(task.deadlineAt)) {
      this.transitionStatus(taskId, 'failed');
      task.errorDetails = `Task execution deadline (${task.deadlineAt}) exceeded.`;
      throw new ExecutionBoundsError(task.errorDetails);
    }

    const now = Date.now();
    const recent = (this.actionTimestamps.get(taskId) ?? []).filter((ts) => now - ts < 60000);
    if (recent.length >= this.bounds.maxActionsPerMinute) {
      throw new ExecutionBoundsError(
        `Rate limit exceeded: max ${this.bounds.maxActionsPerMinute} actions per minute.`
      );
    }
    recent.push(now);
    this.actionTimestamps.set(taskId, recent);

    if (task.status !== 'running') {
      this.transitionStatus(taskId, 'running');
    } else {
      task.updatedAt = new Date().toISOString();
    }

    let controller = this.controllers.get(taskId);
    if (!controller || controller.signal.aborted) {
      controller = new AbortController();
      this.controllers.set(taskId, controller);
    }
    return controller.signal;
  }

  recordActionOutcome(params: {
    taskId: string;
    actionType: string;
    url: string;
    sessionId: string;
    success: boolean;
    targetDescription?: string;
    retryCount?: number;
    isExternal?: boolean;
    errorDetails?: string;
  }): void {
    const task = this.tasks.get(params.taskId);
    if (!task) return;

    task.currentStep += 1;
    task.lastAction = params.actionType;
    task.currentUrl = redactSecrets(params.url);
    task.sessionId = params.sessionId;
    task.retryCount += params.retryCount ?? 0;
    task.updatedAt = new Date().toISOString();

    if (!params.success && params.errorDetails) {
      task.errorDetails = redactSecrets(params.errorDetails);
    } else if (params.success) {
      task.errorDetails = undefined;
    }

    const mem = this.memories.get(params.taskId);
    mem?.addActionResult({
      actionType: params.actionType,
      target: params.targetDescription ?? params.actionType,
      url: params.url,
      success: params.success,
      error: params.errorDetails,
      isExternal: params.isExternal,
    });
    this.repos?.taskRepo?.saveTask(task);
  }

  setPlan(taskId: string, steps: Array<Omit<PlanStep, 'stepNumber' | 'status'> & { status?: PlanStepStatus }>): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    if (TERMINAL_STATUSES.has(task.status)) {
      throw new TaskBlockedError(`Cannot update plan of a "${task.status}" task.`);
    }

    task.plan = steps.map((s, idx) => ({
      stepNumber: idx + 1,
      description: redactSecrets(s.description),
      actionType: s.actionType,
      target: redactSecrets(s.target),
      expectedResult: redactSecrets(s.expectedResult),
      verificationRequirement: s.verificationRequirement
        ? redactSecrets(s.verificationRequirement)
        : undefined,
      status: s.status ?? 'pending',
      riskLevel: s.riskLevel,
      requiresApproval: s.requiresApproval,
    }));
    task.totalSteps = task.plan.length;
    if (task.status === 'pending' || task.status === 'created') {
      task.status = 'planning';
    }
    task.updatedAt = new Date().toISOString();
    this.repos?.taskRepo?.saveTask(task);
    this.repos?.taskRepo?.savePlan(taskId, task.plan);
    this.eventBus?.emit('task_plan_updated', {
      taskId,
      sessionId: task.sessionId,
      payload: { totalSteps: task.plan.length },
    });
    return this.cloneTask(task);
  }

  addPlanSteps(
    taskId: string,
    steps: Array<Omit<PlanStep, 'stepNumber' | 'status'>>
  ): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    if (TERMINAL_STATUSES.has(task.status)) {
      throw new TaskBlockedError(`Cannot add steps to a "${task.status}" task.`);
    }

    const startNum = task.plan.length + 1;
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]!;
      task.plan.push({
        stepNumber: startNum + i,
        description: redactSecrets(s.description),
        actionType: s.actionType,
        target: redactSecrets(s.target),
        expectedResult: redactSecrets(s.expectedResult),
        verificationRequirement: s.verificationRequirement
          ? redactSecrets(s.verificationRequirement)
          : undefined,
        status: 'pending',
        riskLevel: s.riskLevel,
        requiresApproval: s.requiresApproval,
      });
    }
    task.totalSteps = task.plan.length;
    task.updatedAt = new Date().toISOString();
    return this.cloneTask(task);
  }

  updatePlanStep(
    taskId: string,
    stepNumber: number,
    status: PlanStepStatus
  ): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    const step = task.plan.find((s) => s.stepNumber === stepNumber);
    if (!step) {
      throw new Error(`Plan step ${stepNumber} not found on task "${taskId}".`);
    }
    step.status = status;
    task.updatedAt = new Date().toISOString();
    this.repos?.taskRepo?.savePlan(taskId, task.plan);
    this.eventBus?.emit('step_updated', {
      taskId,
      sessionId: task.sessionId,
      payload: { stepNumber, status },
    });
    return this.cloneTask(task);
  }

  reorderPendingSteps(taskId: string, orderedStepNumbers: number[]): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);

    const locked = task.plan.filter((s) => s.status !== 'pending');
    const pending = task.plan.filter((s) => s.status === 'pending');
    const pendingMap = new Map(pending.map((s) => [s.stepNumber, s]));

    if (orderedStepNumbers.length !== pending.length) {
      throw new Error(
        `orderedStepNumbers must contain all ${pending.length} pending step numbers.`
      );
    }

    const reordered: PlanStep[] = [];
    for (const num of orderedStepNumbers) {
      const item = pendingMap.get(num);
      if (!item) {
        throw new Error(`Step ${num} is not a pending step and cannot be reordered.`);
      }
      reordered.push(item);
      pendingMap.delete(num);
    }

    task.plan = [...locked, ...reordered].map((s, idx) => ({
      ...s,
      stepNumber: idx + 1,
    }));
    task.updatedAt = new Date().toISOString();
    return this.cloneTask(task);
  }

  getNextPendingStep(taskId: string): PlanStep | null {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    const next = task.plan.find((s) => s.status === 'pending' || s.status === 'awaiting_approval');
    return next ? { ...next } : null;
  }

  setCheckpoint(taskId: string, checkpoint: Omit<TaskCheckpointInfo, 'createdAt'>): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);

    const targetStatus: TaskStatus =
      checkpoint.category === 'approval_needed' ? 'waiting_for_approval' : 'paused';
    this.transitionStatus(taskId, targetStatus);
    task.checkpoint = {
      ...checkpoint,
      reason: redactSecrets(checkpoint.reason),
      details: redactSecrets(checkpoint.details),
      url: checkpoint.url ? redactSecrets(checkpoint.url) : undefined,
      createdAt: new Date().toISOString(),
    };
    task.updatedAt = new Date().toISOString();
    return this.cloneTask(task);
  }

  resumeTask(taskId: string, userNote?: string): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    if (task.status !== 'paused' && task.status !== 'waiting_for_approval' && task.status !== 'pending') {
      throw new InvalidTaskTransitionError(task.status, 'running');
    }
    task.checkpoint = undefined;
    if (userNote) {
      this.memories.get(taskId)?.addUserNote(userNote);
    }
    return this.transitionStatus(taskId, 'running');
  }

  controlTask(
    taskId: string,
    action: 'pause' | 'resume' | 'cancel' | 'complete' | 'fail',
    reason?: string
  ): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskNotFoundError(taskId);

    switch (action) {
      case 'pause':
        this.transitionStatus(taskId, 'waiting_for_approval');
        break;
      case 'resume':
        return this.resumeTask(taskId, reason);
      case 'cancel': {
        this.transitionStatus(taskId, 'cancelled');
        if (reason) task.errorDetails = redactSecrets(reason);
        const controller = this.controllers.get(taskId);
        if (controller && !controller.signal.aborted) {
          controller.abort(new Error(reason ?? `Task "${taskId}" cancelled.`));
        }
        break;
      }
      case 'complete':
        this.transitionStatus(taskId, 'completed');
        break;
      case 'fail':
        this.transitionStatus(taskId, 'failed');
        if (reason) task.errorDetails = redactSecrets(reason);
        break;
    }

    return this.cloneTask(task);
  }

  buildSummaryAndReport(taskId: string) {
    const task = this.getTask(taskId);
    const memory = this.getMemory(taskId).getSnapshot();
    const historyEntries = this.history.query({ taskId, limit: 50 });

    const stepsCompleted = task.plan.filter((s) => s.status === 'completed').length;
    const stepsFailed = task.plan.filter((s) => s.status === 'failed').length;
    const startMs = Date.parse(task.createdAt);
    const endMs = task.endedAt ? Date.parse(task.endedAt) : Date.now();

    let outcomeLabel: 'Completed' | 'Partial' | 'Failed' | 'Cancelled' | 'Waiting';
    if (task.status === 'completed') {
      const hasFailedVerification = memory.recentVerifications.some((v) => v.status === 'failed');
      outcomeLabel = hasFailedVerification || stepsFailed > 0 ? 'Partial' : 'Completed';
    } else if (task.status === 'cancelled') {
      outcomeLabel = 'Cancelled';
    } else if (task.status === 'waiting_for_approval' || task.status === 'paused') {
      outcomeLabel = 'Waiting';
    } else if (task.status === 'failed') {
      outcomeLabel = stepsCompleted > 0 ? 'Partial' : 'Failed';
    } else {
      outcomeLabel = 'Partial';
    }

    const report = {
      outcomeLabel,
      objective: task.description,
      taskId: task.taskId,
      status: task.status,
      browserMode: task.browserMode ?? 'isolated_playwright',
      nativeTabContext: task.nativeTabContext ?? null,
      startTime: task.createdAt,
      endTime: task.endedAt ?? null,
      durationMs: Math.max(0, endMs - startMs),
      stepsExecuted: task.currentStep,
      stepsCompleted,
      stepsFailed,
      totalPlannedSteps: task.plan.length,
      actionsExecutedCount: historyEntries.length,
      verifications: memory.recentVerifications,
      approvalCheckpoints: memory.approvalDecisions,
      websitesVisited: memory.websitesVisited,
      extractedData: memory.extractedData,
      unresolvedIssues: task.errorDetails ? [task.errorDetails] : [],
      externalActionOccurred: memory.externalActionOccurred,
      checkpoint: task.checkpoint ?? null,
      memory,
    };
    this.repos?.taskRepo?.saveReport(task.taskId, outcomeLabel, report);
    return report;
  }

  listTasks(): TaskRecord[] {
    return Array.from(this.tasks.values()).map((t) => this.cloneTask(t));
  }

  private cloneTask(task: TaskRecord): TaskRecord {
    return {
      ...task,
      plan: task.plan.map((s) => ({ ...s })),
      checkpoint: task.checkpoint ? { ...task.checkpoint } : undefined,
    };
  }
}
