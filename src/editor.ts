import { EditorSelection, MapMode, Prec, StateEffect, StateField, Text, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, Direction, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, Notice, Platform, type Editor } from 'obsidian';
import { encodeAnsiSource, hasAnsiControls } from './ansi-text';
import { isCodeBlockEnabled, isHippoBlock, parseCodeBlocks, reportDiagnostics, updatePromptDisplayInfo, type CodeBlock, type HippoFarmOptions } from './codeblock';
import { applyHeaderStyles, copyCode, createExpandFooter, createHeader, setHeaderFoldState } from './render';
import { sessionHeaderBackgroundCss, shouldShowHeader, type ColorMode, type FoldState, type MottoSettings } from './settings';
import { createLineNumber, lineNumberWidth, shouldShowLineNumbers } from './line-numbers';
import { hasFoldableHeader, initialOutputState, nextFoldState, nextOutputState, noteFoldOverride, noteOutputOverride, outputPreviewLineCount, previewLineCount, resolveFoldState, type NoteFoldAction, type OutputState } from './folding';
import { commandContinuationPrefixes, commandCopyText, formatCommandPrompt, sessionCommandCopies, splitCommands, type CommandPrompt, type CommandRange } from './commands';
import { ansiPreview, commandOutputPreview, commandPrompt, commandTools, inlinePromptColorClasses, outputBackgroundMixProperties, outputToggleClasses, setOutputToggle, terminalDeleteButton, terminalEditButton } from './command-render';
import { destroyHippoSpeech } from './hippo-speech';
import { HippoBlockView } from './hippo-block';
import { sameFarm } from './hippo-farm';
import { colorMode, createEl } from './dom';
import { forcesPromptHeader, SessionMenu, withSessionPrompt, type SessionMenuActions, type SessionMenuPresentation, type SessionOutputAction, type SessionPromptMode } from './session-menu';
import { sessionHeaderTemplate } from './session-header';
import type { RenderSessionMarkdown } from './session-header-view';
import { noteSessionReplacement, sessionForNote, type EditTerminalSession } from './terminal-session';
import { terminalContinuationMatcher } from './terminal-continuation';

interface HeaderState {
  livePreview: boolean;
  blocks: CodeBlock[];
  folds: Map<number, FoldState>;
  overrides: Map<number, FoldState>;
  outputs: Map<number, OutputState>;
  pendingOutputResets: Set<number>;
  sessionPrompts: Map<number, SessionPromptMode>;
  foldedSessions: Set<number>;
  ansiEditing: Set<number>;
  commandWraps: Map<number, boolean>;
  decorations: DecorationSet;
  sessionDecorations: DecorationSet;
  mode: ColorMode;
  sessionFrameColor: string;
  commandText: DecorationSet;
  hasCommandWrapOverrides: boolean;
}

const toggleFold = StateEffect.define<number>();
const changeOutput = StateEffect.define<{ from: number; action: 'toggle' | 'expand' }>();
const changeCommandWrap = StateEffect.define<{ from: number; wrap: boolean }>();
const changeNoteFolds = StateEffect.define<NoteFoldAction>();
const changeSessionOutputs = StateEffect.define<{ from: number; action: SessionOutputAction; expandSession: boolean }>();
const changeSessionPrompt = StateEffect.define<{ from: number; mode: SessionPromptMode | null }>();
const toggleSessionFold = StateEffect.define<number>();

type DeleteTerminalBlock = (view: EditorView, commandFrom: number, scope: 'block' | 'output') => void;
type DeleteBlock = (view: EditorView, from: number, scope: 'block' | 'output' | 'hippo') => void;
type GetSessionActions = (view: EditorView, from: number) => SessionMenuActions | undefined;
type SessionPiece = 'middle' | 'last' | undefined;
const sessionPieceClass = 'motto-session-piece-highlight';
const sessionLastClass = 'motto-session-piece-last';
const sessionPieceLine = Decoration.line({ class: sessionPieceClass });
const sessionLastLine = Decoration.line({ class: `${sessionPieceClass} ${sessionLastClass}` });

function setSessionPiece(element: HTMLElement, piece: SessionPiece): void {
  element.classList.toggle(sessionPieceClass, piece !== undefined);
  element.classList.toggle(sessionLastClass, piece === 'last');
}

function decorateSessionLines(
  decorations: Range<Decoration>[], doc: Text, startLine: number, endLine: number, piece: SessionPiece,
): void {
  if (!piece) return;
  for (let line = startLine; line <= endLine; line++) {
    decorations.push((piece === 'last' && line === endLine ? sessionLastLine : sessionPieceLine).range(doc.line(line + 1).from));
  }
}

const deleteBlockLabel = 'Delete command block and its output';
const commandWord = Decoration.mark({ class: 'motto-command-word' });
const commandScroll = Decoration.mark({ class: 'motto-command-scroll' });
const applyPromptEvent = 'motto.apply-session-prompt';
const insertCommandBodyEvent = 'input.motto.insert-command-body';
const editorSessionMenus = new WeakMap<HTMLElement, SessionMenu>();
const terminalDeleteControl = 'button.motto-command-delete, .motto-command-output > .motto-output-tools > button.motto-terminal-delete';
const previewTerminalDeletion = StateEffect.define<{ from: number; to: number } | null>();
const deletePreviewLine = Decoration.line({ class: 'motto-delete-preview' });
const terminalDeletionPreview = StateField.define<{
  range: { from: number; to: number } | null;
  lines: DecorationSet;
}>({
  create: () => ({ range: null, lines: Decoration.none }),
  update(previous, transaction) {
    const effect = transaction.effects.find((effect) => effect.is(previewTerminalDeletion));
    const livePreview = transaction.state.field(editorLivePreviewField, false);
    if (!effect && (!previous.range || (!transaction.docChanged && livePreview))) return previous;
    const range = !transaction.docChanged && livePreview ? effect?.value ?? null : null;
    if (!range) return { range, lines: Decoration.none };
    const lines = [];
    const { doc } = transaction.state;
    const last = doc.lineAt(range.to).number;
    for (let line = doc.lineAt(range.from).number; line <= last; line++) {
      lines.push(deletePreviewLine.range(doc.line(line).from));
    }
    return { range, lines: Decoration.set(lines) };
  },
  provide: (field) => EditorView.decorations.from(field, ({ lines }) => lines),
});

function terminalDeleteRange(block: CodeBlock, scope: 'block' | 'output'): { first: CodeBlock; last: CodeBlock } | undefined {
  const output = block.terminal?.output;
  const first = scope === 'output' ? output : block;
  const last = output ?? first;
  if (!first || !last || first.unclosed || last.unclosed) return undefined;
  return { first, last };
}

function toggleCommandWrap(view: EditorView, marker: HTMLElement): void {
  const line = marker.closest('.cm-line');
  const whiteSpace = line && marker.ownerDocument.defaultView?.getComputedStyle(line).whiteSpace;
  const wrapped = line?.classList.contains('motto-command-wrap') ||
    (!line?.classList.contains('motto-command-nowrap') &&
      (whiteSpace ? whiteSpace !== 'pre' && whiteSpace !== 'nowrap' : view.lineWrapping));
  const from = view.state.doc.lineAt(view.posAtDOM(marker)).from;
  view.dispatch({ effects: changeCommandWrap.of({ from, wrap: !wrapped }) });
}

function measureTerminalControls(view: EditorView): void {
  view.requestMeasure({
    key: measureTerminalControls,
    read: ({ contentDOM, scrollDOM }) => {
      const hosts = contentDOM.querySelectorAll<HTMLElement>('[data-motto-session-from]');
      const buttons = contentDOM.querySelectorAll<HTMLButtonElement>('.motto-command-delete-anchor > button.motto-command-delete');
      if (!buttons.length) return { hosts, deletions: [] };
      const frame = scrollDOM.getBoundingClientRect();
      const gutter = scrollDOM.querySelector('.cm-gutters')?.getBoundingClientRect();
      const left = Math.max(0, frame.left + scrollDOM.clientLeft,
        gutter && gutter.left < contentDOM.getBoundingClientRect().left ? gutter.right : 0);
      const deletions = Array.from(buttons, (button) => {
        const anchor = button.parentElement!.getBoundingClientRect();
        return { button, space: anchor.width > 0 ? anchor.left - left : 0 };
      });
      return { hosts, deletions };
    },
    write: ({ hosts, deletions }) => {
      for (const { button, space } of deletions) {
        button.classList.toggle('motto-delete-outside', space >= 30);
        button.classList.toggle('motto-delete-compact', Platform.isMobile && space >= 20 && space < 30);
      }
      for (const host of hosts) {
        if (host.isConnected) editorSessionMenus.get(host)?.attach();
      }
    },
  });
}

function preserveScroll(view: EditorView, effect: StateEffect<unknown> | StateEffect<unknown>[]): StateEffect<unknown>[] {
  // Keep the viewport from following the document bottom when a block changes height.
  const effects = Array.isArray(effect) ? effect : [effect];
  return typeof view.scrollSnapshot === 'function' ? [...effects, view.scrollSnapshot()] : effects;
}

function dispatchFoldClick(view: EditorView, from: number, effect: StateEffect<unknown>): void {
  view.dispatch({ effects: preserveScroll(view, effect), selection: { anchor: from } });
}

class HeaderWidget extends WidgetType {
  readonly block: CodeBlock;
  readonly settings: MottoSettings;
  readonly foldState: FoldState;
  private readonly forceHeader: boolean;
  private readonly remove: DeleteTerminalBlock | undefined;
  private readonly sessionPiece: SessionPiece;

