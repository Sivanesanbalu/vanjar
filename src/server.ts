import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { VanjarBridgeServer } from './bridge/bridgeServer.js';
import { BrowserActions } from './browser/actions.js';
import {
  BrowserExecutionRouter,
  NativeChromeBrowserProvider,
  PlaywrightBrowserProvider,
} from './browser/provider.js';
import { BrowserSessionManager } from './browser/sessionManager.js';
import type { AppConfig } from './config/env.js';
import { resolveVanjarPaths, type VanjarPaths } from './config/paths.js';
import { VanjarEventBus } from './events/eventBus.js';
import { NativeChromeManager } from './native/nativeChromeManager.js';
import { VanjarDatabase } from './storage/database.js';
import { VanjarDataManager } from './storage/dataManager.js';
import {
  SqliteApprovalRepository,
  SqliteHistoryRepository,
  SqliteRestartRepository,
  SqliteSessionRepository,
  SqliteTaskMemoryRepository,
  SqliteTaskRepository,
} from './storage/sqliteRepositories.js';
import { ActionHistory } from './tasks/actionHistory.js';
import { ApprovalManager } from './tasks/approvalManager.js';
import { TaskManager } from './tasks/taskManager.js';
import { registerBrowserTools } from './tools/registerTools.js';
import { Logger } from './utils/logger.js';

export const VANJAR_VERSION = '0.8.3';

export interface VanjarServerContext {
  server: McpServer;
  createProtocolServer: () => McpServer;
  paths: VanjarPaths;
  db: VanjarDatabase | null;
  dataManager: VanjarDataManager | null;
  sessionManager: BrowserSessionManager;
  nativeManager: NativeChromeManager;
  router: BrowserExecutionRouter;
  actions: BrowserActions;
  history: ActionHistory;
  taskManager: TaskManager;
  approvalManager: ApprovalManager;
  eventBus: VanjarEventBus;
  bridge: VanjarBridgeServer | null;
  logger: Logger;
  recoverySummary: {
    interruptedTasks: number;
    invalidatedApprovals: number;
    unavailableSessions: number;
  };
  startBridge: () => Promise<{ port: number; stateFilePath?: string } | null>;
  shutdown: () => Promise<void>;
}

