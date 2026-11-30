declare const chrome: {
  runtime: {
    onInstalled: {
      addListener(callback: () => void): void;
    };
    onMessage?: {
      addListener(
        callback: (
          message: unknown,
          sender: unknown,
          sendResponse: (resp?: unknown) => void
        ) => boolean | void
      ): void;
    };
    sendMessage?: (message: unknown) => Promise<unknown>;
  };
  sidePanel?: {
    setPanelBehavior(options: { openPanelOnActionClick: boolean }): Promise<void>;
  };
  storage?: {
    local: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  tabs?: {
    query(queryInfo: Record<string, unknown>): Promise<Array<{ id?: number; url?: string; title?: string; active?: boolean }>>;
    onRemoved: { addListener(cb: (tabId: number) => void): void };
    onUpdated: { addListener(cb: (tabId: number, changeInfo: Record<string, unknown>) => void): void };
  };
  scripting?: {
    executeScript<T>(injection: {
      target: { tabId: number };
      func: (...args: any[]) => T;
      args?: unknown[];
    }): Promise<Array<{ result?: T }>>;
  };
  permissions?: {
    request(permissions: { origins: string[] }): Promise<boolean>;
  };
  action?: {
    setBadgeText(details: { text: string }): Promise<void>;
    setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  };
};
