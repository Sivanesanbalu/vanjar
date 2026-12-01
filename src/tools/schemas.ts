import { z } from 'zod';

const contextFields = {
  session_id: z
    .string()
    .min(1)
    .optional()
    .describe('Optional target browser session ID (defaults to active default session)'),
  task_id: z
    .string()
    .min(1)
    .optional()
    .describe('Optional task ID for execution tracking and cancellation'),
};

const targetFields = {
  selector: z
    .string()
    .min(1)
    .optional()
    .describe('CSS or Playwright selector (e.g. "button.submit", "#search")'),
  role: z
    .string()
    .min(1)
    .optional()
    .describe('ARIA role for accessible targeting (e.g. "button", "link", "textbox")'),
  name: z
    .string()
    .min(1)
    .optional()
    .describe('Accessible name used together with `role`'),
  label: z
    .string()
    .min(1)
    .optional()
    .describe('Form label text associated with the element'),
  placeholder: z.string().min(1).optional().describe('Input placeholder text'),
  text: z.string().min(1).optional().describe('Visible text content to match'),
  exact: z
    .boolean()
    .optional()
    .describe('Whether text/name/label matching must be exact'),
};

export const BrowserOpenSchema = z.object({
  ...contextFields,
  url: z
    .string()
    .min(1)
    .describe('The http:// or https:// URL to open in Chromium'),
  waitUntil: z
    .enum(['load', 'domcontentloaded', 'networkidle'])
    .optional()
    .describe('Navigation wait condition (default: domcontentloaded)'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded navigation timeout in milliseconds (500-60000)'),
});

export const BrowserReadPageSchema = z.object({
  ...contextFields,
});

export const BrowserClickSchema = z.object({
  ...contextFields,
  ...targetFields,
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded wait timeout in milliseconds (500-60000)'),
});

export const BrowserTypeSchema = z.object({
  ...contextFields,
  ...targetFields,
  text: z.string().describe('Text to type into the target input or textarea'),
  clearFirst: z
    .boolean()
    .optional()
    .describe('Clear existing input value before typing (default: true)'),
  delayMs: z
    .number()
    .int()
    .min(0)
    .max(500)
    .optional()
    .describe('Optional per-keystroke delay in milliseconds (0-500)'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded wait timeout in milliseconds (500-60000)'),
});

export const BrowserFillSchema = z.object({
  ...contextFields,
  fields: z
    .array(
      z.object({
        selector: z.string().min(1).describe('CSS/Playwright selector for the form field'),
        value: z.string().describe('Value to fill into the field (never auto-submitted)'),
      })
    )
    .min(1)
    .max(50)
    .describe('Form fields to fill without submitting'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded wait timeout in milliseconds (500-60000)'),
});

export const BrowserScrollSchema = z.object({
  ...contextFields,
  direction: z
    .enum(['down', 'up', 'top', 'bottom'])
    .optional()
    .describe('Scroll direction (default: down)'),
  amount: z
    .number()
    .int()
    .min(50)
    .max(10000)
    .optional()
    .describe('Pixels to scroll for up/down (default: 600)'),
  selector: z
    .string()
    .min(1)
    .optional()
    .describe('Optional selector to scroll into view instead of pixel scrolling'),
});

export const BrowserScreenshotSchema = z.object({
  ...contextFields,
  fullPage: z
    .boolean()
    .optional()
    .describe('Capture full scrollable page instead of viewport only (default: false)'),
  selector: z
    .string()
    .min(1)
    .optional()
    .describe('Optional selector to screenshot a specific visible element'),
});

export const BrowserGetTabsSchema = z.object({
  session_id: contextFields.session_id,
});

export const BrowserSwitchTabSchema = z.object({
  session_id: contextFields.session_id,
  index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Zero-based tab index from browser_get_tabs'),
  urlContains: z
    .string()
    .min(1)
    .optional()
    .describe('Switch to first tab whose URL contains this substring'),
  titleContains: z
    .string()
    .min(1)
    .optional()
    .describe('Switch to first tab whose title contains this substring'),
});

export const BrowserExtractSchema = z.object({
  ...contextFields,
  fields: z
    .array(
      z.object({
        name: z.string().min(1).describe('Output JSON key name'),
        selector: z.string().min(1).describe('CSS/Playwright selector to extract from'),
        attribute: z
          .string()
          .min(1)
          .optional()
          .describe('Optional HTML attribute (e.g. "href", "src"). Defaults to innerText.'),
        multiple: z
          .boolean()
          .optional()
          .describe('Extract all matching elements as an array (up to 100)'),
      })
    )
    .min(1)
    .max(50)
    .describe('List of structured fields to extract from the current page'),
});

export const BrowserUploadSchema = z.object({
  ...contextFields,
  ...targetFields,
  file_paths: z
    .array(z.string().min(1))
    .min(1)
    .max(5)
    .describe(
      'Absolute paths of local files to upload (max 5, 20 MB each). Must be inside VANJAR_UPLOAD_DIRS (default: Downloads, Documents, Desktop); hidden and secret files are refused.'
    ),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded wait timeout in milliseconds (500-60000)'),
});

export const BrowserWaitSchema = z.object({
  ...contextFields,
  selector: z
    .string()
    .min(1)
    .optional()
    .describe('Wait for an element matching this selector'),
  state: z
    .enum(['visible', 'hidden', 'attached', 'detached'])
    .optional()
    .describe('Element state to wait for when `selector` is provided (default: visible)'),
  urlContains: z
    .string()
    .min(1)
    .optional()
    .describe('Wait until current page URL contains this substring'),
  loadState: z
    .enum(['load', 'domcontentloaded', 'networkidle'])
    .optional()
    .describe('Wait for page load state when no selector/urlContains is specified'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(30000)
    .optional()
    .describe('Bounded wait timeout in milliseconds (500-30000)'),
});

export const BrowserBackSchema = z.object({
  ...contextFields,
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded navigation timeout in milliseconds (500-60000)'),
});

export const BrowserStopSchema = z.object({
  ...contextFields,
});

// Phase 2 — Session Management Schemas
export const SessionCreateSchema = z.object({
  name: z.string().min(1).max(64).optional().describe('Optional human-readable session name'),
  headless: z
    .boolean()
    .optional()
    .describe('Optional headless override (false for visible headed Chromium)'),
  persistent: z
    .boolean()
    .optional()
    .describe('Enable isolated persistent profile directory for this session'),
  makeDefault: z
    .boolean()
    .optional()
    .describe('Make this newly created session the active default session'),
});

export const SessionListSchema = z.object({});

export const SessionCloseSchema = z.object({
  session_id: z.string().min(1).describe('Session ID to close safely'),
});

export const SessionSwitchSchema = z.object({
  session_id: z.string().min(1).describe('Session ID to set as the active default session'),
});

// Phase 2 — Observation & Indexed Action Schemas
export const BrowserObserveSchema = z.object({
  ...contextFields,
  maxElements: z
    .number()
    .int()
    .min(5)
    .max(200)
    .optional()
    .describe('Maximum number of interactive elements to index'),
});

export const BrowserActionSchema = z.object({
  ...contextFields,
  action: z
    .enum(['click', 'fill', 'type', 'select', 'check', 'uncheck', 'scroll'])
    .describe('Action to execute against the latest observation'),
  element_index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Zero-based element index from the latest browser_observe output'),
  value: z
    .string()
    .optional()
    .describe('Input text or option value for fill, type, or select actions'),
  direction: z
    .enum(['down', 'up', 'top', 'bottom'])
    .optional()
    .describe('Scroll direction when action="scroll" without element_index'),
  amount: z
    .number()
    .int()
    .min(50)
    .max(10000)
    .optional()
    .describe('Scroll pixels when action="scroll" without element_index'),
  observation_id: z
    .string()
    .min(1)
    .optional()
    .describe('Optional observationId to enforce exact observation freshness'),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .describe('Bounded timeout in milliseconds (500-60000)'),
});

// Phase 2 — Task Tracking & History Schemas
export const TaskCreateSchema = z.object({
  description: z.string().min(1).max(500).describe('Description of the browser task'),
  totalSteps: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Optional expected number of steps'),
  maxDurationMinutes: z
    .number()
    .int()
    .min(1)
    .max(60)
    .optional()
    .describe(
      'Optional time limit in minutes (default 30, capped by VANJAR_MAX_TASK_DURATION_MS). Use more when a human must answer questions or approve steps.'
    ),
  session_id: contextFields.session_id,
});

export const TaskStatusSchema = z.object({
  task_id: z.string().min(1).describe('Task ID returned by task_create'),
});

export const TaskHistorySchema = z.object({
  task_id: z.string().min(1).optional().describe('Optional filter by task ID'),
  session_id: z.string().min(1).optional().describe('Optional filter by session ID'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum number of recent history entries to return (default: 50)'),
});

export const TaskControlSchema = z.object({
  task_id: z.string().min(1).describe('Task ID to control'),
  action: z
    .enum(['pause', 'resume', 'cancel', 'complete', 'fail'])
    .describe('Control action to apply to the task'),
  reason: z.string().max(300).optional().describe('Optional reason or note'),
});

// Phase 3 — Autonomous Task Plan, Verification, Checkpoints & Approval Schemas
const PlanStepInputSchema = z.object({
  description: z.string().min(1).max(300),
  actionType: z.string().min(1).max(64),
  target: z.string().min(1).max(200),
  expectedResult: z.string().min(1).max(300),
  verificationRequirement: z.string().max(300).optional(),
  riskLevel: z.enum(['low', 'medium', 'high']).default('medium'),
  requiresApproval: z.boolean().default(false),
});

export const TaskPlanSchema = z.object({
  task_id: z.string().min(1).describe('Task ID'),
  operation: z
    .enum(['set', 'get', 'add_steps', 'update_step', 'reorder_pending'])
    .describe('Plan operation to perform'),
  steps: z
    .array(PlanStepInputSchema)
    .max(50)
    .optional()
    .describe('Steps for operation="set" or "add_steps"'),
  stepNumber: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Step number for operation="update_step"'),
  stepStatus: z
    .enum(['pending', 'in_progress', 'completed', 'failed', 'skipped', 'awaiting_approval'])
    .optional()
    .describe('New step status for operation="update_step"'),
  orderedStepNumbers: z
    .array(z.number().int().min(1))
    .optional()
    .describe('Reordered pending step numbers for operation="reorder_pending"'),
});

export const TaskNextStepSchema = z.object({
  task_id: z.string().min(1).describe('Task ID'),
});

export const TaskProposeActionSchema = z.object({
  task_id: z.string().min(1).describe('Task ID'),
  session_id: contextFields.session_id,
  actionType: z
    .string()
    .min(1)
    .describe('Proposed tool/action type (e.g. "browser_click", "browser_action", "browser_fill")'),
  target: z.string().min(1).describe('Target selector, label, or element description'),
  args: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Arguments for the proposed action'),
  expectedOutcome: z.string().max(300).optional().describe('Expected outcome of the action'),
  requiresApproval: z.boolean().optional().describe('Explicitly require user approval'),
  isExternal: z
    .boolean()
    .optional()
    .describe('Mark true for externally visible or irreversible actions'),
});

const VerificationFieldsSchema = {
  expectedUrlContains: z.string().min(1).optional(),
  expectedUrlEquals: z.string().min(1).optional(),
  expectedTitleContains: z.string().min(1).optional(),
  expectedSelectorVisible: z.string().min(1).optional(),
  expectedSelectorHidden: z.string().min(1).optional(),
  expectedTextPresent: z.string().min(1).optional(),
  expectedTextAbsent: z.string().min(1).optional(),
  inputCheck: z
    .object({
      selector: z.string().min(1),
      expectedValue: z.string(),
    })
    .optional(),
  checkboxCheck: z
    .object({
      selector: z.string().min(1),
      expectedChecked: z.boolean(),
    })
    .optional(),
  selectCheck: z
    .object({
      selector: z.string().min(1),
      expectedValue: z.string(),
    })
    .optional(),
};

export const BrowserVerifySchema = z.object({
  ...contextFields,
  ...VerificationFieldsSchema,
});

export const TaskApproveActionSchema = z.object({
  approval_id: z.string().min(1).describe('Approval ID returned by task_propose_action'),
  modifiedArgs: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Optional modified arguments for this single action'),
  note: z.string().max(300).optional().describe('Optional approval note'),
  executeNow: z
    .boolean()
    .optional()
    .describe('Execute the approved action immediately (default: true)'),
  verification: z
    .object(VerificationFieldsSchema)
    .optional()
    .describe('Optional post-action verification checks'),
});

export const TaskRejectActionSchema = z.object({
  approval_id: z.string().min(1).describe('Approval ID to reject'),
  reason: z.string().max(300).optional().describe('Reason for rejection'),
  cancelTask: z
    .boolean()
    .optional()
    .describe('Also cancel the parent task (default: false)'),
});

export const TaskCheckpointSchema = z.object({
  task_id: z.string().min(1).describe('Task ID'),
  category: z
    .enum([
      'approval_needed',
      'login_required',
      'captcha',
      'mfa',
      'blocked',
      'missing_info',
      'unexpected_state',
      'safety_decision',
    ])
    .describe('Checkpoint reason category'),
  reason: z.string().min(1).max(300).describe('Short reason for pausing at checkpoint'),
  details: z.string().min(1).max(600).describe('Detailed guidance for the user'),
  url: z.string().optional().describe('Current URL where checkpoint occurred'),
});

export const TaskResumeSchema = z.object({
  task_id: z.string().min(1).describe('Paused or waiting task ID to resume'),
  userNote: z
    .string()
    .max(400)
    .optional()
    .describe('Optional user-provided information or confirmation note'),
});

export const TaskSummarySchema = z.object({
  task_id: z.string().min(1).describe('Task ID to summarize and report'),
});

// Phase 6 — Native Chrome Integration Schemas
export const NativeChromeTabsSchema = z.object({});

export const NativeChromeSelectTabSchema = z.object({
  display_tab_id: z
    .string()
    .min(1)
    .describe('Display-safe tab ID from native_chrome_tabs'),
  task_id: contextFields.task_id,
});

export const NativeChromePermissionsSchema = z.object({
  display_tab_id: z.string().min(1).optional().describe('Target tab ID (defaults to selected tab)'),
  operation: z.enum(['get', 'revoke']).default('get').describe('Read current permission or revoke it'),
});

export const NativeChromeObserveSchema = z.object({
  display_tab_id: z.string().min(1).optional().describe('Optional selected tab ID verification'),
  task_id: contextFields.task_id,
});

export const NativeChromeActionSchema = z.object({
  display_tab_id: z.string().min(1).optional().describe('Optional selected tab ID verification'),
  task_id: contextFields.task_id,
  action: z
    .enum(['click', 'fill', 'type', 'select', 'check', 'uncheck', 'scroll'])
    .describe('Safe interaction to execute on the consented native Chrome tab'),
  element_index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Zero-based element index from the latest native_chrome_observe output'),
  value: z.string().optional().describe('Text or option value for fill, type, or select'),
  direction: z.enum(['down', 'up', 'top', 'bottom']).optional(),
  amount: z.number().int().min(50).max(10000).optional(),
  observation_id: z.string().min(1).optional(),
  isExternal: z.boolean().optional(),
});

export const NativeChromeVerifySchema = z.object({
  display_tab_id: z.string().min(1).optional(),
  task_id: contextFields.task_id,
  ...VerificationFieldsSchema,
});

export const NativeChromeDeselectSchema = z.object({
  task_id: contextFields.task_id,
});
