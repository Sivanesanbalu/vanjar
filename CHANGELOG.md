# Changelog

## [0.8.4] — Reliability: file uploads, live form values, longer tasks
- **New tool `browser_upload`** (40 tools now): attaches local files to a file input or file picker. Always requires approval, showing file names and the website. Files must be inside `VANJAR_UPLOAD_DIRS` (default Downloads, Documents, Desktop); symlinks are resolved; hidden/secret files (`.ssh`, `.env`, private keys) and files over 20 MB are refused. Does not submit the form.
- `browser_extract`: `attribute: "value"` now returns the live value of inputs/selects/textareas (it returned the stale HTML default). Sensitive fields (card numbers, OTPs) are redacted. Fields whose selector matches nothing are listed under `notFound` with a hint to use `browser_observe`.
- Tasks now default to 30 minutes (was 5), with `maxDurationMinutes` on `task_create`; `VANJAR_MAX_TASK_DURATION_MS` (now 1 hour by default) remains the ceiling and `VANJAR_DEFAULT_TASK_DURATION_MS` sets the default.
- `browser_wait` with `loadState: "networkidle"` no longer fails on busy sites: once the page has loaded it returns `networkIdle: false` with a note.
- Fewer approval false alarms: "Apply filters", "Order history", "Sort order", "201 comments", "Remove filter", "Email address" no longer need approval; risky text elsewhere in the same element (e.g. a `/checkout` link) still does.
- Correction: the v0.8.3 docs listed a shadow-DOM limitation for `browser_extract`. That was a misdiagnosis (wrong selectors during the LinkedIn test); the real issues were the two extract bugs above.
- Added `tests/unit/filePolicyAndRisk.test.ts` and `tests/integration/v084Reliability.test.ts` (29 tests; 146 total).

## [0.8.3] — MCP Registry namespace fix
- Fixed the MCP Registry name to `io.github.Sivanesanbalu/vanjar` (capital S). The registry's GitHub namespace is case-sensitive, so `io.github.sivanesanbalu/vanjar` in 0.8.2 was rejected (403) and the npm `mcpName` must match it exactly. No code changes.

## [0.8.2] — Security Hardening & Directory Listings
- **Security:** `browser_click` and `browser_action` (click/check/select) now enforce human approval for high-risk actions instead of relying on the agent to call `task_propose_action` first. Risk is judged from the live element (text, aria-label, title, button value, link href, and the submitting form's action), not only the agent's description. With `task_id` the tool returns `status: "waiting_for_approval"` and an `approvalId`; without it the tool fails with `APPROVAL_REQUIRED`. Approved actions run via `task_approve_action`.
- Risk keywords no longer treat "Sign in / Sign out / Sign on" as a legal agreement ("Sign up" and signing documents still need approval).
- Approved `browser_click` now keeps `label`, `placeholder` and `exact` locator fields.
- Added `tests/integration/approvalGate.test.ts` (7 tests).
- Added official MCP Registry metadata: `server.json` and `"mcpName": "io.github.sivanesanbalu/vanjar"` in `package.json`. The first registry publish goes with the next npm release, since the registry checks `mcpName` in the published package.
- This repository is now a Claude Code plugin and marketplace (`.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json`): `/plugin marketplace add Sivanesanbalu/vanjar`, then `/plugin install vanjar@vanjar`.
- Added [docs/DIRECTORY_LISTINGS.md](docs/DIRECTORY_LISTINGS.md) with publish steps and a draft Google Antigravity MCP Store listing request.
- Added `tests/unit/listingMetadata.test.ts` to keep listing versions in sync with `package.json`.
- **Security (SSRF):** IPv6 addresses are now parsed byte-by-byte, blocking NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), Teredo, IPv4-compatible/mapped forms in any notation, multicast, site-local and documentation ranges. Added IPv4 TEST-NET and 6to4-relay ranges.
- **Security (SSRF):** images, scripts and `fetch`/XHR requests now get the same DNS check as page loads (cached 30 s per host). Before, they only got a syntax check, so a page could load resources from hosts that resolve to private IPs.
- **Security (DNS rebinding):** VANJAR now checks the IP address Chromium actually connected to (`response.serverAddr()`). A page served from a private IP is blanked, and `browser_open` fails with `PRIVATE_NETWORK_BLOCKED`.
- `vanjar doctor`: requires Node.js 22.5+ (was 20), matching `engines`. `bridge_port` now passes only when the port is free or held by a running VANJAR bridge, and fails when another program holds it.
- Config errors and the localhost-blocked message now name the `VANJAR_*` setting instead of the internal `WEBPILOT_*` key.
- CI now runs the real-Chromium integration tests (`npm run test:integration`).
- Fixed a startup race: two VANJAR processes opening a fresh database at once (e.g. two MCP clients) could fail with `UNIQUE constraint failed: schema_migrations.version`. Migrations are now re-checked under the SQLite write lock. Integration tests now use their own temporary databases instead of `~/.vanjar`.
- Added tests: `tests/unit/urlPolicyTransition.test.ts`, `tests/unit/doctorAndConfig.test.ts`, `tests/integration/dnsRebinding.test.ts`.

