import type { AppConfig } from '../config/env.js';
import type { VanjarEventBus } from '../events/eventBus.js';
import { maskIfSensitive, redactSecrets } from '../security/redaction.js';
import {
  assertConnectedAddressAllowed,
  UrlPolicyError,
  validateNavigationUrl,
} from '../security/urlPolicy.js';
import { ActionHistory } from '../tasks/actionHistory.js';
import {
  ApprovalInvalidStateError,
  ApprovalManager,
  ApprovalNotFoundError,
  ApprovalRequiredError,
  classifyActionRisk,
  computeProposalHash,
} from '../tasks/approvalManager.js';
import { TaskManager } from '../tasks/taskManager.js';
import { defaultUploadDirs, validateUploadPaths } from '../security/filePolicy.js';
import { verifyBrowserState, type VerificationExpectation } from './verifier.js';
import type { Logger } from '../utils/logger.js';
import { extractStructuredData, readPageContent, type ExtractFieldSpec } from './extractor.js';
import {
  describeElementForRisk,
  inspectElementSensitivity,
  resolveLocator,
  type TargetDescriptor,
} from './locator.js';
import {
  InvalidElementIndexError,
  observePage,
  StaleObservationError,
  verifyObservationFreshness,
  type PageObservation,
} from './observer.js';
import { withBoundedRetry } from './recovery.js';
import {
  type BrowserSessionManager,
  type ManagedSession,
  type TabInfo,
  TaskCancelledError,
} from './sessionManager.js';

/**
 * Marks a call as already approved through task_approve_action. A Symbol key
 * cannot arrive through MCP tool arguments (JSON), so agents cannot set it.
 */
const PRE_APPROVED = Symbol('vanjar.preApproved');

type ApprovalGateOptions = { [PRE_APPROVED]?: string };

/**
 * Thrown inside an action when the live element is high-risk and no approval
 * was given. executeTracked turns it into a "waiting_for_approval" result.
 */
class ApprovalPendingSignal extends Error {
  readonly code = 'APPROVAL_REQUIRED';
  constructor(readonly payload: Record<string, unknown>) {
    super(String(payload.reason ?? 'Approval required'));
    this.name = 'ApprovalPendingSignal';
  }
}

export type ObservedActionType =
  | 'click'
  | 'fill'
  | 'type'
  | 'select'
  | 'check'
  | 'uncheck'
  | 'scroll';

export class BrowserActions {
  private readonly history: ActionHistory;
  private readonly taskManager: TaskManager;
  readonly approvalManager: ApprovalManager;
  private nativeActionExecutor?: (args: Record<string, unknown>) => Promise<unknown>;

  constructor(
    private readonly sessionManager: BrowserSessionManager,
    private readonly config: AppConfig,
    private readonly logger: Logger,
    history?: ActionHistory,
    taskManager?: TaskManager,
    approvalManager?: ApprovalManager,
    private readonly eventBus?: VanjarEventBus
  ) {
    this.history = history ?? new ActionHistory(config.VANJAR_HISTORY_LIMIT);
    this.taskManager = taskManager ?? new TaskManager(this.history);
    this.approvalManager = approvalManager ?? new ApprovalManager();
  }

  setNativeActionExecutor(executor: (args: Record<string, unknown>) => Promise<unknown>): void {
    this.nativeActionExecutor = executor;
  }

  private async executeTracked<T>(params: {
    actionType: string;
    sessionId?: string;
    taskId?: string;
    targetDescription: string;
    isDestructiveOrExternal?: boolean;
    allowRetry?: boolean;
    fn: (session: ManagedSession, signal: AbortSignal) => Promise<{
      result: T;
      url: string;
    }>;
  }): Promise<T> {
    const start = Date.now();
    const taskSignal = params.taskId
      ? this.taskManager.beginAction(params.taskId)
      : undefined;

    let lastUrl = 'about:blank';
    let resolvedSessionId = params.sessionId ?? 'default';
    let retryCount = 0;

    try {
      const outcome = await this.sessionManager.runExclusive(
        params.actionType,
        async (session, sessionSignal) => {
          resolvedSessionId = session.id;
          const combinedSignal = mergeAbortSignals(sessionSignal, taskSignal);

          const runOnce = async () => {
            if (combinedSignal.aborted) {
              throw new TaskCancelledError();
            }
            const out = await params.fn(session, combinedSignal);
            lastUrl = out.url;
            return out;
          };

          if (params.allowRetry) {
            const retried = await withBoundedRetry({
              actionName: params.actionType,
              maxRetries: this.config.VANJAR_MAX_RETRIES,
              baseDelayMs: this.config.VANJAR_RETRY_BASE_MS,
              isDestructiveOrExternal: params.isDestructiveOrExternal,
              signal: combinedSignal,
              onRetry: (attempt, err, delayMs) => {
                this.logger.warn('Retrying transient browser failure', {
                  action: params.actionType,
                  sessionId: session.id,
                  attempt,
                  delayMs,
                  error: err.message,
                });
              },
              fn: runOnce,
            });
            retryCount = retried.retryCount;
            return retried.value;
          }

          return await runOnce();
        },
        params.sessionId
      );

      this.history.record({
        taskId: params.taskId,
        sessionId: resolvedSessionId,
        actionType: params.actionType,
        url: outcome.url,
        targetDescription: params.targetDescription,
        success: true,
        durationMs: Date.now() - start,
        retryCount,
      });

      this.eventBus?.emit('action_executed', {
        taskId: params.taskId,
        sessionId: resolvedSessionId,
        payload: { actionType: params.actionType, success: true, url: outcome.url },
      });

      if (params.taskId) {
        this.taskManager.recordActionOutcome({
          taskId: params.taskId,
          actionType: params.actionType,
          url: outcome.url,
          sessionId: resolvedSessionId,
          success: true,
        });
      }

      return outcome.result;
    } catch (err) {
      if (err instanceof ApprovalPendingSignal) {
        // Not executed: record honestly, but do not count it as a task failure.
        this.history.record({
          taskId: params.taskId,
          sessionId: resolvedSessionId,
          actionType: params.actionType,
          url: lastUrl,
          targetDescription: params.targetDescription,
          success: false,
          durationMs: Date.now() - start,
          errorCode: 'APPROVAL_REQUIRED',
          retryCount,
        });
        return err.payload as T;
      }

      const errorCode = extractErrorCode(err);
      const errMsg = err instanceof Error ? err.message : String(err);

      this.history.record({
        taskId: params.taskId,
        sessionId: resolvedSessionId,
        actionType: params.actionType,
        url: lastUrl,
        targetDescription: params.targetDescription,
        success: false,
        durationMs: Date.now() - start,
        errorCode,
        retryCount,
      });

      if (params.taskId) {
        this.taskManager.recordActionOutcome({
          taskId: params.taskId,
          actionType: params.actionType,
          url: lastUrl,
          sessionId: resolvedSessionId,
          success: false,
          errorDetails: errMsg,
        });
      }

      throw err;
    }
  }

