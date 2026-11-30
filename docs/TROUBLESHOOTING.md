# VANJAR Troubleshooting

## `vanjar doctor` fails on `playwright_chromium`
Run `npx playwright install chromium` and re-run `node dist/index.js doctor`.

## Bridge port `47821` already in use
Another VANJAR process is running, or another app uses `47821`. Run `node dist/index.js status` or set `VANJAR_BRIDGE_PORT=47822`.

## Extension shows `auth_error` or `disconnected`
1. Ensure VANJAR is running (via your MCP client or `node dist/index.js start --daemon`).
2. Check `~/.vanjar/bridge-state.json` for the current `pairingCode` and `url`.
3. In the Side Panel, click **Reset** and re-pair with the latest `pairingCode`.

## `DISALLOWED_SCHEME` or `PRIVATE_NETWORK_BLOCKED`
VANJAR blocks `file://`, `javascript:`, `localhost`, and private IPs by default for SSRF protection. For local development only, set `VANJAR_ALLOW_LOCALHOST=true` or `VANJAR_ALLOWED_HOSTS=localhost,127.0.0.1`.

## Tasks show `failed` (`Interrupted by VANJAR process restart`)
When VANJAR restarts, any tasks that were mid-execution (`running`, `paused`, `waiting_for_approval`) are marked `failed` with `interruptedByRestart=true` and pending approvals are invalidated so actions are never silently replayed.
