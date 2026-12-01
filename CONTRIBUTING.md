# Contributing to Codelet

Contributions are welcome! Please keep the codebase lightweight, dependency-minimal, and well-tested.

## Guidelines

1. **No heavy UI frameworks**: Keep the UI in vanilla TypeScript + CSS.
2. **Preserve isolation**: Never execute untrusted user code in the main UI thread or background service worker.
3. **Verify before submitting**:
   ```bash
   npm run typecheck
   npm test
   npm run build
   node tests/e2e-extension.mjs
   ```
4. **Check third-party licenses**: Any new dependency or WASM runtime must be compatible with MIT / Apache-2.0 / MPL-2.0 and documented in `THIRD-PARTY-NOTICES.md`.
