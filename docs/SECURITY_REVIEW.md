# VANJAR Security Review (Phase 5)

## Threat Model
1. **Malicious Webpages**: SSRF to internal networks/cloud metadata, DNS rebinding, `file://`/`javascript:` navigation, prompt injection in DOM text, drive-by downloads.
2. **Local Unauthorized Processes / Websites**: Cross-origin requests from local or remote websites to the `127.0.0.1` bridge, CSRF, brute-force pairing, oversized payloads.
3. **Secret Leakage**: Passwords, JWTs, API keys, cookies, or tokens leaking into logs, MCP tool outputs, task memory, SQLite database, exports, or backups.
4. **Autonomous Misbehavior**: Unapproved external submissions/payments, approval replay after restart, stale DOM index clicks.

## Security Controls Implemented
- **URL & SSRF Policy (`src/security/urlPolicy.ts`)**: HTTP/HTTPS only; blocks private/loopback/link-local/metadata IPv4 & IPv6 ranges; pre-navigation DNS lookup check; Playwright `context.route('**/*', ...)` redirect interception.
- **Browser Isolation (`src/browser/sessionManager.ts`)**: Isolated `BrowserContext` per session, `acceptDownloads: false` by default, per-session mutex + `AbortController`.
- **Content & Secret Guard (`src/security/redaction.ts`, `contentGuard.ts`)**: `<untrusted_webpage_content>` boundary tags; automatic redaction in logs, `TaskMemory`, `ActionHistory`, SQLite repositories, exports, and bridge responses.
- **Approval System (`src/tasks/approvalManager.ts`)**: Single-use, TTL-bounded, SHA-256 `proposalHash`-bound approvals; invalidated on process restart (`invalidatePendingOnRestart`).
- **Local Bridge (`src/bridge/bridgeServer.ts`, `security.ts`)**: `127.0.0.1`-only bind; 256-bit `timingSafeEqual` Bearer token; single-use pairing code; strict `chrome-extension://` origin check (`403` for websites, no `*` CORS); `X-Vanjar-Client` CSRF header; 32 KB body cap (`413`); sliding-window rate limit (`429`); Zod validation (`400`).

## Audit Findings & Fixes Applied
1. **[Medium] Drive-by downloads enabled by default in ephemeral `BrowserContext`** → **Fixed**: Added `acceptDownloads: false` in `BrowserSessionManager.ensureContext()`.
2. **[Medium] `POST /api/pairing/revoke` rotated in-memory token without updating `~/.vanjar/bridge-state.json`** → **Fixed**: Updated `/api/pairing/revoke` to overwrite `stateFilePath` (`0600`) with the newly rotated token and pairing code.
3. **[Low] `node:sqlite` emits `ExperimentalWarning` on Node 22 stderr** → **Documented**: Harmless stderr diagnostic; does not affect MCP JSON-RPC on stdout.

## Remaining Risks & Future Recommendations
- Local processes running under the same OS user account can read `~/.vanjar/bridge-state.json` (`0600`).
- Persistent browser profile directories (`VANJAR_USER_DATA_DIR`) store Chromium cookies on disk if explicitly enabled by the user.
- Recommended future work: OS keychain integration for bridge credentials and optional encrypted SQLite backups.
