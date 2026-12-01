import type { ExecutionResult, FileSyncMap, OutputStreamKind } from '../../types/runtime';

interface SandboxCommand {
  id: string;
  action: 'run-js' | 'init-java' | 'run-java' | 'cancel' | 'dispose-java';
  payload?: unknown;
}

interface JsRunPayload {
  entryFile: string;
  files: FileSyncMap;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

interface JavaInitPayload {
  baseUrl: string;
  workerUrl: string;
}

interface JavaRunPayload {
  entryFile: string;
  files: FileSyncMap;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
  baseUrl: string;
  workerUrl: string;
}

let activeJsWorker: Worker | null = null;
let activeJsReject: ((reason?: unknown) => void) | null = null;
let activeJsTimer: number | null = null;

let javaWorker: Worker | null = null;
let javaReady = false;
let activeJavaRunId: string | null = null;
let activeJavaTimer: number | null = null;
let activeJavaResolve: ((res: ExecutionResult) => void) | null = null;

function reply(id: string, type: string, data: unknown): void {
  window.parent.postMessage({ id, type, data }, '*');
}

function buildJsWorkerSource(): string {
  return `
    self.onmessage = async (e) => {
      const { entryFile, files, stdin } = e.data;
      const vfs = new Map(Object.entries(files || {}));
      const initialKeys = new Set(vfs.keys());
      const modifiedKeys = new Set();
      const deletedKeys = new Set();

      const norm = (p) => {
        const cleaned = String(p || '').replace(/\\\\/g, '/').replace(/^\\.?\\//, '').replace(/\\/+/g, '/');
        if (!cleaned || cleaned.includes('..')) throw new Error('Invalid virtual path: ' + p);
        return cleaned;
      };

      const fs = {
        readFileSync(p) {
          const k = norm(p);
          if (!vfs.has(k)) throw new Error('ENOENT: no such file: ' + k);
          return vfs.get(k);
        },
        writeFileSync(p, data) {
          const k = norm(p);
          vfs.set(k, String(data));
          modifiedKeys.add(k);
          deletedKeys.delete(k);
        },
        appendFileSync(p, data) {
          const k = norm(p);
          const prev = vfs.has(k) ? vfs.get(k) : '';
          vfs.set(k, prev + String(data));
          modifiedKeys.add(k);
          deletedKeys.delete(k);
        },
        existsSync(p) {
          try { return vfs.has(norm(p)); } catch { return false; }
        },
        unlinkSync(p) {
          const k = norm(p);
          if (!vfs.has(k)) throw new Error('ENOENT: no such file: ' + k);
          vfs.delete(k);
          modifiedKeys.delete(k);
          if (initialKeys.has(k)) deletedKeys.add(k);
        },
        readdirSync(dir = '') {
          const prefix = dir ? norm(dir) + '/' : '';
          const out = new Set();
          for (const k of vfs.keys()) {
            if (k.startsWith(prefix)) {
              const rest = k.slice(prefix.length);
              const first = rest.split('/')[0];
              if (first) out.add(first);
            }
          }
          return Array.from(out).sort();
        },
        mkdirSync() {}
      };

      const formatArg = (v) => {
        if (typeof v === 'string') return v;
        if (v instanceof Error) return v.stack || v.message;
        try { return JSON.stringify(v); } catch { return String(v); }
      };

      const emit = (stream, args) => {
        self.postMessage({ type: 'output', stream, text: args.map(formatArg).join(' ') + '\\n' });
      };

      const customConsole = {
        log: (...a) => emit('stdout', a),
        info: (...a) => emit('stdout', a),
        debug: (...a) => emit('stdout', a),
        warn: (...a) => emit('stderr', a),
        error: (...a) => emit('stderr', a),
      };

      const stdinLines = String(stdin || '').split('\\n');
      let stdinIdx = 0;
      const readline = () => (stdinIdx < stdinLines.length ? stdinLines[stdinIdx++] : null);

      const code = vfs.get(entryFile);
      if (typeof code !== 'string') {
        self.postMessage({ type: 'done', ok: false, exitCode: 1, error: 'Entry file not found: ' + entryFile });
        return;
      }

      const start = performance.now();
      let ok = true;
      let exitCode = 0;
      let errorMsg = '';

      try {
        const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
        const fn = new AsyncFunction('console', 'fs', 'readline', 'STDIN', code);
        await fn(customConsole, fs, readline, String(stdin || ''));
      } catch (err) {
        ok = false;
        exitCode = 1;
        errorMsg = err instanceof Error ? (err.stack || err.message) : String(err);
      }

      const runMs = performance.now() - start;
      const updatedFiles = {};
      for (const k of modifiedKeys) {
        if (vfs.has(k)) updatedFiles[k] = vfs.get(k);
      }

      self.postMessage({
        type: 'done',
        ok,
        exitCode,
        error: errorMsg,
        runMs,
        updatedFiles,
        deletedFiles: Array.from(deletedKeys),
      });
    };
  `;
}

function runJavaScript(id: string, payload: JsRunPayload): Promise<ExecutionResult> {
  return new Promise((resolve) => {
    const totalStart = performance.now();
    const blob = new Blob([buildJsWorkerSource()], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const worker = new Worker(blobUrl);
    activeJsWorker = worker;

    let stdout = '';
    let stderr = '';
    let totalBytes = 0;
    let outputTruncated = false;
    let finished = false;

    const cleanup = () => {
      if (activeJsTimer !== null) {
        clearTimeout(activeJsTimer);
        activeJsTimer = null;
      }
      if (activeJsWorker === worker) {
        activeJsWorker = null;
        activeJsReject = null;
      }
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
    };

    const appendOutput = (stream: OutputStreamKind, text: string) => {
      if (outputTruncated) return;
      const remaining = payload.maxOutputBytes - totalBytes;
      if (remaining <= 0) {
        outputTruncated = true;
        return;
      }
      const chunk = text.length > remaining ? text.slice(0, remaining) : text;
      totalBytes += chunk.length;
      if (chunk.length < text.length) {
        outputTruncated = true;
      }
      if (stream === 'stderr') stderr += chunk;
      else stdout += chunk;
      reply(id, 'output', { stream, text: chunk });
    };

    activeJsReject = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve({
        ok: false,
        exitCode: 130,
        stdout,
        stderr,
        timedOut: false,
        cancelled: true,
        outputTruncated,
        timings: {
          initMs: 0,
          compileMs: 0,
          runMs: performance.now() - totalStart,
          totalMs: performance.now() - totalStart,
          coldStart: false,
        },
      });
    };

    activeJsTimer = window.setTimeout(() => {
      if (finished) return;
      finished = true;
      cleanup();
      appendOutput('stderr', `\nExecution timed out after ${payload.timeoutMs} ms.\n`);
      resolve({
        ok: false,
        exitCode: 124,
        stdout,
        stderr,
        timedOut: true,
        cancelled: false,
        outputTruncated,
        timings: {
          initMs: 0,
          compileMs: 0,
          runMs: payload.timeoutMs,
          totalMs: performance.now() - totalStart,
          coldStart: false,
        },
      });
    }, payload.timeoutMs);

    worker.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === 'output') {
        appendOutput(msg.stream, msg.text);
        if (outputTruncated && !finished) {
          finished = true;
          cleanup();
          resolve({
            ok: false,
            exitCode: 1,
            stdout,
            stderr: stderr + '\nOutput limit exceeded; process terminated.\n',
            timedOut: false,
            cancelled: false,
            outputTruncated: true,
            timings: {
              initMs: 0,
              compileMs: 0,
              runMs: performance.now() - totalStart,
              totalMs: performance.now() - totalStart,
              coldStart: false,
            },
          });
        }
        return;
      }

      if (msg.type === 'done' && !finished) {
        finished = true;
        cleanup();
        if (msg.error) {
          appendOutput('stderr', msg.error + '\n');
        }
        resolve({
          ok: msg.ok,
          exitCode: msg.exitCode,
          stdout,
          stderr,
          timedOut: false,
          cancelled: false,
          outputTruncated,
          updatedFiles: msg.updatedFiles,
          deletedFiles: msg.deletedFiles,
          timings: {
            initMs: 0,
            compileMs: 0,
            runMs: msg.runMs ?? 0,
            totalMs: performance.now() - totalStart,
            coldStart: false,
          },
        });
      }
    };

    worker.onerror = (err) => {
      if (finished) return;
      finished = true;
      cleanup();
      const msg = err.message || 'Worker error';
      appendOutput('stderr', msg + '\n');
      resolve({
        ok: false,
        exitCode: 1,
        stdout,
        stderr,
        timedOut: false,
        cancelled: false,
        outputTruncated,
        timings: {
          initMs: 0,
          compileMs: 0,
          runMs: performance.now() - totalStart,
          totalMs: performance.now() - totalStart,
          coldStart: false,
        },
      });
    };

    worker.postMessage({
      entryFile: payload.entryFile,
      files: payload.files,
      stdin: payload.stdin,
    });
  });
}

