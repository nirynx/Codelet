import {
  ConsoleStdout,
  Directory,
  File,
  OpenFile,
  PreopenDirectory,
  WASI,
  type Inode,
} from '@bjorn3/browser_wasi_shim';

type ClangTree = { [name: string]: ClangTree | string | Uint8Array };

interface ClangModule {
  commands: {
    'clang++': (
      args?: string[],
      files?: ClangTree,
      options?: {
        stderr?: (bytes: Uint8Array | null) => void;
        stdout?: (bytes: Uint8Array | null) => void;
      }
    ) => Promise<ClangTree>;
  };
  Exit: new (...args: unknown[]) => Error & { code: number; files: ClangTree };
}

let clangMod: ClangModule | null = null;

function flatFilesToClangTree(files: Record<string, string>): ClangTree {
  const root: ClangTree = {};
  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split('/').filter(Boolean);
    let cursor = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dir = parts[i];
      if (!cursor[dir] || typeof cursor[dir] === 'string' || cursor[dir] instanceof Uint8Array) {
        cursor[dir] = {};
      }
      cursor = cursor[dir] as ClangTree;
    }
    cursor[parts[parts.length - 1]] = content;
  }
  return root;
}

function buildWasiDirectory(files: Record<string, string>): PreopenDirectory {
  const rootMap = new Map<string, Inode>();
  const encoder = new TextEncoder();

  const ensureDir = (parts: string[]): Map<string, Inode> => {
    let current = rootMap;
    for (const part of parts) {
      let existing = current.get(part);
      if (!(existing instanceof Directory)) {
        const dir = new Directory(new Map<string, Inode>());
        current.set(part, dir);
        current = dir.contents;
      } else {
        current = existing.contents;
      }
    }
    return current;
  };

  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split('/').filter(Boolean);
    const parent = ensureDir(parts.slice(0, -1));
    parent.set(parts[parts.length - 1], new File(encoder.encode(content)));
  }

  return new PreopenDirectory('.', rootMap);
}

function collectWasiFiles(
  contents: Map<string, Inode>,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (const [name, inode] of contents.entries()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (inode instanceof Directory) {
      collectWasiFiles(inode.contents, rel, out);
    } else if (inode instanceof File) {
      out[rel] = decoder.decode(inode.data);
    }
  }
  return out;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data || {};

  if (msg.cmd === 'init') {
    const start = performance.now();
    try {
      const baseUrl: string = msg.baseUrl;
      const mod = (await import(/* @vite-ignore */ `${baseUrl}bundle.js`)) as ClangModule;
      // Warm up the LLVM WASM + resources tar during init
      await mod.commands['clang++'](['--version'], {}, { stdout: () => {}, stderr: () => {} });
      clangMod = mod;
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
    if (!clangMod) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'C++ compiler is not initialized.\n',
        compileMs: 0,
        runMs: 0,
      });
      return;
    }

    const { entryFile, files, stdin } = msg as {
      entryFile: string;
      files: Record<string, string>;
      stdin: string;
    };

    const decoder = new TextDecoder();
    let compileStderr = '';

    // Collect all .cpp files in the project (entryFile first)
    const cppSources = Object.keys(files).filter((p) => p.toLowerCase().endsWith('.cpp'));
    if (!cppSources.includes(entryFile) && entryFile.toLowerCase().endsWith('.cpp')) {
      cppSources.unshift(entryFile);
    }
    if (cppSources.length === 0) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'No .cpp source files found in project.\n',
        compileMs: 0,
        runMs: 0,
      });
      return;
    }

    const tree = flatFilesToClangTree(files);
    const compileStart = performance.now();
    let wasmBytes: Uint8Array | undefined;

    try {
      const outTree = await clangMod.commands['clang++'](
        ['-std=c++17', '-O2', '-fno-exceptions', '-I.', ...cppSources, '-o', 'program.wasm'],
        tree,
        {
          stderr: (bytes) => {
            if (bytes) {
              const text = decoder.decode(bytes);
              compileStderr += text;
              self.postMessage({ type: 'output', stream: 'stderr', text });
            }
          },
          stdout: (bytes) => {
            if (bytes) {
              const text = decoder.decode(bytes);
              self.postMessage({ type: 'output', stream: 'stdout', text });
            }
          },
        }
      );
      const bin = outTree['program.wasm'];
      if (bin instanceof Uint8Array) {
        wasmBytes = bin;
      }
    } catch (err) {
      const compileMs = performance.now() - compileStart;
      if (!(err instanceof clangMod.Exit)) {
        const extra = err instanceof Error ? err.message : String(err);
        compileStderr += extra + '\n';
        self.postMessage({ type: 'output', stream: 'stderr', text: extra + '\n' });
      }
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: err instanceof clangMod.Exit ? err.code : 1,
        stdout: '',
        stderr: compileStderr,
        compileMs,
        runMs: 0,
      });
      return;
    }

    const compileMs = performance.now() - compileStart;
    if (!wasmBytes) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: compileStderr || 'Compilation produced no WebAssembly output.\n',
        compileMs,
        runMs: 0,
      });
      return;
    }

    // Execute compiled WASI binary
    const encoder = new TextEncoder();
    const preopen = buildWasiDirectory(files);
    let stdout = '';
    let stderr = compileStderr;

    const fds = [
      new OpenFile(new File(encoder.encode(stdin ?? ''))),
      ConsoleStdout.lineBuffered((line) => {
        const text = line + '\n';
        stdout += text;
        self.postMessage({ type: 'output', stream: 'stdout', text });
      }),
      ConsoleStdout.lineBuffered((line) => {
        const text = line + '\n';
        stderr += text;
        self.postMessage({ type: 'output', stream: 'stderr', text });
      }),
      preopen,
    ];

    const wasi = new WASI(['program'], [], fds);
    const runStart = performance.now();
    let exitCode = 0;
    let ok = true;

    try {
      const module = await WebAssembly.compile(wasmBytes as BufferSource);
      const instance = await WebAssembly.instantiate(module, {
        wasi_snapshot_preview1: wasi.wasiImport,
      });
      exitCode = wasi.start(instance as { exports: { memory: WebAssembly.Memory; _start: () => unknown } });
      ok = exitCode === 0;
    } catch (err) {
      ok = false;
      exitCode = 1;
      const errText = err instanceof Error ? err.message : String(err);
      stderr += errText + '\n';
      self.postMessage({ type: 'output', stream: 'stderr', text: errText + '\n' });
    }

    const runMs = performance.now() - runStart;
    const afterFiles = collectWasiFiles(preopen.dir.contents);
    const updatedFiles: Record<string, string> = {};
    const deletedFiles: string[] = [];

    for (const [k, v] of Object.entries(afterFiles)) {
      if (files[k] !== v) {
        updatedFiles[k] = v;
      }
    }
    for (const k of Object.keys(files)) {
      if (!(k in afterFiles)) {
        deletedFiles.push(k);
      }
    }

    self.postMessage({
      type: 'result',
      ok,
      exitCode,
      stdout,
      stderr,
      compileMs,
      runMs,
      updatedFiles,
      deletedFiles,
    });
  }
};
