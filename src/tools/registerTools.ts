import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { BrowserActions } from '../browser/actions.js';
import type { BrowserExecutionRouter } from '../browser/provider.js';
import { InvalidElementIndexError, StaleObservationError } from '../browser/observer.js';
import {
  type BrowserSessionManager,
  SessionNotFoundError,
  TaskCancelledError,
} from '../browser/sessionManager.js';
import {
  type NativeChromeManager,
  NativeTabError,
} from '../native/nativeChromeManager.js';
import { redactSecrets } from '../security/redaction.js';
import { UrlPolicyError } from '../security/urlPolicy.js';
import type { ActionHistory } from '../tasks/actionHistory.js';
import { FilePolicyError } from '../security/filePolicy.js';
import {
  ApprovalInvalidStateError,
  type ApprovalManager,
  ApprovalNotFoundError,
  ApprovalRequiredError,
  classifyActionRisk,
} from '../tasks/approvalManager.js';
import {
  ExecutionBoundsError,
  InvalidTaskTransitionError,
  TaskBlockedError,
  type TaskManager,
  TaskNotFoundError,
} from '../tasks/taskManager.js';
import type { Logger } from '../utils/logger.js';
import {
  BrowserActionSchema,
  BrowserBackSchema,
  BrowserClickSchema,
  BrowserExtractSchema,
  BrowserFillSchema,
  BrowserGetTabsSchema,
  BrowserObserveSchema,
  BrowserOpenSchema,
  BrowserReadPageSchema,
  BrowserScreenshotSchema,
  BrowserScrollSchema,
  BrowserStopSchema,
  BrowserSwitchTabSchema,
  BrowserTypeSchema,
  BrowserVerifySchema,
  BrowserUploadSchema,
  BrowserWaitSchema,
  NativeChromeActionSchema,
  NativeChromeDeselectSchema,
  NativeChromeObserveSchema,
  NativeChromePermissionsSchema,
  NativeChromeSelectTabSchema,
  NativeChromeTabsSchema,
  NativeChromeVerifySchema,
  SessionCloseSchema,
  SessionCreateSchema,
  SessionListSchema,
  SessionSwitchSchema,
  TaskApproveActionSchema,
  TaskCheckpointSchema,
  TaskControlSchema,
  TaskCreateSchema,
  TaskHistorySchema,
  TaskNextStepSchema,
  TaskPlanSchema,
  TaskProposeActionSchema,
  TaskRejectActionSchema,
  TaskResumeSchema,
  TaskStatusSchema,
  TaskSummarySchema,
} from './schemas.js';

function jsonResult(payload: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

function errorResult(toolName: string, err: unknown, logger: Logger): CallToolResult {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const safeMessage = redactSecrets(rawMessage);
  const code =
    err instanceof UrlPolicyError ||
    err instanceof StaleObservationError ||
    err instanceof InvalidElementIndexError ||
    err instanceof SessionNotFoundError ||
    err instanceof TaskNotFoundError ||
    err instanceof TaskBlockedError ||
    err instanceof InvalidTaskTransitionError ||
    err instanceof ExecutionBoundsError ||
    err instanceof ApprovalRequiredError ||
    err instanceof ApprovalNotFoundError ||
    err instanceof ApprovalInvalidStateError ||
    err instanceof NativeTabError ||
    err instanceof FilePolicyError
      ? err.code
      : err instanceof TaskCancelledError
        ? 'TASK_CANCELLED'
        : 'BROWSER_ERROR';

  logger.warn('Tool execution failed', { tool: toolName, code, error: safeMessage });

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ error: safeMessage, code, tool: toolName }, null, 2),
      },
    ],
  };
}

export interface RegisterToolsDeps {
  server: McpServer;
  actions: BrowserActions;
  sessionManager: BrowserSessionManager;
  taskManager: TaskManager;
  history: ActionHistory;
  approvalManager: ApprovalManager;
  nativeManager?: NativeChromeManager;
  router?: BrowserExecutionRouter;
  logger: Logger;
}