async function ensureJavaWorker(baseUrl: string, workerUrl: string): Promise<number> {
  if (javaWorker && javaReady) return 0;

  // Fetch worker script and create blob URL (required in opaque-origin sandbox)
  const resp = await fetch(workerUrl);
  if (!resp.ok) {
    throw new Error(`Failed to load Java worker (${resp.status})`);
  }
  const scriptText = await resp.text();
  const blobUrl = URL.createObjectURL(new Blob([scriptText], { type: 'application/javascript' }));

  const worker = new Worker(blobUrl, { type: 'module' });
  URL.revokeObjectURL(blobUrl);
  javaWorker = worker;

  return new Promise<number>((resolve, reject) => {
    const onMsg = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg.type === 'initialized') {
        worker.removeEventListener('message', onMsg);
        javaReady = true;
        resolve(msg.initMs ?? 0);
      } else if (msg.type === 'init-error') {
        worker.removeEventListener('message', onMsg);
        worker.terminate();
        javaWorker = null;
        javaReady = false;
        reject(new Error(msg.error || 'Java initialization failed'));
      }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ cmd: 'init', baseUrl });
  });
}

function disposeJavaWorker(): void {
  if (activeJavaTimer !== null) {
    clearTimeout(activeJavaTimer);
    activeJavaTimer = null;
  }
  if (javaWorker) {
    javaWorker.terminate();
    javaWorker = null;
  }
  javaReady = false;
  activeJavaRunId = null;
  activeJavaResolve = null;
}

