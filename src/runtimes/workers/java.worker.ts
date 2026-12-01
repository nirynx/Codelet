interface TeaVmCompiler {
  setSdk(bytes: Int8Array): void;
  setTeaVMClasslib(bytes: Int8Array): void;
  onDiagnostic(cb: (d: Record<string, unknown>) => void): void;
  clearSourceFiles(): void;
  addSourceFile(fileName: string, content: string): void;
  compile(): boolean;
  generateWebAssembly(opts: {
    outputName: string;
    mainClass: string;
    optimizationLevel: string;
  }): boolean;
  getWebAssemblyOutputFile(name: string): Uint8Array | null;
}

interface Diagnostic {
  severity: string | null;
  fileName: string | null;
  lineNumber: number | null;
  message: string | null;
}

let teavmLoad: ((src: string | Uint8Array, opts?: Record<string, unknown>) => Promise<{
  exports: Record<string, unknown>;
  instance: { exports: Record<string, unknown> };
}>) | null = null;
let compiler: TeaVmCompiler | null = null;
let diagnostics: Diagnostic[] = [];
let teavmBaseUrl = '';

const virtualFiles = new Map<string, Uint8Array>();
const opResults = new Map<number, Int8Array>();
let nextOpId = 0;

function toUint8(data: unknown): Uint8Array {
  if (data == null) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof Int8Array) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(0);
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function okResult(bytes?: Uint8Array): Int8Array {
  const src = bytes ?? new Uint8Array(0);
  const out = new Int8Array(src.length + 1);
  out[0] = 0;
  out.set(src, 1);
  return out;
}

function errResult(err: unknown): Int8Array {
  const msg = err instanceof Error ? err.message : String(err);
  const encoded = textEncoder.encode(msg);
  const out = new Int8Array(encoded.length + 1);
  out[0] = 1;
  out.set(encoded, 1);
  return out;
}

function storeOp(res: Int8Array): number {
  const id = ++nextOpId;
  opResults.set(id, res);
  return id;
}

function installTeaVmFile(imports: Record<string, unknown>): void {
  const completeOpen = (handle: number, opId: number) => {
    const active = (globalThis as Record<string, unknown>).__teavmActiveProgram as
      | { exports?: Record<string, unknown>; instance?: { exports?: Record<string, unknown> } }
      | undefined;
    const fn =
      active?.exports?.teavm_file_open_complete ??
      active?.instance?.exports?.teavm_file_open_complete;
    if (typeof fn === 'function') {
      (fn as (h: number, op: number) => void)(handle | 0, opId | 0);
    }
  };

  const teavmFile = {
    loadFileSystem: () => null,
    saveFileSystem: () => {},
    setActiveProgram: (prog: unknown) => {
      (globalThis as Record<string, unknown>).__teavmActiveProgram = prog;
    },
    errorResult: (e: unknown) => errResult(e),
    storeOperationBytes: (d: unknown) => storeOp(okResult(toUint8(d))),
    operationBytes: (idOrBytes: unknown) =>
      typeof idOrBytes === 'number'
        ? (opResults.get(idOrBytes | 0) ?? errResult('Released'))
        : toUint8(idOrBytes),
    operationByteLength: (id: number) => (opResults.get(id | 0)?.length ?? 0) | 0,
    operationByteAt: (id: number, idx: number) => (opResults.get(id | 0)?.[idx | 0] ?? 0) | 0,
    releaseOperationBytes: (id: number) => {
      opResults.delete(id | 0);
    },
    open: (pathBytes: unknown, modeBytes: unknown) => {
      const path = textDecoder.decode(toUint8(pathBytes));
      const mode = textDecoder.decode(toUint8(modeBytes)) || 'read';
      const existing = virtualFiles.get(path);
      if (existing) return okResult(existing);
      if (mode === 'write' || mode === 'append') return okResult(new Uint8Array(0));
      return errResult(new Error(`File not found: ${path}`));
    },
    openAsyncStart: (handle: number, pathBytes: unknown, modeBytes: unknown) => {
      const path = textDecoder.decode(toUint8(pathBytes));
      const mode = textDecoder.decode(toUint8(modeBytes)) || 'read';
      const existing = virtualFiles.get(path);
      if (existing || mode === 'write' || mode === 'append') {
        completeOpen(handle, storeOp(okResult(existing ?? new Uint8Array(0))));
      } else {
        completeOpen(handle, storeOp(errResult(new Error(`File not found: ${path}`))));
      }
    },
    write: (pathBytes: unknown, data: unknown) => {
      virtualFiles.set(textDecoder.decode(toUint8(pathBytes)), toUint8(data));
      return okResult();
    },
    writeSync: (pathBytes: unknown, data: unknown) => {
      virtualFiles.set(textDecoder.decode(toUint8(pathBytes)), toUint8(data));
      return storeOp(okResult());
    },
    close: (pathBytes: unknown, _mode: unknown, data: unknown) => {
      if (data != null) {
        virtualFiles.set(textDecoder.decode(toUint8(pathBytes)), toUint8(data));
      }
      return okResult();
    },
    closeSync: (pathBytes: unknown, _mode: unknown, data: unknown) => {
      if (data != null) {
        virtualFiles.set(textDecoder.decode(toUint8(pathBytes)), toUint8(data));
      }
      return storeOp(okResult());
    },
    loadImageAsyncStart: (handle: number) => {
      completeOpen(handle, storeOp(errResult(new Error('Images not supported'))));
    },
    loadFontAsyncStart: (handle: number) => {
      completeOpen(handle, storeOp(errResult(new Error('Fonts not supported'))));
    },
  };

  imports.teavmFile = teavmFile;
  (globalThis as Record<string, unknown>).teavmFile = teavmFile;
}

