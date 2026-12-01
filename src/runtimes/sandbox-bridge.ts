import type { OutputChunk } from '../types/runtime';

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onOutput?: (chunk: OutputChunk) => void;
}

export class SandboxBridge {
  private iframe: HTMLIFrameElement;
  private pending = new Map<string, PendingCall>();
  private readyPromise: Promise<void>;

  constructor(iframe: HTMLIFrameElement) {
    this.iframe = iframe;
    this.readyPromise = new Promise<void>((resolve) => {
      if (this.iframe.contentWindow) {
        // Wait for load event if document is not complete
        if (this.iframe.contentDocument?.readyState === 'complete') {
          resolve();
        } else {
          this.iframe.addEventListener('load', () => resolve(), { once: true });
        }
      } else {
        this.iframe.addEventListener('load', () => resolve(), { once: true });
      }
    });

    window.addEventListener('message', (ev) => {
      if (ev.source !== this.iframe.contentWindow) return;
      const { id, type, data } = ev.data || {};
      if (!id) return;
      const call = this.pending.get(id);
      if (!call) return;

      if (type === 'output') {
        call.onOutput?.(data as OutputChunk);
        return;
      }
      if (type === 'result') {
        this.pending.delete(id);
        call.resolve(data);
        return;
      }
      if (type === 'error') {
        this.pending.delete(id);
        call.reject(new Error(data?.message || 'Sandbox error'));
      }
    });
  }

  async send<T>(
    action: 'run-js' | 'init-java' | 'run-java' | 'cancel' | 'dispose-java',
    payload?: unknown,
    onOutput?: (chunk: OutputChunk) => void
  ): Promise<T> {
    await this.readyPromise;
    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        onOutput,
      });
      this.iframe.contentWindow?.postMessage({ id, action, payload }, '*');
    });
  }

  cancelActive(): void {
    this.iframe.contentWindow?.postMessage({ id: 'cancel', action: 'cancel' }, '*');
  }
}
