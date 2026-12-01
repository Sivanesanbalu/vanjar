import crypto from 'node:crypto';
import path from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from 'playwright';
import type { AppConfig } from '../config/env.js';
import type { VanjarEventBus } from '../events/eventBus.js';
import type { PersistedSessionRecord, SessionRepository } from '../storage/repositories.js';
import {
  UrlPolicyError,
  assertConnectedAddressAllowed,
  createCachedLookup,
  type DnsLookupFn,
  validateNavigationUrl,
  validateUrlSyntaxAndHost,
  type UrlPolicyOptions,
} from '../security/urlPolicy.js';
import type { Logger } from '../utils/logger.js';
import type { PageObservation } from './observer.js';

export class TaskCancelledError extends Error {
  constructor(message = 'Browser automation task was stopped by user request.') {
    super(message);
    this.name = 'TaskCancelledError';
  }
}

export class SessionNotFoundError extends Error {
  readonly code = 'SESSION_NOT_FOUND';
  constructor(sessionId: string) {
    super(`Browser session "${sessionId}" was not found or is closed.`);
    this.name = 'SessionNotFoundError';
  }
}

export interface TabInfo {
  index: number;
  title: string;
  url: string;
  isActive: boolean;
}

export interface SessionSummary {
  sessionId: string;
  name: string;
  status: 'active' | 'closed';
  headless: boolean;
  persistent: boolean;
  activeUrl: string;
  createdAt: string;
  lastActivityAt: string;
  isDefault: boolean;
}

export interface ManagedSession {
  id: string;
  name: string;
  status: 'active' | 'closed';
  headless: boolean;
  persistent: boolean;
  userDataDir?: string;
  createdAt: string;
  lastActivityAt: string;
  browser: Browser | null;
  context: BrowserContext | null;
  activePage: Page | null;
  latestObservation: PageObservation | null;
  lockTail: Promise<void>;
  currentAbortController: AbortController | null;
  currentTaskName: string | null;
}

