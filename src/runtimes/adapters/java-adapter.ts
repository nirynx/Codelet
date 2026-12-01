import type { ExecutionRequest, ExecutionResult, LanguageAdapter } from '../../types/runtime';
import type { SandboxBridge } from '../sandbox-bridge';
import { resolveAssetUrl } from '../url';

export class JavaAdapter implements LanguageAdapter {
  readonly id = 'java' as const;
  private bridge: SandboxBridge;
  private ready = false;

  constructor(bridge: SandboxBridge) {
    this.bridge = bridge;
  }

  isReady(): boolean {
    return this.ready;
  }

  async init(): Promise<number> {
    if (this.ready) return 0;
    const baseUrl = resolveAssetUrl('runtimes/java/');
    const workerUrl = resolveAssetUrl('workers/java.worker.js');
    const res = await this.bridge.send<{ initMs: number }>('init-java', { baseUrl, workerUrl });
    this.ready = true;
    return res.initMs ?? 0;
  }

  async run(request: ExecutionRequest): Promise<ExecutionResult> {
    const baseUrl = resolveAssetUrl('runtimes/java/');
    const workerUrl = resolveAssetUrl('workers/java.worker.js');
    const coldStart = !this.ready;

    if (coldStart) {
      request.onOutput?.({
        stream: 'system',
        text: 'Initializing Java compiler & TeaVM WasmGC runtime (first run only)...\n',
      });
    }

    const result = await this.bridge.send<ExecutionResult>(
      'run-java',
      {
        entryFile: request.entryFile,
        files: request.files,
        stdin: request.stdin,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        baseUrl,
        workerUrl,
      },
      request.onOutput
    );

    if (result.timedOut || result.cancelled) {
      this.ready = false;
    } else {
      this.ready = true;
    }
    return result;
  }

  cancel(): void {
    this.bridge.cancelActive();
    this.ready = false;
  }

  dispose(): void {
    this.ready = false;
    void this.bridge.send('dispose-java');
  }
}