## [0.8.1] — Bug Fixes, Scoped npm Packaging & QA Hardening
- Fixed `browser_type` selector resolution bug in `src/browser/actions.ts` where `params.text` was passed to `resolveLocator()`, causing `getByText` to shadow `selector` targets.
- Fixed Streamable HTTP `413 Payload Too Large` socket teardown in `src/transport/httpServer.ts` so oversized requests receive a clean `413` JSON response.
- Updated npm package name to `@sivanesan90007/vanjar` (`publishConfig.access = "public"`) while keeping the `vanjar` CLI executable.
- Added comprehensive QA suites (`tests/integration/browserTypeAndFill.test.ts`, `tests/integration/all39ToolsMcp.test.ts`, `tests/unit/securityAudit.test.ts`) and expanded `tests/unit/mcpInstaller.test.ts` (73 tests across 25 files).
- Added [docs/INSTALLATION.md](docs/INSTALLATION.md) (including unscoped `vanjar@0.7.0` `EEXIST` upgrade steps) and [docs/BETA_CHECKLIST.md](docs/BETA_CHECKLIST.md).

## [0.8.0] — Universal AI Agent & MCP Client Compatibility
- Added **Streamable HTTP MCP transport** (`vanjar mcp --transport http`) with mandatory 256-bit Bearer authentication (`~/.vanjar/http-auth.json`), constant-time token verification, Host/Origin DNS-rebinding protection, 1 MB body cap (`413`), and `/health` endpoint.
- Expanded `vanjar setup --client <name>` to support `antigravity`, `claude-desktop` (`claude`), `claude-code`, `codex` (TOML merge), `cursor`, `chatgpt` (HTTP template), and `generic` (STDIO + HTTP template) with timestamped `.bak-*` backups and validation.
- Added `vanjar --help`, `vanjar setup --help`, `vanjar clients`, and `vanjar compatibility`, plus HTTP transport diagnostics in `vanjar doctor`.
- Added official VANJAR branding logo and `16x16`, `32x32`, `48x48`, and `128x128` PNG icons for docs and the Chrome Extension.
- Added dedicated client & security documentation (`docs/CLIENT-COMPATIBILITY.md`, `docs/CLAUDE.md`, `docs/CHATGPT.md`, `docs/CODEX.md`, `docs/CURSOR.md`, `docs/ANTIGRAVITY.md`, `docs/SECURITY.md`).