  async open(params: {
    url: string;
    waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
    timeoutMs?: number;
    session_id?: string;
    task_id?: string;
  }) {
    const validatedUrl = await validateNavigationUrl(
      params.url,
      this.sessionManager.urlPolicyOptions,
      this.sessionManager.dnsLookup
    );

    return this.executeTracked({
      actionType: 'browser_open',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: validatedUrl.toString(),
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const timeout = this.clampTimeout(params.timeoutMs);
        const waitUntil = params.waitUntil ?? 'domcontentloaded';

        this.logger.info('Navigating to URL', {
          sessionId: session.id,
          url: validatedUrl.toString(),
          waitUntil,
        });

        const response = await page.goto(validatedUrl.toString(), {
          waitUntil,
          timeout,
        });

        const finalUrl = page.url();
        await validateNavigationUrl(
          finalUrl,
          this.sessionManager.urlPolicyOptions,
          this.sessionManager.dnsLookup
        );
        const serverAddr = await response?.serverAddr().catch(() => null);
        try {
          assertConnectedAddressAllowed(
            response?.url() ?? finalUrl,
            serverAddr?.ipAddress,
            this.sessionManager.urlPolicyOptions
          );
        } catch (err) {
          await page.goto('about:blank').catch(() => {});
          session.latestObservation = null;
          throw err;
        }
        session.latestObservation = null;

        const pageContent = await readPageContent(page, this.config.WEBPILOT_MAX_CONTENT_CHARS);
        return {
          url: pageContent.url,
          result: {
            sessionId: session.id,
            status: response?.status() ?? null,
            ...pageContent,
          },
        };
      },
    });
  }

  async readPage(params?: { session_id?: string; task_id?: string }) {
    return this.executeTracked({
      actionType: 'browser_read_page',
      sessionId: params?.session_id,
      taskId: params?.task_id,
      targetDescription: 'active_page',
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const content = await readPageContent(page, this.config.WEBPILOT_MAX_CONTENT_CHARS);
        return {
          url: content.url,
          result: { sessionId: session.id, ...content },
        };
      },
    });
  }

  async observe(params?: {
    session_id?: string;
    task_id?: string;
    maxElements?: number;
  }): Promise<PageObservation & { sessionId: string }> {
    return this.executeTracked({
      actionType: 'browser_observe',
      sessionId: params?.session_id,
      taskId: params?.task_id,
      targetDescription: 'dom_observation',
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const maxElements = Math.min(
          Math.max(params?.maxElements ?? this.config.VANJAR_MAX_OBSERVE_ELEMENTS, 1),
          200
        );
        const observation = await observePage(page, {
          maxElements,
          maxChars: this.config.WEBPILOT_MAX_CONTENT_CHARS,
        });
        session.latestObservation = observation;
        if (params?.task_id) {
          this.taskManager.getMemory(params.task_id).addObservation({
            url: observation.url,
            title: observation.title,
            elementCount: observation.elements.length,
            summary: observation.headings.join(' | ') || observation.title,
          });
        }
        return {
          url: observation.url,
          result: { sessionId: session.id, ...observation },
        };
      },
    });
  }

  async actByObservation(params: {
    action: ObservedActionType;
    element_index?: number;
    value?: string;
    direction?: 'down' | 'up' | 'top' | 'bottom';
    amount?: number;
    observation_id?: string;
    timeoutMs?: number;
    session_id?: string;
    task_id?: string;
  } & ApprovalGateOptions) {
    const targetDesc =
      params.element_index !== undefined
        ? `${params.action}@element[${params.element_index}]`
        : `${params.action}@page`;

    return this.executeTracked<Record<string, unknown>>({
      actionType: `browser_action:${params.action}`,
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: targetDesc,
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const timeout = this.clampTimeout(params.timeoutMs);

        if (params.action === 'scroll' && params.element_index === undefined) {
          const direction = params.direction ?? 'down';
          const amount = params.amount ?? 600;
          await page.evaluate(
            ({ dir, px }) => {
              if (dir === 'top') window.scrollTo({ top: 0, behavior: 'instant' });
              else if (dir === 'bottom')
                window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
              else if (dir === 'up') window.scrollBy({ top: -px, behavior: 'instant' });
              else window.scrollBy({ top: px, behavior: 'instant' });
            },
            { dir: direction, px: amount }
          );
          const url = redactSecrets(page.url());
          const title = redactSecrets(await page.title().catch(() => ''));
          return {
            url,
            result: {
              sessionId: session.id,
              action: 'scroll',
              direction,
              url,
              title,
              domChanged: false,
            },
          };
        }

        const obs = session.latestObservation;
        if (!obs) {
          throw new StaleObservationError(
            'No active page observation found for this session. Call browser_observe first.'
          );
        }

        if (params.observation_id && params.observation_id !== obs.observationId) {
          throw new StaleObservationError(
            `Observation "${params.observation_id}" is stale; latest is "${obs.observationId}". Call browser_observe again.`
          );
        }

        if (params.element_index === undefined) {
          throw new InvalidElementIndexError(
            `element_index is required for action "${params.action}".`
          );
        }

        const element = obs.elements[params.element_index];
        if (!element) {
          throw new InvalidElementIndexError(
            `Element index ${params.element_index} is out of range (valid: 0..${Math.max(0, obs.elements.length - 1)}).`
          );
        }

        await verifyObservationFreshness(page, obs, element);

        const locator = page.locator(`[data-vanjar-obs="${element.obsToken}"]`).first();
        if (params.action === 'click' || params.action === 'check' || params.action === 'select') {
          await this.enforceApprovalGate({
            session,
            pageUrl: page.url(),
            actionType: 'browser_action',
            agentTarget: `${params.action} ${element.accessibleName}`,
            pageTarget: [
              element.accessibleName,
              await describeElementForRisk(locator),
              params.action === 'select' ? params.value : undefined,
            ]
              .filter((part): part is string => Boolean(part && part.trim()))
              .join(' | '),
            toolArgs: {
              action: params.action,
              element_index: params.element_index,
              value: params.value,
              observation_id: obs.observationId,
            },
            taskId: params.task_id,
            preApprovedId: params[PRE_APPROVED],
          });
        }
        const beforeUrl = page.url();
        let loggedValue: string | undefined;

        switch (params.action) {
          case 'click': {
            const popupPromise = page.waitForEvent('popup', { timeout: 200 }).catch(() => null);
            await locator.click({ timeout });
            const popup = await popupPromise;
            if (popup) {
              this.sessionManager.setActivePage(session, popup);
              await popup.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => {});
            } else {
              await page.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => {});
            }
            break;
          }
          case 'fill': {
            if (params.value === undefined) {
              throw new Error('value is required for action "fill".');
            }
            await locator.fill(params.value, { timeout });
            loggedValue = element.isSensitive ? '[REDACTED]' : redactSecrets(params.value);
            break;
          }
          case 'type': {
            if (params.value === undefined) {
              throw new Error('value is required for action "type".');
            }
            await locator.fill('', { timeout });
            await locator.pressSequentially(params.value, { timeout });
            loggedValue = element.isSensitive ? '[REDACTED]' : redactSecrets(params.value);
            break;
          }
          case 'select': {
            if (params.value === undefined) {
              throw new Error('value is required for action "select".');
            }
            await locator.selectOption(params.value, { timeout });
            loggedValue = redactSecrets(params.value);
            break;
          }
          case 'check': {
            await locator.check({ timeout });
            break;
          }
          case 'uncheck': {
            await locator.uncheck({ timeout });
            break;
          }
          case 'scroll': {
            await locator.scrollIntoViewIfNeeded({ timeout });
            break;
          }
        }

        const activePage = await this.sessionManager.getActivePage(session);
        const afterUrl = redactSecrets(activePage.url());
        const title = redactSecrets(await activePage.title().catch(() => ''));
        const navigated = beforeUrl !== activePage.url();
        if (navigated || params.action === 'click') {
          session.latestObservation = null;
        }

        return {
          url: afterUrl,
          result: {
            sessionId: session.id,
            action: params.action,
            elementIndex: element.index,
            elementName: element.accessibleName,
            valueLogged: loggedValue,
            submitted: false,
            navigated,
            observationInvalidated: session.latestObservation === null,
            url: afterUrl,
            title,
          },
        };
      },
    });
  }

  async click(
    params: TargetDescriptor &
      ApprovalGateOptions & {
        timeoutMs?: number;
        session_id?: string;
        task_id?: string;
      }
  ) {
    return this.executeTracked({
      actionType: 'browser_click',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.selector ?? params.name ?? params.text ?? 'element',
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const { locator, description } = resolveLocator(page, params);
        const timeout = this.clampTimeout(params.timeoutMs);

        await locator.waitFor({ state: 'visible', timeout });
        await this.enforceApprovalGate({
          session,
          pageUrl: page.url(),
          actionType: 'browser_click',
          agentTarget: description,
          pageTarget: await describeElementForRisk(locator),
          toolArgs: {
            selector: params.selector,
            role: params.role,
            name: params.name,
            text: params.text,
            label: params.label,
            placeholder: params.placeholder,
            exact: params.exact,
          },
          taskId: params.task_id,
          preApprovedId: params[PRE_APPROVED],
        });
        const beforeUrl = page.url();
        const targetAttr = await locator.getAttribute('target').catch(() => null);
        const popupTimeout = targetAttr === '_blank' ? 2000 : 150;
        const popupPromise = page
          .waitForEvent('popup', { timeout: popupTimeout })
          .catch(() => null);
        await locator.click({ timeout });
        const popup = await popupPromise;

        const targetPage = popup ?? page;
        if (popup) {
          this.sessionManager.setActivePage(session, popup);
        }

        await targetPage.waitForLoadState('domcontentloaded', { timeout: 2000 }).catch(() => {});
        session.latestObservation = null;

        const afterUrl = redactSecrets(targetPage.url());
        const title = redactSecrets(await targetPage.title().catch(() => ''));

        this.logger.info('Clicked element', {
          sessionId: session.id,
          target: description,
          openedNewTab: Boolean(popup),
          afterUrl,
        });

        return {
          url: afterUrl,
          result: {
            sessionId: session.id,
            clicked: description,
            navigated: Boolean(popup) || beforeUrl !== targetPage.url(),
            openedNewTab: Boolean(popup),
            url: afterUrl,
            title,
          },
        };
      },
    });
  }

  async type(
    params: TargetDescriptor & {
      text: string;
      clearFirst?: boolean;
      delayMs?: number;
      timeoutMs?: number;
      session_id?: string;
      task_id?: string;
    }
  ) {
    return this.executeTracked({
      actionType: 'browser_type',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.selector ?? params.label ?? params.name ?? 'input',
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        // Do not pass `params.text` (the text to type) into `resolveLocator`,
        // otherwise `resolveLocator` treats it as a `getByText` target locator.
        const { locator, description } = resolveLocator(page, {
          selector: params.selector,
          role: params.role,
          name: params.name,
          label: params.label,
          placeholder: params.placeholder,
          exact: params.exact,
        });
        const timeout = this.clampTimeout(params.timeoutMs);

        await locator.waitFor({ state: 'visible', timeout });
        const sensitivity = await inspectElementSensitivity(locator);
        const masked = maskIfSensitive(
          params.text,
          description,
          params.selector,
          params.name,
          params.label,
          params.placeholder
        );
        const isSensitive = sensitivity.isSensitive || masked.isSensitive;

        if (params.clearFirst ?? true) {
          await locator.fill('', { timeout });
        }

        await locator.pressSequentially(params.text, {
          delay: params.delayMs ?? 0,
          timeout,
        });

        this.logger.info('Typed into element', {
          sessionId: session.id,
          target: description,
          sensitive: isSensitive,
          length: params.text.length,
        });

        return {
          url: redactSecrets(page.url()),
          result: {
            sessionId: session.id,
            typedInto: description,
            valueLogged: isSensitive ? '[REDACTED]' : masked.displayValue,
            length: params.text.length,
            submitted: false,
          },
        };
      },
    });
  }

  async fill(params: {
    fields: Array<{ selector: string; value: string }>;
    timeoutMs?: number;
    session_id?: string;
    task_id?: string;
  }) {
    return this.executeTracked({
      actionType: 'browser_fill',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: `${params.fields.length} form field(s)`,
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const timeout = this.clampTimeout(params.timeoutMs);
        const results: Array<{ selector: string; status: 'filled'; value: string }> = [];

        for (const field of params.fields) {
          const locator = page.locator(field.selector).first();
          await locator.waitFor({ state: 'visible', timeout });

          const sensitivity = await inspectElementSensitivity(locator);
          const masked = maskIfSensitive(field.value, field.selector);
          const isSensitive = sensitivity.isSensitive || masked.isSensitive;

          await locator.fill(field.value, { timeout });

          this.logger.info('Filled form field', {
            sessionId: session.id,
            selector: field.selector,
            sensitive: isSensitive,
            length: field.value.length,
          });

          results.push({
            selector: field.selector,
            status: 'filled',
            value: isSensitive ? '[REDACTED]' : masked.displayValue,
          });
        }

        return {
          url: redactSecrets(page.url()),
          result: {
            sessionId: session.id,
            filledCount: results.length,
            fields: results,
            submitted: false,
          },
        };
      },
    });
  }

  async scroll(params: {
    direction?: 'down' | 'up' | 'top' | 'bottom';
    amount?: number;
    selector?: string;
    session_id?: string;
    task_id?: string;
  }) {
    return this.executeTracked({
      actionType: 'browser_scroll',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.selector ?? params.direction ?? 'down',
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);

        if (params.selector) {
          const locator = page.locator(params.selector).first();
          await locator.scrollIntoViewIfNeeded();
        } else {
          const direction = params.direction ?? 'down';
          const amount = params.amount ?? 600;
          await page.evaluate(
            ({ dir, px }) => {
              if (dir === 'top') {
                window.scrollTo({ top: 0, behavior: 'instant' });
              } else if (dir === 'bottom') {
                window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
              } else if (dir === 'up') {
                window.scrollBy({ top: -px, behavior: 'instant' });
              } else {
                window.scrollBy({ top: px, behavior: 'instant' });
              }
            },
            { dir: direction, px: amount }
          );
        }

        const position = await page.evaluate(() => ({
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          scrollHeight: document.body?.scrollHeight ?? 0,
          viewportHeight: window.innerHeight,
        }));

        const url = redactSecrets(page.url());
        return {
          url,
          result: {
            sessionId: session.id,
            url,
            ...position,
          },
        };
      },
    });
  }

  async screenshot(params: {
    fullPage?: boolean;
    selector?: string;
    session_id?: string;
    task_id?: string;
  }) {
    return this.executeTracked({
      actionType: 'browser_screenshot',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.selector ?? 'viewport',
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        let buffer: Buffer;

        if (params.selector) {
          const locator = page.locator(params.selector).first();
          await locator.waitFor({ state: 'visible' });
          buffer = await locator.screenshot({ type: 'png' });
        } else {
          buffer = await page.screenshot({
            type: 'png',
            fullPage: params.fullPage ?? false,
          });
        }

        const url = redactSecrets(page.url());
        return {
          url,
          result: {
            sessionId: session.id,
            mimeType: 'image/png' as const,
            base64: buffer.toString('base64'),
            url,
            title: redactSecrets(await page.title().catch(() => '')),
          },
        };
      },
    });
  }

  async getTabs(params?: { session_id?: string }): Promise<{
    sessionId: string;
    tabs: TabInfo[];
  }> {
    return this.sessionManager.runExclusive(
      'browser_get_tabs',
      async (session) => {
        const tabs = await this.sessionManager.listTabs(session);
        return { sessionId: session.id, tabs };
      },
      params?.session_id
    );
  }

  async switchTab(params: {
    index?: number;
    urlContains?: string;
    titleContains?: string;
    session_id?: string;
  }) {
    return this.sessionManager.runExclusive(
      'browser_switch_tab',
      async (session) => {
        const tab = await this.sessionManager.switchTab(session, params);
        return { sessionId: session.id, ...tab };
      },
      params.session_id
    );
  }

  async extract(params: {
    fields: ExtractFieldSpec[];
    session_id?: string;
    task_id?: string;
  }) {
    return this.executeTracked({
      actionType: 'browser_extract',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.fields.map((f) => f.name).join(','),
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const extracted = await extractStructuredData(page, params.fields);
        return {
          url: extracted.url,
          result: { sessionId: session.id, ...extracted },
        };
      },
    });
  }

  async wait(params: {
    selector?: string;
    state?: 'visible' | 'hidden' | 'attached' | 'detached';
    urlContains?: string;
    loadState?: 'load' | 'domcontentloaded' | 'networkidle';
    timeoutMs?: number;
    session_id?: string;
    task_id?: string;
  }) {
    return this.executeTracked<Record<string, unknown>>({
      actionType: 'browser_wait',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: params.selector ?? params.urlContains ?? params.loadState ?? 'load',
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const timeout = this.clampTimeout(params.timeoutMs);

        if (params.selector) {
          const state = params.state ?? 'visible';
          await page.locator(params.selector).first().waitFor({ state, timeout });
          const url = redactSecrets(page.url());
          return {
            url,
            result: {
              sessionId: session.id,
              condition: `selector "${params.selector}" is ${state}`,
              url,
            },
          };
        }

        if (params.urlContains) {
          const needle = params.urlContains;
          if (!page.url().includes(needle)) {
            await page.waitForURL((u) => u.toString().includes(needle), {
              timeout,
              waitUntil: 'domcontentloaded',
            });
          } else {
            await page.waitForLoadState('domcontentloaded', { timeout }).catch(() => {});
          }
          const url = redactSecrets(page.url());
          return {
            url,
            result: {
              sessionId: session.id,
              condition: `url contains "${needle}"`,
              url,
            },
          };
        }

        const loadState = params.loadState ?? 'load';
        if (loadState === 'networkidle') {
          // Busy sites (feeds, chat, analytics) never go network-idle. Report
          // that honestly instead of failing when the page itself has loaded.
          const idle = await page
            .waitForLoadState('networkidle', { timeout })
            .then(() => true)
            .catch(() => false);
          if (!idle) {
            await page.waitForLoadState('load', { timeout: Math.min(timeout, 5000) });
            const url = redactSecrets(page.url());
            return {
              url,
              result: {
                sessionId: session.id,
                condition: 'loadState "networkidle"',
                networkIdle: false,
                reachedLoadState: 'load',
                note: 'The page loaded, but its network never went idle (common on sites with live updates). Wait for a specific selector or URL instead.',
                url,
              },
            };
          }
        } else {
          await page.waitForLoadState(loadState, { timeout });
        }
        const url = redactSecrets(page.url());
        return {
          url,
          result: {
            sessionId: session.id,
            condition: `loadState "${loadState}"`,
            url,
          },
        };
      },
    });
  }

  async back(params: { timeoutMs?: number; session_id?: string; task_id?: string }) {
    return this.executeTracked<Record<string, unknown>>({
      actionType: 'browser_back',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: 'history_back',
      allowRetry: true,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const timeout = this.clampTimeout(params.timeoutMs);
        const response = await page.goBack({ timeout, waitUntil: 'domcontentloaded' });

        if (!response && page.url() === 'about:blank') {
          return {
            url: page.url(),
            result: {
              sessionId: session.id,
              navigatedBack: false,
              message: 'No previous page in browser history.',
              url: page.url(),
              title: '',
            },
          };
        }

        const currentUrl = page.url();
        if (currentUrl !== 'about:blank') {
          await validateNavigationUrl(
            currentUrl,
            this.sessionManager.urlPolicyOptions,
            this.sessionManager.dnsLookup
          );
        }
        session.latestObservation = null;

        const safeUrl = redactSecrets(currentUrl);
        return {
          url: safeUrl,
          result: {
            sessionId: session.id,
            navigatedBack: Boolean(response),
            url: safeUrl,
            title: redactSecrets(await page.title().catch(() => '')),
          },
        };
      },
    });
  }

  async verify(
    params: VerificationExpectation & { session_id?: string; task_id?: string }
  ) {
    return this.executeTracked({
      actionType: 'browser_verify',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: 'page_verification',
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const verification = await verifyBrowserState(page, params);
        if (params.task_id) {
          this.taskManager.getMemory(params.task_id).addVerification({
            status: verification.status,
            url: verification.url,
            summary: verification.summary,
          });
        }
        return {
          url: verification.url,
          result: { sessionId: session.id, ...verification },
        };
      },
    });
  }

  /**
   * Blocks a committing action (click/check/select) whose live element looks
   * high-risk (pay, delete, send, submit, ...) unless it was approved via
   * task_approve_action. Classification uses what the page says the element
   * is, not only the agent's description, so it cannot be talked around.
   */
  private async enforceApprovalGate(params: {
    session: ManagedSession;
    pageUrl: string;
    actionType: string;
    agentTarget: string;
    pageTarget: string;
    toolArgs: Record<string, unknown>;
    taskId?: string;
    preApprovedId?: string;
    /** Always require approval, whatever the element text says (e.g. uploads). */
    alwaysRequire?: boolean;
  }): Promise<void> {
    if (params.preApprovedId) return;

    const assessment = classifyActionRisk({
      actionType: params.actionType,
      target: `${params.agentTarget} | ${params.pageTarget}`,
      url: params.pageUrl,
      requiresApproval: params.alwaysRequire,
    });
    if (!assessment.requiresApproval) return;

    const shownTarget = redactSecrets(params.pageTarget || params.agentTarget).slice(0, 200);
    if (!params.taskId) {
      throw new ApprovalRequiredError(
        `"${shownTarget}" looks like a high-risk ${assessment.category ?? ''} action and was not performed. ` +
          'Create a task with task_create, then retry with task_id so an approval request can be raised for the user.'
      );
    }

    const currentUrl = redactSecrets(params.pageUrl);
    const toolArgs = Object.fromEntries(
      Object.entries(params.toolArgs).filter(([, v]) => v !== undefined)
    );
    const approval = this.approvalManager.createApprovalRequest(
      {
        taskId: params.taskId,
        sessionId: params.session.id,
        actionType: params.actionType,
        target: shownTarget,
        args: toolArgs,
        url: currentUrl,
      },
      assessment
    );

    this.taskManager.setCheckpoint(params.taskId, {
      category: 'approval_needed',
      reason: approval.reason,
      details: `Pending approval ${approval.approvalId} for ${approval.actionType} on "${approval.target}"`,
      url: currentUrl,
    });

    this.eventBus?.emit('approval_required', {
      taskId: params.taskId,
      sessionId: params.session.id,
      payload: {
        approvalId: approval.approvalId,
        actionType: approval.actionType,
        target: approval.target,
        riskLevel: approval.riskLevel,
      },
    });

    throw new ApprovalPendingSignal({
      taskId: params.taskId,
      sessionId: params.session.id,
      status: 'waiting_for_approval',
      executed: false,
      approvalRequired: true,
      approvalId: approval.approvalId,
      proposedAction: approval.actionType,
      websiteUrl: approval.url,
      target: approval.target,
      riskLevel: approval.riskLevel,
      reason: approval.reason,
      expiresAt: approval.expiresAt,
      message: `Not performed. Ask the user, then call task_approve_action with approval_id="${approval.approvalId}" or task_reject_action.`,
    });
  }

  /**
   * Uploads local files into a file input (or the file chooser an element
   * opens). Files must pass the upload file policy, and every upload needs
   * explicit approval because it sends local data to a website.
   */
  async uploadFiles(
    params: TargetDescriptor &
      ApprovalGateOptions & {
        file_paths: string[];
        timeoutMs?: number;
        session_id?: string;
        task_id?: string;
      }
  ) {
    const allowedDirs =
      this.config.VANJAR_UPLOAD_DIRS.length > 0
        ? this.config.VANJAR_UPLOAD_DIRS
        : defaultUploadDirs();
    const realPaths = validateUploadPaths(params.file_paths, allowedDirs);
    const fileNames = realPaths.map((p) => p.split(/[\\/]/).pop() ?? p);

    return this.executeTracked<Record<string, unknown>>({
      actionType: 'browser_upload',
      sessionId: params.session_id,
      taskId: params.task_id,
      targetDescription: `upload ${fileNames.join(', ')}`,
      allowRetry: false,
      fn: async (session) => {
        const page = await this.sessionManager.getActivePage(session);
        const { locator, description } = resolveLocator(page, params);
        const timeout = this.clampTimeout(params.timeoutMs);
        await locator.waitFor({ state: 'attached', timeout });

        await this.enforceApprovalGate({
          session,
          pageUrl: page.url(),
          actionType: 'browser_upload',
          agentTarget: `upload ${fileNames.join(', ')} via ${description}`,
          pageTarget: `files: ${fileNames.join(', ')} -> ${redactSecrets(page.url())}`,
          toolArgs: {
            selector: params.selector,
            role: params.role,
            name: params.name,
            text: params.text,
            label: params.label,
            placeholder: params.placeholder,
            file_paths: realPaths,
          },
          taskId: params.task_id,
          preApprovedId: params[PRE_APPROVED],
          alwaysRequire: true,
        });

        const isFileInput = await locator
          .evaluate(
            (el) =>
              el.tagName.toLowerCase() === 'input' &&
              (el.getAttribute('type') ?? '').toLowerCase() === 'file'
          )
          .catch(() => false);
        if (isFileInput) {
          await locator.setInputFiles(realPaths, { timeout });
        } else {
          const chooserPromise = page.waitForEvent('filechooser', { timeout });
          await locator.click({ timeout });
          const chooser = await chooserPromise;
          await chooser.setFiles(realPaths, { timeout });
        }

        const url = redactSecrets(page.url());
        return {
          url,
          result: {
            sessionId: session.id,
            uploaded: fileNames,
            into: description,
            submitted: false,
            url,
            note: 'Files were attached to the page; the form itself has not been submitted.',
          },
        };
      },
    });
  }

  async proposeAction(params: {
    task_id: string;
    session_id?: string;
    actionType: string;
    target: string;
    args?: Record<string, unknown>;
    expectedOutcome?: string;
    requiresApproval?: boolean;
    isExternal?: boolean;
  }) {
    const session = await this.sessionManager.resolveSession(params.session_id);
    const page = await this.sessionManager.getActivePage(session);
    const currentUrl = redactSecrets(page.url());
    const task = this.taskManager.getTask(params.task_id);

    const assessment = classifyActionRisk({
      actionType: params.actionType,
      target: params.target,
      url: currentUrl,
      expectedOutcome: params.expectedOutcome,
      requiresApproval: params.requiresApproval,
      isExternal: params.isExternal,
    });

    if (!assessment.requiresApproval) {
      return {
        taskId: task.taskId,
        sessionId: session.id,
        approvalRequired: false,
        readyToExecute: true,
        riskLevel: assessment.riskLevel,
        actionType: params.actionType,
        target: redactSecrets(params.target),
        url: currentUrl,
      };
    }

    const approval = this.approvalManager.createApprovalRequest(
      {
        taskId: task.taskId,
        sessionId: session.id,
        actionType: params.actionType,
        target: params.target,
        args: params.args,
        url: currentUrl,
        expectedOutcome: params.expectedOutcome,
        requiresApproval: params.requiresApproval,
        isExternal: params.isExternal,
      },
      assessment
    );

    this.taskManager.setCheckpoint(task.taskId, {
      category: 'approval_needed',
      reason: approval.reason,
      details: `Pending approval ${approval.approvalId} for ${approval.actionType} on "${approval.target}"`,
      url: currentUrl,
    });

    this.eventBus?.emit('approval_required', {
      taskId: task.taskId,
      sessionId: session.id,
      payload: {
        approvalId: approval.approvalId,
        actionType: approval.actionType,
        target: approval.target,
        riskLevel: approval.riskLevel,
      },
    });

    return {
      taskId: task.taskId,
      sessionId: session.id,
      status: 'waiting_for_approval',
      approvalRequired: true,
      approvalId: approval.approvalId,
      proposedAction: approval.actionType,
      websiteUrl: approval.url,
      target: approval.target,
      details: approval.args,
      riskLevel: approval.riskLevel,
      reason: approval.reason,
      expiresAt: approval.expiresAt,
      message: `Explicit user approval required. Call task_approve_action with approval_id="${approval.approvalId}" or task_reject_action.`,
    };
  }

  async approveAndExecute(params: {
    approval_id: string;
    modifiedArgs?: Record<string, unknown>;
    note?: string;
    executeNow?: boolean;
    verification?: VerificationExpectation;
  }) {
    const existing = this.approvalManager.getApproval(params.approval_id);
    const approved = this.approvalManager.approve(params.approval_id, {
      modifiedArgs: params.modifiedArgs,
      note: params.note,
    });

    const currentHash = computeProposalHash({
      taskId: approved.taskId,
      sessionId: approved.sessionId,
      actionType: approved.actionType,
      target: approved.target,
      args: approved.args,
      url: approved.url,
    });

    this.taskManager.getMemory(approved.taskId).addApprovalDecision({
      approvalId: approved.approvalId,
      actionType: approved.actionType,
      decision: 'approved',
      note: params.note,
    });

    if (params.executeNow === false) {
      return {
        approved: true,
        executed: false,
        approvalId: approved.approvalId,
        taskId: approved.taskId,
      };
    }

    // Consume single-use approval atomically right before execution
    const consumed = this.approvalManager.consume(approved.approvalId, currentHash);
    this.taskManager.getMemory(consumed.taskId).addApprovalDecision({
      approvalId: consumed.approvalId,
      actionType: consumed.actionType,
      decision: 'consumed',
    });

    // Resume task if waiting_for_approval
    const task = this.taskManager.getTask(consumed.taskId);
    if (task.status === 'waiting_for_approval' || task.status === 'paused') {
      this.taskManager.resumeTask(consumed.taskId);
    }

    let actionResult: unknown;
    const args = consumed.args;

    switch (consumed.actionType) {
      case 'browser_click': {
        const hasLocator = ['selector', 'role', 'name', 'text', 'label', 'placeholder'].some(
          (k) => typeof args[k] === 'string'
        );
        actionResult = await this.click({
          selector: hasLocator ? (args.selector as string | undefined) : consumed.target,
          role: args.role as string | undefined,
          name: args.name as string | undefined,
          text: args.text as string | undefined,
          label: args.label as string | undefined,
          placeholder: args.placeholder as string | undefined,
          exact: args.exact as boolean | undefined,
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
          [PRE_APPROVED]: consumed.approvalId,
        });
        break;
      }
      case 'browser_action':
        actionResult = await this.actByObservation({
          action: (args.action as ObservedActionType) ?? 'click',
          element_index: args.element_index as number | undefined,
          value: args.value as string | undefined,
          observation_id: args.observation_id as string | undefined,
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
          [PRE_APPROVED]: consumed.approvalId,
        });
        break;
      case 'browser_fill':
        actionResult = await this.fill({
          fields: (args.fields as Array<{ selector: string; value: string }>) ?? [
            { selector: consumed.target, value: String(args.value ?? '') },
          ],
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
        });
        break;
      case 'browser_type':
        actionResult = await this.type({
          selector: (args.selector as string | undefined) ?? consumed.target,
          text: String(args.text ?? args.value ?? ''),
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
        });
        break;
      case 'browser_upload':
        actionResult = await this.uploadFiles({
          selector: args.selector as string | undefined,
          role: args.role as string | undefined,
          name: args.name as string | undefined,
          text: args.text as string | undefined,
          label: args.label as string | undefined,
          placeholder: args.placeholder as string | undefined,
          file_paths: (args.file_paths as string[] | undefined) ?? [],
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
          [PRE_APPROVED]: consumed.approvalId,
        });
        break;
      case 'browser_open':
        actionResult = await this.open({
          url: String(args.url ?? consumed.target),
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
        });
        break;
      case 'native_chrome_action':
        if (!this.nativeActionExecutor) {
          throw new ApprovalInvalidStateError('Native Chrome executor is not configured.');
        }
        actionResult = await this.nativeActionExecutor({
          ...args,
          task_id: consumed.taskId,
        });
        break;
      default:
        throw new ApprovalInvalidStateError(
          `Unsupported approved actionType "${consumed.actionType}".`
        );
    }

    this.taskManager.getMemory(consumed.taskId).addActionResult({
      actionType: consumed.actionType,
      target: consumed.target,
      url: existing.url,
      success: true,
      isExternal: true,
    });

    const verification = params.verification
      ? await this.verify({
          ...params.verification,
          session_id: consumed.sessionId,
          task_id: consumed.taskId,
        })
      : null;

    return {
      approved: true,
      executed: true,
      approvalId: consumed.approvalId,
      taskId: consumed.taskId,
      actionResult,
      verification,
    };
  }

  rejectApproval(params: {
    approval_id: string;
    reason?: string;
    cancelTask?: boolean;
  }) {
    const rejected = this.approvalManager.reject(params.approval_id, params.reason);
    this.taskManager.getMemory(rejected.taskId).addApprovalDecision({
      approvalId: rejected.approvalId,
      actionType: rejected.actionType,
      decision: 'rejected',
      note: params.reason,
    });

    if (params.cancelTask) {
      this.taskManager.controlTask(
        rejected.taskId,
        'cancel',
        params.reason ?? `Rejected approval ${rejected.approvalId}`
      );
    }

    return {
      rejected: true,
      approvalId: rejected.approvalId,
      taskId: rejected.taskId,
      status: rejected.status,
      reason: rejected.decisionNote ?? null,
    };
  }

  stop(params?: { session_id?: string; task_id?: string }) {
    const result = this.sessionManager.stopCurrentTask(params?.session_id);
    if (params?.task_id) {
      this.taskManager.controlTask(params.task_id, 'cancel', 'Stopped via browser_stop');
    }
    return {
      ...result,
      message: result.stopped
        ? `Stopped active task "${result.taskName}".`
        : 'No active browser automation task is currently running.',
    };
  }

  private clampTimeout(timeoutMs?: number): number {
    const raw = timeoutMs ?? this.config.WEBPILOT_DEFAULT_TIMEOUT_MS;
    return Math.min(Math.max(raw, 500), 60000);
  }
}

function mergeAbortSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a;
  return AbortSignal.any([a, b]);
}

function extractErrorCode(err: unknown): string {
  if (err instanceof UrlPolicyError) return err.code;
  if (err instanceof StaleObservationError) return err.code;
  if (err instanceof InvalidElementIndexError) return err.code;
  if (err instanceof TaskCancelledError) return 'TASK_CANCELLED';
  if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return 'BROWSER_ERROR';
}
