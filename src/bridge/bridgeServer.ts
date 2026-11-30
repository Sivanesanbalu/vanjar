import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { z } from 'zod';
import type { BrowserActions } from '../browser/actions.js';
import {
  type BrowserSessionManager,
  SessionNotFoundError,
} from '../browser/sessionManager.js';
import type { VanjarEventBus } from '../events/eventBus.js';
import {
  type NativeChromeManager,
  NativeTabError,
} from '../native/nativeChromeManager.js';
import { redactSecrets, sanitizeLogMeta } from '../security/redaction.js';
import type { VanjarDatabase } from '../storage/database.js';
import type { VanjarDataManager } from '../storage/dataManager.js';
import type { RestartRepository } from '../storage/repositories.js';
import type { ActionHistory } from '../tasks/actionHistory.js';
import {
  ApprovalInvalidStateError,
  type ApprovalManager,
  ApprovalNotFoundError,
} from '../tasks/approvalManager.js';
import {
  InvalidTaskTransitionError,
  TaskBlockedError,
  type TaskManager,
  TaskNotFoundError,
} from '../tasks/taskManager.js';
import type { Logger } from '../utils/logger.js';
import {
  ApproveActionSchema,
  CancelTaskSchema,
  NativeCommandResultSchema,
  NativeTabConsentSchema,
  NativeTabsSyncSchema,
  NativeTakeoverSchema,
  PairRequestSchema,
  PauseTaskSchema,
  RejectActionSchema,
  ResumeTaskSchema,
} from './schemas.js';
import {
  extractBearerToken,
  generateBridgeToken,
  generatePairingCode,
  maskIdForDisplay,
  SlidingWindowRateLimiter,
  timingSafeTokenEqual,
  validateBridgeOrigin,
} from './security.js';

const MAX_BODY_BYTES = 32 * 1024;

export interface BridgeServerOptions {
  port: number;
  token?: string;
  allowedOrigins: string[];
  rateLimitPerMinute?: number;
  writeStateFile?: boolean;
  stateFilePath?: string;
}

export interface BridgeDeps {
  taskManager: TaskManager;
  sessionManager: BrowserSessionManager;
  approvalManager: ApprovalManager;
  history: ActionHistory;
  actions: BrowserActions;
  eventBus: VanjarEventBus;
  logger: Logger;
  nativeManager?: NativeChromeManager;
  db?: VanjarDatabase | null;
  dataManager?: VanjarDataManager | null;
  restartRepo?: RestartRepository;
  version?: string;
}

export class VanjarBridgeServer {
  private server: http.Server | null = null;
  private authToken: string;
  private pairingCode: string;
  private pairingUsed = false;
  private readonly sseClients = new Set<http.ServerResponse>();
  private unsubscribeBus: (() => void) | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private boundPort = 0;

  constructor(
    private readonly deps: BridgeDeps,
    private readonly options: BridgeServerOptions
  ) {
    this.authToken = options.token ?? generateBridgeToken();
    this.pairingCode = generatePairingCode();
    this.rateLimiter = new SlidingWindowRateLimiter(options.rateLimitPerMinute ?? 60, 60_000);
  }

  get port(): number {
    return this.boundPort;
  }

  get token(): string {
    return this.authToken;
  }

  get currentPairingCode(): string {
    return this.pairingCode;
  }

