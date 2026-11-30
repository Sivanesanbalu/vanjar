# VANJAR Native Chrome Mode (`v0.6.0`)

VANJAR supports two distinct browser execution modes:
- **Mode A — Isolated Browser (`isolated_playwright`)**: Playwright-managed Chromium sessions with isolated cookies/storage.
- **Mode B — Native Chrome (`native_chrome`)**: User-selected tab in your actual Google Chrome browser controlled via the VANJAR Manifest V3 Extension with explicit consent.

VANJAR never silently switches between modes mid-task (`BrowserExecutionRouter.getProvider` locks each task's `browserMode`).

## Architecture
`MCP Client` → `VANJAR MCP Engine (39 tools)` → `BrowserExecutionRouter` → `NativeChromeBrowserProvider` → `Authenticated 127.0.0.1 Bridge` → `Chrome Extension Service Worker` → `chrome.scripting.executeScript` (consented tab only).

## Permissions & Consent
- **Observe-Only (`observe_only`)**: Allows `native_chrome_observe` and `native_chrome_verify`. Blocks interactions.
- **Interactive (`interactive`)**: Allows safe click, fill, type, select, check, uncheck, and scroll on non-sensitive fields. High-risk/external actions still require single-use `ApprovalManager` approval.
- **Restricted (`restricted`)**: Blocks all observation and interaction.
- Consent is **explicit**, **tab-scoped**, **TTL-bounded** (default 30 min), and **revocable** at any time via the Side Panel **Revoke & Stop** button or `native_chrome_deselect`.

## MCP Tools (7)
- `native_chrome_tabs` — List eligible HTTP/HTTPS tabs (never auto-selects).
- `native_chrome_select_tab` — Select a tab by `display_tab_id`.
- `native_chrome_permissions` — Inspect or revoke tab permissions.
- `native_chrome_observe` — Observe bounded DOM & untrusted text.
- `native_chrome_action` — Execute safe indexed interaction (approval-gated for high-risk actions).
- `native_chrome_verify` — Verify expected DOM/input/URL/title state.
- `native_chrome_deselect` — Deselect tab and revoke permissions.

## Limitations
- Arbitrary URL navigation, filesystem access, shell execution, and arbitrary JS `eval` are intentionally blocked in Native Chrome mode.
- Closing the selected tab or disconnecting the extension pauses/stops native automation immediately; VANJAR never silently switches to another tab.
