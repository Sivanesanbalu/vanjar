# VANJAR v0.8.1 — Patch & Beta Readiness Release

## Bug Fixes
- **Fixed `browser_type` selector resolution (`src/browser/actions.ts`):** `actions.type()` no longer passes `params.text` (the text to type) into `resolveLocator()`, fixing timeouts when targeting inputs by `selector`.
- **Fixed Streamable HTTP `413 Payload Too Large` response (`src/transport/httpServer.ts`):** `readJsonBody()` pauses the stream instead of destroying the socket prematurely, returning a clean HTTP `413` JSON response.

## Scoped npm Packaging & Documentation
- Published under scoped npm package `@sivanesan90007/vanjar` (`publishConfig.access = "public"`) while preserving the `vanjar` CLI binary.
- Added [docs/INSTALLATION.md](./INSTALLATION.md) (fresh install, `npx`, and `EEXIST` upgrade instructions from unscoped `vanjar@0.7.0`).
- Added [docs/BETA_CHECKLIST.md](./BETA_CHECKLIST.md).

## Verification
- **25 test files / 73 tests** passing (`npm test`)
- **39 MCP tools** verified over STDIO and Streamable HTTP
- TypeScript typecheck (`npm run typecheck`) and `npm run package:release` passing
- `vanjar doctor` (8/8 checks) and `vanjar demo` (5/5 steps) passing