  constructor(
    block: CodeBlock, settings: MottoSettings, foldState: FoldState,
    forceHeader = false, remove?: DeleteTerminalBlock, sessionPiece?: SessionPiece,
  ) {
    super();
    this.block = block;
    this.settings = settings;
    this.foldState = foldState;
    this.forceHeader = forceHeader;
    this.remove = remove;
    this.sessionPiece = sessionPiece;
  }

  private sameContent(other: HeaderWidget): boolean {
    return this.block.title === other.block.title && this.block.language === other.block.language &&
      this.block.text === other.block.text &&
      this.block.headerStyle === other.block.headerStyle &&
      this.block.terminal?.user === other.block.terminal?.user &&
      this.block.terminal?.host === other.block.terminal?.host &&
      this.block.terminal?.cwd === other.block.terminal?.cwd &&
      this.block.terminal?.promptText === other.block.terminal?.promptText &&
      (!this.block.terminal?.promptText || this.settings.terminalPromptPatterns === other.settings.terminalPromptPatterns) &&
      this.block.terminal?.promptDisplay === other.block.terminal?.promptDisplay &&
      this.block.terminal?.multi === other.block.terminal?.multi &&
      (!this.block.terminal || this.block.terminal.multi || this.block.lineCount <= 1 ||
        this.settings.terminalContinuationPatterns === other.settings.terminalContinuationPatterns) &&
      Boolean(this.block.terminal) === Boolean(other.block.terminal) && this.remove === other.remove &&
      this.forceHeader === other.forceHeader &&
      hasFoldableHeader(this.block, this.settings) === hasFoldableHeader(other.block, other.settings) &&
      this.settings.commandBlocks === other.settings.commandBlocks &&
      this.settings.showIcon === other.settings.showIcon && this.settings.showLanguage === other.settings.showLanguage &&
      this.settings.showHeaderCopyButton === other.settings.showHeaderCopyButton;
  }

  override eq(other: HeaderWidget): boolean {
    return this.sameContent(other) && this.foldState === other.foldState &&
      this.settings.headerStyles === other.settings.headerStyles && this.sessionPiece === other.sessionPiece;
  }

  override updateDOM(header: HTMLElement, _view: EditorView, previous: HeaderWidget): boolean {
    if (!this.sameContent(previous)) return false;
    applyHeaderStyles(header, this.settings.headerStyles);
    setHeaderFoldState(header, this.foldState);
    setSessionPiece(header, this.sessionPiece);
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const header = createHeader(view.dom.ownerDocument, this.block,
      this.forceHeader ? { ...this.settings, headerDisplay: 'always' } : this.settings,
      hasFoldableHeader(this.block, this.settings) ? {
        state: this.foldState,
        toggle: (header) => {
          const from = view.posAtDOM(header);
          dispatchFoldClick(view, from, toggleFold.of(from));
        },
      } : undefined);
    if (!header) throw new Error('[Motto Code Block] Cannot mount a disabled header.');
    setSessionPiece(header, this.sessionPiece);
    const remove = this.remove;
    if (remove) {
      header.classList.add('motto-command-delete-anchor');
      header.prepend(commandDeleteButton(view, () => { remove(view, view.posAtDOM(header), 'block'); }));
    }
    return header;
  }
}

class SessionMenuWidget extends WidgetType {
  private readonly from: number;
  private readonly presentation: SessionMenuPresentation;
  private readonly getActions: GetSessionActions;

  constructor(from: number, presentation: SessionMenuPresentation, getActions: GetSessionActions) {
    super();
    this.from = from;
    this.presentation = presentation;
    this.getActions = getActions;
  }

  private sameSession(other: SessionMenuWidget): boolean {
    return this.from === other.from &&
      (this.presentation.header !== undefined || this.presentation.display === other.presentation.display) &&
      this.presentation.commandCount === other.presentation.commandCount &&
      this.presentation.hasOutputs === other.presentation.hasOutputs && this.getActions === other.getActions &&
      Boolean(this.presentation.header) === Boolean(other.presentation.header);
  }

  override eq(other: SessionMenuWidget): boolean {
    const header = this.presentation.header;
    const next = other.presentation.header;
    return this.sameSession(other) && this.presentation.label === other.presentation.label &&
      this.presentation.colors === other.presentation.colors &&
      this.presentation.outputToggleIcons === other.presentation.outputToggleIcons &&
      header?.content === next?.content && header?.settings === next?.settings && header?.mode === next?.mode &&
      header?.folded === next?.folded && header?.descriptionRenderer?.path === next?.descriptionRenderer?.path;
  }

  override updateDOM(element: HTMLElement, _view: EditorView, previous: SessionMenuWidget): boolean {
    const menu = editorSessionMenus.get(element);
    if (!menu || !this.sameSession(previous)) return false;
    menu.update(this.presentation);
    element.classList.toggle('motto-session-note-ended', this.presentation.header?.folded === true);
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const { from } = this;
    const menu = new SessionMenu(view.dom.ownerDocument, this.presentation, () => this.getActions(view, from), () => {
      const host = view.contentDOM.querySelector<HTMLElement>(`[data-motto-session-from="${from}"]`);
      if (host) editorSessionMenus.get(host)?.focus();
    }, view);
    const { element } = menu;
    element.dataset.mottoSessionFrom = String(from);
    if (this.presentation.header) {
      element.classList.toggle('motto-session-note-ended', this.presentation.header.folded);
      const ElementClass = element.ownerDocument.defaultView?.Element ?? Element;
      element.addEventListener('click', (event) => {
        const { target } = event;
        if (view.state.readOnly || !(target instanceof ElementClass) ||
            target.closest('a, button, input, select, textarea, [role="button"], [role="link"]')) return;
        const region = target.closest('.motto-session-note-title, .motto-session-note-description');
        if (!region) return;
        const { doc } = view.state;
        let line = doc.lineAt(view.posAtDOM(element));
        if (region.classList.contains('motto-session-note-description')) {
          const end = doc.lineAt(from).number;
          for (let number = line.number + 1; number < end; number++) {
            const candidate = doc.line(number);
            if (!/[^>\s]/u.test(candidate.text)) continue;
            line = candidate;
            break;
          }
        }
        view.dispatch({ selection: { anchor: line.to } });
        view.focus();
      });
    }
    editorSessionMenus.set(element, menu);
    return element;
  }

  override destroy(element: HTMLElement): void {
    editorSessionMenus.get(element)?.destroy();
    editorSessionMenus.delete(element);
  }
}

class LineNumberWidget extends WidgetType {
  private readonly number: number;

  constructor(number: number) {
    super();
    this.number = number;
  }

  override eq(other: LineNumberWidget): boolean { return this.number === other.number; }

  override toDOM(view: EditorView): HTMLElement {
    return createLineNumber(view.dom.ownerDocument, this.number);
  }
}

class ExpandWidget extends WidgetType {
  private readonly from: number;
  private readonly hiddenLines: number;
  private readonly sessionPiece: SessionPiece;

  constructor(from: number, hiddenLines: number, sessionPiece?: SessionPiece) {
    super();
    this.from = from;
    this.hiddenLines = hiddenLines;
    this.sessionPiece = sessionPiece;
  }

  override eq(other: ExpandWidget): boolean {
    return this.from === other.from && this.hiddenLines === other.hiddenLines && this.sessionPiece === other.sessionPiece;
  }

  override toDOM(view: EditorView): HTMLElement {
    const footer = createExpandFooter(view.dom.ownerDocument, this.hiddenLines, () => {
      view.dispatch({ effects: preserveScroll(view, toggleFold.of(this.from)) });
    });
    setSessionPiece(footer, this.sessionPiece);
    return footer;
  }
}

interface EmptyCommandControls {
  editAt?: number;
  fallback?: { prefix: string; remove?: DeleteTerminalBlock; sessionPiece?: SessionPiece };
}

function promptWidthProperty(from: number): string {
  return `--motto-inline-prompt-width-${from}`;
}

function commandPromptStyle(prompt: CommandPrompt, from: number): string {
  return prompt.inlineContext ? `--motto-command-prompt-width: var(${promptWidthProperty(from)});` : '';
}

function promptRuler(document: Document, prompt: CommandPrompt, from: number): HTMLElement {
  const clip = createEl(document, 'span');
  clip.className = 'motto-command-prompt-ruler';
  clip.setAttribute('aria-hidden', 'true');
  const ruler = clip.createSpan();
  ruler.dataset.mottoPromptWidth = promptWidthProperty(from);
  ruler.dataset.context = prompt.inlineContext;
  ruler.dataset.symbol = prompt.symbol;
  return clip;
}

class PromptRulerWidget extends WidgetType {
  private readonly prompt: CommandPrompt;
  private readonly from: number;

  constructor(prompt: CommandPrompt, from: number) {
    super();
    this.prompt = prompt;
    this.from = from;
  }

  override eq(other: PromptRulerWidget): boolean {
    return this.from === other.from && this.prompt.inlineContext === other.prompt.inlineContext &&
      this.prompt.symbol === other.prompt.symbol;
  }

  override toDOM(view: EditorView): HTMLElement {
    return promptRuler(view.dom.ownerDocument, this.prompt, this.from);
  }
}

