import type { ExecutionRequest, ExecutionResult, LanguageAdapter } from '../../types/runtime';
import { resolveAssetUrl } from '../url';

export class CppAdapter implements LanguageAdapter {
  readonly id = 'cpp' as const;
  private worker: Worker | null = null;
  private ready = false;
  private initPromise: Promise<number> | null = null;
  private activeCancel: (() => void) | null = null;

  isReady(): boolean {
    return this.ready;
  }

  async init(): Promise<number> {
    if (this.ready && this.worker) return 0;
    if (this.initPromise) return this.initPromise;

    this.initPromise = new Promise<number>((resolve, reject) => {
      const workerUrl = resolveAssetUrl('workers/cpp.worker.js');
      const baseUrl = resolveAssetUrl('runtimes/clang/');
      const worker = new Worker(workerUrl, { type: 'module' });
      this.worker = worker;

      const onMsg = (ev: MessageEvent) => {
        const msg = ev.data || {};
        if (msg.type === 'initialized') {
          worker.removeEventListener('message', onMsg);
          this.ready = true;
          this.initPromise = null;
          resolve(msg.initMs ?? 0);
        } else if (msg.type === 'init-error') {
          worker.removeEventListener('message', onMsg);
          this.dispose();
          reject(new Error(msg.error || 'Failed to initialize C++ Clang compiler'));
        }
      };

      worker.onerror = (err) => {
        this.dispose();
        reject(new Error(err.message || 'C++ worker failed'));
      };

      worker.addEventListener('message', onMsg);
      worker.postMessage({ cmd: 'init', baseUrl });
    });

    return this.initPromise;
  }

  async run(request: ExecutionRequest): Promise<ExecutionResult> {
    const totalStart = performance.now();
    const coldStart = !this.ready;
    let initMs = 0;

    if (coldStart) {
      request.onOutput?.({
        stream: 'system',
        text: 'Initializing Clang/LLVM WebAssembly compiler (first run only)...\n',
      });
    }

    try {
      initMs = await this.init();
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
      const worker = this.worker!;
      let stdout = '';
      let stderr = '';
      let totalBytes = 0;
      let outputTruncated = false;
      let finished = false;

      const cleanup = () => {
        clearTimeout(timer);
        worker.removeEventListener('message', onMsg);
        this.activeCancel = null;
      };

      this.activeCancel = () => {
        if (finished) return;
        finished = true;
        cleanup();
        this.dispose();
        resolve({
          ok: false,
          exitCode: 130,
          stdout,
          stderr,
          timedOut: false,
          cancelled: true,
          outputTruncated,
          timings: {
            initMs,
            compileMs: 0,
            runMs: performance.now() - totalStart - initMs,
            totalMs: performance.now() - totalStart,
            coldStart,
          },
        });
      };

      const timer = window.setTimeout(() => {
        if (finished) return;
        finished = true;
        cleanup();
        this.dispose();
        const msg = `\nExecution timed out after ${request.timeoutMs} ms.\n`;
        request.onOutput?.({ stream: 'stderr', text: msg });
        resolve({
          ok: false,
          exitCode: 124,
          stdout,
          stderr: stderr + msg,
          timedOut: true,
          cancelled: false,
          outputTruncated,
          timings: {
            initMs,
            compileMs: 0,
            runMs: request.timeoutMs,
            totalMs: performance.now() - totalStart,
            coldStart,
          },
        });
      }, request.timeoutMs);

      const onMsg = (ev: MessageEvent) => {
        const msg = ev.data || {};
        if (msg.type === 'output') {
          if (outputTruncated) return;
          const remaining = request.maxOutputBytes - totalBytes;
          if (remaining <= 0) {
            outputTruncated = true;
            return;
          }
          const text = String(msg.text || '');
          const chunk = text.length > remaining ? text.slice(0, remaining) : text;
          totalBytes += chunk.length;
          if (chunk.length < text.length) outputTruncated = true;
          if (msg.stream === 'stderr') stderr += chunk;
          else stdout += chunk;
          request.onOutput?.({ stream: msg.stream, text: chunk });

          if (outputTruncated && !finished) {
            finished = true;
            cleanup();
            this.dispose();
            const warn = '\nOutput limit exceeded; C++ worker terminated.\n';
            request.onOutput?.({ stream: 'stderr', text: warn });
            resolve({
              ok: false,
              exitCode: 1,
              stdout,
              stderr: stderr + warn,
              timedOut: false,
              cancelled: false,
              outputTruncated: true,
              timings: {
                initMs,
                compileMs: 0,
                runMs: performance.now() - totalStart - initMs,
                totalMs: performance.now() - totalStart,
                coldStart,
              },
            });
          }
          return;
        }

        if (msg.type === 'result' && !finished) {
          finished = true;
          cleanup();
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
              compileMs: msg.compileMs ?? 0,
              runMs: msg.runMs ?? 0,
              totalMs: performance.now() - totalStart,
              coldStart,
            },
          });
        }
      };

      worker.addEventListener('message', onMsg);
      worker.postMessage({
        cmd: 'run',
        entryFile: request.entryFile,
        files: request.files,
        stdin: request.stdin,
      });
    });
  }

  cancel(): void {
    this.activeCancel?.();
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
    this.initPromise = null;
    this.activeCancel = null;
  }
}
