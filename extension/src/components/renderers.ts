import type {
  ActionHistoryEntry,
  ApprovalRequest,
  NativeTabInfo,
  OverviewResponse,
  SessionSummary,
  TaskRecord,
  TaskReport,
} from '../types/vanjar.js';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function statusPill(status: string): string {
  const s = status.toLowerCase();
  let cls = 'pill-muted';
  if (['running', 'completed', 'connected', 'active', 'verified'].includes(s)) cls = 'pill-green';
  else if (['waiting_for_approval', 'paused', 'awaiting_approval', 'connecting', 'partial'].includes(s)) cls = 'pill-amber';
  else if (['failed', 'cancelled', 'auth_error', 'error', 'rejected'].includes(s)) cls = 'pill-red';
  else if (['planning', 'verifying', 'pending', 'in_progress'].includes(s)) cls = 'pill-blue';
  return `<span class="pill ${cls}">${escapeHtml(status)}</span>`;
}

export function renderOverviewSection(overview: OverviewResponse | null): string {
  if (!overview) {
    return `<div class="card"><div class="empty">Connect to VANJAR bridge to view live telemetry.</div></div>`;
  }

  const storageKb = Math.round((overview.storageSizeBytes ?? 0) / 1024);
  const restartBanner =
    overview.latestRestart &&
    (overview.latestRestart.interruptedTasks > 0 ||
      overview.latestRestart.unavailableSessions > 0)
      ? `<div class="banner-warn">
          <strong>Engine Restarted (${escapeHtml(overview.latestRestart.restartedAt)})</strong>
          <div class="mono">Interrupted tasks: ${overview.latestRestart.interruptedTasks} • Invalidated approvals: ${overview.latestRestart.invalidatedApprovals} • Unavailable sessions: ${overview.latestRestart.unavailableSessions}</div>
        </div>`
      : '';

  return `
    ${restartBanner}
    <div class="card">
      <div class="card-title">Overview ${statusPill(overview.mcpStatus)}</div>
      <div class="mono">VANJAR v${escapeHtml(overview.vanjarVersion ?? '0.5.0')} • Bridge v${escapeHtml(overview.bridgeVersion ?? '0.5.0')} • DB: ${escapeHtml(overview.dbStatus ?? 'connected')} (v${overview.schemaVersion ?? 2}, ${storageKb} KB)</div>
      <div class="mono">Snapshot: ${escapeHtml(overview.cachedAt ?? 'live')}</div>
      <div class="stats-grid">
        <div class="stat-box">
          <div class="stat-val">${overview.activeTaskCount}</div>
          <div class="stat-lbl">Active Tasks</div>
        </div>
        <div class="stat-box">
          <div class="stat-val">${overview.activeSessionCount}</div>
          <div class="stat-lbl">Live Sessions</div>
        </div>
        <div class="stat-box">
          <div class="stat-val">${overview.pendingApprovalCount}</div>
          <div class="stat-lbl">Approvals</div>
        </div>
      </div>
    </div>
    <div class="card">
      <div class="card-title">Recent Activity</div>
      ${
        overview.recentActivity.length === 0
          ? `<div class="empty">No browser actions recorded yet.</div>`
          : overview.recentActivity
              .slice(0, 6)
              .map(
                (a) => `
              <div class="item">
                <div class="row">
                  <strong>${escapeHtml(a.actionType)}</strong>
                  ${statusPill(a.success ? 'ok' : a.errorCode ?? 'failed')}
                </div>
                <div class="mono">${escapeHtml(a.targetDescription)} — ${escapeHtml(a.url)}</div>
              </div>`
              )
              .join('')
      }
    </div>
  `;
}

