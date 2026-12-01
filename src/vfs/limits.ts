import { LIMIT_RANGES, type ProjectUsage, type ResourceLimits } from '../types/vfs';

export class LimitError extends Error {
  readonly code:
    | 'MAX_FILES'
    | 'MAX_FOLDERS'
    | 'MAX_FILE_SIZE'
    | 'MAX_PROJECT_SIZE'
    | 'MAX_LINES'
    | 'MAX_TABS'
    | 'INVALID_NAME'
    | 'UNSUPPORTED_EXT';

  constructor(code: LimitError['code'], message: string) {
    super(message);
    this.name = 'LimitError';
    this.code = code;
  }
}

export function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function countLines(text: string): number {
  if (text.length === 0) return 1;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function clampLimits(limits: Partial<ResourceLimits>, fallback: ResourceLimits): ResourceLimits {
  const clamp = (key: keyof ResourceLimits): number => {
    const raw = limits[key] ?? fallback[key];
    const range = LIMIT_RANGES[key];
    return Math.min(range.max, Math.max(range.min, Math.round(raw)));
  };
  return {
    maxFilesPerProject: clamp('maxFilesPerProject'),
    maxFoldersPerProject: clamp('maxFoldersPerProject'),
    maxFileSizeBytes: clamp('maxFileSizeBytes'),
    maxProjectSizeBytes: clamp('maxProjectSizeBytes'),
    maxLinesPerFile: clamp('maxLinesPerFile'),
    maxOpenTabs: clamp('maxOpenTabs'),
    maxRunningPrograms: 1,
  };
}

export function validateNewFileLimits(
  usage: ProjectUsage,
  content: string,
  limits: ResourceLimits
): { sizeBytes: number; lineCount: number } {
  if (usage.fileCount >= limits.maxFilesPerProject) {
    throw new LimitError(
      'MAX_FILES',
      `File limit reached (${usage.fileCount}/${limits.maxFilesPerProject} files). Delete unused files or adjust limits in Settings.`
    );
  }
  const sizeBytes = getUtf8ByteLength(content);
  const lineCount = countLines(content);
  validateFileContentLimits(sizeBytes, lineCount, 0, usage.totalBytes, limits);
  return { sizeBytes, lineCount };
}

export function validateFileContentLimits(
  newSizeBytes: number,
  newLineCount: number,
  previousFileBytes: number,
  currentProjectBytes: number,
  limits: ResourceLimits
): void {
  if (newSizeBytes > limits.maxFileSizeBytes) {
    throw new LimitError(
      'MAX_FILE_SIZE',
      `File exceeds maximum size (${formatBytes(newSizeBytes)} > ${formatBytes(limits.maxFileSizeBytes)}).`
    );
  }
  if (newLineCount > limits.maxLinesPerFile) {
    throw new LimitError(
      'MAX_LINES',
      `File exceeds maximum line count (${newLineCount.toLocaleString()} > ${limits.maxLinesPerFile.toLocaleString()} lines).`
    );
  }
  const projectedTotal = currentProjectBytes - previousFileBytes + newSizeBytes;
  if (projectedTotal > limits.maxProjectSizeBytes) {
    throw new LimitError(
      'MAX_PROJECT_SIZE',
      `Project size limit reached (${formatBytes(projectedTotal)} > ${formatBytes(limits.maxProjectSizeBytes)}).`
    );
  }
}

export function validateNewFolderLimits(usage: ProjectUsage, limits: ResourceLimits): void {
  if (usage.folderCount >= limits.maxFoldersPerProject) {
    throw new LimitError(
      'MAX_FOLDERS',
      `Folder limit reached (${usage.folderCount}/${limits.maxFoldersPerProject} folders).`
    );
  }
}
