import type { LanguageId } from './language';
import { DEFAULT_LIMITS, type ResourceLimits } from './vfs';

export type ThemeMode = 'dark' | 'light';

export interface AppSettings {
  theme: ThemeMode;
  defaultLanguage: LanguageId;
  executionTimeoutMs: number;
  maxOutputBytes: number;
  autosaveEnabled: boolean;
  autosaveDelayMs: number;
  editorFontSize: number;
  tabSize: number;
  limits: ResourceLimits;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  defaultLanguage: 'javascript',
  executionTimeoutMs: 10000, // 10 seconds
  maxOutputBytes: 256 * 1024, // 256 KB
  autosaveEnabled: true,
  autosaveDelayMs: 500,
  editorFontSize: 13,
  tabSize: 2,
  limits: { ...DEFAULT_LIMITS },
};

export const SETTINGS_RANGES = {
  executionTimeoutMs: { min: 1000, max: 60000 },
  maxOutputBytes: { min: 16 * 1024, max: 2 * 1024 * 1024 },
  autosaveDelayMs: { min: 200, max: 5000 },
  editorFontSize: { min: 11, max: 20 },
  tabSize: { min: 2, max: 8 },
} as const;
