interface PyodideInstance {
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, data: string | Uint8Array): void;
    readFile(path: string, opts: { encoding: 'utf8' }): string;
    readdir(path: string): string[];
    stat(path: string): { mode: number };
    isDir(mode: number): boolean;
    unlink(path: string): void;
    rmdir(path: string): void;
    analyzePath(path: string): { exists: boolean };
  };
  setStdout(opts: { batched?: (text: string) => void; raw?: (byte: number) => void }): void;
  setStderr(opts: { batched?: (text: string) => void; raw?: (byte: number) => void }): void;
  runPythonAsync(code: string): Promise<unknown>;
  globals: {
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };
}

let pyodide: PyodideInstance | null = null;

function clearDir(fs: PyodideInstance['FS'], dirPath: string): void {
  if (!fs.analyzePath(dirPath).exists) return;
  for (const entry of fs.readdir(dirPath)) {
    if (entry === '.' || entry === '..') continue;
    const full = `${dirPath}/${entry}`;
    const stat = fs.stat(full);
    if (fs.isDir(stat.mode)) {
      clearDir(fs, full);
      fs.rmdir(full);
    } else {
      fs.unlink(full);
    }
  }
}

function collectFiles(
  fs: PyodideInstance['FS'],
  baseDir: string,
  prefix = '',
  out: Record<string, string> = {}
): Record<string, string> {
  if (!fs.analyzePath(baseDir).exists) return out;
  for (const entry of fs.readdir(baseDir)) {
    if (entry === '.' || entry === '..' || entry === '__pycache__') continue;
    const full = `${baseDir}/${entry}`;
    const rel = prefix ? `${prefix}/${entry}` : entry;
    const stat = fs.stat(full);
    if (fs.isDir(stat.mode)) {
      collectFiles(fs, full, rel, out);
    } else {
      try {
        out[rel] = fs.readFile(full, { encoding: 'utf8' });
      } catch {
        // Skip non-UTF8 binary artifacts
      }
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
      const mod = await import(/* @vite-ignore */ `${baseUrl}pyodide.mjs`);
      pyodide = await mod.loadPyodide({
        indexURL: baseUrl,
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
    if (!pyodide) {
      self.postMessage({
        type: 'result',
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: 'Python runtime is not initialized.\n',
        runMs: 0,
      });
      return;
    }

    const { entryFile, files, stdin } = msg as {
      entryFile: string;
      files: Record<string, string>;
      stdin: string;
    };

    const fs = pyodide.FS;
    const projectRoot = '/project';

    // Sync project files into /project
    if (!fs.analyzePath(projectRoot).exists) {
      fs.mkdirTree(projectRoot);
    } else {
      clearDir(fs, projectRoot);
    }

    for (const [relPath, content] of Object.entries(files)) {
      const full = `${projectRoot}/${relPath}`;
      const lastSlash = full.lastIndexOf('/');
      if (lastSlash > 0) {
        fs.mkdirTree(full.slice(0, lastSlash));
      }
      fs.writeFile(full, content);
    }

    let stdout = '';
    let stderr = '';

    pyodide.setStdout({
      batched: (text: string) => {
        const line = text + '\n';
        stdout += line;
        self.postMessage({ type: 'output', stream: 'stdout', text: line });
      },
    });
    pyodide.setStderr({
      batched: (text: string) => {
        const line = text + '\n';
        stderr += line;
        self.postMessage({ type: 'output', stream: 'stderr', text: line });
      },
    });

    pyodide.globals.set('__codelet_entry', entryFile);
    pyodide.globals.set('__codelet_stdin', stdin ?? '');

    const start = performance.now();
    let ok = true;
    let exitCode = 0;

    try {
      await pyodide.runPythonAsync(`
import os, sys, io, importlib

os.chdir('/project')
if '/project' not in sys.path:
    sys.path.insert(0, '/project')
importlib.invalidate_caches()

sys.stdin = io.StringIO(__codelet_stdin)

with open(__codelet_entry, 'r', encoding='utf-8') as _f:
    _src = _f.read()

_ns = {'__name__': '__main__', '__file__': os.path.abspath(__codelet_entry)}
exec(compile(_src, __codelet_entry, 'exec'), _ns)
`);
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      // Handle SystemExit cleanly
      if (errText.includes('SystemExit:')) {
        const match = errText.match(/SystemExit:\s*(\d+)/);
        exitCode = match ? Number(match[1]) : 0;
        ok = exitCode === 0;
      } else {
        ok = false;
        exitCode = 1;
        stderr += errText + '\n';
        self.postMessage({ type: 'output', stream: 'stderr', text: errText + '\n' });
      }
    } finally {
      pyodide.globals.delete('__codelet_entry');
      pyodide.globals.delete('__codelet_stdin');
    }

    const runMs = performance.now() - start;

    // Diff /project back to virtual FS
    const afterFiles = collectFiles(fs, projectRoot);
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
      runMs,
      updatedFiles,
      deletedFiles,
    });
  }
};
