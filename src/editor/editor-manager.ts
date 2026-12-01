import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { bracketMatching, indentOnInput, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { detectLanguageFromFilename } from '../types/language';
import type { ThemeMode } from '../types/settings';
import { createDarkEditorTheme, createLightEditorTheme } from './themes';

export interface EditorManagerOptions {
  parent: HTMLElement;
  theme: ThemeMode;
  fontSize: number;
  tabSize: number;
  onContentChange: (fileId: string, newContent: string) => void;
  onRunShortcut: () => void;
}

function getLanguageExtension(filename: string): Extension {
  const lang = detectLanguageFromFilename(filename);
  switch (lang) {
    case 'javascript':
      return javascript();
    case 'python':
      return python();
    case 'cpp':
      return cpp();
    case 'java':
      return java();
    default:
      return [];
  }
}

export class EditorManager {
  private view: EditorView;
  private states = new Map<string, EditorState>();
  private activeFileId: string | null = null;
  private themeCompartment = new Compartment();
  private languageCompartment = new Compartment();
  private indentCompartment = new Compartment();
  private theme: ThemeMode;
  private fontSize: number;
  private tabSize: number;
  private onContentChange: (fileId: string, newContent: string) => void;
  private onRunShortcut: () => void;
  private suppressChange = false;

  constructor(options: EditorManagerOptions) {
    this.theme = options.theme;
    this.fontSize = options.fontSize;
    this.tabSize = options.tabSize;
    this.onContentChange = options.onContentChange;
    this.onRunShortcut = options.onRunShortcut;

    this.view = new EditorView({
      state: this.createState('', ''),
      parent: options.parent,
    });
  }

  private createState(content: string, filename: string): EditorState {
    const themeExt =
      this.theme === 'dark'
        ? createDarkEditorTheme(this.fontSize)
        : createLightEditorTheme(this.fontSize);

    return EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        bracketMatching(),
        indentOnInput(),
        highlightSelectionMatches(),
        this.indentCompartment.of([
          EditorState.tabSize.of(this.tabSize),
          indentUnit.of(' '.repeat(this.tabSize)),
        ]),
        this.languageCompartment.of(getLanguageExtension(filename)),
        this.themeCompartment.of(themeExt),
        keymap.of([
          {
            key: 'Mod-Enter',
            run: () => {
              this.onRunShortcut();
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.suppressChange && this.activeFileId) {
            this.onContentChange(this.activeFileId, update.state.doc.toString());
          }
        }),
      ],
    });
  }

  openFile(fileId: string, filename: string, content: string): void {
    if (this.activeFileId && this.activeFileId !== fileId) {
      this.states.set(this.activeFileId, this.view.state);
    }

    this.activeFileId = fileId;

    let state = this.states.get(fileId);
    if (!state) {
      state = this.createState(content, filename);
      this.states.set(fileId, state);
    } else if (state.doc.toString() !== content) {
      // External update (e.g., runtime modified a file)
      this.suppressChange = true;
      state = state.update({
        changes: { from: 0, to: state.doc.length, insert: content },
      }).state;
      this.states.set(fileId, state);
      this.suppressChange = false;
    }

    this.view.setState(state);
    this.applyAppearance(this.theme, this.fontSize, this.tabSize);
    this.view.dispatch({
      effects: this.languageCompartment.reconfigure(getLanguageExtension(filename)),
    });
  }

  syncExternalFileContent(fileId: string, filename: string, content: string): void {
    if (this.activeFileId === fileId) {
      const current = this.view.state.doc.toString();
      if (current !== content) {
        this.suppressChange = true;
        this.view.dispatch({
          changes: { from: 0, to: current.length, insert: content },
        });
        this.suppressChange = false;
      }
      return;
    }
    const cached = this.states.get(fileId);
    if (cached && cached.doc.toString() !== content) {
      this.states.set(fileId, this.createState(content, filename));
    }
  }

  renameCachedFile(fileId: string, newFilename: string): void {
    if (this.activeFileId === fileId) {
      this.view.dispatch({
        effects: this.languageCompartment.reconfigure(getLanguageExtension(newFilename)),
      });
    } else {
      const cached = this.states.get(fileId);
      if (cached) {
        this.states.set(fileId, this.createState(cached.doc.toString(), newFilename));
      }
    }
  }

  evictFile(fileId: string): void {
    this.states.delete(fileId);
    if (this.activeFileId === fileId) {
      this.activeFileId = null;
      this.view.setState(this.createState('', ''));
    }
  }

  clearCache(): void {
    this.states.clear();
    this.activeFileId = null;
    this.view.setState(this.createState('', ''));
  }

  getActiveContent(): string {
    return this.view.state.doc.toString();
  }

  applyAppearance(theme: ThemeMode, fontSize: number, tabSize: number): void {
    this.theme = theme;
    this.fontSize = fontSize;
    this.tabSize = tabSize;
    const themeExt =
      theme === 'dark' ? createDarkEditorTheme(fontSize) : createLightEditorTheme(fontSize);
    this.view.dispatch({
      effects: [
        this.themeCompartment.reconfigure(themeExt),
        this.indentCompartment.reconfigure([
          EditorState.tabSize.of(tabSize),
          indentUnit.of(' '.repeat(tabSize)),
        ]),
      ],
    });
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    this.view.destroy();
  }
}