export class BrowserSessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private defaultSessionId: string | null = null;

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly eventBus?: VanjarEventBus,
    private readonly sessionRepo?: SessionRepository,
    private readonly overrides?: {
      /** Test hook: DNS lookup used by VANJAR's own URL checks. */
      dnsLookup?: DnsLookupFn;
      /** Test hook: extra Chromium flags (e.g. --host-resolver-rules). */
      extraChromiumArgs?: string[];
    }
  ) {}

  /** DNS lookup used for URL policy checks (system DNS unless overridden in tests). */
  get dnsLookup(): DnsLookupFn | undefined {
    return this.overrides?.dnsLookup;
  }

  get urlPolicyOptions(): UrlPolicyOptions {
    return {
      allowLocalhost: this.config.WEBPILOT_ALLOW_LOCALHOST,
      allowedHosts: this.config.WEBPILOT_ALLOWED_HOSTS,
      blockedHosts: this.config.WEBPILOT_BLOCKED_HOSTS,
    };
  }

  /**
   * Creates a new isolated browser session with its own BrowserContext
   * (isolated cookies, localStorage, and page state).
   */
  async createSession(options?: {
    id?: string;
    name?: string;
    headless?: boolean;
    persistent?: boolean;
    makeDefault?: boolean;
  }): Promise<SessionSummary> {
    const activeCount = Array.from(this.sessions.values()).filter(
      (s) => s.status === 'active'
    ).length;
    if (activeCount >= this.config.VANJAR_MAX_SESSIONS) {
      throw new Error(
        `Maximum active session limit (${this.config.VANJAR_MAX_SESSIONS}) reached. Close an existing session first.`
      );
    }

    const id = options?.id ?? `sess_${crypto.randomUUID().slice(0, 8)}`;
    if (this.sessions.has(id)) {
      throw new Error(`Session "${id}" already exists.`);
    }

    const headless = options?.headless ?? this.config.WEBPILOT_HEADLESS;
    const persistent = options?.persistent ?? Boolean(this.config.WEBPILOT_USER_DATA_DIR);
    const userDataDir = persistent
      ? this.config.WEBPILOT_USER_DATA_DIR
        ? path.join(this.config.WEBPILOT_USER_DATA_DIR, id)
        : path.resolve(process.cwd(), '.vanjar-profiles', id)
      : undefined;

    const now = new Date().toISOString();
    const session: ManagedSession = {
      id,
      name: options?.name?.trim() || id,
      status: 'active',
      headless,
      persistent,
      userDataDir,
      createdAt: now,
      lastActivityAt: now,
      browser: null,
      context: null,
      activePage: null,
      latestObservation: null,
      lockTail: Promise.resolve(),
      currentAbortController: null,
      currentTaskName: null,
    };

    this.sessions.set(id, session);
    if (options?.makeDefault || !this.defaultSessionId) {
      this.defaultSessionId = id;
    }

    await this.ensureContext(session);
    const summary = this.toSummary(session);
    this.sessionRepo?.saveSession({
      sessionId: summary.sessionId,
      name: summary.name,
      status: 'active',
      headless: summary.headless,
      persistent: summary.persistent,
      activeUrl: summary.activeUrl,
      createdAt: summary.createdAt,
      lastActivityAt: summary.lastActivityAt,
    });
    this.eventBus?.emit('session_created', { sessionId: id, payload: { name: session.name } });
    return summary;
  }

  /**
   * Resolves a target session by explicit ID or falls back to the default
   * session (lazily creating `'default'` for Phase 1 backward compatibility).
   */
  async resolveSession(sessionId?: string): Promise<ManagedSession> {
    if (sessionId) {
      const found = this.sessions.get(sessionId);
      if (!found || found.status === 'closed') {
        throw new SessionNotFoundError(sessionId);
      }
      return found;
    }

    if (this.defaultSessionId) {
      const current = this.sessions.get(this.defaultSessionId);
      if (current && current.status === 'active') {
        return current;
      }
    }

    await this.createSession({
      id: 'default',
      name: 'default',
      makeDefault: true,
    });
    return this.sessions.get('default')!;
  }

  async listSessions(): Promise<SessionSummary[]> {
    const list: SessionSummary[] = [];
    for (const session of this.sessions.values()) {
      list.push(this.toSummary(session));
    }
    return list;
  }

  async listSessionsWithUnavailable(): Promise<{
    live: SessionSummary[];
    unavailable: PersistedSessionRecord[];
  }> {
    const live = await this.listSessions();
    const liveIds = new Set(live.map((s) => s.sessionId));
    const persisted = this.sessionRepo?.listSessions() ?? [];
    const unavailable = persisted.filter(
      (s) => s.status === 'unavailable' && !liveIds.has(s.sessionId)
    );
    return { live, unavailable };
  }

  switchDefaultSession(sessionId: string): SessionSummary {
    const found = this.sessions.get(sessionId);
    if (!found || found.status === 'closed') {
      throw new SessionNotFoundError(sessionId);
    }
    this.defaultSessionId = sessionId;
    found.lastActivityAt = new Date().toISOString();
    return this.toSummary(found);
  }

  async closeSession(sessionId: string): Promise<{ closed: boolean; sessionId: string }> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status === 'closed') {
      throw new SessionNotFoundError(sessionId);
    }

    this.stopSessionTask(session);
    session.status = 'closed';
    session.latestObservation = null;

    if (session.context) {
      await session.context.close().catch(() => {});
      session.context = null;
    }
    if (session.browser) {
      await session.browser.close().catch(() => {});
      session.browser = null;
    }
    session.activePage = null;
    this.sessions.delete(sessionId);

    if (this.defaultSessionId === sessionId) {
      const nextActive = Array.from(this.sessions.values()).find((s) => s.status === 'active');
      this.defaultSessionId = nextActive?.id ?? null;
    }

    this.logger.info('Closed browser session', { sessionId });
    this.sessionRepo?.saveSession({
      sessionId: session.id,
      name: session.name,
      status: 'closed',
      headless: session.headless,
      persistent: session.persistent,
      activeUrl: 'about:blank',
      createdAt: session.createdAt,
      lastActivityAt: new Date().toISOString(),
    });
    this.eventBus?.emit('session_closed', { sessionId });
    return { closed: true, sessionId };
  }

  private toSummary(session: ManagedSession): SessionSummary {
    const activeUrl =
      session.activePage && !session.activePage.isClosed()
        ? session.activePage.url()
        : 'about:blank';
    return {
      sessionId: session.id,
      name: session.name,
      status: session.status,
      headless: session.headless,
      persistent: session.persistent,
      activeUrl,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt,
      isDefault: session.id === this.defaultSessionId,
    };
  }

  private async ensureContext(session: ManagedSession): Promise<BrowserContext> {
    if (session.context) {
      return session.context;
    }

    const launchOptions = {
      headless: session.headless,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-default-browser-check',
        ...(this.overrides?.extraChromiumArgs ?? []),
      ],
    };

    if (session.persistent && session.userDataDir) {
      this.logger.info('Launching persistent Chromium session', {
        sessionId: session.id,
        headless: session.headless,
        userDataDir: session.userDataDir,
      });
      session.context = await chromium.launchPersistentContext(
        session.userDataDir,
        launchOptions
      );
    } else {
      this.logger.info('Launching isolated ephemeral Chromium session', {
        sessionId: session.id,
        headless: session.headless,
      });
      session.browser = await chromium.launch(launchOptions);
      session.context = await session.browser.newContext({
        viewport: { width: 1280, height: 800 },
        acceptDownloads: false,
      });
    }

    session.context.setDefaultTimeout(this.config.WEBPILOT_DEFAULT_TIMEOUT_MS);
    session.context.setDefaultNavigationTimeout(this.config.WEBPILOT_DEFAULT_TIMEOUT_MS);

    await this.installSecurityRouting(session.context, session.id);

    session.context.on('page', (page) => {
      this.logger.debug('New browser tab opened', {
        sessionId: session.id,
        url: page.url(),
      });
      session.activePage = page;
      session.latestObservation = null;
      page.on('close', () => {
        if (session.activePage === page) {
          const remaining = this.getOpenPages(session);
          session.activePage = remaining[remaining.length - 1] ?? null;
          session.latestObservation = null;
        }
      });
    });

    return session.context;
  }

  private async installSecurityRouting(
    context: BrowserContext,
    sessionId: string
  ): Promise<void> {
    // Subresources (images, scripts, fetch/XHR) get a DNS check too, cached
    // briefly per host; documents always get a fresh lookup.
    const cachedLookup = createCachedLookup(30_000, this.dnsLookup);

    // DNS-rebinding defence: after the browser connects, check the IP it
    // actually used. A frame served from a private IP is blanked.
    context.on('response', (response) => {
      void (async () => {
        const request = response.request();
        if (!request.isNavigationRequest()) return;
        const url = response.url();
        if (!url.startsWith('http:') && !url.startsWith('https:')) return;
        const addr = await response.serverAddr().catch(() => null);
        try {
          assertConnectedAddressAllowed(url, addr?.ipAddress, this.urlPolicyOptions);
        } catch (err) {
          this.logger.warn('Blocked page served from private address (DNS rebinding?)', {
            sessionId,
            url,
            reason: err instanceof Error ? err.message : String(err),
          });
          await response.frame().goto('about:blank').catch(() => {});
        }
      })();
    });

    await context.route('**/*', async (route: Route) => {
      const request = route.request();
      const url = request.url();
      const resourceType = request.resourceType();

      if (url === 'about:blank') {
        await route.continue();
        return;
      }

      if (
        resourceType !== 'document' &&
        (url.startsWith('data:') || url.startsWith('blob:'))
      ) {
        await route.continue();
        return;
      }

      try {
        if (resourceType === 'document') {
          await validateNavigationUrl(url, this.urlPolicyOptions, this.dnsLookup);
        } else if (url.startsWith('http:') || url.startsWith('https:')) {
          await validateNavigationUrl(url, this.urlPolicyOptions, cachedLookup);
        } else {
          validateUrlSyntaxAndHost(url, this.urlPolicyOptions);
        }
        await route.continue();
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        this.logger.warn('Blocked request by URL/SSRF security policy', {
          sessionId,
          url,
          resourceType,
          reason,
        });
        await route.abort('accessdenied');
      }
    });
  }

  getOpenPages(session: ManagedSession): Page[] {
    if (!session.context) return [];
    return session.context.pages().filter((p) => !p.isClosed());
  }

  setActivePage(session: ManagedSession, page: Page): void {
    if (!page.isClosed()) {
      session.activePage = page;
      session.latestObservation = null;
    }
  }

  async getActivePage(session: ManagedSession): Promise<Page> {
    const context = await this.ensureContext(session);
    if (session.activePage && !session.activePage.isClosed()) {
      return session.activePage;
    }

    const pages = this.getOpenPages(session);
    if (pages.length > 0) {
      session.activePage = pages[0]!;
      return session.activePage;
    }

    session.activePage = await context.newPage();
    return session.activePage;
  }

  async listTabs(session: ManagedSession): Promise<TabInfo[]> {
    const pages = this.getOpenPages(session);
    const results: TabInfo[] = [];
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i]!;
      let title = '';
      try {
        title = await page.title();
      } catch {
        title = '';
      }
      results.push({
        index: i,
        title,
        url: page.url(),
        isActive: page === session.activePage,
      });
    }
    return results;
  }

  async switchTab(
    session: ManagedSession,
    target: { index?: number; urlContains?: string; titleContains?: string }
  ): Promise<TabInfo> {
    const pages = this.getOpenPages(session);
    if (pages.length === 0) {
      throw new Error('No open browser tabs available.');
    }

    let selectedIndex = -1;
    if (target.index !== undefined) {
      if (target.index < 0 || target.index >= pages.length) {
        throw new Error(
          `Tab index ${target.index} is out of range. Open tabs: 0..${pages.length - 1}.`
        );
      }
      selectedIndex = target.index;
    } else if (target.urlContains) {
      const needle = target.urlContains.toLowerCase();
      selectedIndex = pages.findIndex((p) => p.url().toLowerCase().includes(needle));
    } else if (target.titleContains) {
      const needle = target.titleContains.toLowerCase();
      for (let i = 0; i < pages.length; i++) {
        const title = (await pages[i]!.title()).toLowerCase();
        if (title.includes(needle)) {
          selectedIndex = i;
          break;
        }
      }
    }

    if (selectedIndex === -1) {
      throw new Error('No matching browser tab was found.');
    }

    const chosen = pages[selectedIndex]!;
    await chosen.bringToFront();
    session.activePage = chosen;
    session.latestObservation = null;
    session.lastActivityAt = new Date().toISOString();

    return {
      index: selectedIndex,
      title: await chosen.title(),
      url: chosen.url(),
      isActive: true,
    };
  }

  /**
   * Serializes browser operations per session so concurrent tool calls
   * on the same session cannot corrupt state, while independent sessions
   * can execute without blocking one another.
   */
  async runExclusive<T>(
    taskName: string,
    fn: (session: ManagedSession, signal: AbortSignal) => Promise<T>,
    sessionId?: string
  ): Promise<T> {
    const session = await this.resolveSession(sessionId);

    const previous = session.lockTail;
    let release!: () => void;
    session.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;

    const controller = new AbortController();
    session.currentAbortController = controller;
    session.currentTaskName = taskName;
    session.lastActivityAt = new Date().toISOString();

    try {
      if (controller.signal.aborted) {
        throw new TaskCancelledError();
      }
      return await raceWithAbort(fn(session, controller.signal), controller.signal);
    } finally {
      session.lastActivityAt = new Date().toISOString();
      if (session.currentAbortController === controller) {
        session.currentAbortController = null;
        session.currentTaskName = null;
      }
      release();
    }
  }

  private stopSessionTask(session: ManagedSession): {
    stopped: boolean;
    taskName: string | null;
  } {
    if (session.currentAbortController && !session.currentAbortController.signal.aborted) {
      const name = session.currentTaskName;
      this.logger.warn('Stopping active browser task', {
        sessionId: session.id,
        taskName: name,
      });
      session.currentAbortController.abort(new TaskCancelledError());
      return { stopped: true, taskName: name };
    }
    return { stopped: false, taskName: null };
  }

  stopCurrentTask(sessionId?: string): {
    stopped: boolean;
    taskName: string | null;
    sessionId: string | null;
  } {
    if (sessionId) {
      const session = this.sessions.get(sessionId);
      if (!session) return { stopped: false, taskName: null, sessionId };
      return { ...this.stopSessionTask(session), sessionId: session.id };
    }

    if (this.defaultSessionId) {
      const def = this.sessions.get(this.defaultSessionId);
      if (def) {
        const res = this.stopSessionTask(def);
        if (res.stopped) return { ...res, sessionId: def.id };
      }
    }

    for (const session of this.sessions.values()) {
      const res = this.stopSessionTask(session);
      if (res.stopped) return { ...res, sessionId: session.id };
    }

    return { stopped: false, taskName: null, sessionId: this.defaultSessionId };
  }

  async close(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      await this.closeSession(id).catch(() => {});
    }
    this.defaultSessionId = null;
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new TaskCancelledError()
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new TaskCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export function isUrlPolicyError(err: unknown): err is UrlPolicyError {
  return err instanceof UrlPolicyError;
}
