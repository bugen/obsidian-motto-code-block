import { Component, MarkdownRenderer, Modal, setIcon, setTooltip, type App } from 'obsidian';
import { ansiText, createAnsiRenderer } from './ansi';
import { parseCodeBlocks } from './codeblock';
import { createFragment } from './dom';
import { ReadingHeaders } from './reading';
import { EDIT_SESSION_BOUNDARIES_LABEL } from './session-menu';
import type { MottoSettings } from './settings';
import { changeSessionRange, formatTerminalSession, makeSessionPromptFinder, sessionChanged,
  sessionError, sessionRangeEnd, type TerminalRange, type TerminalSession, type TerminalSessionOrigin } from './terminal-session';

let nextModalId = 0;

export class TerminalSessionModal extends Modal {
  private readonly session: TerminalSession;
  private readonly path: string;
  private readonly getSettings: () => MottoSettings;
  private readonly origin: TerminalSessionOrigin;
  private readonly onFinish: (markdown?: string) => void;
  private readonly draft: TerminalSession;
  private readonly findPrompt: (range: TerminalRange) => number;
  private previewComponent: Component | undefined;
  private result: string | undefined;

  constructor(
    app: App, session: TerminalSession, patterns: readonly RegExp[], path: string, getSettings: () => MottoSettings,
    origin: TerminalSessionOrigin, onFinish: (markdown?: string) => void,
  ) {
    super(app);
    this.session = session;
    this.path = path;
    this.getSettings = getSettings;
    this.origin = origin;
    this.onFinish = onFinish;
    this.draft = { ...session, ranges: session.ranges.map((range) => ({ ...range })) };
    this.findPrompt = makeSessionPromptFinder(session, patterns);
  }

  override onOpen(): void {
    this.setTitle(EDIT_SESSION_BOUNDARIES_LABEL);
    this.modalEl.classList.add('motto-terminal-session-modal');
    const tabs = this.contentEl.createDiv();
    tabs.className = 'motto-session-tabs';
    tabs.setAttribute('role', 'tablist');
    const tabId = `motto-session-${++nextModalId}`;
    const buttons = ['Edit', 'Preview'].map((name, index) => {
      const tab = tabs.createEl('button');
      tab.type = 'button';
      tab.id = `${tabId}-tab-${index}`;
      tab.textContent = name;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', `${tabId}-panel-${index}`);
      return tab;
    });
    const makePanel = (index: number) => {
      const panel = this.contentEl.createDiv();
      panel.id = `${tabId}-panel-${index}`;
      panel.className = 'motto-session-panel';
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', buttons[index]!.id);
      return panel;
    };
    const edit = makePanel(0);
    const preview = makePanel(1);
    edit.classList.add('motto-session-transcript');
    edit.style.setProperty('--motto-session-gutter', `${String(this.draft.lines.length).length}ch`);
    const footer = this.contentEl.createDiv();
    footer.className = 'motto-terminal-paste-footer';
    const feedback = footer.createSpan();
    feedback.setAttribute('role', 'status');
    const actions = footer.createDiv();
    actions.className = 'motto-terminal-paste-actions';
    const cancel = actions.createEl('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => this.close());
    const apply = actions.createEl('button');
    apply.type = 'button';
    apply.className = 'mod-cta';
    apply.textContent = 'Apply';
    const update = () => {
      const error = sessionError(this.draft);
      feedback.textContent = error ?? `${this.draft.lines.length} lines, ${this.draft.ranges.length} ranges`;
      feedback.classList.toggle('is-error', error !== undefined);
      apply.disabled = error !== undefined || (this.origin === 'note' && !sessionChanged(this.draft, this.session.ranges));
    };
    apply.addEventListener('click', () => {
      update();
      if (apply.disabled) return;
      this.result = formatTerminalSession(this.draft);
      this.close();
    });

    const popup = this.contentEl.createDiv();
    popup.className = 'motto-session-prompt-popup';
    popup.id = `${tabId}-prompt`;
    popup.setAttribute('role', 'dialog');
    popup.hidden = true;
    const promptTitle = popup.createDiv();
    promptTitle.id = `${tabId}-prompt-title`;
    popup.setAttribute('aria-labelledby', promptTitle.id);
    const sample = popup.createEl('code');
    const promptControls = popup.createDiv();
    const slider = promptControls.createEl('input');
    slider.type = 'range';
    slider.min = '0';
    slider.setAttribute('aria-label', 'Prompt length');
    const count = promptControls.createEl('output');
    const done = promptControls.createEl('button');
    done.type = 'button';
    done.textContent = 'Done';
    let promptEditor: { range: TerminalRange; anchor: HTMLButtonElement; code: HTMLElement } | undefined;
    const showCommandLine = (code: HTMLElement, range: TerminalRange, editing = false) => {
      const text = ansiText(this.draft.lines[range.start]!);
      code.replaceChildren();
      if (range.promptLength || editing) {
        const prefix = code.createSpan();
        prefix.className = 'motto-session-prompt-prefix';
        prefix.classList.toggle('is-editing', editing);
        prefix.textContent = text.slice(0, range.promptLength);
      }
      code.append(text.slice(range.promptLength));
    };
    const dismissPrompt = (focus = false) => {
      if (!promptEditor) return;
      const { range, anchor, code } = promptEditor;
      promptEditor = undefined;
      popup.hidden = true;
      anchor.setAttribute('aria-expanded', 'false');
      showCommandLine(code, range);
      if (focus) anchor.focus({ preventScroll: true });
    };
    const openPrompt = (range: TerminalRange, anchor: HTMLButtonElement, code: HTMLElement) => {
      dismissPrompt();
      promptEditor = { range, anchor, code };
      promptTitle.textContent = `Prompt boundary: line ${range.start + 1}`;
      slider.max = String(ansiText(this.draft.lines[range.start]!).length);
      slider.value = String(range.promptLength);
      count.value = slider.value;
      showCommandLine(sample, range, true);
      showCommandLine(code, range, true);
      anchor.setAttribute('aria-expanded', 'true');
      popup.hidden = false;
      const origin = this.contentEl.getBoundingClientRect();
      const target = anchor.getBoundingClientRect();
      const { width, height } = popup.getBoundingClientRect();
      const below = target.bottom + 5;
      const top = below + height <= origin.bottom ? below : target.top - height - 5;
      popup.style.insetInlineStart = `${Math.max(0, Math.min(target.right - width - origin.left, origin.width - width))}px`;
      popup.style.top = `${Math.max(0, top - origin.top)}px`;
      slider.focus({ preventScroll: true });
    };
    slider.addEventListener('input', () => {
      if (!promptEditor) return;
      const { range, code } = promptEditor;
      range.promptLength = Number(slider.value);
      count.value = slider.value;
      showCommandLine(sample, range, true);
      showCommandLine(code, range, true);
      update();
    });
    done.addEventListener('click', () => dismissPrompt(true));
    popup.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismissPrompt(true);
    });
    this.contentEl.addEventListener('pointerdown', (event) => {
      if (promptEditor && !event.composedPath().some((element) => element === popup || element === promptEditor?.anchor)) {
        dismissPrompt();
      }
    });
    edit.addEventListener('scroll', () => dismissPrompt());

