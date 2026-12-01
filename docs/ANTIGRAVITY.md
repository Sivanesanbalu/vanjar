# Connecting Google Antigravity to VANJAR

Google Antigravity connects to VANJAR over local **STDIO** using `~/.gemini/config/mcp_config.json`.

## Automatic Setup

```bash
vanjar setup --client antigravity
```

This creates a timestamped backup of `~/.gemini/config/mcp_config.json`, merges `mcpServers.vanjar` without overwriting other MCP servers, and validates the output.

## Example Configuration (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "vanjar": {
      "command": "node",
      "args": ["/absolute/path/to/vanjar/dist/index.js"],
      "env": {
        "VANJAR_HEADLESS": "true",
        "VANJAR_ALLOW_LOCALHOST": "false",
        "VANJAR_BRIDGE_ENABLED": "true",
        "VANJAR_BRIDGE_PORT": "47821",
        "VANJAR_LOG_LEVEL": "info"
      }
    }
  }
}
```

## Verify in Antigravity

Reload Antigravity or start a new conversation and verify that `vanjar` exposes all 40 tools (e.g., by calling `session_list`).
