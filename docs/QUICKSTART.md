# VANJAR Quickstart

Get **VANJAR Local** running in under 5 minutes.

## Prerequisites
- **Node.js** `>= 20.0.0` (tested on `v22.20.0` with built-in `node:sqlite`)
- **npm**
- **Google Chrome** (optional, for the Side Panel Control Center extension)

## 1. Install
### From npm (Recommended)
```bash
npm install -g @sivanesan90007/vanjar
npx playwright install chromium
vanjar setup
vanjar doctor
```

### From Source
```bash
git clone https://github.com/Sivanesanbalu/vanjar.git
cd vanjar
npm install
npx playwright install chromium
npm run build
npm run build:extension
```

## 2. Initialize & Verify (`setup` & `doctor`)
```bash
node dist/index.js setup
node dist/index.js doctor
```
`setup` initializes `~/.vanjar/data/vanjar.db` (SQLite WAL), runs schema migrations, creates `~/.vanjar/bridge-state.json` (`0600`), and verifies runtime readiness without printing secrets to your terminal.

## 3. Connect Your AI Client
See [MCP_CLIENTS.md](./MCP_CLIENTS.md) for Antigravity, Claude Desktop, and Cursor configurations, then restart/reload your AI client.

## 4. Install the Chrome Extension (Optional Control Center)
1. Open `chrome://extensions` in Google Chrome and enable **Developer Mode**.
2. Click **Load unpacked** and select `extension/dist/`.
3. Click the **VANJAR** extension icon to open the Side Panel.
4. Read `url` and `pairingCode` from `~/.vanjar/bridge-state.json` and click **Pair & Connect**.
