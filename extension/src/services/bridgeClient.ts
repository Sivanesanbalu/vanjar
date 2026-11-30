import type {
  ActionHistoryEntry,
  ApprovalRequest,
  ConnectionState,
  NativePermissionLevel,
  NativeTabInfo,
  OverviewResponse,
  SessionSummary,
  TaskRecord,
  TaskReport,
} from '../types/vanjar.js';

export interface BridgeConfig {
  baseUrl: string;
  token: string;
}

export class BridgeApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'BridgeApiError';
  }
}

export class VanjarBridgeClient {
  private config: BridgeConfig;
  private readonly fetchImpl: typeof fetch;
  private sseAbort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  constructor(
    config: BridgeConfig,
    fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args)
  ) {
    this.config = {
      baseUrl: config.baseUrl.replace(/\/+$/, ''),
      token: config.token,
    };
    this.fetchImpl = fetchImpl;
  }

  updateConfig(config: BridgeConfig): void {
    this.config = {
      baseUrl: config.baseUrl.replace(/\/+$/, ''),
      token: config.token,
    };
  }

  async checkHealth(): Promise<{ ok: boolean; service: string; version: string }> {
    const res = await this.fetchImpl(`${this.config.baseUrl}/health`);
    if (!res.ok) {
      throw new BridgeApiError(res.status, 'HEALTH_FAILED', `Health check failed (${res.status})`);
    }
    return (await res.json()) as { ok: boolean; service: string; version: string };
  }

  async pair(pairingCode: string): Promise<string> {
    const res = await this.fetchImpl(`${this.config.baseUrl}/api/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Vanjar-Client': 'extension',
      },
      body: JSON.stringify({ pairingCode }),
    });
    const data = (await res.json()) as { token?: string; error?: string; code?: string };
    if (!res.ok || !data.token) {
      throw new BridgeApiError(
        res.status,
        data.code ?? 'PAIRING_FAILED',
        data.error ?? 'Pairing failed'
      );
    }
    this.config.token = data.token;
    return data.token;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.token}`,
    };
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
      headers['X-Vanjar-Client'] = 'extension';
    }

    const res = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    });

    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    };
    if (!res.ok) {
      throw new BridgeApiError(
        res.status,
        data.code ?? 'HTTP_ERROR',
        data.error ?? `Request failed (${res.status})`
      );
    }
    return data as T;
  }

  getOverview(): Promise<OverviewResponse> {
    return this.request('GET', '/api/overview');
  }

  getTasks(): Promise<{ tasks: TaskRecord[] }> {
    return this.request('GET', '/api/tasks');
  }

  getTask(taskId: string): Promise<TaskRecord & { recentActivity: ActionHistoryEntry[] }> {
    return this.request('GET', `/api/tasks/${encodeURIComponent(taskId)}`);
  }

  getTaskHistory(taskId: string): Promise<{ taskId: string; entries: ActionHistoryEntry[] }> {
    return this.request('GET', `/api/tasks/${encodeURIComponent(taskId)}/history`);
  }

  getTaskReport(taskId: string): Promise<TaskReport> {
    return this.request('GET', `/api/tasks/${encodeURIComponent(taskId)}/report`);
  }

  getApprovals(): Promise<{ approvals: ApprovalRequest[] }> {
    return this.request('GET', '/api/approvals');
  }

  getSessions(): Promise<{
    sessions: SessionSummary[];
    unavailableSessions?: Array<{
      sessionId: string;
      displayId?: string;
      name: string;
      status: string;
      activeUrl: string;
      lastActivityAt: string;
    }>;
  }> {
    return this.request('GET', '/api/sessions');
  }

  revokePairing(): Promise<{ revoked: boolean }> {
    return this.request('POST', '/api/pairing/revoke', {});
  }

  getNativeTabs(): Promise<{
    extensionConnected: boolean;
    selectedTab: NativeTabInfo | null;
    tabs: NativeTabInfo[];
  }> {
    return this.request('GET', '/api/native/tabs');
  }

  grantNativeConsent(
    displayTabId: string,
    permissionLevel: Exclude<NativePermissionLevel, 'none'>,
    ttlMinutes = 30
  ): Promise<NativeTabInfo> {
    return this.request(
      'POST',
      `/api/native/tabs/${encodeURIComponent(displayTabId)}/consent`,
      { permissionLevel, ttlMinutes }
    );
  }

  revokeNativeConsent(displayTabId: string): Promise<{ revoked: boolean }> {
    return this.request(
      'POST',
      `/api/native/tabs/${encodeURIComponent(displayTabId)}/revoke`,
      {}
    );
  }

  setNativeTakeover(displayTabId: string, active: boolean): Promise<NativeTabInfo> {
    return this.request(
      'POST',
      `/api/native/tabs/${encodeURIComponent(displayTabId)}/takeover`,
      { active }
    );
  }

  pauseTask(
    taskId: string,
    payload?: { category?: string; reason?: string; details?: string }
  ): Promise<TaskRecord> {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/pause`, payload ?? {});
  }

  resumeTask(
    taskId: string,
    payload?: { userNote?: string; reobserve?: boolean }
  ): Promise<{ task: TaskRecord; reobserved: boolean }> {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/resume`, payload ?? {});
  }

  cancelTask(taskId: string, reason?: string): Promise<TaskRecord> {
    return this.request('POST', `/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
      reason,
    });
  }

  approveAction(approvalId: string, note?: string): Promise<{ approved: boolean; executed: boolean }> {
    return this.request('POST', `/api/approvals/${encodeURIComponent(approvalId)}/approve`, {
      note,
      executeNow: true,
    });
  }

  rejectAction(
    approvalId: string,
    reason?: string,
    cancelTask = false
  ): Promise<{ rejected: boolean }> {
    return this.request('POST', `/api/approvals/${encodeURIComponent(approvalId)}/reject`, {
      reason,
      cancelTask,
    });
  }

  switchSession(sessionId: string): Promise<SessionSummary> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/switch`, {});
  }

  closeSession(sessionId: string): Promise<{ closed: boolean; sessionId: string }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/close`, {});
  }

  /**
   * Connects to the authenticated SSE stream using fetch + ReadableStream
   * (so Bearer token is sent in headers, never in query strings) and
   * automatically reconnects with bounded exponential backoff.
   */
  connectEvents(handlers: {
    onStateChange: (state: ConnectionState, detail?: string) => void;
    onEvent: (eventName: string, data: unknown) => void;
  }): void {
    this.disconnectEvents();
    this.reconnectAttempt = 0;

    const startStream = async () => {
      const controller = new AbortController();
      this.sseAbort = controller;
      handlers.onStateChange('connecting');

      try {
        const res = await this.fetchImpl(`${this.config.baseUrl}/api/events`, {
          headers: { Authorization: `Bearer ${this.config.token}` },
          signal: controller.signal,
        });

        if (res.status === 401 || res.status === 403) {
          handlers.onStateChange('auth_error', `Authentication rejected (${res.status})`);
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error(`SSE stream failed (${res.status})`);
        }

        this.reconnectAttempt = 0;
        handlers.onStateChange('connected');

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            let eventName = 'message';
            let dataLine = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
            }
            if (dataLine) {
              try {
                handlers.onEvent(eventName, JSON.parse(dataLine));
              } catch {
                handlers.onEvent(eventName, dataLine);
              }
            }
          }
        }

        if (!controller.signal.aborted) {
          throw new Error('Bridge SSE stream closed');
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : String(err);
        handlers.onStateChange('disconnected', msg);
        const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempt), 15_000);
        this.reconnectAttempt += 1;
        this.reconnectTimer = setTimeout(() => {
          void startStream();
        }, delay);
      }
    };

    void startStream();
  }

  disconnectEvents(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sseAbort) {
      this.sseAbort.abort();
      this.sseAbort = null;
    }
  }
}
