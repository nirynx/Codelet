import { dbGet, dbPut } from '../storage/db';
import { DEFAULT_SETTINGS, SETTINGS_RANGES, type AppSettings } from '../types/settings';
import { clampLimits } from '../vfs/limits';

const SETTINGS_KEY = 'app_settings';

interface SettingsRecord {
  key: string;
  value: AppSettings;
}

function clampNumber(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(val)));
}

export function sanitizeSettings(raw: Partial<AppSettings> | undefined): AppSettings {
  if (!raw) return { ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits } };

  return {
    theme: raw.theme === 'light' ? 'light' : 'dark',
    defaultLanguage:
      raw.defaultLanguage === 'python' ||
      raw.defaultLanguage === 'cpp' ||
      raw.defaultLanguage === 'java' ||
      raw.defaultLanguage === 'javascript'
        ? raw.defaultLanguage
        : DEFAULT_SETTINGS.defaultLanguage,
    executionTimeoutMs: clampNumber(
      raw.executionTimeoutMs ?? DEFAULT_SETTINGS.executionTimeoutMs,
      SETTINGS_RANGES.executionTimeoutMs.min,
      SETTINGS_RANGES.executionTimeoutMs.max
    ),
    maxOutputBytes: clampNumber(
      raw.maxOutputBytes ?? DEFAULT_SETTINGS.maxOutputBytes,
      SETTINGS_RANGES.maxOutputBytes.min,
      SETTINGS_RANGES.maxOutputBytes.max
    ),
    autosaveEnabled:
      typeof raw.autosaveEnabled === 'boolean'
        ? raw.autosaveEnabled
        : DEFAULT_SETTINGS.autosaveEnabled,
    autosaveDelayMs: clampNumber(
      raw.autosaveDelayMs ?? DEFAULT_SETTINGS.autosaveDelayMs,
      SETTINGS_RANGES.autosaveDelayMs.min,
      SETTINGS_RANGES.autosaveDelayMs.max
    ),
    editorFontSize: clampNumber(
      raw.editorFontSize ?? DEFAULT_SETTINGS.editorFontSize,
      SETTINGS_RANGES.editorFontSize.min,
      SETTINGS_RANGES.editorFontSize.max
    ),
    tabSize: clampNumber(
      raw.tabSize ?? DEFAULT_SETTINGS.tabSize,
      SETTINGS_RANGES.tabSize.min,
      SETTINGS_RANGES.tabSize.max
    ),
    limits: clampLimits(raw.limits ?? {}, DEFAULT_SETTINGS.limits),
  };
}

export async function loadSettings(): Promise<AppSettings> {
  const record = await dbGet<SettingsRecord>('settings', SETTINGS_KEY);
  return sanitizeSettings(record?.value);
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  const sanitized = sanitizeSettings(settings);
  await dbPut<SettingsRecord>('settings', { key: SETTINGS_KEY, value: sanitized });
  return sanitized;
}
