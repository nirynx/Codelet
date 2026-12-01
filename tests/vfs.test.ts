import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, dbClearAll } from '../src/storage/db';
import { loadSettings, saveSettings } from '../src/storage/settings-store';
import { DEFAULT_SETTINGS } from '../src/types/settings';
import { DEFAULT_LIMITS } from '../src/types/vfs';
import { LimitError } from '../src/vfs/limits';
import { VfsManager } from '../src/vfs/vfs-manager';

describe('VfsManager & IndexedDB Persistence', () => {
  let vfs: VfsManager;

  beforeEach(async () => {
    await dbClearAll();
    vfs = new VfsManager();
  });

  it('creates a project with starter files and persists across DB reopen', async () => {
    const { project, files } = await vfs.createProject('test-proj', 'python', DEFAULT_LIMITS);
    expect(project.name).toBe('test-proj');
    expect(files.length).toBe(1);
    expect(files[0].path).toBe('main.py');

    // Simulate browser restart by closing and reopening IndexedDB
    await closeDatabase();
    const vfsAfterRestart = new VfsManager();
    const projects = await vfsAfterRestart.listProjects();
    expect(projects).toHaveLength(1);
    expect(projects[0].id).toBe(project.id);

    const restoredFiles = await vfsAfterRestart.listFiles(project.id);
    expect(restoredFiles).toHaveLength(1);
    expect(restoredFiles[0].content).toContain('fibonacci');
  });

  it('creates folders, nested files, renames, and deletes', async () => {
    const { project } = await vfs.createProject('cpp-proj', 'cpp', DEFAULT_LIMITS);
    const folder = await vfs.createFolder(project.id, 'src/utils', DEFAULT_LIMITS);
    expect(folder.path).toBe('src/utils');

    const helper = await vfs.createFile(
      project.id,
      'src/utils/math.hpp',
      '#pragma once\nint add(int a, int b);\n',
      DEFAULT_LIMITS
    );
    expect(helper.parentPath).toBe('src/utils');

    const renamed = await vfs.renameFile(helper.id, 'src/utils/calc.hpp');
    expect(renamed.path).toBe('src/utils/calc.hpp');

    await vfs.renameFolder(folder.id, 'src/helpers');
    const files = await vfs.listFiles(project.id);
    expect(files.some((f) => f.path === 'src/helpers/calc.hpp')).toBe(true);

    const deletedIds = await vfs.deleteFolder(folder.id);
    expect(deletedIds).toContain(helper.id);
    const remaining = await vfs.listFiles(project.id);
    expect(remaining.some((f) => f.path === 'src/helpers/calc.hpp')).toBe(false);
  });

  it('enforces resource limits and rejects path traversal / unsupported extensions', async () => {
    const tightLimits = {
      ...DEFAULT_LIMITS,
      maxFilesPerProject: 2,
      maxFoldersPerProject: 2,
      maxFileSizeBytes: 50,
      maxProjectSizeBytes: 80,
      maxLinesPerFile: 5,
    };

    const { project } = await vfs.createProject('tight', 'javascript', {
      ...DEFAULT_LIMITS,
    });
    // Replace main.js with small content
    const [mainFile] = await vfs.listFiles(project.id);
    await vfs.updateFileContent(mainFile.id, 'console.log(1);', tightLimits);

    // Oversized file
    await expect(
      vfs.createFile(project.id, 'big.js', 'x'.repeat(60), tightLimits)
    ).rejects.toThrow(LimitError);

    // Too many lines
    await expect(
      vfs.createFile(project.id, 'lines.js', 'a\nb\nc\nd\ne\nf', tightLimits)
    ).rejects.toThrow(LimitError);

    // Unsupported extension
    await expect(
      vfs.createFile(project.id, 'malware.exe', 'nope', tightLimits)
    ).rejects.toThrow(LimitError);

    // Path traversal
    await expect(
      vfs.createFile(project.id, '../escape.js', 'nope', tightLimits)
    ).rejects.toThrow(LimitError);

    // Max files
    await vfs.createFile(project.id, 'two.js', 'const x = 1;', tightLimits);
    await expect(
      vfs.createFile(project.id, 'three.js', 'const y = 2;', tightLimits)
    ).rejects.toThrow(LimitError);
  });

  it('syncs runtime file changes back to VFS', async () => {
    const { project } = await vfs.createProject('sync-test', 'python', DEFAULT_LIMITS);
    const res = await vfs.applyRuntimeFileChanges(
      project.id,
      { 'out.txt': 'hello from runtime\n' },
      [],
      DEFAULT_LIMITS
    );
    expect(res.changed).toBe(true);
    const files = await vfs.listFiles(project.id);
    expect(files.find((f) => f.path === 'out.txt')?.content).toBe('hello from runtime\n');
  });

  it('persists and clamps settings', async () => {
    const saved = await saveSettings({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      executionTimeoutMs: 9999999, // should clamp to 60000
      editorFontSize: 4, // should clamp to 11
    });
    expect(saved.theme).toBe('light');
    expect(saved.executionTimeoutMs).toBe(60000);
    expect(saved.editorFontSize).toBe(11);

    const loaded = await loadSettings();
    expect(loaded.theme).toBe('light');
    expect(loaded.executionTimeoutMs).toBe(60000);
  });
});
