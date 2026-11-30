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

export interface PlanStep {
  stepNumber: number;
  description: string;
  actionType: string;
  target: string;
  expectedResult: string;
  verificationRequirement?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped' | 'awaiting_approval';
  riskLevel: 'low' | 'medium' | 'high';
  requiresApproval: boolean;
}

export interface TaskCheckpointInfo {
  reason: string;
  category: string;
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
  lastAction?: string;
  currentUrl?: string;
  sessionId?: string;
  browserMode?: 'isolated_playwright' | 'native_chrome';
  retryCount: number;
  errorDetails?: string;
  checkpoint?: TaskCheckpointInfo;
  plan: PlanStep[];
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
}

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

export interface ApprovalRequest {
  approvalId: string;
  taskId: string;
  sessionId: string;
  actionType: string;
  target: string;
  args: Record<string, unknown>;
  url: string;
  expectedOutcome?: string;
  riskLevel: 'low' | 'medium' | 'high';
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'consumed';
  createdAt: string;
  expiresAt: string;
}

export interface SessionSummary {
  sessionId: string;
  displayId?: string;
  name: string;
  status: 'active' | 'closed';
  headless: boolean;
  persistent: boolean;
  activeUrl: string;
  activeTaskId?: string | null;
  createdAt: string;
  lastActivityAt: string;
  isDefault: boolean;
}

export interface OverviewResponse {
  vanjarVersion?: string;
  bridgeVersion?: string;
  bridgeStatus: string;
  mcpStatus: string;
  dbStatus?: string;
  schemaVersion?: number;
  storageSizeBytes?: number;
  activeTaskCount: number;
  interruptedTasksCount?: number;
  activeSessionCount: number;
  unavailableSessionsCount?: number;
  pendingApprovalCount: number;
  latestRestart?: {
    restartedAt: string;
    interruptedTasks: number;
    invalidatedApprovals: number;
    unavailableSessions: number;
  } | null;
  cachedAt?: string;
  recentTasks: TaskRecord[];
  recentActivity: ActionHistoryEntry[];
}

export interface UnavailableSessionRecord {
  sessionId: string;
  displayId?: string;
  name: string;
  status: 'unavailable';
  activeUrl: string;
  lastActivityAt: string;
}

export interface TaskReport {
  outcomeLabel: 'Completed' | 'Partial' | 'Failed' | 'Cancelled' | 'Waiting';
  objective: string;
  taskId: string;
  status: TaskStatus;
  startTime: string;
  endTime: string | null;
  durationMs: number;
  stepsExecuted: number;
  stepsCompleted: number;
  stepsFailed: number;
  totalPlannedSteps: number;
  actionsExecutedCount: number;
  verifications: Array<{ timestamp: string; status: string; url: string; summary: string }>;
  approvalCheckpoints: Array<{ timestamp: string; approvalId: string; actionType: string; decision: string }>;
  websitesVisited: string[];
  extractedData: Array<{ key: string; value: unknown; timestamp: string }>;
  unresolvedIssues: string[];
  externalActionOccurred: boolean;
  checkpoint: TaskCheckpointInfo | null;
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'auth_error' | 'error';

export type NativePermissionLevel = 'none' | 'observe_only' | 'interactive' | 'restricted';

export interface NativeTabInfo {
  displayTabId: string;
  url: string;
  title: string;
  domain: string;
  tabState: 'open' | 'closed' | 'navigated';
  selected: boolean;
  permissionLevel: NativePermissionLevel;
  consentGranted: boolean;
  consentExpiresAt: string | null;
  lastObservedAt: string | null;
  manualTakeover: boolean;
}
