import { EditorManager } from '../editor/editor-manager';
import { CppAdapter } from '../runtimes/adapters/cpp-adapter';
import { JavaAdapter } from '../runtimes/adapters/java-adapter';
import { JavaScriptAdapter } from '../runtimes/adapters/javascript-adapter';
import { PythonAdapter } from '../runtimes/adapters/python-adapter';
import { RuntimeManager } from '../runtimes/runtime-manager';
import { SandboxBridge } from '../runtimes/sandbox-bridge';
import { dbClearAll } from '../storage/db';
import { loadSettings, saveSettings } from '../storage/settings-store';
import { LANGUAGES, type LanguageId } from '../types/language';
import type { ExecutionResult, OutputChunk } from '../types/runtime';
import { DEFAULT_SETTINGS, type AppSettings } from '../types/settings';
import type { Project, VfsFile, VfsFolder } from '../types/vfs';
import { formatBytes } from '../vfs/limits';
import { VfsManager } from '../vfs/vfs-manager';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

class CodeletApp {
  private vfs = new VfsManager();
  private settings: AppSettings = { ...DEFAULT_SETTINGS };
  private editor!: EditorManager;
  private runtimeManager = new RuntimeManager();
  private sandboxBridge!: SandboxBridge;

  private projects: Project[] = [];
  private activeProject: Project | null = null;
  private files: VfsFile[] = [];
  private folders: VfsFolder[] = [];
  private expandedFolders = new Set<string>();
  private openTabIds: string[] = [];
  private activeFileId: string | null = null;

  private saveTimers = new Map<string, number>();
  private pendingContents = new Map<string, string>();
  private toastTimer: number | null = null;

  async init(): Promise<void> {
    this.settings = await loadSettings();
    this.applyTheme(this.settings.theme);

    const sandboxFrame = $<HTMLIFrameElement>('sandbox-frame');
    this.sandboxBridge = new SandboxBridge(sandboxFrame);

    this.runtimeManager.register(new JavaScriptAdapter(this.sandboxBridge));
    this.runtimeManager.register(new PythonAdapter());
    this.runtimeManager.register(new CppAdapter());
    this.runtimeManager.register(new JavaAdapter(this.sandboxBridge));

    this.editor = new EditorManager({
      parent: $('editor-container'),
      theme: this.settings.theme,
      fontSize: this.settings.editorFontSize,
      tabSize: this.settings.tabSize,
      onContentChange: (fileId, content) => this.handleEditorChange(fileId, content),
      onRunShortcut: () => void this.runActiveProject(),
    });

    this.bindEvents();
    this.initResizers();

    await this.loadProjectsAndOpen();
  }

  private applyTheme(theme: 'dark' | 'light'): void {
    document.documentElement.setAttribute('data-theme', theme);
  }

