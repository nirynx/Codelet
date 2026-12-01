import { dbDelete, dbGet, dbGetAll, dbGetAllByIndex, dbPut } from '../storage/db';
import { LANGUAGES, isSupportedFilename, type LanguageId } from '../types/language';
import type { FileSyncMap } from '../types/runtime';
import type { Project, ProjectUsage, ResourceLimits, VfsFile, VfsFolder } from '../types/vfs';
import {
  LimitError,
  countLines,
  getUtf8ByteLength,
  validateFileContentLimits,
  validateNewFileLimits,
  validateNewFolderLimits,
} from './limits';

export function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  if (!cleaned) return '';
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new LimitError('INVALID_NAME', `Invalid path segment: "${part}"`);
    }
    if (/[<>:"|?*\x00-\x1f]/.test(part)) {
      throw new LimitError('INVALID_NAME', `Name contains invalid characters: "${part}"`);
    }
  }
  return parts.join('/');
}

export function splitParentAndName(normalizedPath: string): { parentPath: string; name: string } {
  const idx = normalizedPath.lastIndexOf('/');
  if (idx === -1) {
    return { parentPath: '', name: normalizedPath };
  }
  return {
    parentPath: normalizedPath.slice(0, idx),
    name: normalizedPath.slice(idx + 1),
  };
}

