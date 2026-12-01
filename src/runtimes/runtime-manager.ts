import type { LanguageId } from '../types/language';
import type { ExecutionRequest, ExecutionResult, LanguageAdapter } from '../types/runtime';

export class RuntimeManager {
  private adapters = new Map<LanguageId, LanguageAdapter>();
  private runningAdapter: LanguageAdapter | null = null;

  register(adapter: LanguageAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  isRunning(): boolean {
    return this.runningAdapter !== null;
  }

  getAdapterStatus(): Array<{ id: LanguageId; ready: boolean }> {
    return Array.from(this.adapters.entries()).map(([id, adapter]) => ({
      id,
      ready: adapter.isReady(),
    }));
  }

  async run(request: ExecutionRequest): Promise<ExecutionResult> {
    if (this.runningAdapter) {
      throw new Error('Another program is already running. Stop it before starting a new run.');
    }

    const adapter = this.adapters.get(request.language);
    if (!adapter) {
      throw new Error(`No runtime adapter registered for "${request.language}".`);
    }

    this.runningAdapter = adapter;
    try {
      return await adapter.run(request);
    } finally {
      this.runningAdapter = null;
    }
  }

  cancel(): void {
    this.runningAdapter?.cancel();
  }

  disposeAll(): void {
    this.cancel();
    for (const adapter of this.adapters.values()) {
      adapter.dispose();
    }
  }
}
