# VANJAR

**Universal AI Browser Automation Engine** — local-first browser automation connected to AI clients over MCP, with durable SQLite persistence and a Chrome Extension Human Control Center.

## How It Works

```text
AI Client (Antigravity / Claude Desktop / Cursor)
  │  MCP over stdio (32 tools)
  ▼
VANJAR Local Engine (Node.js + TypeScript)
  ├── TaskManager, Plans & Bounded Memory  ──▶  SQLite (~/.vanjar/data/vanjar.db)
  ├── ApprovalManager (Single-use, Hash-bound)
  ├── BrowserSessionManager (Isolated Contexts) ──▶ Playwright Chromium
  └── Local Bridge (127.0.0.1 HTTP + SSE)       ──▶ Chrome Extension Side Panel
```

## Features
- **39 MCP Tools**: Isolated Playwright automation (`browser_*`), session management (`session_*`), autonomous task/plan/approval engine (`task_*`), and consented Native Chrome mode (`native_chrome_*`).
- **Dual Browser Modes**: Choose **Isolated Browser** (Playwright Chromium) or **Native Chrome** (user-consented Chrome tab via the MV3 Extension). See [docs/NATIVE_CHROME.md](./docs/NATIVE_CHROME.md).
- **Durable Local Storage**: SQLite (WAL mode) with versioned transactional migrations, hot backups, restore integrity checks, JSON export, and safe restart recovery.
- **Human Control Center (MV3 Extension)**: Live SSE task monitor, approval center, session view, and manual takeover checkpoints.
- **CLI Onboarding & Diagnostics**: `vanjar setup`, `vanjar doctor`, `vanjar version`, `vanjar status`, `vanjar start`, `vanjar stop`, `vanjar backup`, `vanjar restore`, `vanjar export`.
- **Local-First Privacy**: Zero telemetry, zero analytics, zero cloud uploads.

## Quickstart
```bash
git clone https://github.com/Sivanesanbalu/vanjar.git
cd vanjar
npm install
npx playwright install chromium
npm run package:release
node dist/index.js setup --client antigravity   # or: claude | cursor
node dist/index.js doctor
node dist/index.js demo
```
See [docs/QUICKSTART.md](./docs/QUICKSTART.md), [docs/MCP_CLIENTS.md](./docs/MCP_CLIENTS.md), [docs/TOOLS_REFERENCE.md](./docs/TOOLS_REFERENCE.md), and [docs/COMPATIBILITY_MATRIX.md](./docs/COMPATIBILITY_MATRIX.md).

## Uninstallation
```bash
node dist/index.js stop        # Stop background daemon if running
rm -rf ~/.vanjar               # Remove SQLite DB, backups, logs, and bridge-state.json
```
Remove the `"vanjar"` entry from your MCP client config (`~/.gemini/config/mcp_config.json`, Claude Desktop, or `.cursor/mcp.json`) and remove the unpacked extension from `chrome://extensions`.

## Roadmap & Feedback
- Phases 1–7 complete (`v0.7.0` Beta). See [CHANGELOG.md](./CHANGELOG.md) and [docs/PRODUCT_READINESS.md](./docs/PRODUCT_READINESS.md).
- Report issues or beta feedback via [docs/BETA_FEEDBACK.md](./docs/BETA_FEEDBACK.md).

## Security
- HTTP/HTTPS-only navigation, SSRF/DNS/private-IP blocking, `acceptDownloads: false`, `<untrusted_webpage_content>` prompt-injection framing, and automatic secret redaction.
- `127.0.0.1`-only bridge with 256-bit Bearer token, single-use pairing code, strict `chrome-extension://` origin validation, CSRF header, 32 KB body cap, and rate limiting.
- Full audit in [docs/SECURITY_REVIEW.md](./docs/SECURITY_REVIEW.md) and [docs/NATIVE_CHROME_SECURITY.md](./docs/NATIVE_CHROME_SECURITY.md).

## Limitations
- Playwright Chromium is separate from your regular Chrome browser; the Side Panel monitors and controls VANJAR's Playwright sessions, not your personal Chrome tabs.
- Login, MFA, and CAPTCHA require human interaction; VANJAR never bypasses anti-bot or authentication challenges.
- On process restart, interrupted tasks are marked `failed`, pending approvals are invalidated, and prior browser sessions are marked `unavailable` (create a new session to continue).
- AI reasoning and planning are performed by the connected MCP client.

## Development
```bash
npm run typecheck
npm run build
npm run build:extension
npm test
```