export function registerBrowserTools(deps: RegisterToolsDeps): void {
  const {
    server,
    actions,
    sessionManager,
    taskManager,
    history,
    approvalManager,
    nativeManager,
    router,
    logger,
  } = deps;

  server.registerTool(
    'browser_open',
    {
      title: 'Open URL in Chromium',
      description:
        'Navigate the real Chromium browser to an http:// or https:// URL (with SSRF and scheme validation) and return page title, final URL, HTTP status, and cleaned untrusted page content.',
      inputSchema: BrowserOpenSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.open(args));
      } catch (err) {
        return errorResult('browser_open', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_read_page',
    {
      title: 'Read Current Webpage',
      description:
        'Read the current active webpage title, URL, and cleaned readable text content wrapped in untrusted-data delimiters.',
      inputSchema: BrowserReadPageSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.readPage(args));
      } catch (err) {
        return errorResult('browser_read_page', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_observe',
    {
      title: 'Observe Webpage State & Interactive Elements',
      description:
        'Inspect the current webpage DOM and return a compact indexed summary of visible headings, untrusted text, and interactive elements (buttons, links, inputs, selects, checkboxes, radios) for browser_action.',
      inputSchema: BrowserObserveSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.observe(args));
      } catch (err) {
        return errorResult('browser_observe', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_action',
    {
      title: 'Act on Observed Element',
      description:
        'Execute click, fill, type, select, check, uncheck, or scroll using a temporary element_index from the latest browser_observe call. Rejects stale or out-of-range indices. High-risk click/check/select (pay, delete, send, submit, ...) is not performed: with task_id it returns status "waiting_for_approval" and an approvalId for task_approve_action; without task_id it fails with APPROVAL_REQUIRED.',
      inputSchema: BrowserActionSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.actByObservation(args));
      } catch (err) {
        return errorResult('browser_action', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_click',
    {
      title: 'Click Element',
      description:
        'Click a visible element using a CSS/Playwright selector or accessible locator (role+name, label, placeholder, or text). Risk is judged from the element on the page. High-risk clicks (pay, delete, send, submit, ...) are not performed: with task_id it returns status "waiting_for_approval" and an approvalId for task_approve_action; without task_id it fails with APPROVAL_REQUIRED.',
      inputSchema: BrowserClickSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.click(args));
      } catch (err) {
        return errorResult('browser_click', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_type',
    {
      title: 'Type Into Input',
      description:
        'Type text into a targeted input or textarea without submitting. Sensitive/password fields are automatically redacted in logs and responses.',
      inputSchema: BrowserTypeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.type(args));
      } catch (err) {
        return errorResult('browser_type', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_fill',
    {
      title: 'Fill Form Fields',
      description:
        'Fill one or more form fields by selector without automatically submitting the form. Sensitive values are redacted from logs and responses.',
      inputSchema: BrowserFillSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.fill(args));
      } catch (err) {
        return errorResult('browser_fill', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_scroll',
    {
      title: 'Scroll Webpage',
      description:
        'Scroll the current webpage by direction/pixels or bring a target selector into view.',
      inputSchema: BrowserScrollSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.scroll(args));
      } catch (err) {
        return errorResult('browser_scroll', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_screenshot',
    {
      title: 'Take Browser Screenshot',
      description:
        'Capture a PNG screenshot of the current Chromium viewport, full page, or a specific element.',
      inputSchema: BrowserScreenshotSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        const shot = await actions.screenshot(args);
        return {
          content: [
            { type: 'image', data: shot.base64, mimeType: shot.mimeType },
            {
              type: 'text',
              text: JSON.stringify(
                { sessionId: shot.sessionId, url: shot.url, title: shot.title },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return errorResult('browser_screenshot', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_get_tabs',
    {
      title: 'List Browser Tabs',
      description: 'List all open Chromium tabs with their index, title, URL, and active status.',
      inputSchema: BrowserGetTabsSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(await actions.getTabs(args));
      } catch (err) {
        return errorResult('browser_get_tabs', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_switch_tab',
    {
      title: 'Switch Browser Tab',
      description:
        'Switch the active Chromium tab by zero-based index, URL substring, or title substring.',
      inputSchema: BrowserSwitchTabSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(await actions.switchTab(args));
      } catch (err) {
        return errorResult('browser_switch_tab', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_extract',
    {
      title: 'Extract Structured Data',
      description:
        'Extract structured JSON fields from the current webpage using CSS selectors and optional attributes.',
      inputSchema: BrowserExtractSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.extract(args));
      } catch (err) {
        return errorResult('browser_extract', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_wait',
    {
      title: 'Wait for Condition',
      description:
        'Wait with a bounded timeout for an element state, URL substring, or page load state. On busy sites that never go network-idle, "networkidle" returns networkIdle:false once the page has loaded instead of failing.',
      inputSchema: BrowserWaitSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.wait(args));
      } catch (err) {
        return errorResult('browser_wait', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_upload',
    {
      title: 'Upload Files',
      description:
        'Attach local files to a file input (or the file picker an element opens) without submitting the form. Always requires approval: with task_id it returns status "waiting_for_approval" and an approvalId listing the files and website for task_approve_action; without task_id it fails with APPROVAL_REQUIRED. Files must be inside VANJAR_UPLOAD_DIRS (default: Downloads, Documents, Desktop); hidden/secret files and files over 20 MB are refused.',
      inputSchema: BrowserUploadSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.uploadFiles(args));
      } catch (err) {
        return errorResult('browser_upload', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_back',
    {
      title: 'Navigate Back',
      description: 'Navigate back in browser history safely while enforcing URL security policy.',
      inputSchema: BrowserBackSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.back(args));
      } catch (err) {
        return errorResult('browser_back', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_stop',
    {
      title: 'Stop Automation Task',
      description: 'Immediately cancel any currently running browser automation task.',
      inputSchema: BrowserStopSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(actions.stop(args));
      } catch (err) {
        return errorResult('browser_stop', err, logger);
      }
    }
  );

  // Session Management Tools
  server.registerTool(
    'session_create',
    {
      title: 'Create Isolated Browser Session',
      description:
        'Create a new isolated Chromium browser session with separate cookies, localStorage, and page state.',
      inputSchema: SessionCreateSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(await sessionManager.createSession(args));
      } catch (err) {
        return errorResult('session_create', err, logger);
      }
    }
  );

  server.registerTool(
    'session_list',
    {
      title: 'List Browser Sessions',
      description: 'List all active browser sessions with status, URL, and timestamps.',
      inputSchema: SessionListSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        return jsonResult({ sessions: await sessionManager.listSessions() });
      } catch (err) {
        return errorResult('session_list', err, logger);
      }
    }
  );

  server.registerTool(
    'session_close',
    {
      title: 'Close Browser Session',
      description: 'Safely close a specific isolated browser session.',
      inputSchema: SessionCloseSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(await sessionManager.closeSession(args.session_id));
      } catch (err) {
        return errorResult('session_close', err, logger);
      }
    }
  );

  server.registerTool(
    'session_switch',
    {
      title: 'Switch Default Browser Session',
      description: 'Switch the default active browser session used when session_id is omitted.',
      inputSchema: SessionSwitchSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(sessionManager.switchDefaultSession(args.session_id));
      } catch (err) {
        return errorResult('session_switch', err, logger);
      }
    }
  );

  // Task Tracking & History Tools
  server.registerTool(
    'task_create',
    {
      title: 'Create Tracked Task',
      description: 'Create a tracked browser automation task with status and step accounting.',
      inputSchema: TaskCreateSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(
          taskManager.createTask({
            description: args.description,
            totalSteps: args.totalSteps,
            maxDurationMs:
              args.maxDurationMinutes !== undefined ? args.maxDurationMinutes * 60_000 : undefined,
            sessionId: args.session_id,
          })
        );
      } catch (err) {
        return errorResult('task_create', err, logger);
      }
    }
  );

  server.registerTool(
    'task_status',
    {
      title: 'Get Task Status',
      description: 'Return current task status, step progress, last action, URL, and recent activity.',
      inputSchema: TaskStatusSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(taskManager.getTaskStatusWithActivity(args.task_id));
      } catch (err) {
        return errorResult('task_status', err, logger);
      }
    }
  );

  server.registerTool(
    'task_history',
    {
      title: 'Get Action Audit History',
      description:
        'Return recent sanitized browser action audit history (filtered optionally by task_id or session_id).',
      inputSchema: TaskHistorySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult({
          entries: history.query({
            taskId: args.task_id,
            sessionId: args.session_id,
            limit: args.limit,
          }),
        });
      } catch (err) {
        return errorResult('task_history', err, logger);
      }
    }
  );

  server.registerTool(
    'task_control',
    {
      title: 'Control Tracked Task',
      description: 'Pause, resume, cancel, complete, or fail a tracked automation task.',
      inputSchema: TaskControlSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const updated = taskManager.controlTask(args.task_id, args.action, args.reason);
        if (args.action === 'cancel') {
          approvalManager.expireForTask(args.task_id);
          if (updated.sessionId) {
            sessionManager.stopCurrentTask(updated.sessionId);
          }
        }
        return jsonResult(updated);
      } catch (err) {
        return errorResult('task_control', err, logger);
      }
    }
  );

  // Phase 3 — Autonomous Task Plan, Verification, Checkpoints & Approval Tools
  server.registerTool(
    'task_plan',
    {
      title: 'Manage Task Plan',
      description:
        'Create, read, add steps, update step status, or reorder pending steps in a task execution plan.',
      inputSchema: TaskPlanSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        switch (args.operation) {
          case 'get': {
            const task = taskManager.getTask(args.task_id);
            return jsonResult({ taskId: task.taskId, status: task.status, plan: task.plan });
          }
          case 'set':
            return jsonResult(taskManager.setPlan(args.task_id, args.steps ?? []));
          case 'add_steps':
            return jsonResult(taskManager.addPlanSteps(args.task_id, args.steps ?? []));
          case 'update_step':
            if (!args.stepNumber || !args.stepStatus) {
              throw new Error('stepNumber and stepStatus are required for update_step.');
            }
            return jsonResult(
              taskManager.updatePlanStep(args.task_id, args.stepNumber, args.stepStatus)
            );
          case 'reorder_pending':
            return jsonResult(
              taskManager.reorderPendingSteps(args.task_id, args.orderedStepNumbers ?? [])
            );
        }
      } catch (err) {
        return errorResult('task_plan', err, logger);
      }
    }
  );

  server.registerTool(
    'task_next_step',
    {
      title: 'Get Next Pending Step',
      description:
        'Retrieve the next pending or awaiting-approval step from the task plan along with task status.',
      inputSchema: TaskNextStepSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        const task = taskManager.getTask(args.task_id);
        const nextStep = taskManager.getNextPendingStep(args.task_id);
        return jsonResult({
          taskId: task.taskId,
          status: task.status,
          currentStep: task.currentStep,
          totalSteps: task.totalSteps ?? task.plan.length,
          nextStep,
        });
      } catch (err) {
        return errorResult('task_next_step', err, logger);
      }
    }
  );

  server.registerTool(
    'task_propose_action',
    {
      title: 'Propose Action & Check Approval',
      description:
        'Classify action risk and create an action-scoped approval checkpoint when high-risk or externally visible.',
      inputSchema: TaskProposeActionSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(await actions.proposeAction(args));
      } catch (err) {
        return errorResult('task_propose_action', err, logger);
      }
    }
  );

  server.registerTool(
    'task_approve_action',
    {
      title: 'Approve & Execute Pending Action',
      description:
        'Approve a specific pending approval_id (single-use) and execute only that approved action with optional verification.',
      inputSchema: TaskApproveActionSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.approveAndExecute(args));
      } catch (err) {
        return errorResult('task_approve_action', err, logger);
      }
    }
  );

  server.registerTool(
    'task_reject_action',
    {
      title: 'Reject Pending Action',
      description: 'Reject a specific pending approval_id and optionally cancel the task.',
      inputSchema: TaskRejectActionSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(actions.rejectApproval(args));
      } catch (err) {
        return errorResult('task_reject_action', err, logger);
      }
    }
  );

  server.registerTool(
    'task_checkpoint',
    {
      title: 'Pause Task at Human Checkpoint',
      description:
        'Pause a task at a human-in-the-loop checkpoint (CAPTCHA, MFA, login_required, missing_info, safety_decision, etc.).',
      inputSchema: TaskCheckpointSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(
          taskManager.setCheckpoint(args.task_id, {
            category: args.category,
            reason: args.reason,
            details: args.details,
            url: args.url,
          })
        );
      } catch (err) {
        return errorResult('task_checkpoint', err, logger);
      }
    }
  );

  server.registerTool(
    'task_resume',
    {
      title: 'Resume Paused Task',
      description:
        'Resume a paused or waiting_for_approval task after user action or input.',
      inputSchema: TaskResumeSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(taskManager.resumeTask(args.task_id, args.userNote));
      } catch (err) {
        return errorResult('task_resume', err, logger);
      }
    }
  );

  server.registerTool(
    'task_summary',
    {
      title: 'Get Task Memory & Final Report',
      description:
        'Return bounded task memory summary and structured progress/final report (Completed, Partial, Failed, Cancelled, Waiting).',
      inputSchema: TaskSummarySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      try {
        return jsonResult(taskManager.buildSummaryAndReport(args.task_id));
      } catch (err) {
        return errorResult('task_summary', err, logger);
      }
    }
  );

  server.registerTool(
    'browser_verify',
    {
      title: 'Verify Browser State',
      description:
        'Verify expected URL, title, element visibility, text, input value, checkbox, or select state against live Chromium.',
      inputSchema: BrowserVerifySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        return jsonResult(await actions.verify(args));
      } catch (err) {
        return errorResult('browser_verify', err, logger);
      }
    }
  );

  // Phase 6 — Native Chrome Integration Tools
  if (nativeManager && router) {
    server.registerTool(
      'native_chrome_tabs',
      {
        title: 'List Eligible Native Chrome Tabs',
        description:
          'List eligible HTTP/HTTPS tabs reported by the connected VANJAR Chrome extension without auto-selecting or exposing cookies/storage.',
        inputSchema: NativeChromeTabsSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      async () => {
        try {
          return jsonResult({
            browserMode: 'native_chrome',
            extensionConnected: nativeManager.isExtensionConnected(),
            selectedTab: nativeManager.getSelectedTab(),
            tabs: nativeManager.listSafeTabs(),
          });
        } catch (err) {
          return errorResult('native_chrome_tabs', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_select_tab',
      {
        title: 'Select Native Chrome Tab',
        description:
          'Select an eligible Chrome tab by display_tab_id. Explicit user consent in the VANJAR extension is still required before observation or interaction.',
        inputSchema: NativeChromeSelectTabSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) => {
        try {
          const tab = nativeManager.selectTab(args.display_tab_id);
          if (args.task_id) {
            taskManager.setNativeTabContext(args.task_id, {
              displayTabId: tab.displayTabId,
              domain: tab.domain,
              permissionLevel: tab.permissionLevel,
              userTakeoverOccurred: tab.manualTakeover,
            });
          }
          return jsonResult({
            selected: true,
            tab,
            consentRequired: !tab.consentGranted,
            message: tab.consentGranted
              ? `Tab "${tab.domain}" selected with "${tab.permissionLevel}" permission.`
              : `Tab "${tab.domain}" selected. Ask the user to grant consent in the VANJAR Chrome extension Side Panel.`,
          });
        } catch (err) {
          return errorResult('native_chrome_select_tab', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_permissions',
      {
        title: 'Read or Revoke Native Tab Permissions',
        description:
          'Inspect the selected native Chrome tab permission level or revoke it immediately.',
        inputSchema: NativeChromePermissionsSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) => {
        try {
          if (args.operation === 'revoke') {
            return jsonResult(nativeManager.revokeConsent(args.display_tab_id));
          }
          const tab = nativeManager.getSelectedTab();
          return jsonResult({ selectedTab: tab });
        } catch (err) {
          return errorResult('native_chrome_permissions', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_observe',
      {
        title: 'Observe Consented Native Chrome Tab',
        description:
          'Observe DOM headings, bounded untrusted text, and indexed interactive elements on the user-consented native Chrome tab.',
        inputSchema: NativeChromeObserveSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      },
      async (args) => {
        try {
          const provider = router.getProvider('native_chrome', args.task_id);
          return jsonResult(
            await provider.observe({
              displayTabId: args.display_tab_id,
              taskId: args.task_id,
            })
          );
        } catch (err) {
          return errorResult('native_chrome_observe', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_action',
      {
        title: 'Execute Action on Consented Native Chrome Tab',
        description:
          'Execute a safe interaction (click, fill, type, select, check, uncheck, scroll) on the consented native Chrome tab. High-risk/external actions require ApprovalManager approval.',
        inputSchema: NativeChromeActionSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      async (args) => {
        try {
          const obs = nativeManager.getLatestObservation();
          const targetEl =
            args.element_index !== undefined && obs
              ? obs.elements[args.element_index]
              : undefined;
          const targetDesc = targetEl?.accessibleName ?? args.action;

          const risk = classifyActionRisk({
            actionType: `native_chrome_action:${args.action}`,
            target: targetDesc,
            isExternal: args.isExternal,
          });
          if (risk.requiresApproval) {
            if (!args.task_id) {
              throw new ApprovalRequiredError(
                `High-risk native Chrome action on "${targetDesc}" requires a task_id and explicit approval via task_propose_action.`
              );
            }
            const tab = nativeManager.assertAuthorizedFor('interact', args.display_tab_id);
            const approval = approvalManager.createApprovalRequest(
              {
                taskId: args.task_id,
                sessionId: tab.displayTabId,
                actionType: 'native_chrome_action',
                target: targetDesc,
                args: args as unknown as Record<string, unknown>,
                url: tab.url,
                isExternal: args.isExternal,
              },
              risk
            );
            taskManager.setCheckpoint(args.task_id, {
              category: 'approval_needed',
              reason: approval.reason,
              details: `Pending approval ${approval.approvalId} for native Chrome ${args.action} on "${targetDesc}"`,
              url: tab.url,
            });
            return jsonResult({
              status: 'waiting_for_approval',
              approvalRequired: true,
              approvalId: approval.approvalId,
              reason: approval.reason,
            });
          }

          const provider = router.getProvider('native_chrome', args.task_id);
          return jsonResult(
            await provider.act({
              displayTabId: args.display_tab_id,
              taskId: args.task_id,
              action: args.action,
              element_index: args.element_index,
              value: args.value,
              direction: args.direction,
              amount: args.amount,
              observation_id: args.observation_id,
            })
          );
        } catch (err) {
          return errorResult('native_chrome_action', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_verify',
      {
        title: 'Verify Native Chrome Tab State',
        description:
          'Verify expected URL, title, visibility, text, input, checkbox, or select state on the consented native Chrome tab.',
        inputSchema: NativeChromeVerifySchema,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
      },
      async (args) => {
        try {
          const provider = router.getProvider('native_chrome', args.task_id);
          return jsonResult(
            await provider.verify({
              ...args,
              displayTabId: args.display_tab_id,
              taskId: args.task_id,
            })
          );
        } catch (err) {
          return errorResult('native_chrome_verify', err, logger);
        }
      }
    );

    server.registerTool(
      'native_chrome_deselect',
      {
        title: 'Deselect Native Chrome Tab',
        description:
          'Deselect the native Chrome tab and immediately revoke VANJAR interaction permissions.',
        inputSchema: NativeChromeDeselectSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      },
      async (args) => {
        try {
          const res = nativeManager.deselectTab();
          if (args.task_id) {
            taskManager.getMemory(args.task_id).addUserNote('Native Chrome tab deselected and permissions revoked.');
          }
          return jsonResult(res);
        } catch (err) {
          return errorResult('native_chrome_deselect', err, logger);
        }
      }
    );
  }
}