  async start(): Promise<{ port: number; stateFilePath?: string }> {
    if (this.server) {
      return { port: this.boundPort };
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.options.port, '127.0.0.1', () => {
        this.server!.off('error', reject);
        resolve();
      });
    });

    const addr = this.server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind VANJAR bridge to 127.0.0.1');
    }
    this.boundPort = addr.port;

    this.unsubscribeBus = this.deps.eventBus.subscribe((event) => {
      this.broadcastSse(event.type, event);
    });

    this.heartbeatTimer = setInterval(() => {
      this.broadcastSse('heartbeat', {
        timestamp: new Date().toISOString(),
      });
    }, 15_000);
    this.heartbeatTimer.unref();

    let stateFilePath: string | undefined;
    if (this.options.writeStateFile ?? true) {
      stateFilePath =
        this.options.stateFilePath ??
        path.join(os.homedir(), '.vanjar', 'bridge-state.json');
      await fs.mkdir(path.dirname(stateFilePath), { recursive: true });
      await fs.writeFile(
        stateFilePath,
        JSON.stringify(
          {
            url: `http://127.0.0.1:${this.boundPort}`,
            port: this.boundPort,
            pairingCode: this.pairingCode,
            token: this.authToken,
            pid: process.pid,
            startedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        { mode: 0o600 }
      );
    }

    this.deps.logger.info('VANJAR local bridge listening on 127.0.0.1', {
      port: this.boundPort,
      stateFileWritten: Boolean(stateFilePath),
    });

    return { port: this.boundPort, stateFilePath };
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeBus) {
      this.unsubscribeBus();
      this.unsubscribeBus = null;
    }
    for (const client of this.sseClients) {
      client.end();
    }
    this.sseClients.clear();

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    this.boundPort = 0;
  }

  private broadcastSse(eventName: string, data: unknown): void {
    if (this.sseClients.size === 0) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(sanitizeLogMeta(data))}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(payload);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    const originHeader = req.headers.origin;
    const originCheck = validateBridgeOrigin(
      originHeader,
      this.options.allowedOrigins
    );

    if (!originCheck.allowed) {
      this.sendJson(res, 403, { error: 'Origin not allowed', code: 'ORIGIN_FORBIDDEN' });
      return;
    }

    if (originCheck.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', originCheck.corsOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-Vanjar-Client'
      );
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${this.boundPort}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      this.sendJson(res, 200, {
        ok: true,
        service: 'vanjar-bridge',
        version: this.deps.version ?? '0.5.0',
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Pairing endpoint (uses one-time pairingCode instead of Bearer token)
    if (req.method === 'POST' && pathname === '/api/pair') {
      if (!this.rateLimiter.allow()) {
        this.sendJson(res, 429, { error: 'Rate limit exceeded', code: 'RATE_LIMITED' });
        return;
      }
      const parsed = await this.readAndParseBody(req, res, PairRequestSchema);
      if (!parsed) return;

      if (this.pairingUsed || !timingSafeTokenEqual(parsed.pairingCode, this.pairingCode)) {
        this.sendJson(res, 401, {
          error: 'Invalid or already-used pairing code.',
          code: 'INVALID_PAIRING_CODE',
        });
        return;
      }

      this.pairingUsed = true;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          paired: true,
          token: this.authToken,
        })
      );
      return;
    }

    // All other /api/* routes require valid Bearer token
    const bearer = extractBearerToken(req);
    if (!bearer || !timingSafeTokenEqual(bearer, this.authToken)) {
      this.sendJson(res, 401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
      return;
    }

    // CSRF & rate-limit protection for mutating POST routes
    if (req.method === 'POST') {
      if (req.headers['x-vanjar-client'] !== 'extension') {
        this.sendJson(res, 403, {
          error: 'Missing required X-Vanjar-Client header',
          code: 'CSRF_CHECK_FAILED',
        });
        return;
      }
      if (!this.rateLimiter.allow()) {
        this.sendJson(res, 429, { error: 'Rate limit exceeded', code: 'RATE_LIMITED' });
        return;
      }
    }

    try {
      await this.routeAuthenticated(req, res, pathname);
    } catch (err) {
      this.handleRouteError(res, err);
    }
  }

  private async routeAuthenticated(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string
  ): Promise<void> {
    const method = req.method ?? 'GET';

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(
        `event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`
      );
      this.sseClients.add(res);
      req.on('close', () => {
        this.sseClients.delete(res);
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/overview') {
      const tasks = this.deps.taskManager.listTasks();
      const { live: sessions, unavailable: unavailableSessions } =
        await this.deps.sessionManager.listSessionsWithUnavailable();
      const activeTasks = tasks.filter(
        (t) => !['completed', 'failed', 'cancelled'].includes(t.status)
      );
      const interruptedTasksCount = tasks.filter((t) => t.interruptedByRestart).length;
      const pendingApprovals = this.collectPendingApprovals(tasks.map((t) => t.taskId));
      const recentHistory = this.deps.history.query({ limit: 15 });
      const storageStats = this.deps.dataManager
        ? await this.deps.dataManager.getStorageStats().catch(() => null)
        : null;
      const latestRestart = this.deps.restartRepo?.getLatestRestart() ?? null;

      this.sendJson(res, 200, {
        vanjarVersion: this.deps.version ?? '0.5.0',
        bridgeVersion: this.deps.version ?? '0.5.0',
        bridgeStatus: 'connected',
        mcpStatus: 'running',
        dbStatus: this.deps.db ? 'connected' : 'memory_only',
        schemaVersion: storageStats?.schemaVersion ?? 0,
        storageSizeBytes: storageStats?.dbSizeBytes ?? 0,
        activeTaskCount: activeTasks.length,
        interruptedTasksCount,
        activeSessionCount: sessions.filter((s) => s.status === 'active').length,
        unavailableSessionsCount: unavailableSessions.length,
        pendingApprovalCount: pendingApprovals.length,
        latestRestart,
        cachedAt: new Date().toISOString(),
        recentTasks: tasks.slice(-10).reverse(),
        recentActivity: recentHistory.reverse(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/storage') {
      const stats = this.deps.dataManager
        ? await this.deps.dataManager.getStorageStats()
        : null;
      this.sendJson(res, 200, { enabled: Boolean(stats), stats });
      return;
    }

    if (method === 'POST' && pathname === '/api/pairing/revoke') {
      this.authToken = generateBridgeToken();
      this.pairingCode = generatePairingCode();
      this.pairingUsed = false;
      if ((this.options.writeStateFile ?? true) && this.options.stateFilePath) {
        await fs
          .writeFile(
            this.options.stateFilePath,
            JSON.stringify(
              {
                url: `http://127.0.0.1:${this.boundPort}`,
                port: this.boundPort,
                pairingCode: this.pairingCode,
                token: this.authToken,
                pid: process.pid,
                rotatedAt: new Date().toISOString(),
              },
              null,
              2
            ),
            { mode: 0o600 }
          )
          .catch(() => {});
      }
      this.sendJson(res, 200, { revoked: true });
      return;
    }

    if (method === 'GET' && pathname === '/api/tasks') {
      const urlObj = new URL(req.url ?? '/', `http://127.0.0.1:${this.boundPort}`);
      const limit = Math.min(Math.max(Number(urlObj.searchParams.get('limit') ?? 50), 1), 200);
      const offset = Math.max(Number(urlObj.searchParams.get('offset') ?? 0), 0);
      const all = this.deps.taskManager.listTasks().reverse();
      this.sendJson(res, 200, {
        tasks: all.slice(offset, offset + limit),
        total: all.length,
        limit,
        offset,
      });
      return;
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)(?:\/(plan|history|report|pause|resume|cancel))?$/.exec(
      pathname
    );
    if (taskMatch) {
      const taskId = decodeURIComponent(taskMatch[1]!);
      const sub = taskMatch[2];

      if (method === 'GET' && !sub) {
        this.sendJson(res, 200, this.deps.taskManager.getTaskStatusWithActivity(taskId, 20));
        return;
      }
      if (method === 'GET' && sub === 'plan') {
        const task = this.deps.taskManager.getTask(taskId);
        this.sendJson(res, 200, { taskId: task.taskId, status: task.status, plan: task.plan });
        return;
      }
      if (method === 'GET' && sub === 'history') {
        this.deps.taskManager.getTask(taskId);
        this.sendJson(res, 200, {
          taskId,
          entries: this.deps.history.query({ taskId, limit: 100 }),
        });
        return;
      }
      if (method === 'GET' && sub === 'report') {
        this.sendJson(res, 200, this.deps.taskManager.buildSummaryAndReport(taskId));
        return;
      }

      if (method === 'POST' && sub === 'pause') {
        const body = await this.readAndParseBody(req, res, PauseTaskSchema);
        if (!body) return;
        const task = this.deps.taskManager.getTask(taskId);
        const updated = body.category
          ? this.deps.taskManager.setCheckpoint(taskId, {
              category: body.category,
              reason: body.reason ?? 'Paused by user from VANJAR Control Center',
              details:
                body.details ??
                'Manual intervention requested. Resolve the issue and click Resume.',
              url: task.currentUrl,
            })
          : this.deps.taskManager.controlTask(taskId, 'pause', body.reason);
        this.deps.eventBus.emit('task_paused', { taskId, sessionId: updated.sessionId });
        this.sendJson(res, 200, updated);
        return;
      }

      if (method === 'POST' && sub === 'resume') {
        const body = await this.readAndParseBody(req, res, ResumeTaskSchema);
        if (!body) return;
        const before = this.deps.taskManager.getTask(taskId);
        const resumed = this.deps.taskManager.resumeTask(taskId, body.userNote);
        let reobservation: unknown = null;
        if (body.reobserve && before.sessionId) {
          reobservation = await this.deps.actions
            .observe({ session_id: before.sessionId, task_id: taskId })
            .catch(() => null);
        }
        this.deps.eventBus.emit('task_resumed', { taskId, sessionId: resumed.sessionId });
        this.sendJson(res, 200, { task: resumed, reobserved: Boolean(reobservation) });
        return;
      }

      if (method === 'POST' && sub === 'cancel') {
        const body = await this.readAndParseBody(req, res, CancelTaskSchema);
        if (!body) return;
        const updated = this.deps.taskManager.controlTask(
          taskId,
          'cancel',
          body.reason ?? 'Cancelled from VANJAR Control Center'
        );
        this.deps.approvalManager.expireForTask(taskId);
        if (updated.sessionId) {
          this.deps.sessionManager.stopCurrentTask(updated.sessionId);
        }
        this.deps.eventBus.emit('task_cancelled', { taskId, sessionId: updated.sessionId });
        this.sendJson(res, 200, updated);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/approvals') {
      const tasks = this.deps.taskManager.listTasks();
      const approvals = this.collectPendingApprovals(tasks.map((t) => t.taskId));
      this.sendJson(res, 200, { approvals });
      return;
    }

    const approvalMatch = /^\/api\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname);
    if (approvalMatch && method === 'POST') {
      const approvalId = decodeURIComponent(approvalMatch[1]!);
      const op = approvalMatch[2]!;

      if (op === 'approve') {
        const body = await this.readAndParseBody(req, res, ApproveActionSchema);
        if (!body) return;
        const result = await this.deps.actions.approveAndExecute({
          approval_id: approvalId,
          note: body.note,
          executeNow: body.executeNow,
        });
        this.deps.eventBus.emit('approval_approved', {
          taskId: result.taskId,
          payload: { approvalId, executed: result.executed },
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (op === 'reject') {
        const body = await this.readAndParseBody(req, res, RejectActionSchema);
        if (!body) return;
        const result = this.deps.actions.rejectApproval({
          approval_id: approvalId,
          reason: body.reason,
          cancelTask: body.cancelTask,
        });
        this.deps.eventBus.emit('approval_rejected', {
          taskId: result.taskId,
          payload: { approvalId },
        });
        this.sendJson(res, 200, result);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/sessions') {
      const { live: rawSessions, unavailable } =
        await this.deps.sessionManager.listSessionsWithUnavailable();
      const tasks = this.deps.taskManager.listTasks();
      const sessions = rawSessions.map((s) => {
        const activeTask = tasks.find(
          (t) =>
            t.sessionId === s.sessionId &&
            !['completed', 'failed', 'cancelled'].includes(t.status)
        );
        return {
          ...s,
          displayId: maskIdForDisplay(s.sessionId),
          activeTaskId: activeTask?.taskId ?? null,
        };
      });
      const unavailableSessions = unavailable.map((u) => ({
        ...u,
        displayId: maskIdForDisplay(u.sessionId),
      }));
      this.sendJson(res, 200, { sessions, unavailableSessions });
      return;
    }

    const sessionMatch = /^\/api\/sessions\/([^/]+)(?:\/(switch|close))?$/.exec(pathname);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]!);
      const sub = sessionMatch[2];

      if (method === 'GET' && !sub) {
        const list = await this.deps.sessionManager.listSessions();
        const found = list.find((s) => s.sessionId === sessionId);
        if (!found) throw new SessionNotFoundError(sessionId);
        const tabs = await this.deps.actions.getTabs({ session_id: sessionId });
        this.sendJson(res, 200, {
          ...found,
          displayId: maskIdForDisplay(found.sessionId),
          tabs: tabs.tabs,
        });
        return;
      }

      if (method === 'POST' && sub === 'switch') {
        const switched = this.deps.sessionManager.switchDefaultSession(sessionId);
        this.deps.eventBus.emit('session_switched', { sessionId });
        this.sendJson(res, 200, switched);
        return;
      }

      if (method === 'POST' && sub === 'close') {
        const closed = await this.deps.sessionManager.closeSession(sessionId);
        this.deps.eventBus.emit('session_closed', { sessionId });
        this.sendJson(res, 200, closed);
        return;
      }
    }

    // Phase 6 — Native Chrome Bridge Routes
    if (this.deps.nativeManager) {
      if (method === 'GET' && pathname === '/api/native/tabs') {
        this.sendJson(res, 200, {
          extensionConnected: this.deps.nativeManager.isExtensionConnected(),
          selectedTab: this.deps.nativeManager.getSelectedTab(),
          tabs: this.deps.nativeManager.listSafeTabs(),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/native/tabs/sync') {
        const body = await this.readAndParseBody(req, res, NativeTabsSyncSchema);
        if (!body) return;
        const synced = this.deps.nativeManager.syncTabs(body.tabs);
        if (synced.selectedTabClosed) {
          for (const t of this.deps.taskManager.listTasks()) {
            if (
              t.browserMode === 'native_chrome' &&
              ['running', 'planning', 'verifying'].includes(t.status)
            ) {
              this.deps.taskManager.setCheckpoint(t.taskId, {
                category: 'unexpected_state',
                reason: 'Selected native Chrome tab was closed',
                details: 'Select another Chrome tab and grant consent before resuming.',
              });
            }
          }
        }
        this.sendJson(res, 200, synced);
        return;
      }

      const nativeTabMatch = /^\/api\/native\/tabs\/([^/]+)\/(consent|revoke|takeover)$/.exec(
        pathname
      );
      if (nativeTabMatch && method === 'POST') {
        const tabId = decodeURIComponent(nativeTabMatch[1]!);
        const op = nativeTabMatch[2]!;
        if (op === 'consent') {
          const body = await this.readAndParseBody(req, res, NativeTabConsentSchema);
          if (!body) return;
          const updated = this.deps.nativeManager.grantConsent({
            displayTabId: tabId,
            permissionLevel: body.permissionLevel,
            ttlMinutes: body.ttlMinutes,
          });
          this.sendJson(res, 200, updated);
          return;
        }
        if (op === 'revoke') {
          this.sendJson(res, 200, this.deps.nativeManager.revokeConsent(tabId));
          return;
        }
        if (op === 'takeover') {
          const body = await this.readAndParseBody(req, res, NativeTakeoverSchema);
          if (!body) return;
          this.sendJson(res, 200, this.deps.nativeManager.setManualTakeover(body.active, tabId));
          return;
        }
      }

      if (method === 'GET' && pathname === '/api/native/commands/pending') {
        this.sendJson(res, 200, {
          commands: this.deps.nativeManager.getPendingCommands(),
        });
        return;
      }

      const cmdMatch = /^\/api\/native\/commands\/([^/]+)\/result$/.exec(pathname);
      if (cmdMatch && method === 'POST') {
        const commandId = decodeURIComponent(cmdMatch[1]!);
        const body = await this.readAndParseBody(req, res, NativeCommandResultSchema);
        if (!body) return;
        const completed = this.deps.nativeManager.completeCommand({
          commandId,
          ok: body.ok,
          data: body.data,
          error: body.error,
          code: body.code,
        });
        this.sendJson(res, 200, { acknowledged: completed });
        return;
      }
    }

    this.sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' });
  }

  private collectPendingApprovals(taskIds: string[]) {
    const out = [];
    for (const taskId of taskIds) {
      for (const req of this.deps.approvalManager.listForTask(taskId)) {
        if (req.status === 'pending') {
          // Never expose internal proposalHash over the bridge
          const { proposalHash: _hidden, ...safeReq } = req;
          out.push(safeReq);
        }
      }
    }
    return out;
  }

  private async readAndParseBody<T>(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    schema: z.ZodType<T>
  ): Promise<T | null> {
    let raw = '';
    let size = 0;

    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        this.sendJson(res, 413, {
          error: 'Request body exceeds 32KB limit',
          code: 'PAYLOAD_TOO_LARGE',
        });
        return null;
      }
      raw += chunk.toString('utf8');
    }

    let json: unknown = {};
    if (raw.trim().length > 0) {
      try {
        json = JSON.parse(raw);
      } catch {
        this.sendJson(res, 400, { error: 'Invalid JSON body', code: 'INVALID_JSON' });
        return null;
      }
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      this.sendJson(res, 400, {
        error: 'Validation failed',
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return null;
    }
    return parsed.data;
  }

  private handleRouteError(res: http.ServerResponse, err: unknown): void {
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    if (
      err instanceof TaskNotFoundError ||
      err instanceof SessionNotFoundError ||
      err instanceof ApprovalNotFoundError
    ) {
      this.sendJson(res, 404, { error: message, code: err.code });
      return;
    }
    if (err instanceof NativeTabError) {
      this.sendJson(res, 409, { error: message, code: err.code });
      return;
    }
    if (
      err instanceof TaskBlockedError ||
      err instanceof InvalidTaskTransitionError ||
      err instanceof ApprovalInvalidStateError
    ) {
      this.sendJson(res, 409, { error: message, code: err.code });
      return;
    }
    this.deps.logger.warn('Bridge request error', { error: message });
    this.sendJson(res, 500, { error: message, code: 'INTERNAL_ERROR' });
  }

  private sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
    const safe = sanitizeLogMeta(payload);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(safe));
  }
}
