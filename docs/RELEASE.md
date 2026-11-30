# VANJAR Release Process

## Pre-Release Checklist
1. Synchronize version in `package.json` (`@sivanesan90007/vanjar`), `package-lock.json`, `src/server.ts` (`VANJAR_VERSION`), `extension/manifest.json`, `README.md`, and `CHANGELOG.md`.
2. Run full verification:
   ```bash
   npm run typecheck
   npx tsc -p extension/tsconfig.json --noEmit
   npm run package:release
   npm test
   node dist/index.js doctor --no-browser-launch
   ```
3. Build release artifacts:
   ```bash
   npm pack --pack-destination release/
   ```
   Verify `release/sivanesan90007-vanjar-<version>.tgz` (or `npm pack` tarball) and `release/vanjar-extension-v<version>.zip` exist.

## Publishing
```bash
git tag -a v<version> -m "VANJAR v<version>"
git push origin main && git push origin v<version>
npm publish --access public
```