export function renderActiveTaskSection(task: TaskRecord | null, history: ActionHistoryEntry[]): string {
  if (!task) {
    return `<div class="card"><div class="empty">No active task selected. Tasks created via MCP appear here automatically.</div></div>`;
  }

  const completedSteps = task.plan.filter((s) => s.status === 'completed').length;
  const pendingSteps = task.plan.filter((s) => s.status === 'pending' || s.status === 'awaiting_approval').length;
  const elapsedSec = Math.max(0, Math.round((Date.now() - Date.parse(task.createdAt)) / 1000));
  const isPaused = task.status === 'paused' || task.status === 'waiting_for_approval';
  const isTerminal = ['completed', 'failed', 'cancelled'].includes(task.status);

  return `
    ${
      task.checkpoint
        ? `<div class="banner-warn">
            <div class="row"><strong>Manual Intervention: ${escapeHtml(task.checkpoint.category)}</strong>${statusPill(task.status)}</div>
            <p style="margin:6px 0">${escapeHtml(task.checkpoint.reason)}</p>
            <div class="mono">${escapeHtml(task.checkpoint.details)}</div>
            ${task.checkpoint.url ? `<div class="mono" style="margin-top:4px">URL: ${escapeHtml(task.checkpoint.url)}</div>` : ''}
          </div>`
        : ''
    }
    <div class="card">
      <div class="card-title">Active Task <span>${statusPill(task.browserMode ?? 'isolated_playwright')} ${statusPill(task.status)}</span></div>
      <div><strong>${escapeHtml(task.description)}</strong></div>
      <div class="mono">ID: ${escapeHtml(task.taskId)} • Session: ${escapeHtml(task.sessionId ?? 'default')}</div>
      <div class="mono">Steps: ${task.currentStep}/${task.totalSteps ?? task.maxSteps} (Done: ${completedSteps}, Pending: ${pendingSteps}) • ${elapsedSec}s</div>
      <div class="mono">URL: ${escapeHtml(task.currentUrl ?? 'about:blank')}</div>
      <div class="mono">Last action: ${escapeHtml(task.lastAction ?? 'none')}</div>
      ${
        !isTerminal
          ? `<div class="btn-row" style="margin-top:4px">
              ${
                isPaused
                  ? `<button class="btn btn-primary" data-task-resume="${escapeHtml(task.taskId)}">Resume & Re-observe</button>`
                  : `<button class="btn btn-warn" data-task-pause="${escapeHtml(task.taskId)}">Pause / Takeover</button>`
              }
              <button class="btn btn-danger" data-task-cancel="${escapeHtml(task.taskId)}">Cancel Task</button>
            </div>`
          : `<div class="btn-row"><button class="btn" data-task-report="${escapeHtml(task.taskId)}">View Final Report</button></div>`
      }
    </div>

    <div class="card">
      <div class="card-title">Task Plan (${task.plan.length})</div>
      ${
        task.plan.length === 0
          ? `<div class="empty">No structured plan set for this task.</div>`
          : task.plan
              .map(
                (step) => `
              <div class="item">
                <div class="row">
                  <span><strong>#${step.stepNumber}</strong> ${escapeHtml(step.description)}</span>
                  ${statusPill(step.status)}
                </div>
                <div class="mono">Risk: ${escapeHtml(step.riskLevel)} • Target: ${escapeHtml(step.target)}</div>
              </div>`
              )
              .join('')
      }
    </div>

    <div class="card">
      <div class="card-title">Action Timeline (${history.length})</div>
      ${
        history.length === 0
          ? `<div class="empty">No actions recorded for this task yet.</div>`
          : history
              .slice()
              .reverse()
              .slice(0, 12)
              .map(
                (h) => `
              <div class="item">
                <div class="row">
                  <strong>${escapeHtml(h.actionType)}</strong>
                  ${statusPill(h.success ? `${h.durationMs}ms` : h.errorCode ?? 'failed')}
                </div>
                <div class="mono">${escapeHtml(h.targetDescription)} • retries: ${h.retryCount}</div>
              </div>`
              )
              .join('')
      }
    </div>
  `;
}

