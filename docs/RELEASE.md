# VANJAR Release Process (`v0.5.0`)

## Pre-Release Checklist
1. Synchronize version in `package.json`, `src/server.ts` (`VANJAR_VERSION`), `extension/manifest.json`, and `CHANGELOG.md`.
2. Run full verification:
   ```bash
   npm run typecheck
   npx tsc -p extension/tsconfig.json --noEmit
   npm run package:release
   npm test
   node dist/index.js doctor --no-browser-launch
   ```
3. Verify release artifact exists at `release/vanjar-extension-v0.5.0.zip`.

## Tagging Guidance
```bash
git tag -a v0.5.0 -m "VANJAR v0.5.0 — Local-First Persistence, CLI & Release Foundation"
```
