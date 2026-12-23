import type { EditorView } from '@codemirror/view';
import { Menu, Notice, setIcon, setTooltip } from 'obsidian';
import { appendOutputToggleIcon } from './command-render';
import { createEl, createFragment } from './dom';
import type { CodeBlock } from './codeblock';
import { createTerminalIcon } from './render';
import { SessionHeaderView, type SessionHeaderPresentation } from './session-header-view';
import { COLOR_MODES, SESSION_MENU_COLOR_FIELDS, sessionMenuColorCss, type MottoSettings, type SessionMenuDisplay } from './settings';

export type SessionOutputAction = 'open-outputs' | 'close-outputs' | 'reset-outputs';
export type SessionPromptMode = 'hide' | 'inline' | 'header';
export const EDIT_SESSION_BOUNDARIES_LABEL = 'Edit session boundaries';

export function withSessionPrompt(block: CodeBlock, mode?: SessionPromptMode): CodeBlock {
  if (!mode || !block.terminal) return block;
  const terminal = { ...block.terminal };
  if (mode === 'header') delete terminal.promptDisplay;
  else terminal.promptDisplay = mode;
  return { ...block, terminal };
}

export function forcesPromptHeader(block: CodeBlock, mode?: SessionPromptMode): boolean {
  const terminal = block.terminal;
  return mode === 'header' && Boolean(terminal?.promptText || terminal?.user || terminal?.host || terminal?.cwd);
}

export interface SessionMenuActions {
  hasOutputs: boolean;
  hasCommands: boolean;
  changeOutputs(action: SessionOutputAction, options?: { expandSession: boolean }): void;
  changeWrap(wrap: boolean): void;
  changePrompt(mode: SessionPromptMode): void;
  writePrompt?(mode: SessionPromptMode): void;
  addHeader?(): void;
  editBoundaries?(): void;
  copyCommands(): void;
  toggleFold?(): void;
}

export interface SessionMenuPresentation {
  display: SessionMenuDisplay;
  label: string;
  commandCount: number;
  hasOutputs: boolean;
  colors: MottoSettings['sessionMenuColors'];
  outputToggleIcons: MottoSettings['sessionOutputToggleIcons'];
  header?: SessionHeaderPresentation;
}

const outputs = [
  ['open-outputs', 'Open all outputs'],
  ['close-outputs', 'Close all outputs'],
  ['reset-outputs', 'Reset output states'],
] as const;

const gutterGap = 6;
const sessionButtonSize = 38;

type EditorGutter = Pick<EditorView, 'scrollDOM' | 'scaleX' | 'scaleY' | 'requestMeasure'>;

export class SessionMenu {
  readonly element: HTMLDivElement;
  private readonly terminalIcon: HTMLSpanElement;
  private readonly label: HTMLElement;
  private readonly count: HTMLSpanElement;
  private readonly controls: HTMLSpanElement;
  private readonly trigger: HTMLButtonElement;
  private readonly shortcuts: HTMLSpanElement;
  private readonly outputButtons = new Map<'open-outputs' | 'close-outputs', HTMLButtonElement>();
  private outputToggleIcons?: SessionMenuPresentation['outputToggleIcons'];
  private readonly resize: ResizeObserver;
  private readonly getActions: () => SessionMenuActions | undefined;
  private readonly refocus: (() => void) | undefined;
  private readonly editorGutter: EditorGutter | undefined;
  private parent: HTMLElement | null = null;
  private bounds: HTMLElement[] = [];
  private menu: Menu | undefined;
  private noteHeader?: SessionHeaderView;
  private readonly triggerPressesWhileOpen = new WeakSet<PointerEvent>();

