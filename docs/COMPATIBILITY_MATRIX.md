# VANJAR Compatibility Matrix (`v0.7.0`)

## Runtime & OS
| Component | Supported | Tested |
| --- | --- | --- |
| Node.js | `>= 20.0.0` (built-in `node:sqlite` requires `>= 22.5.0`) | `v22.20.0` |
| macOS (Apple Silicon / Intel) | Yes | macOS arm64 |
| Linux (x64 / arm64) | Yes (with Playwright Chromium deps) | — |
| Windows (Node + Chromium) | Expected compatible | — |

## MCP Clients (Stdio Transport)
| Client | Config Path | Setup Command | Status |
| --- | --- | --- | --- |
| Antigravity | `~/.gemini/config/mcp_config.json` | `node dist/index.js setup --client antigravity` | Verified |
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `node dist/index.js setup --client claude` | Config generator verified |
| Cursor | `.cursor/mcp.json` | `node dist/index.js setup --client cursor` | Config generator verified |
| Generic MCP SDK Stdio Client | Any stdio launcher | `node dist/index.js mcp` | Verified (`39` tools) |

## Browsers
- **Isolated Mode**: Playwright Chromium (`chromium_headless_shell-1255` / Chrome for Testing).
- **Native Chrome Mode**: Google Chrome (`>= 120`, Manifest V3 Side Panel + `chrome.scripting`).
