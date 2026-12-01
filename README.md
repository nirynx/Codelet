<p align="center">
  <img src="icons/icon128.png" alt="Codelet icon" width="72" height="72" />
</p>

<h1 align="center">Codelet : THe Multi-Language Code Runner Extension</h1>

Codelet is an open-source Google Chrome and Brave (Manifest V3) extension providing a minimal, fast local playground for writing, organizing, and executing **JavaScript**, **Python**, **C++**, and **Java** entirely inside the browser—no backend servers or external IDEs required.

## Features

- **4 Real In-Browser Language Runtimes**:
  - **JavaScript**: Isolated V8 Web Worker inside an MV3 sandboxed iframe (`< 5 ms` startup).
  - **Python**: CPython via Pyodide WebAssembly (lazy-loaded, standard library, virtual FS sync).
  - **C++**: Clang/LLVM 22 (`@yowasp/clang`) compiling to `wasm32-wasi` + `@bjorn3/browser_wasi_shim` execution.
  - **Java**: OpenJDK `javac` + TeaVM WasmGC (`@live-codes/java-wasm`) with multi-file compilation.
- **Virtual Filesystem & Project Management**:
  - IndexedDB-backed projects, folders, and files that persist across browser restarts.
  - Virtual working directory synced between the editor and each language runtime.
  - Configurable resource limits (files/project, folders/project, max file size, max project size, max lines, max open tabs).
- **Minimal Developer-Focused UI**:
  - CodeMirror 6 editor with line numbers, syntax highlighting, per-tab undo history, and language-aware indentation.
  - Resizable file explorer and output console with `stdout`/`stderr`, `stdin`, execution timings (`init`, `compile`, `run`, `total`, `COLD`/`WARM`), and exit status.
  - Light and dark themes.
- **Safety & Isolation**:
  - Untrusted code executes inside Web Workers (and an opaque-origin MV3 `sandbox` page for JS & Java).
  - Execution timeouts, output byte limits, and instant worker termination (`Stop` button).

## Installation (Chrome & Brave)

1. Build the extension (or use the prebuilt `dist/` folder):
   ```bash
   npm install
   npm run build
   ```
2. Open `chrome://extensions` (Chrome) or `brave://extensions` (Brave).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the `dist/` directory.
5. Click the Codelet toolbar icon to open the playground.

## Development & Testing

```bash
# Type-check
npm run typecheck

# Build unpacked extension to dist/
npm run build

# Watch mode
npm run watch

# Unit & integration tests (Vitest + fake-indexeddb)
npm test

# End-to-end browser tests across all 4 languages (Playwright Chromium)
node tests/e2e-extension.mjs
```

## Supported Languages & Limitations

| Language | Extensions | Engine | Known Limitations |
|---|---|---|---|
| **JavaScript** | `.js`, `.mjs` | V8 Web Worker (MV3 `sandbox`) | No DOM, no `chrome.*` APIs, synchronous virtual `fs` shim only |
| **Python** | `.py` | Pyodide (CPython WASM) | Stdlib only (heavy native wheels omitted for footprint); `time.sleep` / infinite loops killed via worker termination |
| **C++** | `.cpp`, `.h`, `.hpp` | `@yowasp/clang` (`wasm32-wasi`) + WASI shim | Compiled with `-fno-exceptions`; single-threaded WASI (no `std::thread` / sockets) |
| **Java** | `.java` | OpenJDK `javac` + TeaVM WasmGC | TeaVM class library subset (API level 21); no Swing/AWT, no sockets, limited reflection |

## Security Boundaries

- Executed user code never runs in the extension's privileged UI or background service worker context.
- JavaScript and Java run inside an MV3 `sandbox` page with an opaque (`null`) origin and no access to `chrome.*` APIs or extension IndexedDB.
- Python and C++ run inside dedicated Web Workers with `wasm-unsafe-eval` CSP and virtualized filesystems.
- **Honest boundary note**: Browser Web Workers and WebAssembly provide strong process/memory isolation from extension APIs and the host filesystem, but Spectre-class side channels and browser-level resource exhaustion remain governed by the browser's own site-isolation model.

## License

MIT License — see [LICENSE](LICENSE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
