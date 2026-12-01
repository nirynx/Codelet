import type { LanguageId } from './language';

export interface Project {
  id: string;
  name: string;
  language: LanguageId;
  entryFile: string;
  createdAt: number;
  updatedAt: number;
}

export interface VfsFolder {
  id: string;
  projectId: string;
  path: string; // e.g. "src" or "src/utils"
  name: string;
  parentPath: string; // "" for root
  createdAt: number;
}

export interface VfsFile {
  id: string;
  projectId: string;
  path: string; // e.g. "main.py" or "src/helper.py"
  name: string;
  parentPath: string; // "" for root
  content: string;
  sizeBytes: number;
  lineCount: number;
  updatedAt: number;
}

export interface ResourceLimits {
  maxFilesPerProject: number;
  maxFoldersPerProject: number;
  maxFileSizeBytes: number;
  maxProjectSizeBytes: number;
  maxLinesPerFile: number;
  maxOpenTabs: number;
  maxRunningPrograms: number;
}

export const DEFAULT_LIMITS: ResourceLimits = {
  maxFilesPerProject: 30,
  maxFoldersPerProject: 10,
  maxFileSizeBytes: 100 * 1024, // 100 KB
  maxProjectSizeBytes: 1024 * 1024, // 1 MB
  maxLinesPerFile: 5000,
  maxOpenTabs: 8,
  maxRunningPrograms: 1,
};

export interface LimitRange {
  min: number;
  max: number;
}

export const LIMIT_RANGES: Record<keyof ResourceLimits, LimitRange> = {
  maxFilesPerProject: { min: 5, max: 100 },
  maxFoldersPerProject: { min: 2, max: 30 },
  maxFileSizeBytes: { min: 10 * 1024, max: 512 * 1024 },
  maxProjectSizeBytes: { min: 100 * 1024, max: 5 * 1024 * 1024 },
  maxLinesPerFile: { min: 200, max: 20000 },
  maxOpenTabs: { min: 2, max: 16 },
  maxRunningPrograms: { min: 1, max: 1 },
};

export interface ProjectUsage {
  fileCount: number;
  folderCount: number;
  totalBytes: number;
}
