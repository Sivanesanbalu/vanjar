# Directory Listings

Where VANJAR can be discovered, what each listing needs, and how to publish it.
VANJAR is a **local** STDIO server that drives a browser on the user's machine. Directories that only accept hosted (public HTTPS) servers cannot list it until a hosted edition exists.

| Directory | Status | Files |
|---|---|---|
| Official MCP Registry (`registry.modelcontextprotocol.io`) | Ready to publish once 0.8.2 is on npm | `server.json`, `mcpName` in `package.json` |
| Claude Code plugin marketplace | Live from this repo once merged to `main` | `.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `.mcp.json` |
| Google Antigravity MCP Store | Listing request drafted below | — |
| Claude connector directory (claude.ai) | Not possible yet: remote servers only | needs hosted edition |
| ChatGPT apps / plugins | Not possible yet: public HTTPS server required | needs hosted edition |

---

## 1. Official MCP Registry

The registry stores metadata only and points at the npm package. It verifies ownership by reading `mcpName` from the **published** npm package, so the npm version named in `server.json` must contain `"mcpName": "io.github.Sivanesanbalu/vanjar"`.

`@sivanesan90007/vanjar@0.8.1` was published before `mcpName` was added, so the first registry publish uses 0.8.2, the first npm release that contains it.

Release steps:

1. Bump the version in `package.json`, `server.json` (both `version` fields) and `.claude-plugin/plugin.json`. `tests/unit/listingMetadata.test.ts` fails if they drift apart.
2. Publish to npm: `npm publish --access public`.
3. Install the publisher: `brew install mcp-publisher`.
4. Sign in with GitHub (as `Sivanesanbalu`): `mcp-publisher login github`.
5. Publish: `mcp-publisher publish`.
6. Check: `curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Sivanesanbalu/vanjar"`.

Constraints: `description` must be 100 characters or fewer, and the `name` must start with `io.github.Sivanesanbalu/` because publishing uses GitHub sign-in.

## 2. Claude Code plugin

Users install it with:

```
/plugin marketplace add Sivanesanbalu/vanjar
/plugin install vanjar@vanjar
```

Validate before each release:

```bash
claude plugin validate ./ --strict
```

The plugin's `.mcp.json` runs `npx -y @sivanesan90007/vanjar@latest mcp`, so users get the newest npm release. Bump `version` in `.claude-plugin/plugin.json` with each release: Claude Code pins installed users to that version until it changes.

### Icon and "Unknown developer"
Claude Code ignores `icon` at load time, so a plugin installed from GitHub shows a generic plug icon and "Unknown developer". Claude's plugin directory reads `icon`, `documentationUrl`, `supportUrl`, `privacyPolicyUrl` and `termsOfServiceUrl` from `plugin.json` when the plugin is submitted at claude.ai/directory/manage; both labels change only after that review. The icon may be captured only once, at first submission.

## 3. Google Antigravity MCP Store

There is no documented submission form. Developers request listings on the Google AI developer forum (`discuss.ai.google.dev`) with a post titled `[MCP Store] ...`. Until it is listed, users can add VANJAR themselves: `vanjar setup --client antigravity`, or see [ANTIGRAVITY.md](ANTIGRAVITY.md).

Draft post (review before posting):

> **Title:** [MCP Store] Listing request: VANJAR — local AI browser automation (open source, STDIO)
>
> **What it is:** VANJAR is an open-source (MIT) MCP server that lets an agent drive a real Chromium browser on the user's own machine: observe pages, click and type, extract data, verify that an action worked, and recover from failures. 40 tools.
>
> **Why it's useful in Antigravity:** testing web apps you're building, reading docs and dashboards, and multi-step browser tasks, all kept on the local machine.
>
> **Safety:** SSRF protection blocks localhost and private IPs by default. Risky clicks (pay, delete, send, submit) are held for explicit human approval. Passwords and tokens are redacted from logs.
>
> **Install config:**
> ```json
> { "mcpServers": { "vanjar": { "command": "npx", "args": ["-y", "@sivanesan90007/vanjar@latest", "mcp"] } } }
> ```
> Needs Node.js 22.5+ and Chromium (`npx playwright install chromium`).
>
> **Links:** https://github.com/Sivanesanbalu/vanjar · https://www.npmjs.com/package/@sivanesan90007/vanjar
>
> **Maintainer:** @Sivanesanbalu (GitHub)

## 4. Hosted directories (later)

The Claude connector directory and ChatGPT accept only servers reachable at a public HTTPS URL with sign-in (OAuth), plus a privacy policy and review. That needs a hosted VANJAR with cloud browsers and per-user isolation, which the roadmap places after v1.0.