export class VfsManager {
  async listProjects(): Promise<Project[]> {
    const projects = await dbGetAll<Project>('projects');
    return projects.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async getProject(projectId: string): Promise<Project | undefined> {
    return dbGet<Project>('projects', projectId);
  }

  async createProject(
    name: string,
    language: LanguageId,
    limits: ResourceLimits
  ): Promise<{ project: Project; files: VfsFile[]; folders: VfsFolder[] }> {
    const trimmedName = name.trim() || 'Untitled';
    const langDef = LANGUAGES[language];
    const now = Date.now();
    const project: Project = {
      id: crypto.randomUUID(),
      name: trimmedName,
      language,
      entryFile: langDef.defaultEntryFile,
      createdAt: now,
      updatedAt: now,
    };

    await dbPut('projects', project);

    const createdFiles: VfsFile[] = [];
    for (const [filePath, content] of Object.entries(langDef.starterFiles)) {
      const file = await this.createFile(project.id, filePath, content, limits);
      createdFiles.push(file);
    }

    return { project, files: createdFiles, folders: [] };
  }

  async ensureDefaultProject(defaultLanguage: LanguageId, limits: ResourceLimits): Promise<Project> {
    const existing = await this.listProjects();
    if (existing.length > 0) {
      return existing[0];
    }
    const { project } = await this.createProject('playground', defaultLanguage, limits);
    return project;
  }

  async updateProject(project: Project): Promise<void> {
    project.updatedAt = Date.now();
    await dbPut('projects', project);
  }

  async deleteProject(projectId: string): Promise<void> {
    const [files, folders] = await Promise.all([
      this.listFiles(projectId),
      this.listFolders(projectId),
    ]);
    await Promise.all([
      ...files.map((f) => dbDelete('files', f.id)),
      ...folders.map((d) => dbDelete('folders', d.id)),
      dbDelete('projects', projectId),
    ]);
  }

  async listFiles(projectId: string): Promise<VfsFile[]> {
    const files = await dbGetAllByIndex<VfsFile>('files', 'by_project', projectId);
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  async listFolders(projectId: string): Promise<VfsFolder[]> {
    const folders = await dbGetAllByIndex<VfsFolder>('folders', 'by_project', projectId);
    return folders.sort((a, b) => a.path.localeCompare(b.path));
  }

  async getProjectUsage(projectId: string): Promise<ProjectUsage> {
    const [files, folders] = await Promise.all([
      this.listFiles(projectId),
      this.listFolders(projectId),
    ]);
    let totalBytes = 0;
    for (const f of files) {
      totalBytes += f.sizeBytes;
    }
    return {
      fileCount: files.length,
      folderCount: folders.length,
      totalBytes,
    };
  }

  async createFolder(
    projectId: string,
    rawPath: string,
    limits: ResourceLimits
  ): Promise<VfsFolder> {
    const path = normalizePath(rawPath);
    if (!path) {
      throw new LimitError('INVALID_NAME', 'Folder name cannot be empty.');
    }

    const [folders, files, usage] = await Promise.all([
      this.listFolders(projectId),
      this.listFiles(projectId),
      this.getProjectUsage(projectId),
    ]);

    if (folders.some((f) => f.path === path) || files.some((f) => f.path === path)) {
      throw new LimitError('INVALID_NAME', `An item named "${path}" already exists.`);
    }

    validateNewFolderLimits(usage, limits);

    const { parentPath, name } = splitParentAndName(path);
    if (parentPath && !folders.some((f) => f.path === parentPath)) {
      await this.createFolder(projectId, parentPath, limits);
    }

    const folder: VfsFolder = {
      id: crypto.randomUUID(),
      projectId,
      path,
      name,
      parentPath,
      createdAt: Date.now(),
    };
    await dbPut('folders', folder);
    return folder;
  }

  async createFile(
    projectId: string,
    rawPath: string,
    content: string,
    limits: ResourceLimits
  ): Promise<VfsFile> {
    const path = normalizePath(rawPath);
    if (!path) {
      throw new LimitError('INVALID_NAME', 'File name cannot be empty.');
    }
    if (!isSupportedFilename(path)) {
      throw new LimitError(
        'UNSUPPORTED_EXT',
        `Unsupported file extension for "${path}". Supported: .js, .mjs, .py, .cpp, .h, .hpp, .java, .txt, .json, .csv, .md`
      );
    }

    const [files, folders, usage] = await Promise.all([
      this.listFiles(projectId),
      this.listFolders(projectId),
      this.getProjectUsage(projectId),
    ]);

    if (files.some((f) => f.path === path) || folders.some((d) => d.path === path)) {
      throw new LimitError('INVALID_NAME', `An item named "${path}" already exists.`);
    }

    const { sizeBytes, lineCount } = validateNewFileLimits(usage, content, limits);
    const { parentPath, name } = splitParentAndName(path);

    if (parentPath && !folders.some((d) => d.path === parentPath)) {
      await this.createFolder(projectId, parentPath, limits);
    }

    const file: VfsFile = {
      id: crypto.randomUUID(),
      projectId,
      path,
      name,
      parentPath,
      content,
      sizeBytes,
      lineCount,
      updatedAt: Date.now(),
    };

    await dbPut('files', file);
    return file;
  }

  async updateFileContent(
    fileId: string,
    content: string,
    limits: ResourceLimits
  ): Promise<VfsFile> {
    const existing = await dbGet<VfsFile>('files', fileId);
    if (!existing) {
      throw new Error(`File not found: ${fileId}`);
    }

    const usage = await this.getProjectUsage(existing.projectId);
    const sizeBytes = getUtf8ByteLength(content);
    const lineCount = countLines(content);

    validateFileContentLimits(
      sizeBytes,
      lineCount,
      existing.sizeBytes,
      usage.totalBytes,
      limits
    );

    const updated: VfsFile = {
      ...existing,
      content,
      sizeBytes,
      lineCount,
      updatedAt: Date.now(),
    };
    await dbPut('files', updated);
    return updated;
  }

  async renameFile(fileId: string, rawNewPath: string): Promise<VfsFile> {
    const existing = await dbGet<VfsFile>('files', fileId);
    if (!existing) {
      throw new Error(`File not found: ${fileId}`);
    }

    const newPath = normalizePath(rawNewPath);
    if (!newPath) {
      throw new LimitError('INVALID_NAME', 'File name cannot be empty.');
    }
    if (!isSupportedFilename(newPath)) {
      throw new LimitError('UNSUPPORTED_EXT', `Unsupported file extension for "${newPath}".`);
    }
    if (newPath === existing.path) return existing;

    const [files, folders] = await Promise.all([
      this.listFiles(existing.projectId),
      this.listFolders(existing.projectId),
    ]);

    if (files.some((f) => f.path === newPath) || folders.some((d) => d.path === newPath)) {
      throw new LimitError('INVALID_NAME', `An item named "${newPath}" already exists.`);
    }

    const { parentPath, name } = splitParentAndName(newPath);
    const updated: VfsFile = {
      ...existing,
      path: newPath,
      name,
      parentPath,
      updatedAt: Date.now(),
    };
    await dbPut('files', updated);
    return updated;
  }

  async renameFolder(folderId: string, rawNewPath: string): Promise<void> {
    const existing = await dbGet<VfsFolder>('folders', folderId);
    if (!existing) {
      throw new Error(`Folder not found: ${folderId}`);
    }

    const newPath = normalizePath(rawNewPath);
    if (!newPath) {
      throw new LimitError('INVALID_NAME', 'Folder name cannot be empty.');
    }
    if (newPath === existing.path) return;
    if (newPath.startsWith(existing.path + '/')) {
      throw new LimitError('INVALID_NAME', 'Cannot move a folder into itself.');
    }

    const [files, folders] = await Promise.all([
      this.listFiles(existing.projectId),
      this.listFolders(existing.projectId),
    ]);

    if (files.some((f) => f.path === newPath) || folders.some((d) => d.path === newPath)) {
      throw new LimitError('INVALID_NAME', `An item named "${newPath}" already exists.`);
    }

    const oldPrefix = existing.path + '/';
    const newPrefix = newPath + '/';

    const { parentPath, name } = splitParentAndName(newPath);
    await dbPut('folders', {
      ...existing,
      path: newPath,
      name,
      parentPath,
    });

    for (const sub of folders) {
      if (sub.path.startsWith(oldPrefix)) {
        const subNewPath = newPrefix + sub.path.slice(oldPrefix.length);
        const split = splitParentAndName(subNewPath);
        await dbPut('folders', {
          ...sub,
          path: subNewPath,
          name: split.name,
          parentPath: split.parentPath,
        });
      }
    }

    for (const file of files) {
      if (file.path.startsWith(oldPrefix)) {
        const fileNewPath = newPrefix + file.path.slice(oldPrefix.length);
        const split = splitParentAndName(fileNewPath);
        await dbPut('files', {
          ...file,
          path: fileNewPath,
          name: split.name,
          parentPath: split.parentPath,
          updatedAt: Date.now(),
        });
      }
    }
  }

  async deleteFile(fileId: string): Promise<void> {
    await dbDelete('files', fileId);
  }

  async deleteFolder(folderId: string): Promise<string[]> {
    const existing = await dbGet<VfsFolder>('folders', folderId);
    if (!existing) return [];

    const [files, folders] = await Promise.all([
      this.listFiles(existing.projectId),
      this.listFolders(existing.projectId),
    ]);

    const prefix = existing.path + '/';
    const deletedFileIds: string[] = [];

    for (const f of files) {
      if (f.path.startsWith(prefix)) {
        deletedFileIds.push(f.id);
        await dbDelete('files', f.id);
      }
    }
    for (const d of folders) {
      if (d.id === folderId || d.path.startsWith(prefix)) {
        await dbDelete('folders', d.id);
      }
    }
    return deletedFileIds;
  }

  async exportProjectFiles(projectId: string): Promise<FileSyncMap> {
    const files = await this.listFiles(projectId);
    const map: FileSyncMap = {};
    for (const file of files) {
      map[file.path] = file.content;
    }
    return map;
  }

  async applyRuntimeFileChanges(
    projectId: string,
    updatedFiles: FileSyncMap | undefined,
    deletedFiles: string[] | undefined,
    limits: ResourceLimits
  ): Promise<{ changed: boolean; warnings: string[] }> {
    const warnings: string[] = [];
    let changed = false;

    const existingFiles = await this.listFiles(projectId);
    const byPath = new Map(existingFiles.map((f) => [f.path, f]));

    if (deletedFiles && deletedFiles.length > 0) {
      for (const relPath of deletedFiles) {
        const target = byPath.get(relPath);
        if (target) {
          await this.deleteFile(target.id);
          byPath.delete(relPath);
          changed = true;
        }
      }
    }

    if (updatedFiles) {
      for (const [rawPath, content] of Object.entries(updatedFiles)) {
        let normPath: string;
        try {
          normPath = normalizePath(rawPath);
        } catch {
          continue;
        }
        if (!normPath) continue;

        const existing = byPath.get(normPath);
        if (existing) {
          if (existing.content !== content) {
            try {
              const updated = await this.updateFileContent(existing.id, content, limits);
              byPath.set(normPath, updated);
              changed = true;
            } catch (err) {
              warnings.push(`Could not sync "${normPath}": ${(err as Error).message}`);
            }
          }
        } else {
          // Only create if extension is supported (or allow .txt fallback? Enforce supported extensions)
          if (!isSupportedFilename(normPath)) {
            warnings.push(`Skipped runtime file "${normPath}" (unsupported extension).`);
            continue;
          }
          try {
            const created = await this.createFile(projectId, normPath, content, limits);
            byPath.set(normPath, created);
            changed = true;
          } catch (err) {
            warnings.push(`Could not save runtime file "${normPath}": ${(err as Error).message}`);
          }
        }
      }
    }

    return { changed, warnings };
  }
}