## [0.7.0] — Phase 7: Beta Hardening, Onboarding & Developer Experience
- Added `src/cli/mcpInstaller.ts` and `vanjar setup --client <antigravity|claude|cursor>` with automatic timestamped config backups.
- Added `vanjar demo` (self-contained local Chromium + SQLite `Observe → Plan → Act → Verify` smoke test), `vanjar logs`, and `vanjar doctor --json`.
- Added rotating 5 MB file logger at `~/.vanjar/logs/vanjar.log` (`0600`) with automatic secret redaction.
- Added [TOOLS_REFERENCE.md](docs/TOOLS_REFERENCE.md), [COMPATIBILITY_MATRIX.md](docs/COMPATIBILITY_MATRIX.md), [DEMO_WORKFLOW.md](docs/DEMO_WORKFLOW.md), [BETA_FEEDBACK.md](docs/BETA_FEEDBACK.md), and `.github/ISSUE_TEMPLATE/bug_report.md`.
- Synchronized `0.7.0` release packaging (`release/vanjar-extension-v0.7.0.zip`).

## [0.6.0] — Phase 6: Native Chrome Integration
- Added **BrowserExecutionRouter** with `PlaywrightBrowserProvider` (`isolated_playwright`) and `NativeChromeBrowserProvider` (`native_chrome`).
- Added `NativeChromeManager` with safe tab registry, explicit per-tab consent (`observe_only`, `interactive`, `restricted`), TTL expiry, navigation/closure detection, and manual takeover.
- Added 7 `native_chrome_*` MCP tools (`39` tools total): `native_chrome_tabs`, `native_chrome_select_tab`, `native_chrome_permissions`, `native_chrome_observe`, `native_chrome_action`, `native_chrome_verify`, `native_chrome_deselect`.
- Upgraded Chrome Extension MV3 (`0.6.0`) with `optional_host_permissions`, `domExecutor.ts`, tab sync service worker, browser mode selector, and explicit Native Chrome consent/takeover UI.
- Added `docs/NATIVE_CHROME.md` and `docs/NATIVE_CHROME_SECURITY.md`.

## [0.5.0] — Phase 5: Productization, Persistence & Release Foundation
- Added durable SQLite persistence (`node:sqlite`, WAL mode) at `~/.vanjar/data/vanjar.db` with repository abstractions (`TaskRepository`, `TaskMemoryRepository`, `HistoryRepository`, `ApprovalRepository`, `SessionRepository`).
- Added transactional schema migrations (`v1`, `v2`) with pre-migration backups and `PRAGMA integrity_check`.
- Added safe process restart recovery (reconciles interrupted tasks, invalidates pending approvals, marks prior sessions `unavailable`, records `restart_events`).
- Added `vanjar` CLI (`setup`, `doctor`, `version`, `start`, `stop`, `status`, `export`, `backup`, `restore`).
- Upgraded bridge & Chrome Extension with version, DB status, storage stats, restart alerts, unavailable session view, reconnect, and pairing revocation.
- Added distributable extension ZIP packaging (`release/vanjar-extension-v0.5.0.zip`).
- Hardened security: `acceptDownloads: false` and `bridge-state.json` rotation on pairing revoke.
- Added `QUICKSTART.md`, `MCP_CLIENTS.md`, `TROUBLESHOOTING.md`, `SECURITY_REVIEW.md`, `PRODUCT_READINESS.md`, `RELEASE.md`.

## [0.4.0] — Phase 4: Chrome Extension & Human Control Center
- Added `VanjarBridgeServer` (`127.0.0.1` HTTP + SSE) and Manifest V3 Chrome Extension Side Panel.

## [0.3.0] — Phase 3: Autonomous Task Engine
- Added `Observe → Plan → Act → Verify → Memory` framework, single-use proposal-bound approvals, execution bounds, and 9 new MCP tools (32 total).

## [0.2.0] — Phase 2: Intelligence & Session Engine
- Rebranded to VANJAR; added isolated multi-session management, DOM observation, indexed actions, task tracking, and bounded retry.

## [0.1.0] — Phase 1: Browser MCP Core
- Initial Playwright Chromium MCP server with 13 tools, SSRF/URL policy, redaction, and untrusted content framing.