function observePromptWidths(view: EditorView): { measure(): void; destroy(): void } {
  const win = view.dom.ownerDocument.defaultView;
  const style = view.scrollDOM.style;
  const observed = new Set<HTMLElement>();
  const applied = new Map<string, number>();
  const resize = new ResizeObserver(() => measure());
  function measure(): void {
    view.requestMeasure({
      key: measure,
      read: () => {
        const rulers = new Set(view.contentDOM.querySelectorAll<HTMLElement>('[data-motto-prompt-width]'));
        const widths = new Map<string, number>();
        for (const ruler of rulers) {
          const property = ruler.dataset.mottoPromptWidth!;
          const width = Number.parseFloat(win?.getComputedStyle(ruler).width ?? '');
          // Reserve the entire intrinsic width, including fractional glyph advances.
          if (width > 0) widths.set(property, Math.max(Math.ceil(width), widths.get(property) ?? 0));
        }
        return { rulers, widths };
      },
      write: ({ rulers, widths }) => {
        for (const ruler of observed) {
          if (rulers.has(ruler)) continue;
          resize.unobserve(ruler);
          observed.delete(ruler);
        }
        for (const ruler of rulers) {
          if (observed.has(ruler)) continue;
          resize.observe(ruler);
          observed.add(ruler);
        }
        for (const property of applied.keys()) {
          if (widths.has(property)) continue;
          style.removeProperty(property);
          applied.delete(property);
        }
        for (const [property, width] of widths) {
          if (applied.get(property) === width) continue;
          style.setProperty(property, `${width}px`);
          applied.set(property, width);
        }
      },
    });
  }
  return {
    measure,
    destroy() {
      resize.disconnect();
      for (const property of applied.keys()) style.removeProperty(property);
    },
  };
}

class CommandWidget extends WidgetType {
  readonly from: number;
  readonly text: string;
  readonly prompt: CommandPrompt;
  readonly output: boolean;
  readonly open: boolean;
  readonly partial: boolean;
  readonly styles: MottoSettings['outputToggleStyles'];
  readonly tapMyHippo: boolean;
  private readonly emptyControls: EmptyCommandControls | undefined;

  constructor(
    from: number, text: string, prompt: CommandPrompt, output: boolean, open: boolean, partial: boolean,
    styles: MottoSettings['outputToggleStyles'], tapMyHippo: boolean, emptyControls?: EmptyCommandControls,
  ) {
    super();
    this.from = from;
    this.text = text;
    this.prompt = prompt;
    this.output = output;
    this.open = open;
    this.partial = partial;
    this.styles = styles;
    this.tapMyHippo = tapMyHippo;
    this.emptyControls = emptyControls;
  }

  private sameContent(other: CommandWidget): boolean {
    const parts = this.prompt.inlineParts;
    const otherParts = other.prompt.inlineParts;
    return this.from === other.from && this.text === other.text &&
      this.prompt.symbol === other.prompt.symbol && this.prompt.inlineContext === other.prompt.inlineContext &&
      parts?.length === otherParts?.length &&
      (!parts || parts.every((part, i) => part.field === otherParts?.[i]?.field && part.text === otherParts?.[i]?.text)) &&
      this.prompt.tooltip === other.prompt.tooltip &&
      this.output === other.output && this.emptyControls?.editAt === other.emptyControls?.editAt &&
      this.emptyControls?.fallback?.prefix === other.emptyControls?.fallback?.prefix &&
      this.emptyControls?.fallback?.sessionPiece === other.emptyControls?.fallback?.sessionPiece &&
      this.emptyControls?.fallback?.remove === other.emptyControls?.fallback?.remove;
  }

  override eq(other: CommandWidget): boolean {
    return this.sameContent(other) && this.open === other.open &&
      this.partial === other.partial && this.styles === other.styles && this.tapMyHippo === other.tapMyHippo;
  }

  override updateDOM(marker: HTMLElement, _view: EditorView, previous: CommandWidget): boolean {
    if (!this.sameContent(previous)) return false;
    const button = marker.querySelector<HTMLButtonElement>('.motto-output-toggle');
    if (button) setOutputToggle(button, this.open, this.styles, this.tapMyHippo, this.partial);
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const marker = createEl(document, 'span');
    marker.className = 'motto-command-marker';
    marker.contentEditable = 'false';
    if (this.text) {
      marker.append(commandPrompt(document, this.prompt, () => toggleCommandWrap(view, marker)));
    } else {
      marker.append(commandPrompt(document, this.prompt));
    }
    const tools = commandTools(document, this.text, this.open, this.styles, this.output ? () => {
      dispatchFoldClick(view, this.from, changeOutput.of({ from: this.from, action: 'toggle' }));
    } : undefined, this.tapMyHippo, this.partial);
    marker.append(tools);
    const editAt = this.emptyControls?.editAt;
    const fallback = this.emptyControls?.fallback;
    if (editAt !== undefined) tools.prepend(terminalEditButton(document, 'Edit command source', () => {
      if (!fallback) {
        view.dispatch({ selection: { anchor: editAt }, scrollIntoView: true });
      } else {
        view.dispatch({
          changes: { from: editAt, insert: fallback.prefix + view.state.lineBreak },
          selection: { anchor: editAt + fallback.prefix.length },
          scrollIntoView: true,
          userEvent: insertCommandBodyEvent,
        });
      }
      view.focus();
    }));
    if (!fallback) return marker;

    const row = createEl(document, 'div');
    row.className = 'motto-command-line motto-command-empty-line';
    setSessionPiece(row, fallback.sessionPiece);
    row.contentEditable = 'false';
    row.style.cssText = commandPromptStyle(this.prompt, this.from);
    row.append(marker);
    if (this.prompt.inlineContext) row.append(promptRuler(document, this.prompt, this.from));
    const { remove } = fallback;
    if (remove) {
      row.classList.add('motto-command-delete-anchor');
      row.append(commandDeleteButton(view, () => { remove(view, this.from, 'block'); }));
    }
    return row;
  }

  override destroy(marker: HTMLElement): void {
    destroyHippoSpeech(marker);
  }
}

function commandDeleteButton(view: EditorView, remove: () => void): HTMLButtonElement {
  const button = terminalDeleteButton(view.dom.ownerDocument, deleteBlockLabel, remove);
  button.classList.add('motto-command-delete');
  // Keep the editor focused until the delete button's click is delivered.
  button.addEventListener('mousedown', (event) => { event.preventDefault(); });
  return button;
}

class DeleteCommandWidget extends WidgetType {
  private readonly from: number;
  private readonly remove: DeleteTerminalBlock;

  constructor(from: number, remove: DeleteTerminalBlock) {
    super();
    this.from = from;
    this.remove = remove;
  }

  override eq(other: DeleteCommandWidget): boolean { return this.from === other.from && this.remove === other.remove; }

  override toDOM(view: EditorView): HTMLElement {
    return commandDeleteButton(view, () => { this.remove(view, this.from, 'block'); });
  }
}

function decorateCommandDeletion(
  decorations: Range<Decoration>[], anchor: number, from: number, editing: boolean, remove: DeleteTerminalBlock,
): void {
  decorations.push(Decoration.line({
    class: editing ? 'motto-command-delete-anchor motto-command-delete-editing' : 'motto-command-delete-anchor',
  }).range(anchor));
  decorations.push(Decoration.widget({ widget: new DeleteCommandWidget(from, remove), side: -1 }).range(anchor));
}

class OutputWidget extends WidgetType {
  private static readonly previews = new WeakMap<HTMLElement, ReturnType<typeof commandOutputPreview>>();
  readonly commandFrom: number;
  readonly block: CodeBlock;
  readonly preview: number | undefined;
  private readonly remove: DeleteTerminalBlock | undefined;
  private readonly toggleWidthClasses: string;
  private readonly sessionPiece: SessionPiece;

  constructor(
    commandFrom: number, block: CodeBlock, preview: number | undefined,
    toggleWidthClasses: string, remove?: DeleteTerminalBlock, sessionPiece?: SessionPiece,
  ) {
    super();
    this.commandFrom = commandFrom;
    this.block = block;
    this.preview = preview;
    this.toggleWidthClasses = toggleWidthClasses;
    this.remove = remove;
    this.sessionPiece = sessionPiece;
  }

  override eq(other: OutputWidget): boolean {
    return this.commandFrom === other.commandFrom && this.block.from === other.block.from &&
      this.block.language === other.block.language && this.block.ansiRaw === other.block.ansiRaw &&
      this.block.startLine === other.block.startLine && this.block.text === other.block.text &&
      this.block.lineCount === other.block.lineCount && this.preview === other.preview && this.remove === other.remove &&
      this.toggleWidthClasses === other.toggleWidthClasses && this.sessionPiece === other.sessionPiece;
  }

  override toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument;
    const remove = this.remove;
    const preview = commandOutputPreview(document, this.block, this.preview, () => {
      view.dispatch({ effects: preserveScroll(view, changeOutput.of({ from: this.commandFrom, action: 'expand' })) });
    }, () => { editOutput(view, this.block); }, remove ? () => { remove(view, this.commandFrom, 'output'); } : undefined);
    if (this.toggleWidthClasses) preview.element.classList.add(...this.toggleWidthClasses.split(' '));
    setSessionPiece(preview.element, this.sessionPiece);
    OutputWidget.previews.set(preview.element, preview);
    return preview.element;
  }

  override destroy(dom: HTMLElement): void {
    OutputWidget.previews.get(dom)?.destroy();
    OutputWidget.previews.delete(dom);
  }
}

class AnsiWidget extends WidgetType {
  private static readonly previews = new WeakMap<HTMLElement, ReturnType<typeof ansiPreview>>();
  readonly block: CodeBlock;
  readonly settings: MottoSettings;
  readonly preview: number | undefined;

  constructor(block: CodeBlock, settings: MottoSettings, preview: number | undefined) {
    super();
    this.block = block;
    this.settings = settings;
    this.preview = preview;
  }

  override eq(other: AnsiWidget): boolean {
    return this.block.from === other.block.from && this.block.to === other.block.to &&
      this.block.startLine === other.block.startLine && this.block.text === other.block.text &&
      this.block.ansiRaw === other.block.ansiRaw && this.settings.lineNumbers === other.settings.lineNumbers &&
      this.preview === other.preview;
  }