function inferMainClass(entryFile: string, source: string): string {
  const pkgMatch = source.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
  const baseName = entryFile.split('/').pop()?.replace(/\.java$/i, '') || 'Main';
  return pkgMatch ? `${pkgMatch[1]}.${baseName}` : baseName;
}

function formatDiagnostics(): string {
  return diagnostics
    .filter((d) => d.severity === 'error')
    .map((d) => {
      const loc = d.fileName ? `${d.fileName}${d.lineNumber ? `:${d.lineNumber}` : ''}: ` : '';
      return `${loc}${d.message ?? ''}`;
    })
    .join('\n');
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data || {};

  if (msg.cmd === 'init') {
    const start = performance.now();
    try {
      teavmBaseUrl = `${msg.baseUrl}teavm/`;
      const runtimeMod = await import(/* @vite-ignore */ `${teavmBaseUrl}compiler.wasm-runtime.js`);
      teavmLoad = runtimeMod.load;

      const compilerProg = await teavmLoad!(`${teavmBaseUrl}compiler.wasm`);
      const createCompiler = compilerProg.exports.createCompiler as () => TeaVmCompiler;
      compiler = createCompiler();

      const [sdkBuf, rtBuf] = await Promise.all([
        fetch(`${teavmBaseUrl}compile-classlib-teavm.bin`).then((r) => r.arrayBuffer()),
        fetch(`${teavmBaseUrl}runtime-classlib-teavm.bin`).then((r) => r.arrayBuffer()),
      ]);

      compiler.setSdk(new Int8Array(sdkBuf));
      compiler.setTeaVMClasslib(new Int8Array(rtBuf));
      compiler.onDiagnostic((d) => {
        const str = (k: string) => {
          const v = d[k];
          return typeof v === 'string' || typeof v === 'number' ? String(v) : null;
        };
        const num = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null);
        diagnostics.push({
          severity: str('severity'),
          fileName: str('fileName'),
          lineNumber: num('lineNumber'),
          message: str('message'),
        });
      });

      self.postMessage({ type: 'initialized', initMs: performance.now() - start });
    } catch (err) {
      self.postMessage({
        type: 'init-error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.cmd === 'run') {
    if (!compiler || !teavmLoad) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'Java compiler is not initialized.\n',
      });
      return;
    }

    const { entryFile, files, stdin, timeoutMs } = msg as {
      entryFile: string;
      files: Record<string, string>;
      stdin: string;
      timeoutMs: number;
    };

    const javaFiles = Object.entries(files).filter(([p]) => p.toLowerCase().endsWith('.java'));
    if (javaFiles.length === 0) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'No .java source files found in project.\n',
      });
      return;
    }

    const entryContent = files[entryFile] ?? javaFiles[0][1];
    const mainClass = inferMainClass(entryFile, entryContent);

    // Compile with javac
    const compileStart = performance.now();
    compiler.clearSourceFiles();
    for (const [path, content] of javaFiles) {
      compiler.addSourceFile(path, content);
    }
    diagnostics = [];

    const compiledOk = compiler.compile();
    const compileMs = performance.now() - compileStart;
    if (!compiledOk) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        compileMs,
        generateMs: 0,
        runMs: 0,
        stdout: '',
        stderr: formatDiagnostics() + '\n',
      });
      return;
    }

    // Generate WasmGC with TeaVM
    const genStart = performance.now();
    const genOk = compiler.generateWebAssembly({
      outputName: 'app',
      mainClass,
      optimizationLevel: 'SIMPLE',
    });
    const generateMs = performance.now() - genStart;
    if (!genOk) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        compileMs,
        generateMs,
        runMs: 0,
        stdout: '',
        stderr: formatDiagnostics() + '\n',
      });
      return;
    }

    const wasmBytes = compiler.getWebAssemblyOutputFile('app.wasm');
    if (!wasmBytes) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        compileMs,
        generateMs,
        runMs: 0,
        stdout: '',
        stderr: formatDiagnostics() || 'Compiler produced no WebAssembly output.\n',
      });
      return;
    }

    // Populate virtual FS with project files
    virtualFiles.clear();
    for (const [p, content] of Object.entries(files)) {
      virtualFiles.set(p, textEncoder.encode(content));
    }

    const stdinBytes = textEncoder.encode(stdin ?? '');
    let stdinPos = 0;
    let stdout = '';
    let stderr = '';

    const prog = await teavmLoad(wasmBytes, {
      stackDeobfuscator: {
        enabled: true,
        infoLocation: 'embedded',
        path: `${teavmBaseUrl}compiler.wasm-deobfuscator.wasm`,
      },
      installImports(imports: Record<string, unknown>) {
        const consoleObj = (imports.teavmConsole ?? (imports.teavmConsole = {})) as Record<
          string,
          unknown
        >;
        consoleObj.readStdin = () => (stdinPos < stdinBytes.length ? stdinBytes[stdinPos++] : -1);
        consoleObj.putcharStdout = (ch: number) => {
          stdout += String.fromCharCode(ch & 0xffff);
        };
        consoleObj.putcharStderr = (ch: number) => {
          stderr += String.fromCharCode(ch & 0xffff);
        };
        installTeaVmFile(imports);
      },
    });

    const mainFn = prog.exports.main as ((args: string[], cb: () => void) => void) | undefined;
    if (typeof mainFn !== 'function') {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        compileMs,
        generateMs,
        runMs: 0,
        stdout,
        stderr: stderr + `Main method not found on class "${mainClass}".\n`,
      });
      return;
    }

    const isStopped = () => {
      const fn = prog.instance.exports.teavm_stopped;
      return typeof fn === 'function' ? Boolean((fn as () => boolean)()) : false;
    };

    const runStart = performance.now();
    let done = false;
    let runtimeErr: string | null = null;

    try {
      for (mainFn([], () => {
        done = true;
      }); !done && !isStopped(); ) {
        if (performance.now() - runStart > timeoutMs) {
          throw new Error(`Program did not finish within ${timeoutMs} ms`);
        }
        await new Promise((r) => setTimeout(r, 0));
      }
    } catch (err) {
      runtimeErr = err instanceof Error ? err.message : String(err);
    }

    const runMs = performance.now() - runStart;
    if (runtimeErr) {
      stderr += (stderr && !stderr.endsWith('\n') ? '\n' : '') + runtimeErr + '\n';
    }

    // Diff virtualFiles back
    const updatedFiles: Record<string, string> = {};
    const deletedFiles: string[] = [];
    for (const [k, bytes] of virtualFiles.entries()) {
      const decoded = textDecoder.decode(bytes);
      if (files[k] !== decoded) {
        updatedFiles[k] = decoded;
      }
    }
    for (const k of Object.keys(files)) {
      if (!virtualFiles.has(k)) {
        deletedFiles.push(k);
      }
    }

    self.postMessage({
      type: 'result',
      ok: runtimeErr === null,
      exitCode: runtimeErr === null ? 0 : 1,
      compileMs,
      generateMs,
      runMs,
      stdout,
      stderr,
      updatedFiles,
      deletedFiles,
    });
  }
};
