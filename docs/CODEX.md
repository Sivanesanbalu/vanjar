# Connecting OpenAI Codex CLI to VANJAR

OpenAI Codex CLI connects to VANJAR over local **STDIO** using `~/.codex/config.toml`.

## Automatic Setup

```bash
vanjar setup --client codex
```

This creates a timestamped backup of `~/.codex/config.toml` (if it exists), merges `[mcp_servers.vanjar]` and `[mcp_servers.vanjar.env]`, and preserves all other MCP servers and Codex settings.

## Example Configuration (`~/.codex/config.toml`)

```toml
[mcp_servers.vanjar]
command = "node"
args = ["/absolute/path/to/vanjar/dist/index.js"]

[mcp_servers.vanjar.env]
VANJAR_HEADLESS = "true"
VANJAR_ALLOW_LOCALHOST = "false"
VANJAR_BRIDGE_ENABLED = "true"
VANJAR_BRIDGE_PORT = "47821"
VANJAR_LOG_LEVEL = "info"
```

## Verify in Codex

Start a new Codex CLI session and run `/mcp` (or `codex mcp list`) to confirm `vanjar` and its 40 tools are available.