export function renderApprovalsSection(approvals: ApprovalRequest[]): string {
  if (approvals.length === 0) {
    return `<div class="card"><div class="empty">No pending approvals. High-risk actions pause here for your confirmation.</div></div>`;
  }

  return approvals
    .map(
      (a) => `
    <div class="card">
      <div class="card-title">Approval Required ${statusPill(a.riskLevel)}</div>
      <div><strong>${escapeHtml(a.actionType)}</strong> on <code>${escapeHtml(a.target)}</code></div>
      <div class="mono">Website: ${escapeHtml(a.url)}</div>
      <div class="mono">Task: ${escapeHtml(a.taskId)} • Expires: ${escapeHtml(a.expiresAt)}</div>
      <div>${escapeHtml(a.reason)}</div>
      <div class="btn-row">
        <button class="btn btn-primary" data-approve="${escapeHtml(a.approvalId)}">Approve & Execute</button>
        <button class="btn btn-warn" data-reject="${escapeHtml(a.approvalId)}">Reject</button>
        <button class="btn btn-danger" data-reject-cancel="${escapeHtml(a.approvalId)}">Cancel Task</button>
      </div>
    </div>`
    )
    .join('');
}

export function renderSessionsSection(
  sessions: SessionSummary[],
  unavailableSessions: Array<{
    sessionId: string;
    displayId?: string;
    name: string;
    status: string;
    activeUrl: string;
    lastActivityAt: string;
  }> = []
): string {
  if (sessions.length === 0 && unavailableSessions.length === 0) {
    return `<div class="card"><div class="empty">No active Playwright Chromium sessions.</div></div>`;
  }

  const liveHtml = sessions
    .map(
      (s) => `
    <div class="card">
      <div class="row">
        <strong>${escapeHtml(s.name)} (${escapeHtml(s.displayId ?? s.sessionId)})</strong>
        ${statusPill(s.isDefault ? 'default' : s.status)}
      </div>
      <div class="mono">URL: ${escapeHtml(s.activeUrl)}</div>
      <div class="mono">Mode: ${s.headless ? 'headless' : 'headed'} • Active task: ${escapeHtml(s.activeTaskId ?? 'none')}</div>
      <div class="btn-row">
        <button class="btn" data-session-switch="${escapeHtml(s.sessionId)}" ${s.isDefault ? 'disabled' : ''}>Switch Default</button>
        <button class="btn btn-danger" data-session-close="${escapeHtml(s.sessionId)}">Close</button>
      </div>
    </div>`
    )
    .join('');

  const unavailableHtml =
    unavailableSessions.length > 0
      ? `<div class="card"><div class="card-title">Unavailable After Restart (${unavailableSessions.length})</div>${unavailableSessions
          .map(
            (u) => `
            <div class="item">
              <div class="row">
                <strong>${escapeHtml(u.name)} (${escapeHtml(u.displayId ?? u.sessionId)})</strong>
                ${statusPill('unavailable')}
              </div>
              <div class="mono">Last URL: ${escapeHtml(u.activeUrl)} • Create a new session via MCP to continue.</div>
            </div>`
          )
          .join('')}</div>`
      : '';

  return liveHtml + unavailableHtml;
}