  override toDOM(view: EditorView): HTMLElement {
    const preview = ansiPreview(view.dom.ownerDocument, this.block, this.settings, this.preview,
      () => { editOutput(view, this.block, this.preview !== undefined); });
    AnsiWidget.previews.set(preview.element, preview);
    return preview.element;
  }

  override destroy(dom: HTMLElement): void {
    AnsiWidget.previews.get(dom)?.destroy();
    AnsiWidget.previews.delete(dom);
  }
}

class HippoWidget extends WidgetType {
  private static readonly views = new WeakMap<HTMLElement, HippoBlockView>();
  private readonly speak: boolean;
  private readonly farm: HippoFarmOptions | undefined;
  private readonly remove: DeleteBlock | undefined;

  constructor(speak: boolean, farm?: HippoFarmOptions, remove?: DeleteBlock) {
    super();
    this.speak = speak;
    this.farm = farm;
    this.remove = remove;
  }

  override eq(other: HippoWidget): boolean {
    return this.speak === other.speak && this.remove === other.remove && sameFarm(this.farm, other.farm);
  }

  override updateDOM(element: HTMLElement, _view: EditorView, previous: HippoWidget): boolean {
    if (this.remove !== previous.remove || !sameFarm(this.farm, previous.farm)) return false;
    const preview = HippoWidget.views.get(element);
    if (!preview) return false;
    preview.setSpeech(this.speak);
    return true;
  }

  override toDOM(view: EditorView): HTMLElement {
    const remove = this.remove;
    const preview = new HippoBlockView(view.dom.ownerDocument, this.farm, remove ? {
      edit: () => {
        view.dispatch({ selection: { anchor: view.posAtDOM(preview.element) }, scrollIntoView: true });
        view.focus();
      },
      remove: () => { remove(view, view.posAtDOM(preview.element), 'hippo'); },
    } : undefined);
    preview.setSpeech(this.speak);
    HippoWidget.views.set(preview.element, preview);
    return preview.element;
  }

  override destroy(element: HTMLElement): void {
    HippoWidget.views.get(element)?.dispose();
    HippoWidget.views.delete(element);
  }
}

function bodyStart(block: CodeBlock, state: EditorState): number {
  const line = block.startLine + 2;
  return line <= state.doc.lines ? state.doc.line(line).from : block.to;
}

function pasteAnsi(event: ClipboardEvent, view: EditorView, settings: MottoSettings): boolean {
  const { state } = view;
  const clipboard = event.clipboardData;
  if (state.readOnly || !clipboard || clipboard.files.length > 0) return false;
  const original = clipboard.getData('text/plain');
  const text = original.replaceAll('\r\n', '\n');
  if (!text.includes('\\') && !hasAnsiControls(text)) return false;
  const bodies = parseCodeBlocks(state.doc.toString(), settings).blocks
    .filter((block) => block.language === 'ansi' && !block.ansiRaw &&
      isCodeBlockEnabled(block, settings) && !hasAnsiControls(block.text))
    .map((block) => ({
      from: state.doc.line(block.startLine + 1).to + 1,
      to: block.unclosed ? block.to : state.doc.line(block.endLine).to,
    }));
  if (bodies.length === 0) return false;
  const lines = text.split('\n');
  const byLine = lines.length === state.selection.ranges.length;
  let index = 0;
  let converted = false;
  const change = state.changeByRange(({ from, to }) => {
    const input = byLine ? lines[index++]! : text;
    const encoded = bodies.some((body) => from >= body.from && to <= body.to) ? encodeAnsiSource(input) : input;
    converted ||= encoded !== input;
    const insert = encoded !== input ? Text.of(encoded.split('\n')) : state.toText(byLine ? input : original);
    return { changes: { from, to, insert }, range: EditorSelection.cursor(from + insert.length, -1) };
  });
  if (!converted) return false;
  view.dispatch({ ...change, scrollIntoView: true, userEvent: 'input.paste' });
  return true;
}

function editOutput(view: EditorView, block: CodeBlock, expand = false): void {
  view.dispatch({
    selection: { anchor: bodyStart(block, view.state) },
    effects: expand ? toggleFold.of(block.from) : [],
  });
  view.focus();
}

function commandEnd(block: CodeBlock, settings: MottoSettings): number {
  return settings.commandBlocks ? block.terminal?.output?.to ?? block.to : block.to;
}

function sessionMembers(blocks: CodeBlock[], from: number): CodeBlock[] {
  return blocks.filter((block) => block.terminal?.sessionFrom === from);
}

function selectionInsideBlock(block: CodeBlock, state: EditorState, from = block.from): boolean {
  return selectionInsideRange(state, from, block.to);
}

function selectionInsideRange(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some(({ anchor, head }) =>
    (anchor >= from && anchor <= to) || (head >= from && head <= to));
}

function hasCommandCaret(block: CodeBlock, state: EditorState): boolean {
  const { empty, head } = state.selection.main;
  return empty && head > block.from && head <= block.to;
}

function editingWholeCommandSource(block: CodeBlock, state: EditorState): boolean {
  return !block.terminal?.multi && block.lineCount > 1 && !state.readOnly &&
    selectionInsideBlock(block, state, block.from + 1);
}

function hidesEditingOutput(block: CodeBlock, state: EditorState, action: SessionOutputAction): boolean {
  const output = block.terminal?.output;
  if (!output || !selectionInsideBlock(output, state)) return false;
  if (action === 'close-outputs') return true;
  if (action !== 'reset-outputs') return false;
  const defaults = initialOutputState(output);
  return !defaults.open || outputPreviewLineCount(output, defaults) !== undefined;
}

function editingAnsiBlocks(
  blocks: CodeBlock[], settings: MottoSettings, state: EditorState, previous = new Set<number>(),
): Set<number> {
  const editing = new Set<number>();
  for (const block of blocks) {
    if (block.language !== 'ansi' || (settings.commandBlocks && (block.terminal || block.commandFrom !== undefined))) continue;
    // Keep the opening boundary editable once source editing has begun; headers use it to return to preview.
    const from = previous.has(block.from) ? block.from : block.from + 1;
    if (selectionInsideBlock(block, state, from)) editing.add(block.from);
  }
  return editing;
}

function outputStates(
  blocks: CodeBlock[], settings: MottoSettings, state: EditorState, previous = new Map<number, OutputState>(),
  pendingResets = new Set<number>(),
): Map<number, OutputState> {
  const outputs = new Map<number, OutputState>();
  if (!settings.commandBlocks) return outputs;
  for (const block of blocks) {
    const output = block.terminal?.output;
    if (output) outputs.set(block.from, !pendingResets.has(block.from) && selectionInsideBlock(output, state)
      ? { open: true, fullyExpanded: true } : previous.get(block.from) ?? initialOutputState(output));
  }
  return outputs;
}

function hiddenBodyContainsSelection(block: CodeBlock, settings: MottoSettings, state: EditorState, fold: FoldState): boolean {
  if (fold === 'expanded') return false;
  const from = fold === 'partial'
    ? state.doc.line(block.startLine + previewLineCount(block, settings) + 2).from : block.from + 1;
  const to = commandEnd(block, settings) +
    (fold === 'partial' || block.language === 'ansi' ||
      (settings.commandBlocks && block.terminal?.output !== undefined) ? 1 : 0);
  return state.selection.ranges.some(({ anchor, head }) =>
    (anchor >= from && anchor < to) || (head >= from && head < to));
}

function foldedBlocks(
  blocks: CodeBlock[], settings: MottoSettings, state: EditorState, overrides: Map<number, FoldState>,
): Map<number, FoldState> {
  const folds = new Map<number, FoldState>();
  for (const block of blocks) {
    if (settings.commandBlocks && block.commandFrom !== undefined) continue;
    if (settings.commandBlocks && block.terminal && editingWholeCommandSource(block, state)) continue;
    const foldState = resolveFoldState(block, settings, overrides.get(block.from));
    if (foldState === 'expanded') continue;
    if (hiddenBodyContainsSelection(block, settings, state, foldState)) {
      overrides.set(block.from, 'expanded');
    } else folds.set(block.from, foldState);
  }
  return folds;
}