  constructor(
    document: Document, presentation: SessionMenuPresentation, getActions: () => SessionMenuActions | undefined,
    refocus?: () => void, editorGutter?: EditorGutter,
  ) {
    this.getActions = getActions;
    this.refocus = refocus;
    this.editorGutter = editorGutter;
    const element = this.element = createEl(document, 'div');
    element.className = 'motto-session-bar';
    element.contentEditable = 'false';
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', 'Terminal session');
    const heading = element.createSpan();
    heading.className = 'motto-session-heading';
    this.terminalIcon = createTerminalIcon(document);
    heading.append(this.terminalIcon);
    this.label = heading.createEl('strong');
    this.label.className = 'motto-session-label';
    this.count = heading.createSpan();
    this.count.className = 'motto-session-count';
    const controls = this.controls = element.createSpan();
    controls.className = 'motto-session-controls';
    this.shortcuts = controls.createSpan();
    this.shortcuts.className = 'motto-session-shortcuts';
    for (const [action, label] of outputs) {
      if (action === 'reset-outputs') continue;
      const button = this.createButton(this.shortcuts, label);
      this.outputButtons.set(action, button);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        this.actions()?.changeOutputs(action, { expandSession: true });
      });
    }
    this.trigger = this.createMenuTrigger(controls);
    this.resize = new ResizeObserver(() => this.placeButton());
    this.update(presentation);
  }

  update({ display, label, commandCount, hasOutputs, colors, outputToggleIcons, header }: SessionMenuPresentation): void {
    if (this.element.dataset.display !== display) this.menu?.hide();
    this.element.dataset.display = display;
    this.terminalIcon.hidden = display !== 'header';
    this.shortcuts.hidden = display !== 'header';
    if (this.label.textContent !== label) this.label.textContent = label;
    this.label.hidden = label.trim() === '';
    const countLabel = `${commandCount} ${commandCount === 1 ? 'command' : 'commands'}`;
    if (this.count.textContent !== countLabel) this.count.textContent = countLabel;
    for (const mode of COLOR_MODES) {
      for (const field of SESSION_MENU_COLOR_FIELDS) {
        this.trigger.style.setProperty(`--motto-session-menu-${mode}-${field}`, sessionMenuColorCss(colors[mode][field]));
      }
    }
    for (const [action, button] of this.outputButtons) {
      button.disabled = !hasOutputs;
      if (this.outputToggleIcons !== outputToggleIcons) {
        button.replaceChildren();
        for (const mode of COLOR_MODES) {
          const icon = outputToggleIcons[mode];
          this.shortcuts.classList.toggle(`motto-session-no-shortcuts-${mode}`, icon === 'none');
          if (icon !== 'none') appendOutputToggleIcon(button, mode, icon, action === 'close-outputs');
        }
      }
    }
    this.outputToggleIcons = outputToggleIcons;
    if (header) {
      if (!this.noteHeader) {
        this.element.prepend(this.controls);
        this.noteHeader = new SessionHeaderView(this.element, createTerminalIcon(this.element.ownerDocument),
          () => this.actions()?.toggleFold?.());
      }
      this.noteHeader.update(header, countLabel);
    } else if (this.noteHeader) {
      this.noteHeader.destroy();
      delete this.noteHeader;
      this.element.append(this.controls);
      this.menu?.hide();
    }
  }

  private actions(): SessionMenuActions | undefined {
    const actions = this.getActions();
    if (!actions) new Notice('Motto Code Block: This session is no longer available.');
    return actions;
  }

  private createButton(parent: HTMLElement, label: string): HTMLButtonElement {
    const button = parent.createEl('button');
    button.className = 'motto-command-button';
    button.type = 'button';
    button.setAttribute('aria-label', label);
    setTooltip(button, label);
    return button;
  }

  private createMenuTrigger(parent: HTMLElement): HTMLButtonElement {
    const button = this.createButton(parent, 'Terminal session actions');
    button.classList.add('motto-session-menu');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    const icon = button.createSvg('svg');
    icon.classList.add('svg-icon');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('fill', 'none');
    const lines = icon.createSvg('path');
    lines.setAttribute('d', 'M4 8.5h16 M4 15.5h16');
    lines.setAttribute('stroke', 'currentColor');
    lines.setAttribute('stroke-width', '2.1');
    lines.setAttribute('stroke-linecap', 'round');
    let closeOnClick = false;
    button.addEventListener('pointerdown', (event) => {
      closeOnClick = this.triggerPressesWhileOpen.has(event);
    });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const closing = button.getAttribute('aria-expanded') === 'true' || (event.detail > 0 && closeOnClick);
      closeOnClick = false;
      this.menu?.hide();
      if (closing) {
        button.focus({ preventScroll: true });
        return;
      }
      const actions = this.actions();
      if (actions) this.show(actions);
    });
    return button;
  }

  focus(): void {
    this.trigger.focus({ preventScroll: true });
  }

  attach(): void {
    const element = this.element;
    if (element.parentElement !== this.parent) {
      this.resize.disconnect();
      this.bounds = [];
      this.parent = element.parentElement;
      this.resize.observe(element);
      const win = element.ownerDocument.defaultView;
      if (win) {
        for (let parent = this.editorGutter?.scrollDOM ?? this.parent; parent; parent = parent.parentElement) {
          if (parent.matches('.markdown-preview-view, .markdown-embed, .cm-scroller') ||
              /^(hidden|clip|auto|scroll)$/.test(win.getComputedStyle(parent).overflowX)) {
            this.bounds.push(parent);
            this.resize.observe(parent);
          }
          if (parent.matches('.markdown-preview-view, .cm-scroller')) break;
        }
      }
    }
    this.placeButton();
    this.refreshContrast();
  }

  refreshContrast(): void {
    this.noteHeader?.refreshContrast();
  }

  private placeButton(): void {
    const { element } = this;
    const win = element.ownerDocument.defaultView;
    if (!win) return;
    if (this.noteHeader?.updateWidth()) this.menu?.hide();
    const wasSide = element.classList.contains('motto-session-menu-side');
    let side = false;
    const scroller = this.editorGutter?.scrollDOM;
    if (element.dataset.display === 'compact') {
      const rect = element.getBoundingClientRect();
      const rtl = win.getComputedStyle(element).direction === 'rtl';
      const buffer = scroller && wasSide ? 0 : 4;
      const scaleX = this.editorGutter?.scaleX || 1;
      side = rect.width > 0 && this.availableSpace(rect, rtl) >= sessionButtonSize + gutterGap + buffer;
      if (side && scroller) {
        const viewport = scroller.getBoundingClientRect();
        const scaleY = this.editorGutter?.scaleY || 1;
        const left = rtl ? rect.left - (gutterGap + sessionButtonSize) * scaleX : rect.right + gutterGap * scaleX;
        this.controls.style.left = `${(left - viewport.left) / scaleX - scroller.clientLeft + scroller.scrollLeft}px`;
        this.controls.style.top = `${(rect.top - viewport.top) / scaleY + 1 - scroller.clientTop + scroller.scrollTop}px`;
        this.moveControls(scroller);
      }
    }
    if (!side && scroller && this.controls.parentElement !== element) {
      this.controls.style.removeProperty('left');
      this.controls.style.removeProperty('top');
      this.moveControls(element);
    }
    if (side !== wasSide) {
      element.classList.toggle('motto-session-menu-side', side);
      if (scroller) {
        if (side) element.setAttribute('aria-hidden', 'true');
        else element.removeAttribute('aria-hidden');
      }
      this.editorGutter?.requestMeasure();
    }
  }

  private moveControls(parent: HTMLElement): void {
    if (this.controls.parentElement === parent) return;
    const focused = this.trigger === this.element.ownerDocument.activeElement;
    // Keep the gutter control outside CodeMirror's line and widget clipping.
    this.controls.classList.toggle('motto-session-gutter', parent !== this.element);
    parent.append(this.controls);
    if (focused) this.trigger.focus({ preventScroll: true });
  }

  private availableSpace(rect: DOMRect, left: boolean): number {
    const root = this.element.ownerDocument.documentElement;
    const scale = this.editorGutter?.scaleX || 1;
    const edge = this.bounds.reduce((limit, element) => {
      if (!element.clientWidth) return limit;
      const start = element.getBoundingClientRect().left + element.clientLeft * scale;
      return left ? Math.max(limit, start) : Math.min(limit, start + element.clientWidth * scale);
    }, left ? 0 : root.clientWidth);
    return (left ? rect.left - edge : edge - rect.right) / scale;
  }

  private show(actions: SessionMenuActions): void {
    const button = this.trigger;
    const menu = this.menu = new Menu().setUseNativeMenu(false);
    this.noteHeader?.addMenuMetadata(menu);
    const run = (action: () => void) => () => {
      action();
      if (button.isConnected) button.focus({ preventScroll: true });
      else this.refocus?.();
    };
    for (const [action, title] of outputs) {
      menu.addItem((item) => item.setTitle(title).setDisabled(!actions.hasOutputs)
        .onClick(run(() => actions.changeOutputs(action))));
    }
    menu.addSeparator();
    const prompts = { hide: 'Hide', inline: 'Inline', header: 'Header' } as const;
    const write = actions.writePrompt?.bind(actions);
    for (const mode of ['hide', 'inline', 'header'] as const) {
      const title = `Prompt: ${prompts[mode]}`;
      const label = write ? this.promptLabel(title, () => {
        menu.hide();
        run(() => write(mode))();
      }) : title;
      menu.addItem((item) => item.setTitle(label)
        .onClick(run(() => actions.changePrompt(mode))));
    }
    menu.addSeparator();
    menu.addItem((item) => item.setTitle('Wrap all commands').setDisabled(!actions.hasCommands)
      .onClick(run(() => actions.changeWrap(true))));
    menu.addItem((item) => item.setTitle('Unwrap all commands').setDisabled(!actions.hasCommands)
      .onClick(run(() => actions.changeWrap(false))));
    menu.addSeparator();
    const addHeader = actions.addHeader?.bind(actions);
    if (addHeader) {
      menu.addItem((item) => item.setTitle('Add session header').setIcon('plus')
        .onClick(() => { menu.hide(); addHeader(); }));
    }
    const edit = actions.editBoundaries?.bind(actions);
    if (edit) {
      menu.addItem((item) => item.setTitle(EDIT_SESSION_BOUNDARIES_LABEL).setIcon('pencil')
        .onClick(() => { menu.hide(); edit(); }));
    }
    if (addHeader || edit) menu.addSeparator();
    menu.addItem((item) => item.setTitle('Copy all commands').setIcon('copy').setDisabled(!actions.hasCommands)
      .onClick(run(() => actions.copyCommands())));
    const document = button.ownerDocument;
    const win = document.defaultView;
    // Obsidian may dismiss the menu on this press before the trigger receives its click.
    const rememberPress = (event: PointerEvent) => {
      if (event.button === 0 && event.composedPath().includes(button)) this.triggerPressesWhileOpen.add(event);
    };
    win?.addEventListener('pointerdown', rememberPress, true);
    menu.onHide(() => {
      win?.removeEventListener('pointerdown', rememberPress, true);
      if (this.menu !== menu) return;
      this.menu = undefined;
      button.setAttribute('aria-expanded', 'false');
    });
    button.setAttribute('aria-expanded', 'true');
    const rect = button.getBoundingClientRect();
    const rtl = win?.getComputedStyle(button).direction === 'rtl';
    const beside = this.availableSpace(rect, rtl === true) >= 240;
    menu.showAtPosition(beside
      ? { x: rect.left, y: rect.top, width: rect.width, left: rtl }
      : { x: rect.left, y: rect.bottom, width: rect.width, left: !rtl, overlap: true }, document);
  }

  private promptLabel(title: string, write: () => void): DocumentFragment {
    const document = this.element.ownerDocument;
    const label = createFragment(document);
    const row = label.createSpan();
    row.className = 'motto-session-prompt-label';
    row.append(title);
    const pencil = row.createEl('button');
    pencil.className = 'motto-session-prompt-write';
    pencil.type = 'button';
    const description = 'Write to all grouped blocks';
    pencil.setAttribute('aria-label', description);
    setTooltip(pencil, description);
    setIcon(pencil, 'pencil');
    pencil.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
    });
    pencil.addEventListener('mousedown', (event) => { event.stopPropagation(); });
    pencil.addEventListener('click', (event) => {
      event.stopPropagation();
      write();
    });
    return label;
  }

  destroy(): void {
    this.menu?.hide();
    this.noteHeader?.destroy();
    this.resize.disconnect();
    this.controls.remove();
    this.element.remove();
  }
}
