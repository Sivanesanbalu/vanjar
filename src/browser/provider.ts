import type { BrowserActions, ObservedActionType } from './actions.js';
import type { PageObservation } from './observer.js';
import type { VerificationExpectation, VerificationResult } from './verifier.js';
import {
  type NativeChromeManager,
  NativeTabError,
} from '../native/nativeChromeManager.js';
import { redactSecrets } from '../security/redaction.js';
import type { TaskManager } from '../tasks/taskManager.js';

export type BrowserMode = 'isolated_playwright' | 'native_chrome';

export interface ProviderContext {
  sessionId?: string;
  taskId?: string;
  displayTabId?: string;
}

export interface BrowserProvider {
  readonly mode: BrowserMode;
  observe(ctx: ProviderContext): Promise<PageObservation>;
  act(
    ctx: ProviderContext & {
      action: ObservedActionType;
      element_index?: number;
      value?: string;
      direction?: 'down' | 'up' | 'top' | 'bottom';
      amount?: number;
      observation_id?: string;
    }
  ): Promise<unknown>;
  verify(
    ctx: ProviderContext & VerificationExpectation
  ): Promise<VerificationResult>;
  stop(ctx: ProviderContext): unknown;
}

export class PlaywrightBrowserProvider implements BrowserProvider {
  readonly mode: BrowserMode = 'isolated_playwright';

  constructor(private readonly actions: BrowserActions) {}

  observe(ctx: ProviderContext): Promise<PageObservation> {
    return this.actions.observe({
      session_id: ctx.sessionId,
      task_id: ctx.taskId,
    });
  }

  act(
    ctx: ProviderContext & {
      action: ObservedActionType;
      element_index?: number;
      value?: string;
      direction?: 'down' | 'up' | 'top' | 'bottom';
      amount?: number;
      observation_id?: string;
    }
  ): Promise<unknown> {
    return this.actions.actByObservation({
      action: ctx.action,
      element_index: ctx.element_index,
      value: ctx.value,
      direction: ctx.direction,
      amount: ctx.amount,
      observation_id: ctx.observation_id,
      session_id: ctx.sessionId,
      task_id: ctx.taskId,
    });
  }

  verify(ctx: ProviderContext & VerificationExpectation): Promise<VerificationResult> {
    return this.actions.verify({
      ...ctx,
      session_id: ctx.sessionId,
      task_id: ctx.taskId,
    });
  }

  stop(ctx: ProviderContext): unknown {
    return this.actions.stop({
      session_id: ctx.sessionId,
      task_id: ctx.taskId,
    });
  }
}

export class NativeChromeBrowserProvider implements BrowserProvider {
  readonly mode: BrowserMode = 'native_chrome';

  constructor(
    private readonly nativeManager: NativeChromeManager,
    private readonly taskManager: TaskManager
  ) {}

  async observe(ctx: ProviderContext): Promise<PageObservation & { displayTabId: string }> {
    if (ctx.taskId) {
      this.taskManager.beginAction(ctx.taskId);
    }
    const tab = this.nativeManager.assertAuthorizedFor('observe', ctx.displayTabId);
    const res = await this.nativeManager.dispatchCommand('observe', tab, {}, ctx.taskId);
    if (!res.ok || !res.data) {
      throw new NativeTabError(
        res.error ?? 'Native Chrome observation failed.',
        'TAB_UNAVAILABLE'
      );
    }

    const stored = this.nativeManager.storeObservation(
      tab,
      res.data as Parameters<NativeChromeManager['storeObservation']>[1]
    );

    if (ctx.taskId) {
      this.taskManager.getMemory(ctx.taskId).addObservation({
        url: stored.url,
        title: stored.title,
        elementCount: stored.elements.length,
        summary: stored.headings.join(' | ') || stored.title,
      });
      this.taskManager.recordActionOutcome({
        taskId: ctx.taskId,
        actionType: 'native_chrome_observe',
        url: stored.url,
        sessionId: tab.displayTabId,
        success: true,
      });
    }
    return stored;
  }