function decorate(
  blocks: CodeBlock[], settings: MottoSettings, folds: Map<number, FoldState>, state: EditorState,
  outputs: Map<number, OutputState>, ansiEditing: Set<number>, commandWraps: Map<number, boolean>,
  sessionPrompts: Map<number, SessionPromptMode>, foldedSessions: Set<number>, mode: ColorMode,
  remove: DeleteBlock, getSessionActions: GetSessionActions, renderMarkdown?: RenderSessionMarkdown,
): Pick<HeaderState, 'decorations' | 'sessionDecorations' | 'sessionFrameColor' | 'commandText' | 'hasCommandWrapOverrides'> {
  const decorations: Range<Decoration>[] = [];
  const sessionDecorations: Range<Decoration>[] = [];
  const commandText: Range<Decoration>[] = [];
  const mobile = Platform.isMobile;
  const continuation = terminalContinuationMatcher(settings.terminalContinuationPatterns);
  const toggleWidthClasses = outputToggleClasses(settings.outputToggleStyles);
  const sessionStyle = settings.sessionHeader[mode];
  let hasCommandWrapOverrides = false;
  let foldedThrough = -1;
  let highlightedSession: number | undefined;
  for (const block of blocks) {
    if (block.from <= foldedThrough) continue;
    if (isHippoBlock(block)) {
      if (state.readOnly || !selectionInsideBlock(block, state)) {
        decorations.push(Decoration.replace({
          block: true, widget: new HippoWidget(settings.tapMyHippo, block.hippoFarm, state.readOnly ? undefined : remove),
        }).range(block.from, block.to));
      }
      continue;
    }
    if (settings.commandBlocks && block.commandFrom !== undefined) continue;
    const foldState = folds.get(block.from) ?? 'expanded';
    const terminal = settings.commandBlocks ? block.terminal : undefined;
    if (terminal?.sessionFrom === block.from) {
      const members = sessionMembers(blocks, block.from);
      const content = terminal.sessionHeader;
      const folded = foldedSessions.has(block.from);
      const presentation = {
        display: settings.sessionMenuDisplay,
        label: settings.sessionLabel,
        commandCount: sessionCommandCopies(members, continuation).length,
        hasOutputs: members.some((member) => member.terminal?.output),
        colors: settings.sessionMenuColors,
        outputToggleIcons: settings.sessionOutputToggleIcons,
      };
      if (content) {
        const from = state.doc.line(content.startLine + 1).from;
        const to = state.doc.line(block.startLine).to;
        if (state.readOnly || !selectionInsideRange(state, from, to)) {
          if (sessionStyle.highlight) highlightedSession = block.from;
          sessionDecorations.push(Decoration.replace({
            block: true,
            widget: new SessionMenuWidget(block.from, {
              ...presentation,
              header: {
                content, settings: settings.sessionHeader, mode, folded,
                ...(renderMarkdown ? { descriptionRenderer: {
                  render: renderMarkdown, path: state.field(editorInfoField, false)?.file?.path ?? '',
                } } : {}),
              },
            }, getSessionActions),
          }).range(from, to));
        }
        if (folded) {
          foldedThrough = commandEnd(members[members.length - 1]!, settings);
          sessionDecorations.push(Decoration.replace({ block: true }).range(block.from, foldedThrough));
          continue;
        }
      } else {
        decorations.push(Decoration.widget({
          block: true, side: -2, widget: new SessionMenuWidget(block.from, presentation, getSessionActions),
        }).range(block.from));
      }
    }
    const inSessionFrame = highlightedSession !== undefined && terminal?.sessionFrom === highlightedSession;
    const lastInSession = terminal?.session === 'last' || terminal?.session === 'single';
    const sessionPiece = (endsBlock: boolean): SessionPiece => inSessionFrame
      ? endsBlock && lastInSession ? 'last' : 'middle'
      : undefined;
    const promptMode = terminal ? sessionPrompts.get(block.from) : undefined;
    const display = withSessionPrompt(block, promptMode);
    const forceHeader = forcesPromptHeader(block, promptMode);
    const preview = foldState === 'partial' ? previewLineCount(block, settings) : undefined;
    const hasHeader = forceHeader || shouldShowHeader(settings.headerDisplay, block.hasParameters);
    const canRemoveBlock = terminal && !state.readOnly && !block.unclosed && !terminal.output?.unclosed;
    if (hasHeader) {
      decorations.push(Decoration.widget({
        widget: new HeaderWidget(display, settings, foldState, forceHeader,
          !mobile && canRemoveBlock && foldState === 'folded' ? remove : undefined, sessionPiece(foldState === 'folded')),
        block: true, side: -1,
      }).range(block.from));
      decorations.push(foldState === 'folded'
        ? Decoration.replace({ block: true }).range(block.from, commandEnd(block, settings))
        : Decoration.line({ class: 'motto-code-block-start' }).range(block.from));
    }
    if (foldState === 'folded') continue;
    if (block.language === 'ansi' && !terminal && !ansiEditing.has(block.from)) {
      decorations.push(Decoration.replace({
        widget: new AnsiWidget(block, settings, preview), block: true,
      }).range(block.from, block.to));
      if (preview !== undefined) decorations.push(Decoration.widget({
        widget: new ExpandWidget(block.from, block.lineCount - preview), block: true, side: 1,
      }).range(block.to));
      continue;
    }
    if (preview !== undefined) {
      decorations.push(Decoration.line({ attributes: {
        class: 'motto-preview-end',
        style: `--motto-preview-lines: ${preview}`,
      } }).range(state.doc.line(block.startLine + preview + 1).from));
      const from = state.doc.line(block.startLine + preview + 2).from;
      decorations.push(Decoration.replace({
        block: true, widget: new ExpandWidget(block.from, block.lineCount - preview, sessionPiece(true)),
      }).range(from, block.to));
    }
    if (terminal) {
      decorations.push(Decoration.line({ class: 'motto-command-start' }).range(block.from));
      const output = terminal.output;
      const outputState = outputs.get(block.from);
      const editingOutput = output !== undefined && selectionInsideBlock(output, state);
      const open = editingOutput || outputState?.open === true;
      const outputPreview = output && outputState && !editingOutput ? outputPreviewLineCount(output, outputState) : undefined;
      const commandPiece = sessionPiece(preview === undefined && (!output || !open));
      decorateSessionLines(decorations, state.doc, block.startLine,
        preview === undefined ? block.endLine : block.startLine + preview, commandPiece);
      if (output) {
        if (!open || preview !== undefined) {
          decorations.push(Decoration.replace({ block: true }).range(output.from, output.to));
        } else if (editingOutput) {
          decorateSessionLines(decorations, state.doc, output.startLine, output.endLine, sessionPiece(true));
          for (let line = output.startLine; line <= output.endLine; line++) {
            decorations.push(Decoration.line({ class: 'motto-command-output-source' }).range(state.doc.line(line + 1).from));
          }
        } else decorations.push(Decoration.replace({
          block: true, widget: new OutputWidget(block.from, output, outputPreview,
            mobile ? toggleWidthClasses : '', state.readOnly || output.unclosed ? undefined : remove, sessionPiece(true)),
        }).range(output.from, output.to));
      }
      const bodyLine = block.startLine + 2;
      const editing = hasCommandCaret(block, state);
      const showDelete = canRemoveBlock && (!mobile || editing);
      if (editingWholeCommandSource(block, state)) {
        if (showDelete) decorateCommandDeletion(decorations, state.doc.line(bodyLine).from, block.from, editing, remove);
        continue;
      }
      // Newly revealed lines may not yet have Obsidian's background decorations.
      if (preview === undefined && !block.unclosed) {
        decorations.push(Decoration.line({ class: 'HyperMD-codeblock-bg HyperMD-codeblock-end-bg' })
          .range(state.doc.line(block.endLine + 1).from));
      }
      const commands = splitCommands(block.text, block.language, terminal.multi);
      const prefixes = commandContinuationPrefixes(block, continuation);
      const prefixesByLine = new Map(prefixes.map((prefix) => [prefix.line, prefix]));
      const bodyLines = prefixes.length ? block.text.split('\n') : [];
      const prompt = formatCommandPrompt(block.language, display.terminal);
      const partialOutput = open && outputPreview !== undefined;
      const count = preview ?? block.lineCount;
      const emptyCommand = output !== undefined && commands.length === 0;
      const emptyBodyLine = emptyCommand && block.lineCount > 0;
      const emptyPreview = emptyCommand && block.lineCount === 0 &&
        !selectionInsideBlock(block, state, block.from + 1);
      // Reuse the normal command-row decorations when a real body line is available.
      if (emptyBodyLine) commands.push({ from: 0, to: 0, startLine: 0, endLine: 0 });
      const first = commands[0];
      const firstVisible = first !== undefined && first.startLine < count;
      if (emptyPreview) {
        const closing = state.doc.line(block.startLine + 2);
        decorations.push(Decoration.replace({
          block: true, widget: new CommandWidget(block.from, '', prompt, true, open, partialOutput,
            settings.outputToggleStyles, settings.tapMyHippo, {
              ...(!state.readOnly ? { editAt: closing.from } : {}),
              fallback: {
                prefix: /^[ \t>]*/u.exec(closing.text)![0],
                ...(!mobile && canRemoveBlock ? { remove } : {}),
                sessionPiece: commandPiece,
              },
            }),
        }).range(block.from, block.to));
      } else {
        if (showDelete) {
          const anchor = firstVisible ? state.doc.line(bodyLine + first.startLine).from : block.from;
          decorateCommandDeletion(decorations, anchor, block.from, editing, remove);
        }
      }
      const promptWidth = commandPromptStyle(prompt, block.from);
      const lastCommand = commands[commands.length - 1];
      const outputToolsWidth = emptyBodyLine && !state.readOnly ? '100px' : '68px';
      let commandIndex = 0;
      let command: CommandRange | undefined = commands[0];
      let wrap: boolean | undefined;
      for (let line = 0; line < count; line++) {
        const { from, to } = state.doc.line(bodyLine + line);
        if (command && line > command.endLine) {
          command = commands[++commandIndex];
          wrap = undefined;
        }
        if (command?.startLine === line) {
          wrap = commandWraps.get(from) ?? (mobile ? true : undefined);
          if (wrap !== undefined) hasCommandWrapOverrides = true;
        }
        const withToggle = output !== undefined && lastCommand?.startLine === line && lastCommand.endLine < count;
        decorations.push(Decoration.line({ attributes: {
          class: `motto-command-line HyperMD-codeblock-bg${wrap === undefined ? '' : wrap ? ' motto-command-wrap' : ' motto-command-nowrap'}` +
            (prompt.inlineContext ? ' motto-command-inline-prompt' : '') +
            (withToggle && toggleWidthClasses ? ` ${toggleWidthClasses}` : ''),
          style: `${promptWidth}--motto-command-tools-width: ${withToggle ? outputToolsWidth : '36px'}`,
        } }).range(from));
        if (prompt.inlineContext) {
          decorations.push(Decoration.widget({
            widget: new PromptRulerWidget(prompt, block.from), side: -2,
          }).range(from));
        }
        if (terminal.multi && !state.readOnly && (!command || command.startLine > line) &&
          state.selection.ranges.some(({ empty, head }) => empty && head >= from && head <= to)) {
          decorations.push(Decoration.widget({
            widget: new CommandWidget(block.from, '', prompt, false, false, false,
              settings.outputToggleStyles, settings.tapMyHippo),
            side: -1,
          }).range(from));
        }
        if (wrap === false && from < to) {
          commandText.push(commandScroll.range(from, to));
        } else if (mobile && wrap && from < to) {
          for (const { 0: word, index } of state.doc.sliceString(from, to).matchAll(/\S+/gu)) {
            commandText.push(commandWord.range(from + index, from + index + word.length));
          }
        }
        const prefix = prefixesByLine.get(line);
        if (prefix && !state.selection.ranges.some((selection) => selection.from <= to && selection.to >= from)) {
          const body = bodyLines[line]!;
          const start = to - body.length;
          if (start >= from && state.doc.sliceString(start, to) === body) {
            decorations.push(Decoration.replace({}).range(start, start + prefix.to - prefix.from));
          }
        }
      }
      for (const [index, command] of commands.entries()) {
        if (command.startLine >= count) continue;
        const next = commands[index + 1];
        if (settings.commandSpacing !== 'small' && next && next.startLine < count) {
          decorations.push(Decoration.line({
            class: `motto-command-gap motto-command-spacing-${settings.commandSpacing}`,
          }).range(state.doc.line(block.startLine + command.endLine + 2).from));
        }
        const line = state.doc.line(bodyLine + command.startLine);
        decorations.push(Decoration.widget({
          widget: new CommandWidget(block.from, commandCopyText(block, command, prefixes), prompt,
            output !== undefined && index === commands.length - 1 && command.endLine < count, open, partialOutput,
            settings.outputToggleStyles, settings.tapMyHippo,
            emptyBodyLine && !state.readOnly ? { editAt: line.to } : undefined),
          side: -1,
        }).range(line.from));
      }
      continue;
    }
    if (!shouldShowLineNumbers(settings.lineNumbers, block.lineCount)) continue;
    for (let number = 1; number <= (preview ?? block.lineCount); number++) {
      const from = state.doc.line(block.startLine + number + 1).from;
      decorations.push(Decoration.line({ attributes: {
        class: 'motto-numbered-line',
        style: `--motto-line-number-width: ${lineNumberWidth(block.lineCount)}`,
      } }).range(from));
      decorations.push(Decoration.widget({ widget: new LineNumberWidget(number), side: -1 }).range(from));
    }
  }
  return {
    decorations: Decoration.set(decorations, true),
    sessionDecorations: Decoration.set(sessionDecorations, true),
    sessionFrameColor: sessionStyle.highlight ? sessionHeaderBackgroundCss(sessionStyle) : '',
    commandText: Decoration.set(commandText, true),
    hasCommandWrapOverrides,
  };
}