  private showToast(message: string, isError = false): void {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.remove('hidden');
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      toast.classList.add('hidden');
    }, 4000);
  }

  private setSaveState(state: 'saved' | 'saving' | 'error', label?: string): void {
    const el = $('save-indicator');
    el.setAttribute('data-state', state);
    el.textContent = label ?? (state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving...' : 'Error');
  }

  private async loadProjectsAndOpen(preferredProjectId?: string): Promise<void> {
    const defaultProj = await this.vfs.ensureDefaultProject(
      this.settings.defaultLanguage,
      this.settings.limits
    );
    this.projects = await this.vfs.listProjects();
    const target =
      (preferredProjectId && this.projects.find((p) => p.id === preferredProjectId)) ||
      this.projects[0] ||
      defaultProj;

    this.renderProjectSelect(target.id);
    await this.openProject(target);
  }

  private renderProjectSelect(activeId: string): void {
    const select = $<HTMLSelectElement>('project-select');
    select.innerHTML = '';
    for (const p of this.projects) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === activeId) opt.selected = true;
      select.appendChild(opt);
    }
  }

  private async openProject(project: Project): Promise<void> {
    await this.flushAllPendingSaves();
    this.activeProject = project;
    this.openTabIds = [];
    this.activeFileId = null;
    this.editor.clearCache();

    $<HTMLSelectElement>('language-select').value = project.language;
    await this.refreshProjectTree();

    // Open entry file or first file
    const entry =
      this.files.find((f) => f.path === project.entryFile) || this.files[0];
    if (entry) {
      this.openFileInTab(entry.id);
    } else {
      this.renderTabs();
      this.updateEditorEmptyState();
    }
  }

  private async refreshProjectTree(): Promise<void> {
    if (!this.activeProject) return;
    const [files, folders, usage] = await Promise.all([
      this.vfs.listFiles(this.activeProject.id),
      this.vfs.listFolders(this.activeProject.id),
      this.vfs.getProjectUsage(this.activeProject.id),
    ]);
    this.files = files;
    this.folders = folders;

    this.renderEntrySelect();
    this.renderFileTree();
    $('usage-bar').textContent =
      `${usage.fileCount}/${this.settings.limits.maxFilesPerProject} files · ` +
      `${formatBytes(usage.totalBytes)} / ${formatBytes(this.settings.limits.maxProjectSizeBytes)}`;
  }

  private renderEntrySelect(): void {
    if (!this.activeProject) return;
    const select = $<HTMLSelectElement>('entry-select');
    select.innerHTML = '';

    const runnableExts = LANGUAGES[this.activeProject.language].extensions;
    const candidates = this.files.filter((f) =>
      runnableExts.some((ext) => f.path.toLowerCase().endsWith(ext))
    );
    const list = candidates.length > 0 ? candidates : this.files;

    for (const f of list) {
      const opt = document.createElement('option');
      opt.value = f.path;
      opt.textContent = f.path;
      if (f.path === this.activeProject.entryFile) opt.selected = true;
      select.appendChild(opt);
    }

    if (list.length > 0 && !list.some((f) => f.path === this.activeProject!.entryFile)) {
      this.activeProject.entryFile = list[0].path;
      select.value = list[0].path;
      void this.vfs.updateProject(this.activeProject);
    }
  }

  private renderFileTree(): void {
    const container = $('file-tree');
    container.innerHTML = '';

    const renderLevel = (parentPath: string, depth: number) => {
      const childFolders = this.folders.filter((d) => d.parentPath === parentPath);
      const childFiles = this.files.filter((f) => f.parentPath === parentPath);

      for (const folder of childFolders) {
        const isExpanded = this.expandedFolders.has(folder.path);
        const row = document.createElement('div');
        row.className = 'tree-row';
        row.style.paddingLeft = `${8 + depth * 12}px`;

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.innerHTML = `<span class="tree-icon">${isExpanded ? '▾' : '▸'}</span>`;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = folder.name;
        label.appendChild(nameSpan);

        const actions = document.createElement('span');
        actions.className = 'tree-row-actions';
        actions.appendChild(
          this.makeTreeAction('+', 'New file in folder', (e) => {
            e.stopPropagation();
            void this.promptNewFile(folder.path);
          })
        );
        actions.appendChild(
          this.makeTreeAction('✎', 'Rename folder', (e) => {
            e.stopPropagation();
            void this.promptRenameFolder(folder);
          })
        );
        actions.appendChild(
          this.makeTreeAction('×', 'Delete folder', (e) => {
            e.stopPropagation();
            void this.confirmDeleteFolder(folder);
          }, true)
        );

        row.appendChild(label);
        row.appendChild(actions);
        row.addEventListener('click', () => {
          if (isExpanded) this.expandedFolders.delete(folder.path);
          else this.expandedFolders.add(folder.path);
          this.renderFileTree();
        });
        container.appendChild(row);

        if (isExpanded) {
          renderLevel(folder.path, depth + 1);
        }
      }

      for (const file of childFiles) {
        const row = document.createElement('div');
        row.className = `tree-row${file.id === this.activeFileId ? ' active' : ''}`;
        row.style.paddingLeft = `${8 + depth * 12}px`;

        const label = document.createElement('span');
        label.className = 'tree-label';
        label.innerHTML = `<span class="tree-icon">·</span>`;
        const nameSpan = document.createElement('span');
        nameSpan.textContent = file.name;
        label.appendChild(nameSpan);

        const actions = document.createElement('span');
        actions.className = 'tree-row-actions';
        actions.appendChild(
          this.makeTreeAction('✎', 'Rename file', (e) => {
            e.stopPropagation();
            void this.promptRenameFile(file);
          })
        );
        actions.appendChild(
          this.makeTreeAction('×', 'Delete file', (e) => {
            e.stopPropagation();
            void this.confirmDeleteFile(file);
          }, true)
        );

        row.appendChild(label);
        row.appendChild(actions);
        row.addEventListener('click', () => this.openFileInTab(file.id));
        container.appendChild(row);
      }
    };

    renderLevel('', 0);
  }

  private makeTreeAction(
    text: string,
    title: string,
    onClick: (e: MouseEvent) => void,
    isDanger = false
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = `tree-action-btn${isDanger ? ' del' : ''}`;
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private openFileInTab(fileId: string): void {
    const file = this.files.find((f) => f.id === fileId);
    if (!file) return;

    if (!this.openTabIds.includes(fileId)) {
      if (this.openTabIds.length >= this.settings.limits.maxOpenTabs) {
        this.showToast(
          `Tab limit reached (${this.settings.limits.maxOpenTabs} open tabs). Close a tab first.`,
          true
        );
        return;
      }
      this.openTabIds.push(fileId);
    }

    this.activeFileId = fileId;
    this.editor.openFile(file.id, file.path, file.content);
    this.updateEditorEmptyState();
    this.renderTabs();
    this.renderFileTree();
  }

  private closeTab(fileId: string): void {
    const idx = this.openTabIds.indexOf(fileId);
    if (idx === -1) return;

    void this.flushFileSave(fileId);
    this.openTabIds.splice(idx, 1);

    if (this.activeFileId === fileId) {
      const nextId = this.openTabIds[idx] ?? this.openTabIds[idx - 1] ?? null;
      this.activeFileId = nextId;
      if (nextId) {
        const nextFile = this.files.find((f) => f.id === nextId);
        if (nextFile) {
          this.editor.openFile(nextFile.id, nextFile.path, nextFile.content);
        }
      }
    }

    this.updateEditorEmptyState();
    this.renderTabs();
    this.renderFileTree();
  }

  private renderTabs(): void {
    const bar = $('tabs-bar');
    bar.innerHTML = '';

    for (const id of this.openTabIds) {
      const file = this.files.find((f) => f.id === id);
      if (!file) continue;

      const tab = document.createElement('div');
      tab.className = `tab-item${id === this.activeFileId ? ' active' : ''}`;
      tab.setAttribute('role', 'tab');
      tab.title = file.path;

      const label = document.createElement('span');
      label.textContent = file.name;

      const closeBtn = document.createElement('button');
      closeBtn.className = 'tab-close';
      closeBtn.textContent = '×';
      closeBtn.title = 'Close tab';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeTab(id);
      });

      tab.appendChild(label);
      tab.appendChild(closeBtn);
      tab.addEventListener('click', () => this.openFileInTab(id));
      bar.appendChild(tab);
    }
  }

  private updateEditorEmptyState(): void {
    const hasFile = this.activeFileId !== null && this.files.some((f) => f.id === this.activeFileId);
    $('editor-empty').classList.toggle('hidden', hasFile);
    $('editor-container').classList.toggle('hidden', !hasFile);
  }

  private handleEditorChange(fileId: string, content: string): void {
    const file = this.files.find((f) => f.id === fileId);
    if (file) {
      file.content = content;
    }
    this.pendingContents.set(fileId, content);

    const prevTimer = this.saveTimers.get(fileId);
    if (prevTimer !== undefined) clearTimeout(prevTimer);

    if (!this.settings.autosaveEnabled) {
      this.setSaveState('saving', 'Unsaved');
      return;
    }

    this.setSaveState('saving');
    const timer = window.setTimeout(() => {
      void this.flushFileSave(fileId);
    }, this.settings.autosaveDelayMs);
    this.saveTimers.set(fileId, timer);
  }

  private async flushFileSave(fileId: string): Promise<void> {
    const timer = this.saveTimers.get(fileId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.saveTimers.delete(fileId);
    }
    const content = this.pendingContents.get(fileId);
    if (content === undefined) return;
    this.pendingContents.delete(fileId);

    try {
      const updated = await this.vfs.updateFileContent(fileId, content, this.settings.limits);
      const idx = this.files.findIndex((f) => f.id === fileId);
      if (idx !== -1) this.files[idx] = updated;
      this.setSaveState('saved');
      const usage = await this.vfs.getProjectUsage(updated.projectId);
      $('usage-bar').textContent =
        `${usage.fileCount}/${this.settings.limits.maxFilesPerProject} files · ` +
        `${formatBytes(usage.totalBytes)} / ${formatBytes(this.settings.limits.maxProjectSizeBytes)}`;
    } catch (err) {
      this.setSaveState('error', 'Limit exceeded');
      this.showToast((err as Error).message, true);
    }
  }

  private async flushAllPendingSaves(): Promise<void> {
    const ids = Array.from(this.pendingContents.keys());
    for (const id of ids) {
      await this.flushFileSave(id);
    }
  }

  private clearConsole(): void {
    $('console-output').innerHTML = '';
    $('timing-bar').textContent = '';
    const badge = $('exit-badge');
    badge.classList.add('hidden');
    badge.textContent = '';
  }

  private appendConsoleChunk(chunk: OutputChunk): void {
    const out = $('console-output');
    const span = document.createElement('span');
    span.className = `out-${chunk.stream}`;
    span.textContent = chunk.text;
    out.appendChild(span);
    out.scrollTop = out.scrollHeight;
  }

  private renderExecutionSummary(result: ExecutionResult): void {
    const t = result.timings;
    const parts: string[] = [];
    if (t.coldStart) parts.push('COLD');
    else parts.push('WARM');
    if (t.initMs > 0) parts.push(`init ${t.initMs.toFixed(0)}ms`);
    if (t.compileMs > 0) parts.push(`compile ${t.compileMs.toFixed(0)}ms`);
    parts.push(`run ${t.runMs.toFixed(1)}ms`);
    parts.push(`total ${t.totalMs.toFixed(0)}ms`);
    $('timing-bar').textContent = parts.join(' · ');

    const badge = $('exit-badge');
    badge.classList.remove('hidden', 'ok', 'err');
    if (result.cancelled) {
      badge.classList.add('err');
      badge.textContent = 'CANCELLED';
    } else if (result.timedOut) {
      badge.classList.add('err');
      badge.textContent = 'TIMEOUT';
    } else if (result.ok) {
      badge.classList.add('ok');
      badge.textContent = `EXIT ${result.exitCode}`;
    } else {
      badge.classList.add('err');
      badge.textContent = `EXIT ${result.exitCode}`;
    }
  }

  private async runActiveProject(): Promise<void> {
    if (!this.activeProject) return;
    if (this.runtimeManager.isRunning()) {
      this.showToast('A program is already running. Stop it first.', true);
      return;
    }

    await this.flushAllPendingSaves();
    this.clearConsole();

    // Switch to Output tab
    $('tab-output').classList.add('active');
    $('tab-stdin').classList.remove('active');
    $('console-output').classList.remove('hidden');
    $('stdin-container').classList.add('hidden');

    const btnRun = $<HTMLButtonElement>('btn-run');
    const btnStop = $<HTMLButtonElement>('btn-stop');
    btnRun.disabled = true;
    btnStop.disabled = false;

    try {
      const filesMap = await this.vfs.exportProjectFiles(this.activeProject.id);
      const stdin = $<HTMLTextAreaElement>('stdin-input').value;

      const result = await this.runtimeManager.run({
        language: this.activeProject.language,
        entryFile: this.activeProject.entryFile,
        files: filesMap,
        stdin,
        timeoutMs: this.settings.executionTimeoutMs,
        maxOutputBytes: this.settings.maxOutputBytes,
        onOutput: (chunk) => this.appendConsoleChunk(chunk),
      });

      this.renderExecutionSummary(result);

      if (result.updatedFiles || result.deletedFiles) {
        const syncRes = await this.vfs.applyRuntimeFileChanges(
          this.activeProject.id,
          result.updatedFiles,
          result.deletedFiles,
          this.settings.limits
        );
        if (syncRes.changed) {
          await this.refreshProjectTree();
          for (const file of this.files) {
            this.editor.syncExternalFileContent(file.id, file.path, file.content);
          }
          this.renderTabs();
        }
        for (const warn of syncRes.warnings) {
          this.appendConsoleChunk({ stream: 'system', text: warn + '\n' });
        }
      }
    } catch (err) {
      this.appendConsoleChunk({
        stream: 'stderr',
        text: (err instanceof Error ? err.message : String(err)) + '\n',
      });
    } finally {
      btnRun.disabled = false;
      btnStop.disabled = true;
    }
  }

  private bindEvents(): void {
    $('btn-toggle-sidebar').addEventListener('click', () => {
      $('sidebar').classList.toggle('collapsed');
    });

    $('btn-theme-toggle').addEventListener('click', async () => {
      const next = this.settings.theme === 'dark' ? 'light' : 'dark';
      this.applyTheme(next);
      this.editor.applyAppearance(next, this.settings.editorFontSize, this.settings.tabSize);
      this.settings = await saveSettings({ ...this.settings, theme: next });
    });

    $<HTMLSelectElement>('project-select').addEventListener('change', async (e) => {
      const id = (e.target as HTMLSelectElement).value;
      const proj = this.projects.find((p) => p.id === id);
      if (proj) await this.openProject(proj);
    });

    $<HTMLSelectElement>('language-select').addEventListener('change', async (e) => {
      if (!this.activeProject) return;
      const lang = (e.target as HTMLSelectElement).value as LanguageId;
      this.activeProject.language = lang;
      await this.vfs.updateProject(this.activeProject);
      this.renderEntrySelect();
    });

    $<HTMLSelectElement>('entry-select').addEventListener('change', async (e) => {
      if (!this.activeProject) return;
      this.activeProject.entryFile = (e.target as HTMLSelectElement).value;
      await this.vfs.updateProject(this.activeProject);
    });

    $('btn-run').addEventListener('click', () => void this.runActiveProject());
    $('btn-stop').addEventListener('click', () => this.runtimeManager.cancel());
    $('btn-clear-console').addEventListener('click', () => this.clearConsole());

    $('tab-output').addEventListener('click', () => {
      $('tab-output').classList.add('active');
      $('tab-stdin').classList.remove('active');
      $('console-output').classList.remove('hidden');
      $('stdin-container').classList.add('hidden');
    });

    $('tab-stdin').addEventListener('click', () => {
      $('tab-stdin').classList.add('active');
      $('tab-output').classList.remove('active');
      $('stdin-container').classList.remove('hidden');
      $('console-output').classList.add('hidden');
    });

    $('btn-new-project').addEventListener('click', () => void this.promptNewProject());
    $('btn-delete-project').addEventListener('click', () => void this.confirmDeleteProject());
    $('btn-new-file').addEventListener('click', () => void this.promptNewFile(''));
    $('btn-new-folder').addEventListener('click', () => void this.promptNewFolder());

    // Settings modal
    $('btn-settings').addEventListener('click', () => this.openSettingsModal());
    $('btn-close-settings').addEventListener('click', () => this.closeSettingsModal());
    $('btn-save-settings').addEventListener('click', () => void this.saveSettingsFromModal());
    $('btn-reset-settings').addEventListener('click', async () => {
      this.settings = await saveSettings({ ...DEFAULT_SETTINGS });
      this.applyTheme(this.settings.theme);
      this.editor.applyAppearance(
        this.settings.theme,
        this.settings.editorFontSize,
        this.settings.tabSize
      );
      this.populateSettingsModal();
      await this.refreshProjectTree();
      this.showToast('Settings reset to defaults.');
    });

    $('btn-dispose-runtimes').addEventListener('click', () => {
      this.runtimeManager.disposeAll();
      this.renderRuntimeStatusList();
      this.showToast('Warm runtimes unloaded.');
    });

    $('btn-clear-data').addEventListener('click', async () => {
      const ok = await this.showConfirm(
        'Clear All Data',
        'Delete all projects, files, and settings? This cannot be undone.'
      );
      if (!ok) return;
      this.runtimeManager.disposeAll();
      await dbClearAll();
      this.settings = { ...DEFAULT_SETTINGS };
      this.applyTheme(this.settings.theme);
      this.closeSettingsModal();
      await this.loadProjectsAndOpen();
      this.showToast('All project data cleared.');
    });

    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        void this.flushAllPendingSaves();
      }
    });
  }

  private initResizers(): void {
    const resizerV = $('resizer-v');
    const sidebar = $('sidebar');
    resizerV.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebar.getBoundingClientRect().width;
      const onMove = (ev: MouseEvent) => {
        const next = Math.min(400, Math.max(150, startW + (ev.clientX - startX)));
        sidebar.style.width = `${next}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    const resizerH = $('resizer-h');
    const consolePanel = $('console-panel');
    resizerH.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = consolePanel.getBoundingClientRect().height;
      const onMove = (ev: MouseEvent) => {
        const next = Math.min(window.innerHeight * 0.65, Math.max(90, startH - (ev.clientY - startY)));
        consolePanel.style.height = `${next}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  private openSettingsModal(): void {
    this.populateSettingsModal();
    $('settings-modal').classList.remove('hidden');
  }

  private closeSettingsModal(): void {
    $('settings-modal').classList.add('hidden');
  }

  private populateSettingsModal(): void {
    $<HTMLSelectElement>('set-theme').value = this.settings.theme;
    $<HTMLSelectElement>('set-default-lang').value = this.settings.defaultLanguage;
    $<HTMLInputElement>('set-font-size').value = String(this.settings.editorFontSize);
    $<HTMLInputElement>('set-tab-size').value = String(this.settings.tabSize);
    $<HTMLInputElement>('set-autosave').checked = this.settings.autosaveEnabled;
    $<HTMLInputElement>('set-autosave-delay').value = String(this.settings.autosaveDelayMs);
    $<HTMLInputElement>('set-timeout').value = String(this.settings.executionTimeoutMs);
    $<HTMLInputElement>('set-max-output-kb').value = String(
      Math.round(this.settings.maxOutputBytes / 1024)
    );
    $<HTMLInputElement>('set-max-files').value = String(this.settings.limits.maxFilesPerProject);
    $<HTMLInputElement>('set-max-folders').value = String(this.settings.limits.maxFoldersPerProject);
    $<HTMLInputElement>('set-max-file-kb').value = String(
      Math.round(this.settings.limits.maxFileSizeBytes / 1024)
    );
    $<HTMLInputElement>('set-max-proj-kb').value = String(
      Math.round(this.settings.limits.maxProjectSizeBytes / 1024)
    );
    $<HTMLInputElement>('set-max-lines').value = String(this.settings.limits.maxLinesPerFile);
    $<HTMLInputElement>('set-max-tabs').value = String(this.settings.limits.maxOpenTabs);
    this.renderRuntimeStatusList();
  }

  private renderRuntimeStatusList(): void {
    const list = $('runtime-status-list');
    list.innerHTML = '';
    for (const item of this.runtimeManager.getAdapterStatus()) {
      const div = document.createElement('div');
      div.className = 'runtime-status-item';
      div.innerHTML = `<span>${LANGUAGES[item.id].label}</span><span>${
        item.ready ? 'Warm' : 'Idle (lazy)'
      }</span>`;
      list.appendChild(div);
    }
  }

  private async saveSettingsFromModal(): Promise<void> {
    const next: AppSettings = {
      theme: $<HTMLSelectElement>('set-theme').value as 'dark' | 'light',
      defaultLanguage: $<HTMLSelectElement>('set-default-lang').value as LanguageId,
      editorFontSize: Number($<HTMLInputElement>('set-font-size').value),
      tabSize: Number($<HTMLInputElement>('set-tab-size').value),
      autosaveEnabled: $<HTMLInputElement>('set-autosave').checked,
      autosaveDelayMs: Number($<HTMLInputElement>('set-autosave-delay').value),
      executionTimeoutMs: Number($<HTMLInputElement>('set-timeout').value),
      maxOutputBytes: Number($<HTMLInputElement>('set-max-output-kb').value) * 1024,
      limits: {
        maxFilesPerProject: Number($<HTMLInputElement>('set-max-files').value),
        maxFoldersPerProject: Number($<HTMLInputElement>('set-max-folders').value),
        maxFileSizeBytes: Number($<HTMLInputElement>('set-max-file-kb').value) * 1024,
        maxProjectSizeBytes: Number($<HTMLInputElement>('set-max-proj-kb').value) * 1024,
        maxLinesPerFile: Number($<HTMLInputElement>('set-max-lines').value),
        maxOpenTabs: Number($<HTMLInputElement>('set-max-tabs').value),
        maxRunningPrograms: 1,
      },
    };

    this.settings = await saveSettings(next);
    this.applyTheme(this.settings.theme);
    this.editor.applyAppearance(
      this.settings.theme,
      this.settings.editorFontSize,
      this.settings.tabSize
    );
    await this.refreshProjectTree();
    this.closeSettingsModal();
    this.showToast('Settings saved.');
  }

  private showPrompt(opts: {
    title: string;
    message: string;
    defaultValue?: string;
    withLanguage?: boolean;
  }): Promise<{ value: string; language: LanguageId } | null> {
    return new Promise((resolve) => {
      const modal = $('prompt-modal');
      $('prompt-title').textContent = opts.title;
      $('prompt-message').textContent = opts.message;
      const input = $<HTMLInputElement>('prompt-input');
      input.classList.remove('hidden');
      input.value = opts.defaultValue ?? '';
      const extra = $('prompt-extra');
      extra.classList.toggle('hidden', !opts.withLanguage);
      $<HTMLSelectElement>('prompt-lang').value = this.settings.defaultLanguage;

      modal.classList.remove('hidden');
      input.focus();
      input.select();

      const cleanup = () => {
        modal.classList.add('hidden');
        form.removeEventListener('submit', onSubmit);
        cancelBtn.removeEventListener('click', onCancel);
        closeBtn.removeEventListener('click', onCancel);
      };

      const onSubmit = (e: Event) => {
        e.preventDefault();
        const value = input.value.trim();
        const language = $<HTMLSelectElement>('prompt-lang').value as LanguageId;
        cleanup();
        resolve(value ? { value, language } : null);
      };

      const onCancel = () => {
        cleanup();
        resolve(null);
      };

      const form = $<HTMLFormElement>('prompt-form');
      const cancelBtn = $('btn-prompt-cancel');
      const closeBtn = $('btn-prompt-close');
      form.addEventListener('submit', onSubmit);
      cancelBtn.addEventListener('click', onCancel);
      closeBtn.addEventListener('click', onCancel);
    });
  }

  private showConfirm(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      const modal = $('prompt-modal');
      $('prompt-title').textContent = title;
      $('prompt-message').textContent = message;
      $<HTMLInputElement>('prompt-input').classList.add('hidden');
      $('prompt-extra').classList.add('hidden');
      modal.classList.remove('hidden');

      const cleanup = () => {
        modal.classList.add('hidden');
        form.removeEventListener('submit', onSubmit);
        cancelBtn.removeEventListener('click', onCancel);
        closeBtn.removeEventListener('click', onCancel);
      };

      const onSubmit = (e: Event) => {
        e.preventDefault();
        cleanup();
        resolve(true);
      };

      const onCancel = () => {
        cleanup();
        resolve(false);
      };

      const form = $<HTMLFormElement>('prompt-form');
      const cancelBtn = $('btn-prompt-cancel');
      const closeBtn = $('btn-prompt-close');
      form.addEventListener('submit', onSubmit);
      cancelBtn.addEventListener('click', onCancel);
      closeBtn.addEventListener('click', onCancel);
    });
  }

  private async promptNewProject(): Promise<void> {
    const res = await this.showPrompt({
      title: 'New Project',
      message: 'Project name:',
      defaultValue: `project-${this.projects.length + 1}`,
      withLanguage: true,
    });
    if (!res) return;
    const { project } = await this.vfs.createProject(
      res.value,
      res.language,
      this.settings.limits
    );
    await this.loadProjectsAndOpen(project.id);
  }

  private async confirmDeleteProject(): Promise<void> {
    if (!this.activeProject) return;
    if (this.projects.length <= 1) {
      this.showToast('Cannot delete the only remaining project.', true);
      return;
    }
    const ok = await this.showConfirm(
      'Delete Project',
      `Delete project "${this.activeProject.name}" and all its files?`
    );
    if (!ok) return;
    await this.vfs.deleteProject(this.activeProject.id);
    await this.loadProjectsAndOpen();
  }

  private async promptNewFile(parentFolder: string): Promise<void> {
    if (!this.activeProject) return;
    const prefix = parentFolder ? `${parentFolder}/` : '';
    const defaultExt = LANGUAGES[this.activeProject.language].extensions[0];
    const res = await this.showPrompt({
      title: 'New File',
      message: 'File path (e.g. helper.py, src/util.cpp):',
      defaultValue: `${prefix}untitled${defaultExt}`,
    });
    if (!res) return;
    try {
      const file = await this.vfs.createFile(
        this.activeProject.id,
        res.value,
        '',
        this.settings.limits
      );
      if (parentFolder) this.expandedFolders.add(parentFolder);
      await this.refreshProjectTree();
      this.openFileInTab(file.id);
    } catch (err) {
      this.showToast((err as Error).message, true);
    }
  }

  private async promptNewFolder(): Promise<void> {
    if (!this.activeProject) return;
    const res = await this.showPrompt({
      title: 'New Folder',
      message: 'Folder path (e.g. src or src/utils):',
      defaultValue: 'src',
    });
    if (!res) return;
    try {
      const folder = await this.vfs.createFolder(
        this.activeProject.id,
        res.value,
        this.settings.limits
      );
      this.expandedFolders.add(folder.path);
      await this.refreshProjectTree();
    } catch (err) {
      this.showToast((err as Error).message, true);
    }
  }

  private async promptRenameFile(file: VfsFile): Promise<void> {
    const res = await this.showPrompt({
      title: 'Rename File',
      message: `New path for "${file.path}":`,
      defaultValue: file.path,
    });
    if (!res) return;
    try {
      const updated = await this.vfs.renameFile(file.id, res.value);
      this.editor.renameCachedFile(file.id, updated.path);
      await this.refreshProjectTree();
      this.renderTabs();
    } catch (err) {
      this.showToast((err as Error).message, true);
    }
  }

  private async promptRenameFolder(folder: VfsFolder): Promise<void> {
    const res = await this.showPrompt({
      title: 'Rename Folder',
      message: `New path for "${folder.path}":`,
      defaultValue: folder.path,
    });
    if (!res) return;
    try {
      await this.vfs.renameFolder(folder.id, res.value);
      await this.refreshProjectTree();
      this.renderTabs();
    } catch (err) {
      this.showToast((err as Error).message, true);
    }
  }

  private async confirmDeleteFile(file: VfsFile): Promise<void> {
    const ok = await this.showConfirm('Delete File', `Delete "${file.path}"?`);
    if (!ok) return;
    this.closeTab(file.id);
    this.editor.evictFile(file.id);
    await this.vfs.deleteFile(file.id);
    await this.refreshProjectTree();
  }

  private async confirmDeleteFolder(folder: VfsFolder): Promise<void> {
    const ok = await this.showConfirm(
      'Delete Folder',
      `Delete folder "${folder.path}" and all files inside it?`
    );
    if (!ok) return;
    const deletedIds = await this.vfs.deleteFolder(folder.id);
    for (const id of deletedIds) {
      this.closeTab(id);
      this.editor.evictFile(id);
    }
    await this.refreshProjectTree();
  }
}

const app = new CodeletApp();
void app.init();
