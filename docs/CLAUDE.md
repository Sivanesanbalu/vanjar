# Connecting Claude Desktop & Claude Code to VANJAR

Both **Claude Desktop** and **Claude Code** connect to VANJAR over local **STDIO** transport with full access to all 40 MCP tools.

---

## 1. Claude Desktop

### Automatic Setup
```bash
vanjar setup --client claude-desktop
```
*(Alias `vanjar setup --client claude` is also supported.)*

**Config locations:**
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

### Example Configuration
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

### Verify in Claude Desktop
1. Quit Claude Desktop completely (`Cmd+Q` on macOS) and reopen it.
2. Open the tools/connectors icon in a new chat and confirm **vanjar** and its 40 tools (`browser_open`, `session_create`, `task_create`, etc.) appear.

---

## 2. Claude Code

### Automatic Setup
```bash
vanjar setup --client claude-code
```
This safely merges `mcpServers.vanjar` into `~/.claude.json` (user scope) after creating a timestamped backup.

### Alternative: Claude Code plugin
```
/plugin marketplace add Sivanesanbalu/vanjar
/plugin install vanjar@vanjar
```
Runs VANJAR from npm via `npx`; no global install needed. See [DIRECTORY_LISTINGS.md](DIRECTORY_LISTINGS.md).

### Alternative: Claude Code CLI
```bash
claude mcp add vanjar -- node /absolute/path/to/vanjar/dist/index.js
```

### Verify in Claude Code
```bash
claude mcp list
```
Start a new Claude Code session and ask it to list or call `session_list` to verify connectivity.
