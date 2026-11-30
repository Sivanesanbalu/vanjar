# Connecting MCP Clients to VANJAR

VANJAR communicates with AI clients over standard **MCP stdio** (`node dist/index.js` or `vanjar mcp`).

## Antigravity (`~/.gemini/config/mcp_config.json`)
```json
{
  "mcpServers": {
    "vanjar": {
      "command": "node",
      "args": [
        "/Users/sivanesanbalu/.gemini/antigravity/scratch/webpilot-mcp/dist/index.js"
      ],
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
Reload or start a new Antigravity conversation to load the 32 tools.

## Claude Desktop (`~/Library/Application Support/Claude/claude_desktop_config.json`)
```json
{
  "mcpServers": {
    "vanjar": {
      "command": "node",
      "args": [
        "/Users/sivanesanbalu/.gemini/antigravity/scratch/webpilot-mcp/dist/index.js"
      ],
      "env": {
        "VANJAR_HEADLESS": "true",
        "VANJAR_ALLOW_LOCALHOST": "false",
        "VANJAR_BRIDGE_ENABLED": "true"
      }
    }
  }
}
```
Restart Claude Desktop completely (`Cmd+Q` and reopen), then check the tools icon to confirm all 32 VANJAR tools are listed.

## Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "vanjar": {
      "command": "node",
      "args": [
        "/Users/sivanesanbalu/.gemini/antigravity/scratch/webpilot-mcp/dist/index.js"
      ],
      "env": {
        "VANJAR_HEADLESS": "true",
        "VANJAR_ALLOW_LOCALHOST": "false"
      }
    }
  }
}
```
Open Cursor Settings → MCP and click Refresh.
