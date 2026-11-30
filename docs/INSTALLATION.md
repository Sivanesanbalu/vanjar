# VANJAR Installation & Upgrade Guide

## Requirements
- **Node.js** `>= 22.5.0` (for built-in `node:sqlite`)
- **npm**
- **Playwright Chromium** (`npx playwright install chromium`)

## Fresh Global Install (npm)
```bash
npm install -g @sivanesan90007/vanjar
npx playwright install chromium
vanjar setup
vanjar doctor
```

## Run Without Global Install (`npx`)
```bash
npx -y @sivanesan90007/vanjar --help
```

## Upgrading From Unscoped `vanjar` (`v0.7.0`) on macOS
Because `v0.8.0+` is published under the scoped name `@sivanesan90007/vanjar` while keeping the `vanjar` CLI command, installing `@sivanesan90007/vanjar` over an older unscoped `vanjar` binary triggers `EEXIST: file already exists`.

Upgrade cleanly without `--force`:
```bash
# Optional: back up your existing binary path if desired
ls -la "$(which vanjar)"

# Remove the old unscoped package or unlink local dev link, then install scoped package
npm uninstall -g vanjar
npm install -g @sivanesan90007/vanjar
vanjar version
```

## Uninstall
```bash
vanjar stop
rm -rf ~/.vanjar
npm uninstall -g @sivanesan90007/vanjar
```
Remove the `"vanjar"` entry from your MCP client config (`vanjar clients` shows all config paths).
