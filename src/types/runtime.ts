import type { LanguageId } from './language';

export type OutputStreamKind = 'stdout' | 'stderr' | 'system';

export interface OutputChunk {
  stream: OutputStreamKind;
  text: string;
}

export interface ExecutionTimings {
  initMs: number;
  compileMs: number;
  runMs: number;
  totalMs: number;
  coldStart: boolean;
}

export interface FileSyncMap {
  /** Map of relative project path -> UTF-8 content */
  [path: string]: string;
}

export interface ExecutionRequest {
  language: LanguageId;
  entryFile: string;
  files: FileSyncMap;
  stdin: string;
  timeoutMs: number;
  maxOutputBytes: number;
  onOutput?: (chunk: OutputChunk) => void;
}

export interface ExecutionResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  outputTruncated: boolean;
  timings: ExecutionTimings;
  /** Updated project files (new or modified) produced during execution */
  updatedFiles?: FileSyncMap;
  /** Deleted relative file paths produced during execution */
  deletedFiles?: string[];
  error?: string;
}

export interface LanguageAdapter {
  readonly id: LanguageId;
  isReady(): boolean;
  init(): Promise<number>; // returns initMs
  run(request: ExecutionRequest): Promise<ExecutionResult>;
  cancel(): void;
  dispose(): void;
}
