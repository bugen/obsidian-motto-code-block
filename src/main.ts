import { MarkdownRenderer, MarkdownView, Notice, Plugin, TFile } from 'obsidian';
import { createEditorHeaders } from './editor';
import type { NoteFoldAction } from './folding';
import { insertHippo } from './hippo-block';
import { ReadingHeaders } from './reading';
import type { RenderSessionMarkdown } from './session-header-view';
import { parseSettings, type MottoSettings } from './settings';
import { MottoSettingsTab } from './settings-tab';
import { pasteTerminalTranscript, type ChooseTerminalPasteStart, type TerminalPasteOptions } from './terminal-paste';
import { TerminalPasteModal } from './terminal-paste-modal';
import { configuredPromptPatterns } from './terminal-prompt';
import type { EditTerminalSession } from './terminal-session';
import { TerminalSessionModal } from './terminal-session-modal';

const noteFoldCommands: Record<NoteFoldAction, string> = {
  'fold-blocks': 'Fold all code blocks',
  'expand-blocks': 'Expand all code blocks',
  'close-outputs': 'Close all command outputs',
  'open-outputs': 'Open all command outputs',
  'reset-folds': 'Reset block folding and output visibility',
};

const terminalPasteShells = [
  { mode: 'shell', id: 'bash', label: 'Shell' },
  { mode: 'powershell', id: 'powershell', label: 'PowerShell' },
] as const;

export default class MottoCodeBlockPlugin extends Plugin {
  override settings: MottoSettings = parseSettings(null);
  private reading: ReadingHeaders | undefined;
  private editorHeaders: ReturnType<typeof createEditorHeaders> | undefined;

