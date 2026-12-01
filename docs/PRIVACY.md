# VANJAR Privacy Policy

_Last updated: 1 December 2026_

VANJAR is open-source software (MIT) that runs **on your own computer**. It has no server, no account, and no analytics.

## What VANJAR does not do
- It does **not** send your data to the VANJAR developer or to any VANJAR server. There is none.
- It contains **no telemetry, analytics, tracking or crash reporting**.
- It does **not** sell or share data with anyone.

## What VANJAR connects to
- **Websites you or your AI ask it to open**, using a Chromium browser on your machine. Those sites receive what any browser sends them (your IP address, cookies for that site, form data you approve).
- **Your AI app** (for example Claude, Cursor or Antigravity), over a local connection, so it can use VANJAR's tools. What your AI app does with page content is covered by that app's own privacy policy.
- **npm** (`registry.npmjs.org`) when you install or update VANJAR, or when the Claude Code plugin starts it with `npx`.

Private network addresses (localhost, your router, cloud metadata services) are blocked by default.

## What VANJAR stores on your computer
All of this stays on your machine, and you can delete it at any time.

| What | Where | Notes |
|---|---|---|
| Task history, action log, approval decisions | `~/.vanjar/data/vanjar.db` | Passwords, tokens and sensitive form values are redacted before saving. Kept 30 days by default (`VANJAR_HISTORY_RETENTION_DAYS`) |
| Logs | `~/.vanjar/logs/` | Secrets are redacted |
| Backups you create | `~/.vanjar/backups/` | Only when you run `vanjar backup` |
| Local bridge pairing state | `~/.vanjar/bridge-state.json` | For the optional Chrome extension |
| Persistent browser profiles (cookies, logins) | `.vanjar-profiles/` in the folder VANJAR was started from, or `VANJAR_USER_DATA_DIR` | Only when you create a **persistent** session. Normal sessions are discarded when closed |

Screenshots are returned to your AI app and are not written to disk by VANJAR.

To remove everything: delete `~/.vanjar`, any `.vanjar-profiles` folders, and uninstall with `npm uninstall -g @sivanesan90007/vanjar`.

## Files you upload
`browser_upload` only reads files you approve, from the folders in `VANJAR_UPLOAD_DIRS` (default Downloads, Documents, Desktop), and sends them only to the website shown in the approval request. Hidden and secret files are always refused.

## Contact
Questions or concerns: open an issue at https://github.com/Sivanesanbalu/vanjar/issues
