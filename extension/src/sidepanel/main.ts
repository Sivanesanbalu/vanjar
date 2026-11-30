import {
  escapeHtml,
  renderActiveTaskSection,
  renderApprovalsSection,
  renderHistoryAndReportSection,
  renderNativeChromeSection,
  renderOverviewSection,
  renderSessionsSection,
  statusPill,
} from '../components/renderers.js';
import { BridgeApiError, VanjarBridgeClient } from '../services/bridgeClient.js';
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

type ActiveTab = 'overview' | 'native' | 'approvals' | 'sessions' | 'history';
type BrowserModeUi = 'isolated_playwright' | 'native_chrome';

const state = {
  baseUrl: 'http://127.0.0.1:47821',
  token: '',
  connectionState: 'disconnected' as ConnectionState,
  connectionDetail: '',
  browserMode: 'isolated_playwright' as BrowserModeUi,
  activeTab: 'overview' as ActiveTab,
  overview: null as OverviewResponse | null,
  nativeSelectedTab: null as NativeTabInfo | null,
  nativeTabs: [] as NativeTabInfo[],
  tasks: [] as TaskRecord[],
  selectedTaskId: null as string | null,
  selectedTaskHistory: [] as ActionHistoryEntry[],
  selectedReport: null as TaskReport | null,
  approvals: [] as ApprovalRequest[],
  sessions: [] as SessionSummary[],
  unavailableSessions: [] as Array<{
    sessionId: string;
    displayId?: string;
    name: string;
    status: string;
    activeUrl: string;
    lastActivityAt: string;
  }>,
  actionError: '',
  loading: false,
};

let client: VanjarBridgeClient | null = null;
const root = document.getElementById('app')!;

async function loadSavedConfig(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const saved = await chrome.storage.local.get(['vanjarBaseUrl', 'vanjarToken']);
    if (typeof saved.vanjarBaseUrl === 'string') state.baseUrl = saved.vanjarBaseUrl;
    if (typeof saved.vanjarToken === 'string') state.token = saved.vanjarToken;
  }
}

async function saveConfig(): Promise<void> {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({
      vanjarBaseUrl: state.baseUrl,
      vanjarToken: state.token,
    });
  }
}

async function refreshAll(): Promise<void> {
  if (!client || !state.token) return;
  state.loading = true;
  render();
  try {
    const [overview, tasksRes, approvalsRes, sessionsRes, nativeRes] = await Promise.all([
      client.getOverview(),
      client.getTasks(),
      client.getApprovals(),
      client.getSessions(),
      client.getNativeTabs().catch(() => ({ selectedTab: null, tabs: [] })),
    ]);
    state.overview = overview;
    state.tasks = tasksRes.tasks;
    state.approvals = approvalsRes.approvals;
    state.sessions = sessionsRes.sessions;
    state.unavailableSessions = sessionsRes.unavailableSessions ?? [];
    state.nativeSelectedTab = nativeRes.selectedTab;
    state.nativeTabs = nativeRes.tabs;

    if (!state.selectedTaskId && state.tasks.length > 0) {
      state.selectedTaskId = state.tasks[0]!.taskId;
    }
    if (state.selectedTaskId) {
      const hist = await client.getTaskHistory(state.selectedTaskId).catch(() => ({ entries: [] }));
      state.selectedTaskHistory = hist.entries;
    }
    state.actionError = '';
  } catch (err) {
    state.actionError = err instanceof Error ? err.message : String(err);
    if (err instanceof BridgeApiError && (err.status === 401 || err.status === 403)) {
      state.connectionState = 'auth_error';
    }
  } finally {
    state.loading = false;
    render();
  }
}

function connectBridge(): void {
  if (!state.token) {
    state.connectionState = 'disconnected';
    render();
    return;
  }
  if (!client) {
    client = new VanjarBridgeClient({ baseUrl: state.baseUrl, token: state.token });
  } else {
    client.updateConfig({ baseUrl: state.baseUrl, token: state.token });
  }

  client.connectEvents({
    onStateChange: (conn, detail) => {
      state.connectionState = conn;
      state.connectionDetail = detail ?? '';
      if (conn === 'connected') {
        void refreshAll();
      } else {
        render();
      }
    },
    onEvent: (eventName, data) => {
      const payload = (data as { payload?: { nativeCommand?: unknown } })?.payload;
      if (payload?.nativeCommand && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime.sendMessage({ type: 'vanjar_poll_commands' });
      }
      if (eventName !== 'heartbeat') {
        void refreshAll();
      }
    },
  });
}

