# Connecting ChatGPT (Custom MCP) to VANJAR

## Important Requirements & Limitations

- **No local STDIO in ChatGPT Web:** ChatGPT web/cloud connectors cannot spawn local `node dist/index.js` processes via STDIO.
- **Requires Remote Streamable HTTP over HTTPS:** ChatGPT custom MCP connectors require a publicly reachable **HTTPS** Streamable HTTP endpoint.
- **Plan & Workspace Availability:** Custom MCP / Developer Mode connectors are only available on eligible ChatGPT plans/workspaces where custom MCP connectors are enabled by OpenAI/workspace admins.

---

## 1. Generate the ChatGPT Template

```bash
vanjar setup --client chatgpt
```
This writes a reference template to `~/.vanjar/clients/chatgpt-mcp.json` without modifying any external app.

## 2. Start VANJAR in Authenticated Streamable HTTP Mode

```bash
vanjar mcp --transport http --host 127.0.0.1 --port 47822
```

- VANJAR listens at `http://127.0.0.1:47822/mcp`.
- Bearer authentication is **always required** (`Authorization: Bearer <token>`).
- If `VANJAR_HTTP_TOKEN` is not set, VANJAR auto-generates a 256-bit token and stores it in `~/.vanjar/http-auth.json` (`0600` permissions).

## 3. Expose Safely Over HTTPS (Required for ChatGPT)

Keep VANJAR bound to `127.0.0.1:47822` and terminate TLS through a secure tunnel or reverse proxy (for example, Cloudflare Tunnel or Tailscale Funnel):

```bash
# Example: Cloudflare Tunnel pointing to local authenticated VANJAR HTTP server
cloudflared tunnel --url http://127.0.0.1:47822
```

If ChatGPT sends requests from a web origin, set `VANJAR_HTTP_ALLOWED_ORIGINS` accordingly (e.g. `https://chatgpt.com`).

## 4. Configure in ChatGPT

1. Open ChatGPT **Settings → Connectors / Apps → Custom MCP** (where available on your plan).
2. Enter your HTTPS endpoint URL: `https://<your-tunnel-domain>/mcp`.
3. Select **Bearer Token** authentication and paste the token from `~/.vanjar/http-auth.json` (or your `VANJAR_HTTP_TOKEN`).
4. Save and verify that VANJAR's 39 tools appear in the connector tool list.

> **Security Note:** Never expose VANJAR over plain HTTP on `0.0.0.0` without TLS and strong Bearer authentication, and keep `VANJAR_ALLOW_LOCALHOST=false` so remote prompts cannot pivot to your local network.
