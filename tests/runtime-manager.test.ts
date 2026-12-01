import { describe, expect, it } from 'vitest';
import { RuntimeManager } from '../src/runtimes/runtime-manager';
import type { ExecutionRequest, ExecutionResult, LanguageAdapter } from '../src/types/runtime';

function makeMockAdapter(id: 'javascript' | 'python', delayMs = 20): LanguageAdapter {
  let ready = false;
  let cancelled = false;
  return {
    id,
    isReady: () => ready,
    init: async () => {
      ready = true;
      return 1;
    },
    run: async (req: ExecutionRequest): Promise<ExecutionResult> => {
      cancelled = false;
      await new Promise((r) => setTimeout(r, delayMs));
      if (cancelled) {
        return {
          ok: false,
          exitCode: 130,
          stdout: '',
          stderr: '',
          timedOut: false,
          cancelled: true,
          outputTruncated: false,
          timings: { initMs: 0, compileMs: 0, runMs: delayMs, totalMs: delayMs, coldStart: false },
        };
      }
      req.onOutput?.({ stream: 'stdout', text: `ran ${req.entryFile}\n` });
      return {
        ok: true,
        exitCode: 0,
        stdout: `ran ${req.entryFile}\n`,
        stderr: '',
        timedOut: false,
        cancelled: false,
        outputTruncated: false,
        timings: { initMs: 0, compileMs: 0, runMs: delayMs, totalMs: delayMs, coldStart: false },
      };
    },
    cancel: () => {
      cancelled = true;
    },
    dispose: () => {
      ready = false;
    },
  };
}

describe('RuntimeManager', () => {
  it('enforces single concurrent execution and supports cancellation', async () => {
    const mgr = new RuntimeManager();
    mgr.register(makeMockAdapter('javascript', 50));

    const req: ExecutionRequest = {
      language: 'javascript',
      entryFile: 'main.js',
      files: { 'main.js': 'console.log(1);' },
      stdin: '',
      timeoutMs: 5000,
      maxOutputBytes: 65536,
    };

    const p1 = mgr.run(req);
    expect(mgr.isRunning()).toBe(true);

    await expect(mgr.run(req)).rejects.toThrow(/already running/);

    mgr.cancel();
    const res = await p1;
    expect(res.cancelled).toBe(true);
    expect(mgr.isRunning()).toBe(false);
  });
});