export function renderHistoryAndReportSection(
  tasks: TaskRecord[],
  report: TaskReport | null
): string {
  const reportHtml = report
    ? `
    <div class="card">
      <div class="card-title">Task Report ${statusPill(report.outcomeLabel)}</div>
      <div><strong>${escapeHtml(report.objective)}</strong></div>
      <div class="mono">ID: ${escapeHtml(report.taskId)} • Duration: ${report.durationMs}ms</div>
      <div class="mono">Steps: ${report.stepsCompleted}/${report.totalPlannedSteps} completed, ${report.stepsFailed} failed • External action: ${report.externalActionOccurred ? 'Yes' : 'No'}</div>
      <div class="mono">Websites visited: ${escapeHtml(report.websitesVisited.join(', ') || 'none')}</div>
      <div class="mono">Verifications: ${report.verifications.map((v) => `${v.status}: ${v.summary}`).join(' | ') || 'none'}</div>
      ${
        report.unresolvedIssues.length > 0
          ? `<div class="banner-err">${escapeHtml(report.unresolvedIssues.join('; '))}</div>`
          : ''
      }
    </div>`
    : '';

  const listHtml =
    tasks.length === 0
      ? `<div class="card"><div class="empty">No tasks recorded in this VANJAR process yet.</div></div>`
      : tasks
          .map(
            (t) => `
          <div class="item">
            <div class="row">
              <strong>${escapeHtml(t.description)}</strong>
              ${statusPill(t.status)}
            </div>
            <div class="mono">${escapeHtml(t.taskId)} • ${escapeHtml(t.currentUrl ?? 'about:blank')}</div>
            <div class="btn-row">
              <button class="btn" data-task-select="${escapeHtml(t.taskId)}">Inspect</button>
              <button class="btn" data-task-report="${escapeHtml(t.taskId)}">Report</button>
            </div>
          </div>`
          )
          .join('');

  return `${reportHtml}<div class="card"><div class="card-title">All Tasks (${tasks.length})</div>${listHtml}</div>`;
}

export function renderNativeChromeSection(
  selectedTab: NativeTabInfo | null,
  tabs: NativeTabInfo[]
): string {
  const activeBanner = selectedTab?.consentGranted
    ? `<div class="banner-warn">
        <div class="row">
          <strong>Native Tab Control Active</strong>
          ${statusPill(selectedTab.permissionLevel)}
        </div>
        <div class="mono">Domain: ${escapeHtml(selectedTab.domain)} • Tab: ${escapeHtml(selectedTab.displayTabId)}</div>
        <div class="mono">Consent expires: ${escapeHtml(selectedTab.consentExpiresAt ?? 'session')}</div>
        <div class="btn-row" style="margin-top:6px">
          ${
            selectedTab.manualTakeover
              ? `<button class="btn btn-primary" data-native-takeover="false" data-tab-id="${escapeHtml(selectedTab.displayTabId)}">Resume Automation</button>`
              : `<button class="btn btn-warn" data-native-takeover="true" data-tab-id="${escapeHtml(selectedTab.displayTabId)}">Manual Takeover</button>`
          }
          <button class="btn btn-danger" data-native-revoke="${escapeHtml(selectedTab.displayTabId)}">Revoke & Stop</button>
        </div>
      </div>`
    : '';

  const tabsHtml =
    tabs.length === 0
      ? `<div class="empty">No eligible HTTP/HTTPS Chrome tabs synced yet. Click Sync Tabs to refresh.</div>`
      : tabs
          .map(
            (t) => `
          <div class="item">
            <div class="row">
              <strong>${escapeHtml(t.title || t.domain)}</strong>
              ${statusPill(t.consentGranted ? t.permissionLevel : t.selected ? 'consent_needed' : t.tabState)}
            </div>
            <div class="mono">${escapeHtml(t.domain)} • ${escapeHtml(t.displayTabId)}</div>
            <div class="mono">Allowed: Observe DOM${t.permissionLevel === 'interactive' ? ' + Safe Click/Fill' : ''}; High-risk actions require approval.</div>
            <div class="btn-row">
              <button class="btn" data-native-consent="observe_only" data-tab-id="${escapeHtml(t.displayTabId)}">Consent: Observe-Only</button>
              <button class="btn btn-primary" data-native-consent="interactive" data-tab-id="${escapeHtml(t.displayTabId)}">Consent: Interactive</button>
              <button class="btn" data-native-consent="restricted" data-tab-id="${escapeHtml(t.displayTabId)}">Restricted</button>
            </div>
          </div>`
          )
          .join('');

  return `
    ${activeBanner}
    <div class="card">
      <div class="card-title">Native Chrome Tabs (${tabs.length}) <button id="sync-native-tabs-btn" class="btn">Sync Tabs</button></div>
      <div class="mono">Explicit consent is required per tab. Passwords, cookies, and storage are never extracted.</div>
      ${tabsHtml}
    </div>
  `;
}
