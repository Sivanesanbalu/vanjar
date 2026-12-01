# VANJAR Client Compatibility Guide

VANJAR exposes the same **40 browser automation tools** to any MCP-compatible client over **STDIO** or **Streamable HTTP**.

## Supported Clients

| Client | ID (`--client`) | Transport | Config Path | Auto-Setup |
| --- | --- | --- | --- | --- |
| Google Antigravity | `antigravity` | STDIO | `~/.gemini/config/mcp_config.json` | Yes |
| Claude Desktop | `claude-desktop` (`claude`) | STDIO | macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`<br>Linux: `~/.config/Claude/claude_desktop_config.json`<br>Windows: `%APPDATA%\Claude\claude_desktop_config.json` | Yes |
| Claude Code | `claude-code` | STDIO | `~/.claude.json` | Yes |
| OpenAI Codex CLI | `codex` | STDIO | `~/.codex/config.toml` | Yes |
| Cursor | `cursor` | STDIO | `.cursor/mcp.json` | Yes |
| ChatGPT (Custom MCP) | `chatgpt` | Streamable HTTP (HTTPS) | `~/.vanjar/clients/chatgpt-mcp.json` (template) | Manual |
| Generic MCP Client | `generic` | STDIO / Streamable HTTP | `~/.vanjar/clients/generic-mcp.json` (template) | Manual |

## CLI Inspection Commands

```bash
vanjar clients                # Check detected configuration status per client
vanjar clients --json         # Machine-readable client status
vanjar compatibility          # Print full compatibility matrix
vanjar setup --help           # List setup options and safety guarantees
```

## Setup Safety Guarantees

When `vanjar setup --client <name>` modifies an existing client configuration:
1. Parses and validates the existing file before making changes (aborts if malformed).
2. Creates a timestamped backup (`<config>.bak-<timestamp>`, mode `0600`).
3. Merges only the `vanjar` server entry, preserving all other MCP servers and unrelated settings.
4. Re-reads and validates the generated configuration.
5. Never claims a manual-only client (`chatgpt`, `generic`) is configured.
