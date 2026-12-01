# VANJAR v0.8.4 — Reliability: file uploads, live form values, longer tasks

Fixes found by using VANJAR for a real LinkedIn Easy Apply application ([walkthrough](./HOW_TO_USE.md)).

## New: `browser_upload` (40 tools)
Attach local files, like your resume, to a file input or file picker. It does not submit the form.
- **Always asks for approval first**, showing the file names and the website.
- Only files inside `VANJAR_UPLOAD_DIRS` (default: Downloads, Documents, Desktop). Symlinks are resolved, so a link can't point outside.
- Hidden and secret files (`.ssh`, `.aws`, `.env`, private keys, `credentials`) and files over 20 MB are refused; maximum 5 files.

## Fixes
- **`browser_extract`**:
  - `attribute: "value"` now returns what is actually typed in an input. Before, it returned the page's original default.
  - Sensitive fields (card numbers, OTPs) are redacted.
  - Fields whose selector matches nothing are listed under `notFound`, with a hint to use `browser_observe`.
- **Longer tasks**:
  - Tasks get 30 minutes by default (was 5), so a human can answer questions or approve steps mid-task.
  - `task_create` takes `maxDurationMinutes` (up to 60).
- **Busy sites**: `browser_wait` with `networkidle` no longer fails on sites that never go quiet (feeds, chat). It reports `networkIdle: false` once the page has loaded.
- **Fewer approval false alarms**: "Apply filters", "Order history", "Sort order", "201 comments", "Remove filter" and "Email address" no longer ask for approval. Risky actions (delete, buy, submit, `/checkout` links) still do.

## Correction
The v0.8.3 docs said `browser_extract` could not read LinkedIn's form because of a shadow DOM. That was a misdiagnosis; the real causes were wrong selectors and the stale-value bug fixed above.

## Upgrade
```bash
npm install -g @sivanesan90007/vanjar@0.8.4
vanjar doctor
```
Claude Code plugin users get 0.8.4 automatically on the next session (the plugin runs `@latest`).

## Verified
32 test files / **146 tests** pass (29 new), CI green with real-Chromium integration tests, `claude plugin validate --strict`, `mcp-publisher validate`.
