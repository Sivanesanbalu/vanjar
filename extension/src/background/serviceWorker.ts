import {
  executeNativeAction,
  observeNativeDom,
  verifyNativeDom,
} from '../native/domExecutor.js';

chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
});

async function getBridgeConfig(): Promise<{ baseUrl: string; token: string } | null> {
  if (!chrome.storage?.local) return null;
  const saved = await chrome.storage.local.get(['vanjarBaseUrl', 'vanjarToken']);
  const baseUrl = typeof saved.vanjarBaseUrl === 'string' ? saved.vanjarBaseUrl : '';
  const token = typeof saved.vanjarToken === 'string' ? saved.vanjarToken : '';
  if (!baseUrl || !token) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ''), token };
}

export async function syncEligibleTabsToBridge(): Promise<void> {
  const cfg = await getBridgeConfig();
  if (!cfg || !chrome.tabs) return;

  const allTabs = await chrome.tabs.query({});
  const eligible = allTabs
    .filter(
      (t) =>
        typeof t.id === 'number' &&
        typeof t.url === 'string' &&
        (t.url.startsWith('http://') || t.url.startsWith('https://'))
    )
    .map((t) => ({
      tabId: t.id!,
      url: t.url!,
      title: t.title ?? '',
      active: Boolean(t.active),
    }));

  await fetch(`${cfg.baseUrl}/api/native/tabs/sync`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
      'X-Vanjar-Client': 'extension',
    },
    body: JSON.stringify({ tabs: eligible }),
  }).catch(() => {});
}

async function processPendingNativeCommands(): Promise<void> {
  const cfg = await getBridgeConfig();
  if (!cfg || !chrome.scripting) return;

  const res = await fetch(`${cfg.baseUrl}/api/native/commands/pending`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  }).catch(() => null);
  if (!res || !res.ok) return;

  const { commands } = (await res.json()) as {
    commands: Array<{
      commandId: string;
      kind: 'observe' | 'action' | 'verify';
      internalTabId: number;
      payload: Record<string, unknown>;
    }>;
  };

  for (const cmd of commands ?? []) {
    try {
      let data: unknown;
      if (cmd.kind === 'observe') {
        const out = await chrome.scripting.executeScript({
          target: { tabId: cmd.internalTabId },
          func: observeNativeDom,
          args: [60],
        });
        data = out[0]?.result;
      } else if (cmd.kind === 'action') {
        const out = await chrome.scripting.executeScript({
          target: { tabId: cmd.internalTabId },
          func: executeNativeAction,
          args: [cmd.payload],
        });
        data = out[0]?.result;
      } else if (cmd.kind === 'verify') {
        const out = await chrome.scripting.executeScript({
          target: { tabId: cmd.internalTabId },
          func: verifyNativeDom,
          args: [cmd.payload],
        });
        data = out[0]?.result;
      }

      const resultObj = data as { error?: string; code?: string } | undefined;
      await fetch(`${cfg.baseUrl}/api/native/commands/${cmd.commandId}/result`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
          'X-Vanjar-Client': 'extension',
        },
        body: JSON.stringify(
          resultObj?.error
            ? { ok: false, error: resultObj.error, code: resultObj.code }
            : { ok: true, data }
        ),
      });
    } catch (err) {
      await fetch(`${cfg.baseUrl}/api/native/commands/${cmd.commandId}/result`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          'Content-Type': 'application/json',
          'X-Vanjar-Client': 'extension',
        },
        body: JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          code: 'SCRIPT_EXECUTION_FAILED',
        }),
      }).catch(() => {});
    }
  }
}

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener(() => {
    void syncEligibleTabsToBridge();
  });
}

if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
    if (changeInfo.url || changeInfo.status === 'complete') {
      void syncEligibleTabsToBridge();
    }
  });
}

if (chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg) => {
    const m = msg as { type?: string; activeNative?: boolean };
    if (m.type === 'vanjar_sync_tabs') {
      void syncEligibleTabsToBridge();
    } else if (m.type === 'vanjar_poll_commands') {
      void processPendingNativeCommands();
    } else if (m.type === 'vanjar_badge' && chrome.action) {
      void chrome.action.setBadgeText({ text: m.activeNative ? 'ON' : '' });
      void chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    }
  });
}
