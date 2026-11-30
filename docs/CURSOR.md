# Connecting Cursor to VANJAR

Cursor connects to VANJAR over local **STDIO** using `.cursor/mcp.json` (project-level) or `~/.cursor/mcp.json` (global).

## Automatic Setup

Run inside your project directory:

```bash
vanjar setup --client cursor
```

This creates/updates `.cursor/mcp.json` after backing up any existing config and preserving other MCP servers.

## Example Configuration (`.cursor/mcp.json`)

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

## Verify in Cursor

1. Open **Cursor Settings → MCP**.
2. Click **Refresh** (or restart Cursor).
3. Confirm `vanjar` shows green status with 39 tools.
