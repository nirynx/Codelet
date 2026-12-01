import type { ExecutionRequest, ExecutionResult, LanguageAdapter } from '../../types/runtime';
import type { SandboxBridge } from '../sandbox-bridge';

export class JavaScriptAdapter implements LanguageAdapter {
  readonly id = 'javascript' as const;
  private bridge: SandboxBridge;

  constructor(bridge: SandboxBridge) {
    this.bridge = bridge;
  }

  isReady(): boolean {
    return true;
  }

  async init(): Promise<number> {
    return 0;
  }

  async run(request: ExecutionRequest): Promise<ExecutionResult> {
    return this.bridge.send<ExecutionResult>(
      'run-js',
      {
        entryFile: request.entryFile,
        files: request.files,
        stdin: request.stdin,
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
      },
      request.onOutput
    );
  }

  cancel(): void {
    this.bridge.cancelActive();
  }

  dispose(): void {
    // JS workers are ephemeral per run
  }
}