    const renderRows = (focusLine?: number, focusAction = 'type') => {
      dismissPrompt();
      const scroll = edit.scrollTop;
      const rows = createFragment(edit.ownerDocument);
      const renderAnsiLine = createAnsiRenderer(edit.ownerDocument);
      const rowButton = (parent: HTMLElement, text: string, label: string, action: string,
        run: () => void, disabled = false, icon?: string) => {
        const button = parent.createEl('button');
        button.type = 'button';
        button.disabled = disabled;
        button.dataset.action = action;
        if (icon) setIcon(button, icon);
        else button.textContent = text;
        button.setAttribute('aria-label', label);
        setTooltip(button, label);
        button.addEventListener('click', run);
        return button;
      };
      for (const [index, range] of this.draft.ranges.entries()) {
        const section = rows.createDiv();
        section.className = `motto-session-range is-${range.kind}`;
        const end = sessionRangeEnd(this.draft, index);
        for (let line = range.start; line < end; line++) {
          const row = section.createDiv();
          row.className = 'motto-session-row';
          row.dataset.line = String(line);
          const number = row.createSpan();
          number.className = 'motto-session-line-number';
          number.setAttribute('aria-hidden', 'true');
          number.textContent = String(line + 1);
          const code = row.createEl('code');
          if (line === range.start && range.kind === 'command') showCommandLine(code, range);
          else if (range.kind === 'output' && this.draft.keepAnsi) code.append(renderAnsiLine(this.draft.lines[line]!));
          else code.textContent = ansiText(this.draft.lines[line]!);
          const controls = row.createDiv();
          controls.className = 'motto-session-row-actions';
          if (line !== range.start) {
            rowButton(controls, '', `Split range at line ${line + 1}`, 'split', () => {
              renderRows(changeSessionRange(this.draft, index, { split: line }, this.findPrompt));
            }, false, 'plus');
            continue;
          }
          row.classList.add('is-start');
          const type = range.kind === 'command' ? 'Command' : 'Output';
          rowButton(controls, type, `${type} on line ${line + 1}: switch to ${type === 'Command' ? 'output' : 'command'}`,
            'type', () => renderRows(changeSessionRange(this.draft, index, 'toggle', this.findPrompt)));
          const prompt = rowButton(controls, '', `Edit prompt boundary on line ${line + 1}`, 'prompt',
            () => openPrompt(range, prompt, code), range.kind !== 'command', 'terminal');
          prompt.setAttribute('aria-haspopup', 'dialog');
          prompt.setAttribute('aria-expanded', 'false');
          prompt.setAttribute('aria-controls', popup.id);
          const next = this.draft.ranges[index + 1];
          rowButton(controls, '', `Grow range at line ${line + 1} downward`, 'grow',
            () => renderRows(changeSessionRange(this.draft, index, 'grow', this.findPrompt), 'grow'),
            !next || sessionRangeEnd(this.draft, index + 1) - next.start < 2, 'arrow-down');
          rowButton(controls, '', `Shrink range at line ${line + 1} from the bottom`, 'shrink',
            () => renderRows(changeSessionRange(this.draft, index, 'shrink', this.findPrompt), 'shrink'),
            !next || end - range.start < 2, 'arrow-up');
          rowButton(controls, '', `Delete range at line ${line + 1} and merge into the range above`, 'delete',
            () => renderRows(changeSessionRange(this.draft, index, 'delete', this.findPrompt)), index === 0, 'trash-2');
        }
      }
      edit.replaceChildren(rows);
      edit.scrollTop = scroll;
      if (focusLine !== undefined) {
        const row = edit.querySelector(`[data-line="${focusLine}"]`);
        const control = row?.querySelector<HTMLButtonElement>(`[data-action="${focusAction}"]:enabled`) ??
          row?.querySelector<HTMLButtonElement>('[data-action="type"]');
        control?.focus();
      }
      update();
    };