  override async onload(): Promise<void> {
    this.settings = parseSettings(await this.loadData());
    let pasteModal: TerminalPasteModal | undefined;
    let sessionModal: TerminalSessionModal | undefined;
    let pasteEnabled = true;
    this.register(() => {
      pasteEnabled = false;
      pasteModal?.close();
      sessionModal?.close();
    });
    const editSession: EditTerminalSession = (session, path, origin) => new Promise((resolve) => {
      const { patterns, invalid } = configuredPromptPatterns(this.settings.terminalPromptPatterns);
      if (invalid.length) {
        new Notice(`Motto Code Block: Invalid terminal prompt pattern(s) at position ${invalid.join(', ')}.`);
        resolve(undefined);
        return;
      }
      pasteModal?.close();
      sessionModal?.close();
      const modal = new TerminalSessionModal(this.app, session, patterns, path, () => this.settings, origin, (markdown) => {
        if (sessionModal === modal) sessionModal = undefined;
        resolve(markdown);
      });
      sessionModal = modal;
      modal.open();
    });
    const renderMarkdown: RenderSessionMarkdown = (markup, element, path, component) =>
      MarkdownRenderer.render(this.app, markup, element, path, component);
    this.reading = new ReadingHeaders(async (path) => {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        console.warn(`[Motto Code Block] Cannot locate Markdown source: "${path}".`);
        return undefined;
      }
      return this.app.vault.cachedRead(file);
    }, () => this.settings, renderMarkdown);
    const reading = this.reading;
    this.register(() => reading.destroy());
    this.registerEvent(this.app.workspace.on('css-change', () => {
      reading.refreshSessionTheme();
      this.editorHeaders?.refreshSessionTheme();
    }));
    this.registerMarkdownPostProcessor((element, context) => {
      if (element.closest('.motto-terminal-session-preview')) return;
      const view = !element.closest('.markdown-embed') && this.app.workspace.getLeavesOfType('markdown')
        .map((leaf) => leaf.view)
        .find((view): view is MarkdownView => view instanceof MarkdownView &&
          view.file?.path === context.sourcePath && view.previewMode.containerEl.contains(element));
      // The preview may already contain edits that Obsidian has not saved to the vault yet.
      return reading.process(element, context, view ? view.previewMode.get() : undefined);
    });
    const pending = new Map<MarkdownView, { path: string; observer: MutationObserver }>();
    const updatePreview = (view: MarkdownView) => {
      const entry = pending.get(view);
      if (!entry) return;
      const sameNote = view.file?.path === entry.path && view.containerEl.isConnected;
      if (sameNote && view.getMode() !== 'preview') return;
      entry.observer.disconnect();
      pending.delete(view);
      // Obsidian can reuse rendered sections without running postprocessors after an info-string edit.
      if (sameNote) view.previewMode.rerender(true);
    };
    this.registerEvent(this.app.workspace.on('editor-change', (editor, info) => {
      const view = info instanceof MarkdownView ? info : this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!view?.file || view.editor !== editor || view.getMode() !== 'source') return;
      const existing = pending.get(view);
      if (existing?.path === view.file.path) return;
      existing?.observer.disconnect();
      pending.delete(view);
      const win = view.containerEl.ownerDocument.defaultView;
      if (!win) return;
      const observer = new win.MutationObserver(() => updatePreview(view));
      pending.set(view, { path: view.file.path, observer });
      for (const element of [view.containerEl, view.contentEl, view.previewMode.containerEl]) {
        observer.observe(element, { childList: true, attributeFilter: ['class', 'style', 'hidden', 'data-mode'] });
      }
    }));
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      for (const view of pending.keys()) updatePreview(view);
    }));
    this.register(() => {
      for (const { observer } of pending.values()) observer.disconnect();
      pending.clear();
    });
    this.editorHeaders = createEditorHeaders(() => this.settings, editSession, renderMarkdown);
    this.registerEditorExtension(this.editorHeaders.extension);
    for (const [action, name] of Object.entries(noteFoldCommands) as [NoteFoldAction, string][]) {
      this.addCommand({
        id: action, name,
        checkCallback: (checking) => {
          const view = this.app.workspace.getActiveViewOfType(MarkdownView);
          if (!view?.file) return false;
          if (view.getMode() === 'preview') {
            if (!checking) {
              const path = view.file.path;
              reading.setNoteFolds(view.previewMode.containerEl, path, action, () => {
                if (view.file?.path === path && view.getMode() === 'preview') view.previewMode.rerender(false);
              });
            }
            return true;
          }
          return this.editorHeaders?.setNoteFolds(view.editor, action, checking) ?? false;
        },
      });
    }
    for (const [kind, { id, name }] of [
      ['big', { id: 'insert-big-hippo', name: 'Hippo Big' }],
      ['farm', { id: 'insert-hippo-farm', name: 'Hippo Farm' }],
    ] as const) {
      this.addCommand({
        id, name,
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== 'source') return false;
          if (!checking) insertHippo(editor, kind);
          return true;
        },
      });
    }
    const chooseStart: ChooseTerminalPasteStart = (lines, keepAnsi, mode) => new Promise((resolve) => {
      pasteModal?.close();
      sessionModal?.close();
      const modal = new TerminalPasteModal(this.app, lines, keepAnsi, mode, (choice) => {
        if (pasteModal === modal) pasteModal = undefined;
        resolve(choice);
      });
      pasteModal = modal;
      modal.open();
    });
    const addTerminalPaste = (id: string, name: string, options: TerminalPasteOptions) => {
      this.addCommand({
        id, name,
        editorCheckCallback: (checking, editor, view) => {
          if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== 'source') return false;
          if (!checking) {
            const file = view.file;
            const path = file.path;
            const readClipboard = async () => {
              const clipboard = view.containerEl.ownerDocument.defaultView?.navigator.clipboard;
              if (!clipboard) throw new Error('Clipboard API is unavailable.');
              return clipboard.readText();
            };
            const isCurrent = () => pasteEnabled && this.app.workspace.getActiveViewOfType(MarkdownView) === view &&
              view.file === file && file.path === path && view.editor === editor && view.getMode() === 'source';
            void pasteTerminalTranscript(editor, readClipboard, isCurrent, this.settings, options, chooseStart, editSession, path);
          }
          return true;
        },
      });
    };
    for (const { mode, id, label } of terminalPasteShells) {
      for (const ansi of ['keep', 'strip'] as const) {
        addTerminalPaste(
          `paste-${id}-terminal-output-${ansi}-ansi`,
          `Paste ${label} terminal output (${ansi} ANSI)`,
          { mode, keepAnsi: ansi === 'keep' },
        );
      }
    }
    addTerminalPaste('paste-terminal-output-choose-start-line', 'Paste terminal output (interactive)',
      { keepAnsi: true });
    this.addSettingTab(new MottoSettingsTab(this.app, this));
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.reading?.refresh();
    this.editorHeaders?.refresh();
  }
}