export function createVanjarServer(config: AppConfig): VanjarServerContext {
  const paths = resolveVanjarPaths({
    homeDir: config.VANJAR_HOME_DIR,
    dbPath: config.VANJAR_DB_PATH,
  });
  const logger = new Logger(
    config.WEBPILOT_LOG_LEVEL,
    config.VANJAR_PERSIST_ENABLED ? `${paths.logsDir}/vanjar.log` : undefined
  );
  const eventBus = new VanjarEventBus();

  let db: VanjarDatabase | null = null;
  let dataManager: VanjarDataManager | null = null;
  let taskRepo: SqliteTaskRepository | undefined;
  let memoryRepo: SqliteTaskMemoryRepository | undefined;
  let historyRepo: SqliteHistoryRepository | undefined;
  let approvalRepo: SqliteApprovalRepository | undefined;
  let sessionRepo: SqliteSessionRepository | undefined;
  let restartRepo: SqliteRestartRepository | undefined;

  if (config.VANJAR_PERSIST_ENABLED) {
    db = new VanjarDatabase(paths.dbPath);
    taskRepo = new SqliteTaskRepository(db.db);
    memoryRepo = new SqliteTaskMemoryRepository(db.db);
    historyRepo = new SqliteHistoryRepository(db.db);
    approvalRepo = new SqliteApprovalRepository(db.db);
    sessionRepo = new SqliteSessionRepository(db.db);
    restartRepo = new SqliteRestartRepository(db.db);
    dataManager = new VanjarDataManager(
      db,
      taskRepo,
      memoryRepo,
      historyRepo,
      paths.backupsDir
    );
  }

  const sessionManager = new BrowserSessionManager(config, logger, eventBus, sessionRepo);
  const history = new ActionHistory(config.VANJAR_HISTORY_LIMIT, historyRepo);
  const taskManager = new TaskManager(
    history,
    {
      maxSteps: config.VANJAR_MAX_TASK_STEPS,
      maxDurationMs: config.VANJAR_MAX_TASK_DURATION_MS,
      defaultDurationMs: config.VANJAR_DEFAULT_TASK_DURATION_MS,
      maxActiveTasks: config.VANJAR_MAX_ACTIVE_TASKS,
      maxActionsPerMinute: config.VANJAR_MAX_ACTIONS_PER_MINUTE,
      maxMemoryItems: config.VANJAR_MAX_TASK_MEMORY_ITEMS,
    },
    eventBus,
    { taskRepo, memoryRepo, approvalRepo, sessionRepo, restartRepo }
  );

  const recoverySummary = taskManager.hydrateAndRecoverOnRestart();
  if (
    recoverySummary.interruptedTasks > 0 ||
    recoverySummary.invalidatedApprovals > 0 ||
    recoverySummary.unavailableSessions > 0
  ) {
    logger.warn('Recovered state after previous process interruption', recoverySummary);
  }

  const approvalManager = new ApprovalManager(5 * 60 * 1000, approvalRepo);
  const nativeManager = new NativeChromeManager(eventBus);
  const actions = new BrowserActions(
    sessionManager,
    config,
    logger,
    history,
    taskManager,
    approvalManager,
    eventBus
  );
  const router = new BrowserExecutionRouter(
    new PlaywrightBrowserProvider(actions),
    new NativeChromeBrowserProvider(nativeManager, taskManager),
    taskManager
  );
  actions.setNativeActionExecutor(async (args) => {
    const provider = router.getProvider('native_chrome', args.task_id as string | undefined);
    return provider.act({
      displayTabId: args.display_tab_id as string | undefined,
      taskId: args.task_id as string | undefined,
      action: (args.action as 'click') ?? 'click',
      element_index: args.element_index as number | undefined,
      value: args.value as string | undefined,
      direction: args.direction as 'down' | undefined,
      amount: args.amount as number | undefined,
      observation_id: args.observation_id as string | undefined,
    });
  });

  const createProtocolServer = (): McpServer => {
    const protocolServer = new McpServer({
      name: 'vanjar',
      version: VANJAR_VERSION,
    });

    registerBrowserTools({
      server: protocolServer,
      actions,
      sessionManager,
      taskManager,
      history,
      approvalManager,
      nativeManager,
      router,
      logger,
    });

    return protocolServer;
  };

  const server = createProtocolServer();

  const bridge = config.VANJAR_BRIDGE_ENABLED
    ? new VanjarBridgeServer(
        {
          taskManager,
          sessionManager,
          approvalManager,
          history,
          actions,
          eventBus,
          logger,
          nativeManager,
          db,
          dataManager,
          restartRepo,
          version: VANJAR_VERSION,
        },
        {
          port: config.VANJAR_BRIDGE_PORT,
          token: config.VANJAR_BRIDGE_TOKEN,
          allowedOrigins: config.VANJAR_BRIDGE_ALLOWED_ORIGINS,
          stateFilePath: paths.stateFilePath,
        }
      )
    : null;

  const startBridge = async () => {
    if (!bridge) return null;
    return bridge.start();
  };

  const shutdown = async () => {
    logger.info('Shutting down VANJAR MCP server');
    if (bridge) {
      await bridge.stop().catch(() => {});
    }
    await sessionManager.close();
    await server.close().catch(() => {});
    if (db) {
      db.close();
      db = null;
    }
  };

  return {
    server,
    createProtocolServer,
    paths,
    db,
    dataManager,
    sessionManager,
    nativeManager,
    router,
    actions,
    history,
    taskManager,
    approvalManager,
    eventBus,
    bridge,
    logger,
    recoverySummary,
    startBridge,
    shutdown,
  };
}
