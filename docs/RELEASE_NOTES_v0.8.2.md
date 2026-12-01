# VANJAR v0.8.2 — Security Hardening & Directory Listings

## Security
- **Approval is now enforced for risky clicks.** `browser_click` and `browser_action` (click, check, select) used to execute high-risk actions such as "Delete account", "Buy now" or "Submit application" directly; approval happened only if the agent chose to ask. VANJAR now judges risk from the element on the page (its text, aria-label, title, button value, link address and the form it submits) and holds the action:
  - with `task_id`: returns `status: "waiting_for_approval"` and an `approvalId`; the action runs only after `task_approve_action`;
  - without `task_id`: fails with `APPROVAL_REQUIRED`.
- **Private-network (SSRF) protection is stronger.**
  - IPv6 addresses are parsed byte-by-byte, so NAT64, 6to4, Teredo and IPv4-mapped tricks that reach private IPv4 hosts (such as cloud metadata at `169.254.169.254`) are blocked.
  - Images, scripts and `fetch`/XHR requests now get the same DNS check as page loads (before, only a syntax check).
  - DNS rebinding: VANJAR checks the IP address Chromium actually connected to; a page served from a private IP is blanked and never returned to the agent.
- "Sign in / Sign out" no longer trigger approval; "Sign up" and signing documents still do.

## Discoverability
- **Official MCP Registry:** VANJAR is registered as `io.github.sivanesanbalu/vanjar` (`server.json`, `mcpName`).
- **Claude Code plugin:** this repository is a plugin marketplace.
  ```
  /plugin marketplace add Sivanesanbalu/vanjar
  /plugin install vanjar@vanjar
  ```
- See [DIRECTORY_LISTINGS.md](./DIRECTORY_LISTINGS.md) for every directory's status.

## Fixes
- `vanjar doctor` requires Node.js 22.5+ (it said 20), and its `bridge_port` check fails when a non-VANJAR program holds the port.
- Configuration errors name the `VANJAR_*` setting you set, not the internal `WEBPILOT_*` key.
- Fixed a startup race where two AI apps starting VANJAR at the same moment on a new install could fail with a database migration error.

## Quality
- CI now passes for the first time since v0.7.0: it installs Chromium and runs both unit and real-browser integration tests.
- **30 test files / 117 tests** passing (was 25 / 73), including new approval-gate, SSRF, DNS-rebinding, doctor and listing-metadata tests.

## Upgrade
```bash
npm install -g @sivanesan90007/vanjar@0.8.2
vanjar doctor
```
If `npm install -g` fails with `EEXIST` on `vanjar`, an older unscoped or linked copy owns the command; see [INSTALLATION.md](./INSTALLATION.md).

## Known limitations
- Risky-click detection is keyword based, so some harmless buttons ("Apply filters", "Order history") ask for approval.
- Typing Enter with `browser_type` can submit a form without approval (kept so searches work).
- WebSocket connections are not covered by the SSRF filter.
- Only Claude Code (via `npx`) has been tested beyond the automated suite; other clients still need manual verification.