function render(): void {
  const activeTask =
    state.tasks.find((t) => t.taskId === state.selectedTaskId) ?? state.tasks[0] ?? null;

  const pairingCard =
    !state.token || state.connectionState === 'auth_error'
      ? `
      <div class="card">
        <div class="card-title">Pair with VANJAR Bridge</div>
        <div class="mono">Reads live state from 127.0.0.1 only. Enter the pairing code or token from ~/.vanjar/bridge-state.json.</div>
        <input id="bridge-url" class="input" value="${escapeHtml(state.baseUrl)}" placeholder="http://127.0.0.1:47821" />
        <input id="pairing-code" class="input" placeholder="Pairing code (e.g. A1B2C3D4E5F6)" />
        <button id="pair-btn" class="btn btn-primary">Pair & Connect</button>
      </div>`
      : '';

  let tabBody = '';
  if (state.activeTab === 'overview') {
    tabBody =
      renderOverviewSection(state.overview) +
      renderActiveTaskSection(activeTask, state.selectedTaskHistory);
  } else if (state.activeTab === 'native') {
    tabBody = renderNativeChromeSection(state.nativeSelectedTab, state.nativeTabs);
  } else if (state.activeTab === 'approvals') {
    tabBody = renderApprovalsSection(state.approvals);
  } else if (state.activeTab === 'sessions') {
    tabBody = renderSessionsSection(state.sessions, state.unavailableSessions);
  } else {
    tabBody = renderHistoryAndReportSection(state.tasks, state.selectedReport);
  }

  root.innerHTML = `
    <div class="header">
      <div class="brand">
        <div class="brand-mark">V</div>
        <div>
          <div class="brand-title">VANJAR</div>
          <div class="brand-sub">Human Control Center</div>
        </div>
      </div>
      <div class="row">
        ${statusPill(state.connectionState)}
        ${state.token ? `<button id="reconnect-btn" class="btn" title="Reconnect">Reconnect</button><button id="disconnect-btn" class="btn" title="Revoke & Reset">Reset</button>` : ''}
      </div>
    </div>

    ${state.actionError ? `<div class="banner-err">${escapeHtml(state.actionError)}</div>` : ''}
    ${state.connectionDetail && state.connectionState !== 'connected' ? `<div class="mono">${escapeHtml(state.connectionDetail)}</div>` : ''}
    ${pairingCard}

    <div class="card">
      <div class="row">
        <span class="mono">Browser Mode</span>
        <div class="btn-row">
          <button class="btn ${state.browserMode === 'isolated_playwright' ? 'btn-primary' : ''}" data-mode="isolated_playwright">Isolated Browser</button>
          <button class="btn ${state.browserMode === 'native_chrome' ? 'btn-primary' : ''}" data-mode="native_chrome">Native Chrome</button>
        </div>
      </div>
    </div>

    <div class="tabs" style="grid-template-columns: repeat(5, 1fr);">
      <button class="tab-btn ${state.activeTab === 'overview' ? 'active' : ''}" data-tab="overview">Monitor</button>
      <button class="tab-btn ${state.activeTab === 'native' ? 'active' : ''}" data-tab="native">Native</button>
      <button class="tab-btn ${state.activeTab === 'approvals' ? 'active' : ''}" data-tab="approvals">Approvals (${state.approvals.length})</button>
      <button class="tab-btn ${state.activeTab === 'sessions' ? 'active' : ''}" data-tab="sessions">Sessions (${state.sessions.length})</button>
      <button class="tab-btn ${state.activeTab === 'history' ? 'active' : ''}" data-tab="history">History</button>
    </div>

    ${tabBody}
  `;

  bindEvents();
}