  async act(
    ctx: ProviderContext & {
      action: ObservedActionType;
      element_index?: number;
      value?: string;
      direction?: 'down' | 'up' | 'top' | 'bottom';
      amount?: number;
      observation_id?: string;
    }
  ): Promise<unknown> {
    if (ctx.taskId) {
      this.taskManager.beginAction(ctx.taskId);
    }
    const tab = this.nativeManager.assertAuthorizedFor('interact', ctx.displayTabId);

    if (ctx.action !== 'scroll' || ctx.element_index !== undefined) {
      const obs = this.nativeManager.getLatestObservation();
      if (!obs || obs.displayTabId !== tab.displayTabId) {
        throw new NativeTabError(
          'No fresh observation for selected native tab. Call native_chrome_observe first.',
          'STALE_OBSERVATION'
        );
      }
      if (ctx.observation_id && ctx.observation_id !== obs.observationId) {
        throw new NativeTabError(
          `Observation "${ctx.observation_id}" is stale; latest is "${obs.observationId}".`,
          'STALE_OBSERVATION'
        );
      }
      if (ctx.element_index === undefined || !obs.elements[ctx.element_index]) {
        throw new NativeTabError(
          `Invalid element_index ${String(ctx.element_index)}.`,
          'STALE_OBSERVATION'
        );
      }

      const targetEl = obs.elements[ctx.element_index]!;
      const res = await this.nativeManager.dispatchCommand(
        'action',
        tab,
        {
          action: ctx.action,
          obsRef: targetEl.obsToken,
          elementIndex: targetEl.index,
          value: ctx.value,
          direction: ctx.direction,
          amount: ctx.amount,
          isSensitive: targetEl.isSensitive,
        },
        ctx.taskId
      );

      if (!res.ok) {
        throw new NativeTabError(res.error ?? 'Native Chrome action failed.', 'TAB_UNAVAILABLE');
      }

      if (ctx.taskId) {
        this.taskManager.recordActionOutcome({
          taskId: ctx.taskId,
          actionType: `native_chrome_action:${ctx.action}`,
          url: tab.url,
          sessionId: tab.displayTabId,
          success: true,
          targetDescription: targetEl.isSensitive
            ? '[REDACTED_SENSITIVE_TARGET]'
            : redactSecrets(targetEl.accessibleName),
        });
      }
      return res.data;
    }

    const res = await this.nativeManager.dispatchCommand(
      'action',
      tab,
      {
        action: 'scroll',
        direction: ctx.direction ?? 'down',
        amount: ctx.amount ?? 600,
      },
      ctx.taskId
    );
    if (!res.ok) {
      throw new NativeTabError(res.error ?? 'Native Chrome scroll failed.', 'TAB_UNAVAILABLE');
    }
    return res.data;
  }

  async verify(ctx: ProviderContext & VerificationExpectation): Promise<VerificationResult> {
    if (ctx.taskId) {
      this.taskManager.beginAction(ctx.taskId);
    }
    const tab = this.nativeManager.assertAuthorizedFor('observe', ctx.displayTabId);
    const res = await this.nativeManager.dispatchCommand(
      'verify',
      tab,
      ctx as unknown as Record<string, unknown>,
      ctx.taskId
    );
    if (!res.ok || !res.data) {
      throw new NativeTabError(res.error ?? 'Native verification failed.', 'TAB_UNAVAILABLE');
    }
    const verified = this.nativeManager.validateVerifyResult(res.data);
    if (ctx.taskId) {
      this.taskManager.getMemory(ctx.taskId).addVerification({
        status: verified.status,
        url: verified.url,
        summary: verified.summary,
      });
    }
    return verified;
  }

  stop(ctx: ProviderContext): unknown {
    this.nativeManager.setManualTakeover(true, ctx.displayTabId);
    return { stopped: true, mode: this.mode };
  }
}

export class BrowserExecutionRouter {
  constructor(
    private readonly playwrightProvider: PlaywrightBrowserProvider,
    private readonly nativeProvider: NativeChromeBrowserProvider,
    private readonly taskManager: TaskManager
  ) {}

  getProvider(mode: BrowserMode, taskId?: string): BrowserProvider {
    if (taskId) {
      this.taskManager.assertAndLockBrowserMode(taskId, mode);
    }
    return mode === 'native_chrome' ? this.nativeProvider : this.playwrightProvider;
  }
}
