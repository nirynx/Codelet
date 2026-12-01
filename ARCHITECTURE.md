# Architecture

Codelet is structured into small, decoupled TypeScript modules with minimal dependencies.

## Module Overview

- `src/types/` — Shared interfaces for languages (`language.ts`), virtual filesystem (`vfs.ts`), runtimes (`runtime.ts`), and settings (`settings.ts`).
- `src/storage/` — IndexedDB wrapper (`db.ts`) and persistent settings store (`settings-store.ts`).
- `src/vfs/` — Resource limit validation (`limits.ts`) and virtual filesystem operations (`vfs-manager.ts`), including runtime file sync/diffing.
- `src/editor/` — CodeMirror 6 wrapper (`editor-manager.ts`) and custom minimal dark/light themes (`themes.ts`).
- `src/runtimes/` — Modular execution engine:
  - `runtime-manager.ts`: Enforces single concurrent execution and coordinates adapters.
  - `sandbox-bridge.ts` & `sandbox/sandbox.ts`: `postMessage` bridge into the MV3 opaque-origin `sandbox.html` iframe.
  - `adapters/`: Per-language `LanguageAdapter` implementations (`javascript-adapter.ts`, `python-adapter.ts`, `cpp-adapter.ts`, `java-adapter.ts`).
  - `workers/`: Dedicated Web Workers for Pyodide (`pyodide.worker.ts`), Clang/WASI (`cpp.worker.ts`), and TeaVM Java (`java.worker.ts`).
- `src/ui/` — Minimal IDE shell (`app.html`, `styles.css`, `app.ts`).

## Adding a New Language

1. Add the language metadata, extensions, and starter template to `LANGUAGES` in `src/types/language.ts`.
2. Implement `LanguageAdapter` (`id`, `isReady`, `init`, `run`, `cancel`, `dispose`) in `src/runtimes/adapters/`.
3. Register the adapter in `CodeletApp.init()` inside `src/ui/app.ts`.
4. Add the CodeMirror language package in `src/editor/editor-manager.ts`.