export function createEditorHeaders(
  getSettings: () => MottoSettings, editSession?: EditTerminalSession, renderMarkdown?: RenderSessionMarkdown,
): {
  extension: Extension; refresh: () => void;
  refreshSessionTheme: () => void;
  setNoteFolds: (editor: Editor, action: NoteFoldAction, checking: boolean) => boolean;
} {
  const refresh = StateEffect.define<null>();
  const changeSessionTheme = StateEffect.define<ColorMode>();
  const views = new Set<EditorView>();
  function readBlocks(livePreview: boolean, source: string): CodeBlock[] {
    if (!livePreview) return [];
    const settings = getSettings();
    const result = parseCodeBlocks(source, settings);
    reportDiagnostics(result.diagnostics, 'editor');
    return result.blocks.filter((block) => isCodeBlockEnabled(block, settings));
  }
  const field = StateField.define<HeaderState>({
    create(state) {
      const livePreview = state.field(editorLivePreviewField, false) === true;
      const blocks = readBlocks(livePreview, state.doc.toString());
      const settings = getSettings();
      const overrides = new Map<number, FoldState>();
      const folds = foldedBlocks(blocks, settings, state, overrides);
      const outputs = outputStates(blocks, settings, state);
      const ansiEditing = editingAnsiBlocks(blocks, settings, state);
      const commandWraps = new Map<number, boolean>();
      const sessionPrompts = new Map<number, SessionPromptMode>();
      const foldedSessions = new Set<number>();
      const mode = colorMode(document);
      return {
        livePreview, blocks, folds, overrides, outputs, pendingOutputResets: new Set(),
        sessionPrompts, foldedSessions, ansiEditing, commandWraps, mode,
        ...decorate(blocks, settings, folds, state, outputs, ansiEditing, commandWraps, sessionPrompts, foldedSessions,
          mode, remove, getSessionActions, renderMarkdown),
      };
    },
    update(previous, transaction) {
      const livePreview = transaction.state.field(editorLivePreviewField, false) === true;
      const reparse = transaction.docChanged || livePreview !== previous.livePreview ||
        transaction.effects.some((effect) => effect.is(refresh));
      const bulkAction = transaction.effects.find((effect) => effect.is(changeNoteFolds))?.value;
      const sessionOutput = transaction.effects.find((effect) => effect.is(changeSessionOutputs))?.value;
      const sessionPrompt = transaction.effects.find((effect) => effect.is(changeSessionPrompt))?.value;
      const mode = transaction.effects.find((effect) => effect.is(changeSessionTheme))?.value ?? previous.mode;
      if (!reparse && mode === previous.mode && transaction.startState.readOnly === transaction.state.readOnly &&
        !bulkAction && !sessionOutput && !sessionPrompt &&
        !transaction.effects.some((effect) =>
        effect.is(toggleFold) || effect.is(toggleSessionFold) || effect.is(changeOutput) || effect.is(changeCommandWrap)) &&
          !(transaction.selection && (previous.folds.size > 0 || previous.outputs.size > 0 ||
            previous.blocks.some((block) => block.language === 'ansi' || isHippoBlock(block) ||
              (block.terminal && (block.terminal.sessionHeader || block.terminal.multi || block.lineCount > 1 ||
                hasCommandCaret(block, transaction.startState) !== hasCommandCaret(block, transaction.state))))))) return previous;
      const blocks = reparse ? readBlocks(livePreview, transaction.state.doc.toString()) : previous.blocks;
      const settings = getSettings();
      const byFrom = new Map(blocks.map((block) => [block.from, block]));
      const mapCommand = (block: CodeBlock) => {
        const from = transaction.changes.mapPos(block.from, 1, MapMode.TrackAfter);
        const candidate = from !== null ? byFrom.get(from) : undefined;
        if (candidate?.terminal) return candidate;
        // An opening fence can be replaced while its closing fence still identifies the same block.
        const start = transaction.changes.mapPos(block.from, -1);
        const end = transaction.changes.mapPos(block.to, -1, MapMode.TrackBefore);
        const edited = byFrom.get(start);
        return edited?.terminal && edited.to === end ? edited : undefined;
      };
      const foldedSessions = new Set<number>();
      if (settings.commandBlocks) {
        for (const block of previous.blocks) {
          if (!previous.foldedSessions.has(block.from)) continue;
          const candidate = mapCommand(block);
          if (candidate?.terminal?.sessionHeader) foldedSessions.add(candidate.from);
        }
      }
      for (const effect of transaction.effects) {
        if (effect.is(toggleSessionFold) && byFrom.get(effect.value)?.terminal?.sessionHeader) {
          if (!foldedSessions.delete(effect.value)) foldedSessions.add(effect.value);
        }
      }
      if (sessionOutput?.expandSession) foldedSessions.delete(sessionOutput.from);
      for (const from of foldedSessions) {
        const members = sessionMembers(blocks, from);
        const end = commandEnd(members[members.length - 1]!, settings);
        if (selectionInsideRange(transaction.state, from + 1, end)) foldedSessions.delete(from);
      }
      const sessionPrompts = new Map<number, SessionPromptMode>();
      if (previous.sessionPrompts.size > 0) {
        for (const block of previous.blocks) {
          const mode = previous.sessionPrompts.get(block.from);
          if (!mode) continue;
          const candidate = mapCommand(block);
          if (candidate) sessionPrompts.set(candidate.from, mode);
        }
      }
      if (sessionPrompt) {
        for (const block of sessionMembers(blocks, sessionPrompt.from)) {
          if (sessionPrompt.mode === null) sessionPrompts.delete(block.from);
          else sessionPrompts.set(block.from, sessionPrompt.mode);
        }
      }
      const commandWraps = new Map<number, boolean>();
      if (livePreview && settings.commandBlocks) {
        for (const [from, wrap] of previous.commandWraps) {
          const mapped = transaction.changes.mapPos(from, 1, MapMode.TrackAfter);
          if (mapped !== null) commandWraps.set(transaction.state.doc.lineAt(mapped).from, wrap);
        }
      }
      const visibleBlocks = blocks.filter((block) => hasFoldableHeader(block, settings));
      const overrides = new Map<number, FoldState>();
      for (const block of previous.blocks) {
        const override = previous.overrides.get(block.from);
        if (override === undefined) continue;
        const from = transaction.changes.mapPos(block.from, 1, MapMode.TrackAfter);
        const to = transaction.changes.mapPos(block.to, -1, MapMode.TrackBefore);
        if (from !== null && visibleBlocks.some((candidate) =>
          candidate.from === from && candidate.to === to && candidate.fold === block.fold &&
          candidate.previewLines === block.previewLines)) {
          overrides.set(from, override);
        }
      }
      if (bulkAction === 'reset-folds') overrides.clear();
      else if (bulkAction) {
        for (const block of visibleBlocks) {
          const override = noteFoldOverride(block, settings, bulkAction);
          if (override) overrides.set(block.from, override);
        }
      }
      const outputMembers = sessionOutput ? sessionMembers(blocks, sessionOutput.from) : [];
      if (sessionOutput?.action === 'open-outputs') {
        for (const block of outputMembers) {
          const override = noteFoldOverride(block, settings, sessionOutput.action);
          if (override) overrides.set(block.from, override);
        }
      }
      const folds = foldedBlocks(visibleBlocks, settings, transaction.state, overrides);
      const mappedOutputs = new Map<number, OutputState>();
      const pendingOutputResets = new Set<number>();
      const compareSource = transaction.docChanged &&
        !transaction.isUserEvent(applyPromptEvent) && !transaction.isUserEvent(insertCommandBodyEvent);
      const changed = (before: CodeBlock, after: CodeBlock) => compareSource &&
        transaction.changes.touchesRange(before.from, before.to) &&
        transaction.startState.doc.sliceString(before.from, before.to) !== transaction.state.doc.sliceString(after.from, after.to);
      for (const block of previous.blocks) {
        const output = block.terminal?.output;
        const open = previous.outputs.get(block.from);
        if (!output || open === undefined) continue;
        const candidate = mapCommand(block);
        const nextOutput = candidate?.terminal?.output;
        if (!candidate || !nextOutput) continue;
        const sameOutput = nextOutput.from === transaction.changes.mapPos(output.from, 1, MapMode.TrackAfter) &&
          nextOutput.to === transaction.changes.mapPos(output.to, -1, MapMode.TrackBefore);
        const reset = !sameOutput || changed(block, candidate) || changed(output, nextOutput) ||
          nextOutput.fold !== output.fold || nextOutput.previewLines !== output.previewLines;
        if (!reset) mappedOutputs.set(candidate.from, open);
        // Keep the source visible while editing without saving the forced-open state over the reset.
        if ((reset || previous.pendingOutputResets.has(block.from)) && selectionInsideBlock(nextOutput, transaction.state)) {
          pendingOutputResets.add(candidate.from);
        }
      }
      if (bulkAction === 'reset-folds') mappedOutputs.clear();
      else if (bulkAction) {
        const outputOverride = noteOutputOverride(bulkAction);
        if (outputOverride) {
          for (const block of blocks) {
            if (block.terminal?.output) mappedOutputs.set(block.from, outputOverride);
          }
        }
      }
      if (sessionOutput) {
        for (const block of outputMembers) {
          const output = block.terminal?.output;
          if (output) mappedOutputs.set(block.from, sessionOutput.action === 'reset-outputs'
            ? initialOutputState(output) : noteOutputOverride(sessionOutput.action));
          pendingOutputResets.delete(block.from);
        }
      }
      const outputs = outputStates(blocks, settings, transaction.state, mappedOutputs, pendingOutputResets);
      const mappedAnsiEditing = new Set<number>();
      for (const from of previous.ansiEditing) {
        const mapped = transaction.changes.mapPos(from, 1, MapMode.TrackAfter);
        if (mapped !== null) mappedAnsiEditing.add(mapped);
      }
      for (const effect of transaction.effects) {
        if (effect.is(changeCommandWrap)) {
          commandWraps.set(effect.value.from, effect.value.wrap);
          continue;
        }
        if (effect.is(changeOutput)) {
          const output = outputs.get(effect.value.from);
          const block = blocks.find((candidate) => candidate.from === effect.value.from)?.terminal?.output;
          if (output && block) outputs.set(effect.value.from, effect.value.action === 'expand'
            ? { open: true, fullyExpanded: true } : nextOutputState(block, output));
          continue;
        }
        if (!effect.is(toggleFold)) continue;
        mappedAnsiEditing.delete(effect.value);
        const block = visibleBlocks.find((block) => block.from === effect.value);
        if (!block) continue;
        const next = nextFoldState(block, settings, folds.get(effect.value) ?? 'expanded');
        if (next === 'expanded') folds.delete(effect.value);
        else folds.set(effect.value, next);
        overrides.set(effect.value, next);
      }
      const ansiEditing = editingAnsiBlocks(blocks, settings, transaction.state, mappedAnsiEditing);
      return {
        livePreview, blocks, folds, overrides, outputs, pendingOutputResets, sessionPrompts, foldedSessions, ansiEditing, commandWraps, mode,
        ...decorate(blocks, settings, folds, transaction.state, outputs, ansiEditing, commandWraps, sessionPrompts, foldedSessions,
          mode, remove, getSessionActions, renderMarkdown),
      };
    },
    provide: (field) => [
      // The authored header must win over Obsidian's native callout replacement for the same range.
      Prec.highest(EditorView.decorations.from(field, (value) => value.sessionDecorations)),
      EditorView.decorations.from(field, (value) => value.decorations),
      // Keep command text containers outside syntax marks, including in older CodeMirror hosts.
      Prec.lowest((EditorView.outerDecorations ?? EditorView.decorations).from(field, (value) => value.commandText)),
      EditorView.editorAttributes.from(field, ({ hasCommandWrapOverrides, sessionFrameColor }) => ({
        ...(hasCommandWrapOverrides ? { class: 'motto-command-wrap-overrides' } : {}),
        ...(sessionFrameColor ? { style: `--motto-session-frame-color: ${sessionFrameColor}` } : {}),
      })),
    ],
  });
  function moveIntoSessionHeader(view: EditorView, key: 'ArrowDown' | 'ArrowUp' | 'ArrowLeft' | 'ArrowRight'): boolean {
    const { state } = view;
    const selection = state.selection.main;
    const { sessionDecorations } = state.field(field);
    if (state.readOnly || view.composing || !selection.empty || state.selection.ranges.length !== 1 ||
        !sessionDecorations.size) return false;
    const { head } = key === 'ArrowDown' || key === 'ArrowUp'
      ? view.moveVertically(selection, key === 'ArrowDown')
      : view.moveByChar(selection, (key === 'ArrowRight') === (view.textDirection === Direction.LTR));
    let anchor: number | undefined;
    sessionDecorations.between(Math.min(head, selection.head), Math.max(head, selection.head), (from, to, decoration) => {
      // Caret motion can skip a replaced callout; enter its source instead.
      if (!(decoration.spec.widget instanceof SessionMenuWidget)) return;
      if (selection.head < from && head >= from) anchor = Math.min(anchor ?? from, from);
      if (selection.head > to && head <= to) anchor = Math.max(anchor ?? to, to);
    });
    if (anchor === undefined) return false;
    view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select' });
    return true;
  }

  function getSessionActions(view: EditorView, from: number): SessionMenuActions | undefined {
    const snapshot = view.state.doc;
    const file = view.state.field(editorInfoField, false)?.file;
    const path = file?.path ?? '';
    const { blocks, foldedSessions } = view.state.field(field);
    const members = sessionMembers(blocks, from);
    const first = members[0];
    if (!first?.terminal) return;
    const terminal = first.terminal;
    const content = terminal.sessionHeader;
    const commands = sessionCommandCopies(members, terminalContinuationMatcher(getSettings().terminalContinuationPatterns));
    const run = (action: () => void) => {
      const current = sessionMembers(view.state.field(field).blocks, from);
      if (view.state.doc !== snapshot || current.length !== members.length ||
        members.some((block, index) => block.from !== current[index]?.from)) {
        new Notice('Motto Code Block: This session has changed. Reopen its menu and try again.');
        return;
      }
      action();
    };
    const addHeader = () => run(() => {
      if (view.state.readOnly) {
        new Notice('Motto Code Block: This note is read-only.');
        return;
      }
      const info = first.infoRange;
      const fence = info && /(?:`{3,}|~{3,})[ \t]*$/u.exec(snapshot.sliceString(from, info.from));
      if (!fence) {
        new Notice('Motto Code Block: Could not add a session header. Check the first opening fence.');
        return;
      }
      const prefix = snapshot.sliceString(from, from + fence.index);
      // Continue Markdown containers without repeating an opening list marker.
      const indent = prefix.replace(/[^ \t>]/g, ' ');
      const line = snapshot.lineAt(from);
      const separate = prefix === indent && line.number > 1 && snapshot.line(line.number - 1).text.trim() !== '';
      const [title, ...body] = sessionHeaderTemplate(terminal);
      view.dispatch({
        changes: { from, to: from + prefix.length, insert: Text.of([
          ...(separate ? [indent.trimEnd()] : []), prefix + title, ...body.map((row) => indent + row), indent,
        ]) },
        selection: { anchor: from + (separate ? indent.trimEnd().length + 1 : 0) + prefix.length + title.length },
        scrollIntoView: true,
        userEvent: 'input',
      });
      view.focus();
    });
    const writePrompt = (mode: SessionPromptMode) => run(() => {
      if (view.state.readOnly) {
        new Notice('Motto Code Block: This note is read-only.');
        return;
      }
      const changes: { from: number; to: number; insert: string }[] = [];
      for (const block of members) {
        const range = block.infoRange;
        const info = range && snapshot.sliceString(range.from, range.to);
        const updated = info === undefined ? undefined : updatePromptDisplayInfo(info, mode);
        if (!range || updated === undefined) {
          new Notice('Motto Code Block: Could not update the session. Check its opening fences.');
          return;
        }
        if (updated !== info) changes.push({ ...range, insert: updated });
      }
      view.dispatch({
        changes,
        effects: preserveScroll(view, changeSessionPrompt.of({ from, mode: null })),
        userEvent: applyPromptEvent,
      });
    });
    const editBoundaries = editSession && (() => run(() => {
      const source = snapshot.toString();
      const editable = sessionForNote(source, members);
      if (!editable) {
        new Notice('Motto Code Block: Only sessions with closed, top-level code fences can be edited.');
        return;
      }
      void editSession(editable.session, path, 'note').then((markdown) => {
        if (markdown === undefined) return;
        if (!views.has(view) || !view.state.field(field).livePreview || view.state.readOnly ||
            view.state.field(editorInfoField, false)?.file !== file || (file && file.path !== path)) {
          new Notice('Motto Code Block: This session is no longer editable.');
          return;
        }
        run(() => {
          const { from, to } = editable;
          const insert = noteSessionReplacement(source, from, to, markdown, getSettings());
          if (insert !== source.slice(from, to)) {
            view.dispatch({ changes: { from, to, insert }, userEvent: 'motto.edit-session-boundaries' });
          }
        });
      });
    }));
    return {
      hasOutputs: members.some((block) => block.terminal?.output),
      hasCommands: commands.length > 0,
      changeOutputs: (action, options) => run(() => {
        const affected = members.find((block) => hidesEditingOutput(block, view.state, action));
        view.dispatch({
          effects: preserveScroll(view, changeSessionOutputs.of({ from, action, expandSession: options?.expandSession === true })),
          ...(affected ? { selection: { anchor: affected.from } } : {}),
        });
      }),
      changeWrap: (wrap) => run(() => {
        const effects = members.flatMap((block) => splitCommands(block.text, block.language, block.terminal?.multi)
          .map(({ startLine }) => changeCommandWrap.of({ from: snapshot.line(block.startLine + startLine + 2).from, wrap })));
        if (effects.length) view.dispatch({ effects: preserveScroll(view, effects) });
      }),
      changePrompt: (mode) => run(() => {
        view.dispatch({ effects: preserveScroll(view, changeSessionPrompt.of({ from, mode })) });
      }),
      ...(!view.state.readOnly ? { writePrompt } : {}),
      ...(!content && !view.state.readOnly ? { addHeader } : {}),
      ...(editBoundaries && !view.state.readOnly ? { editBoundaries } : {}),
      ...(content ? {
        toggleFold: () => run(() => {
          const end = commandEnd(members[members.length - 1]!, getSettings());
          const moveCaret = !foldedSessions.has(from) && selectionInsideRange(view.state, from + 1, end);
          view.dispatch({
            effects: preserveScroll(view, toggleSessionFold.of(from)),
            ...(moveCaret ? { selection: { anchor: from } } : {}),
          });
        }),
      } : {}),
      copyCommands: () => run(() => { void copyCode(view.dom.ownerDocument, commands.join('\n')); }),
    };
  }

  const remove: DeleteBlock = (view, blockFrom, scope) => {
    const state = view.state;
    const { blocks, livePreview } = state.field(field);
    const block = blocks.find((block) => block.from === blockFrom && (scope === 'hippo' ? isHippoBlock(block) : block.terminal));
    const range = block && terminalDeleteRange(block, scope === 'output' ? 'output' : 'block');
    if (!livePreview || state.readOnly || !range) {
      const kind = scope === 'hippo' ? 'Hippo' : 'terminal';
      new Notice(`Motto Code Block: This ${kind} block is no longer available for deletion.`);
      return;
    }
    const { first, last } = range;
    let from = first.from;
    const followingLine = last.endLine + 2;
    const next = followingLine <= state.doc.lines ? state.doc.line(followingLine) : undefined;
    const to = next?.from ?? state.doc.length;
    if (!next && from > 0) from--;
    let insert = '';
    if (next && blocks.some((block) => block.from === next.from && block.commandFrom === undefined)) {
      const joined = state.doc.sliceString(0, from) + state.doc.sliceString(to);
      const following = parseCodeBlocks(joined, getSettings()).blocks.find((block) => block.from === from);
      // Do not turn a previously unrelated fence into the preceding command's output.
      if (following?.commandFrom !== undefined) {
        const quotePrefix = /^[ \t]*(?:>[ \t]*)+/.exec(next.text)?.[0].trimEnd() ?? '';
        insert = quotePrefix + state.lineBreak;
      }
    }
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from }, userEvent: 'motto.delete-block' });
    view.focus();
  };
  return {
    extension: [
      field,
      terminalDeletionPreview,
      EditorView.editorAttributes.of(() => {
        const settings = getSettings();
        const classes = inlinePromptColorClasses(settings.colorInlinePrompts);
        if (Platform.isMobile) classes.push('motto-mobile-commands');
        return {
          class: classes.join(' '),
          style: outputBackgroundMixProperties(settings.outputBackgrounds).map(([name, value]) => `${name}: ${value}`).join('; '),
        };
      }),
      Prec.high(EditorView.domEventHandlers({ paste: (event, view) => pasteAnsi(event, view, getSettings()) })),
      Prec.high(keymap.of([
        ...(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'] as const).map((key) => ({
          key, run: (view: EditorView) => moveIntoSessionHeader(view, key),
        })),
        {
          key: 'Mod-a',
          run(view) {
            const { state } = view;
            const { livePreview, blocks } = state.field(field);
            if (!livePreview || state.selection.ranges.length !== 1) return false;
            const selection = state.selection.main;
            for (const block of blocks) {
              if (block.lineCount === 0) continue;
              const from = state.doc.line(block.startLine + 2).from;
              const to = state.doc.line(block.startLine + block.lineCount + 1).to;
              if (from === to || selection.from < from || selection.to > to) continue;
              if (selection.from === from && selection.to === to) return false;
              view.dispatch({ selection: { anchor: from, head: to }, userEvent: 'select' });
              return true;
            }
            return false;
          },
        },
      ])),
      ViewPlugin.define((view) => {
        views.add(view);
        const promptWidths = observePromptWidths(view);
        const content = view.contentDOM;
        const ElementClass = content.ownerDocument.defaultView?.Element ?? Element;
        let hovered: HTMLButtonElement | null = null;
        let previewWidgets = new Set<HTMLElement>();
        const syncDeletePreviewWidgets = () => {
          const { range } = view.state.field(terminalDeletionPreview);
          if (!range && !previewWidgets.size) return;
          const next = new Set<HTMLElement>();
          if (range) {
            for (const widget of content.querySelectorAll<HTMLElement>(
              ':scope > :is(.motto-command-header, .motto-command-empty-line, .motto-expand-footer, .motto-command-output)',
            )) {
              const from = view.posAtDOM(widget);
              if (from >= range.from && from <= range.to) {
                widget.classList.add('motto-delete-preview');
                next.add(widget);
              }
            }
          }
          for (const widget of previewWidgets) if (!next.has(widget)) widget.classList.remove('motto-delete-preview');
          previewWidgets = next;
        };
        const updateDeletePreview = (event: PointerEvent) => {
          if (event.pointerType !== 'mouse') return;
          const target = event.type === 'pointerover' ? event.target : event.relatedTarget;
          const button = target instanceof ElementClass && content.contains(target)
            ? target.closest<HTMLButtonElement>(terminalDeleteControl) : null;
          if (hovered === button) return;
          hovered = button;
          const { blocks, livePreview } = view.state.field(field);
          const scope = button?.classList.contains('motto-command-delete') ? 'block' : 'output';
          const position = button && livePreview ? view.posAtDOM(button) : -1;
          const block = position >= 0 ? blocks.find(({ from, to, terminal }) => terminal &&
            (scope === 'block' ? from <= position && position <= to : terminal.output?.from === position)) : undefined;
          const range = block && terminalDeleteRange(block, scope);
          view.dispatch({ effects: previewTerminalDeletion.of(range ? { from: range.first.from, to: range.last.to } : null) });
          syncDeletePreviewWidgets();
        };
        content.addEventListener('pointerover', updateDeletePreview);
        content.addEventListener('pointerout', updateDeletePreview);
        const place = () => {
          if (view.state.field(field).livePreview) measureTerminalControls(view);
        };
        view.scrollDOM.addEventListener('scroll', place, { passive: true });
        place();
        if (view.state.field(field).livePreview) promptWidths.measure();
        return {
          update(update) {
            if (update.docChanged || !update.state.field(field).livePreview) hovered = null;
            if (update.geometryChanged || update.viewportChanged || update.docChanged ||
                update.startState.field(field).decorations !== update.state.field(field).decorations) {
              place();
              if (update.startState.field(field).livePreview || update.state.field(field).livePreview) promptWidths.measure();
            }
          },
          docViewUpdate: syncDeletePreviewWidgets,
          destroy() {
            content.removeEventListener('pointerover', updateDeletePreview);
            content.removeEventListener('pointerout', updateDeletePreview);
            view.scrollDOM.removeEventListener('scroll', place);
            promptWidths.destroy();
            views.delete(view);
          },
        };
      }),
    ],
    refresh: () => {
      for (const view of views) view.dispatch({ effects: refresh.of(null) });
    },
    refreshSessionTheme: () => {
      for (const view of views) {
        const mode = colorMode(view.dom.ownerDocument);
        if (mode !== view.state.field(field).mode) view.dispatch({ effects: changeSessionTheme.of(mode) });
        for (const host of view.contentDOM.querySelectorAll<HTMLElement>('[data-motto-session-from]')) {
          editorSessionMenus.get(host)?.refreshContrast();
        }
      }
    },
    setNoteFolds: (editor, action, checking) => {
      const view = [...views].find((candidate) => candidate.state.field(editorInfoField, false)?.editor === editor);
      if (!view) return false;
      const { state } = view;
      const { livePreview, blocks } = state.field(field);
      if (!livePreview) return false;
      if (!checking) {
        const settings = getSettings();
        const affected = blocks.find((block) => {
          const fold = noteFoldOverride(block, settings, action) ??
            (action === 'reset-folds' ? resolveFoldState(block, settings) : 'expanded');
          if (hasFoldableHeader(block, settings) && hiddenBodyContainsSelection(block, settings, state, fold)) return true;
          return settings.commandBlocks && (action === 'close-outputs' || action === 'reset-folds') &&
            hidesEditingOutput(block, state, action === 'reset-folds' ? 'reset-outputs' : action);
        });
        view.dispatch({
          effects: changeNoteFolds.of(action),
          ...(affected ? { selection: { anchor: affected.from }, scrollIntoView: true } : {}),
        });
      }
      return true;
    },
  };
}