function bindEvents(): void {
  root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
    btn.onclick = () => {
      state.browserMode = btn.dataset.mode as BrowserModeUi;
      if (state.browserMode === 'native_chrome') state.activeTab = 'native';
      render();
    };
  });

  const syncNativeBtn = document.getElementById('sync-native-tabs-btn');
  if (syncNativeBtn) {
    syncNativeBtn.onclick = async () => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        await chrome.runtime.sendMessage({ type: 'vanjar_sync_tabs' });
      }
      await refreshAll();
    };
  }

  root.querySelectorAll<HTMLButtonElement>('[data-native-consent]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      const tabId = btn.dataset.tabId!;
      const level = btn.dataset.nativeConsent as Exclude<NativePermissionLevel, 'none'>;
      const tab = state.nativeTabs.find((t) => t.displayTabId === tabId);
      if (tab && typeof chrome !== 'undefined' && chrome.permissions?.request) {
        try {
          const origin = `${new URL(tab.url).origin}/*`;
          await chrome.permissions.request({ origins: [origin] });
        } catch {
          // Permission prompt declined or unavailable
        }
      }
      await runAction(() => client!.grantNativeConsent(tabId, level, 30));
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime.sendMessage({ type: 'vanjar_badge', activeNative: level !== 'restricted' });
      }
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-native-revoke]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.revokeNativeConsent(btn.dataset.nativeRevoke!));
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime.sendMessage({ type: 'vanjar_badge', activeNative: false });
      }
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-native-takeover]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      const active = btn.dataset.nativeTakeover === 'true';
      await runAction(() => client!.setNativeTakeover(btn.dataset.tabId!, active));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      state.activeTab = btn.dataset.tab as ActiveTab;
      render();
    };
  });

  const pairBtn = document.getElementById('pair-btn');
  if (pairBtn) {
    pairBtn.onclick = async () => {
      const urlInput = (document.getElementById('bridge-url') as HTMLInputElement).value.trim();
      const codeInput = (document.getElementById('pairing-code') as HTMLInputElement).value.trim();
      if (!urlInput || !codeInput) return;
      state.baseUrl = urlInput;
      try {
        const tempClient = new VanjarBridgeClient({ baseUrl: state.baseUrl, token: '' });
        state.token = await tempClient.pair(codeInput);
        await saveConfig();
        state.actionError = '';
        connectBridge();
      } catch (err) {
        state.actionError = err instanceof Error ? err.message : String(err);
        render();
      }
    };
  }

  const reconnectBtn = document.getElementById('reconnect-btn');
  if (reconnectBtn) {
    reconnectBtn.onclick = () => {
      connectBridge();
    };
  }

  const disconnectBtn = document.getElementById('disconnect-btn');
  if (disconnectBtn) {
    disconnectBtn.onclick = async () => {
      if (client) {
        await client.revokePairing().catch(() => {});
        client.disconnectEvents();
      }
      state.token = '';
      state.connectionState = 'disconnected';
      await saveConfig();
      render();
    };
  }

  root.querySelectorAll<HTMLButtonElement>('[data-approve]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.approveAction(btn.dataset.approve!));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-reject]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.rejectAction(btn.dataset.reject!, 'Rejected in Control Center'));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-reject-cancel]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() =>
        client!.rejectAction(btn.dataset.rejectCancel!, 'Cancelled in Control Center', true)
      );
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-task-pause]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() =>
        client!.pauseTask(btn.dataset.taskPause!, {
          category: 'safety_decision',
          reason: 'Manual takeover requested by user',
          details: 'Automation paused. Resolve issue and click Resume & Re-observe.',
        })
      );
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-task-resume]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() =>
        client!.resumeTask(btn.dataset.taskResume!, {
          userNote: 'Resumed after manual verification',
          reobserve: true,
        })
      );
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-task-cancel]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.cancelTask(btn.dataset.taskCancel!, 'Cancelled by user'));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-session-switch]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.switchSession(btn.dataset.sessionSwitch!));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-session-close]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(() => client!.closeSession(btn.dataset.sessionClose!));
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-task-select]').forEach((btn) => {
    btn.onclick = async () => {
      state.selectedTaskId = btn.dataset.taskSelect!;
      state.activeTab = 'overview';
      await refreshAll();
    };
  });

  root.querySelectorAll<HTMLButtonElement>('[data-task-report]').forEach((btn) => {
    btn.onclick = async () => {
      if (!client) return;
      await runAction(async () => {
        state.selectedReport = await client!.getTaskReport(btn.dataset.taskReport!);
        state.activeTab = 'history';
      });
    };
  });
}

async function runAction(fn: () => Promise<unknown>): Promise<void> {
  try {
    state.actionError = '';
    await fn();
    await refreshAll();
  } catch (err) {
    state.actionError = err instanceof Error ? err.message : String(err);
    render();
  }
}

async function init(): Promise<void> {
  await loadSavedConfig();
  render();
  if (state.token) {
    connectBridge();
  }
}

void init();
