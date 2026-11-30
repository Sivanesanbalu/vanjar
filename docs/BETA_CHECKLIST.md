# VANJAR External Beta Tester Checklist

1. **Install & Diagnostics**
   - [ ] `npm install -g @sivanesan90007/vanjar`
   - [ ] `npx playwright install chromium`
   - [ ] `vanjar version` reports expected version and `dbSchemaVersion: 2`
   - [ ] `vanjar doctor` passes all 8 checks
   - [ ] `vanjar demo` completes and reports `"demo": "passed"`

2. **MCP Client Setup**
   - [ ] Run `vanjar setup --client <your-client>` (`antigravity`, `claude-desktop`, `claude-code`, `codex`, `cursor`, `chatgpt`, or `generic`)
   - [ ] Verify backup `.bak-*` was created if an existing config existed
   - [ ] Restart/reload your AI client and confirm all **39 tools** are listed

3. **Browser & Safety Smoke Test**
   - [ ] `session_create` → `browser_open` on a public HTTPS page (`https://www.wikipedia.org/`)
   - [ ] `browser_observe`, `browser_extract`, `browser_screenshot`
   - [ ] `browser_type` and `browser_fill` (verify no accidental form submission)
   - [ ] `browser_verify` passes expected URL, title, and input value

4. **Optional: Chrome Extension Control Center**
   - [ ] Load `extension/dist/` unpacked in `chrome://extensions`
   - [ ] Pair with `url` and `pairingCode` from `~/.vanjar/bridge-state.json`
   - [ ] Verify live task/session updates in the Side Panel