async function runJava(id: string, payload: JavaRunPayload): Promise<ExecutionResult> {
  const totalStart = performance.now();
  const coldStart = !javaReady;
  let initMs = 0;

  try {
    initMs = await ensureJavaWorker(payload.baseUrl, payload.workerUrl);
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: (err as Error).message + '\n',
      timedOut: false,
      cancelled: false,
      outputTruncated: false,
      timings: {
        initMs: performance.now() - totalStart,
        compileMs: 0,
        runMs: 0,
        totalMs: performance.now() - totalStart,
        coldStart,
      },
    };
  }

  return new Promise<ExecutionResult>((resolve) => {
    const worker = javaWorker!;
    activeJavaRunId = id;
    activeJavaResolve = resolve;

    const cleanup = () => {
      if (activeJavaTimer !== null) {
        clearTimeout(activeJavaTimer);
        activeJavaTimer = null;
      }
      worker.removeEventListener('message', onMsg);
      activeJavaRunId = null;
      activeJavaResolve = null;
    };

    const onMsg = (ev: MessageEvent) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        reply(id, 'output', { stream: 'system', text: `[java] ${msg.detail}\n` });
        return;
      }
      if (msg.type === 'result') {
        cleanup();
        let stdout = String(msg.stdout || '');
        let stderr = String(msg.stderr || '');
        let outputTruncated = false;
        const max = payload.maxOutputBytes;
        if (stdout.length + stderr.length > max) {
          outputTruncated = true;
          const keepOut = Math.min(stdout.length, max);
          stdout = stdout.slice(0, keepOut);
          stderr = stderr.slice(0, Math.max(0, max - keepOut));
        }
        if (stdout) reply(id, 'output', { stream: 'stdout', text: stdout });
        if (stderr) reply(id, 'output', { stream: 'stderr', text: stderr });

        resolve({
          ok: Boolean(msg.ok),
          exitCode: msg.exitCode ?? (msg.ok ? 0 : 1),
          stdout,
          stderr,
          timedOut: false,
          cancelled: false,
          outputTruncated,
          updatedFiles: msg.updatedFiles,
          deletedFiles: msg.deletedFiles,
          timings: {
            initMs,
            compileMs: (msg.compileMs ?? 0) + (msg.generateMs ?? 0),
            runMs: msg.runMs ?? 0,
            totalMs: performance.now() - totalStart,
            coldStart,
          },
        });
      }
    };

    activeJavaTimer = window.setTimeout(() => {
      cleanup();
      disposeJavaWorker();
      reply(id, 'output', {
        stream: 'stderr',
        text: `\nExecution timed out after ${payload.timeoutMs} ms.\n`,
      });
      resolve({
        ok: false,
        exitCode: 124,
        stdout: '',
        stderr: `Execution timed out after ${payload.timeoutMs} ms.`,
        timedOut: true,
        cancelled: false,
        outputTruncated: false,
        timings: {
          initMs,
          compileMs: 0,
          runMs: payload.timeoutMs,
          totalMs: performance.now() - totalStart,
          coldStart,
        },
      });
    }, payload.timeoutMs);

    worker.addEventListener('message', onMsg);
    worker.postMessage({
      cmd: 'run',
      entryFile: payload.entryFile,
      files: payload.files,
      stdin: payload.stdin,
      timeoutMs: payload.timeoutMs,
    });
  });
}

window.addEventListener('message', async (ev: MessageEvent<SandboxCommand>) => {
  const { id, action, payload } = ev.data || {};
  if (!id || !action) return;

  if (action === 'run-js') {
    const res = await runJavaScript(id, payload as JsRunPayload);
    reply(id, 'result', res);
  } else if (action === 'init-java') {
    const p = payload as JavaInitPayload;
    try {
      const initMs = await ensureJavaWorker(p.baseUrl, p.workerUrl);
      reply(id, 'result', { initMs });
    } catch (err) {
      reply(id, 'error', { message: (err as Error).message });
    }
  } else if (action === 'run-java') {
    const res = await runJava(id, payload as JavaRunPayload);
    reply(id, 'result', res);
  } else if (action === 'cancel') {
    if (activeJsReject) {
      activeJsReject();
    }
    if (activeJavaResolve && activeJavaRunId) {
      const resFn = activeJavaResolve;
      disposeJavaWorker();
      resFn({
        ok: false,
        exitCode: 130,
        stdout: '',
        stderr: 'Execution cancelled by user.',
        timedOut: false,
        cancelled: true,
        outputTruncated: false,
        timings: { initMs: 0, compileMs: 0, runMs: 0, totalMs: 0, coldStart: false },
      });
    }
  } else if (action === 'dispose-java') {
    disposeJavaWorker();
    reply(id, 'result', { ok: true });
  }
});