    let editRendered = false;
    const selectTab = (index: number) => {
      dismissPrompt();
      edit.hidden = index !== 0;
      preview.hidden = index !== 1;
      buttons.forEach((button, other) => {
        button.setAttribute('aria-selected', String(other === index));
        button.tabIndex = other === index ? 0 : -1;
      });
      this.clearPreview();
      preview.replaceChildren();
      if (index === 1) void this.renderPreview(preview);
      else if (!editRendered) {
        renderRows();
        editRendered = true;
      }
    };
    buttons.forEach((button, index) => {
      button.addEventListener('click', () => selectTab(index));
      button.addEventListener('keydown', (event) => {
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 :
          event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? 1 - index : undefined;
        if (next === undefined) return;
        event.preventDefault();
        selectTab(next);
        buttons[next]?.focus();
      });
    });
    const initialTab = this.origin === 'paste' ? 1 : 0;
    if (initialTab === 1) update();
    selectTab(initialTab);
    buttons[initialTab]?.focus({ preventScroll: true });
  }

  private async renderPreview(parent: HTMLElement): Promise<void> {
    const component = this.previewComponent = new Component();
    component.load();
    const preview = parent.createDiv();
    preview.className = 'motto-terminal-session-preview markdown-preview-view markdown-rendered';
    const markdown = formatTerminalSession(this.draft);
    const settings = this.getSettings();
    const reading = new ReadingHeaders(async () => markdown, () => settings);
    component.register(() => reading.destroy());
    try {
      await MarkdownRenderer.render(this.app, markdown, preview, this.path, component);
      if (this.previewComponent !== component) return;
      const { blocks } = parseCodeBlocks(markdown, settings);
      const pres = [...preview.querySelectorAll('pre')];
      await reading.process(preview, {
        docId: 'motto-terminal-session-preview', sourcePath: this.path, frontmatter: null,
        addChild: (child) => { component.addChild(child); },
        getSectionInfo: (element) => {
          const block = pres.length === blocks.length ? blocks[pres.indexOf(element.closest('pre')!)] : undefined;
          return { text: markdown, lineStart: block?.startLine ?? 0, lineEnd: block?.endLine ?? markdown.split('\n').length - 1 };
        },
      }, markdown);
    } catch (error) {
      console.error('[Motto Code Block] Could not render the session preview.', error);
      if (this.previewComponent === component) {
        this.clearPreview();
        parent.textContent = 'Could not render the session preview.';
      }
    }
  }

  private clearPreview(): void {
    this.previewComponent?.unload();
    this.previewComponent = undefined;
  }

  override onClose(): void {
    this.clearPreview();
    this.contentEl.replaceChildren();
    this.onFinish(this.result);
  }
}
