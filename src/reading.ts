import { MarkdownRenderChild, type MarkdownPostProcessorContext } from 'obsidian';
import { isCodeBlockEnabled, isHippoBlock, parseCodeBlocks, reportDiagnostics, type CodeBlock } from './codeblock';
import { copyCode, createExpandFooter, createHeader, setHeaderFoldState } from './render';
import { ReadingCodeLayout, shouldShowLineNumbers } from './line-numbers';
import { colorMode } from './dom';
import { sessionHeaderBackgroundCss, type ColorMode, type FoldState, type MottoSettings } from './settings';
import { hasFoldableHeader, initialOutputState, nextFoldState, nextOutputState, noteFoldOverride, noteOutputOverride, outputPreviewLineCount, previewLineCount, resolveFoldState, type NoteFoldAction, type OutputState } from './folding';
import { ReadingCommandView, ReadingOutputView, matchesReadingCode } from './command-reading';
import { ansiPreview } from './command-render';
import { HippoBlockView } from './hippo-block';
import { sameFarm } from './hippo-farm';
import { sessionCommandCopies } from './commands';
import { forcesPromptHeader, SessionMenu, withSessionPrompt, type SessionOutputAction, type SessionPromptMode } from './session-menu';
import type { RenderSessionMarkdown } from './session-header-view';
import { terminalContinuationMatcher } from './terminal-continuation';

interface SessionState {
  outputAction?: SessionOutputAction;
  expandOutputOwners?: boolean;
  wrap?: boolean;
  prompt?: SessionPromptMode;
  folded?: boolean;
}

interface ReadingDocument {
  docId: string;
  path: string;
  source: string;
  blocks: ReadonlyMap<number, CodeBlock>;
  sessions: Map<number, SessionState>;
  container?: HTMLElement;
}

interface Mount {
  child: MarkdownRenderChild;
  header: HTMLElement | null;
  block: CodeBlock;
  document: ReadingDocument;
  foldState: FoldState;
  foldOverride: FoldState | undefined;
  expandFooter: HTMLDivElement | null;
  layout: { destroy(): void } | null;
  outputState: OutputState | undefined;
  commandWraps: Map<number, boolean>;
  noteBodyChange?: NoteFoldChange;
  noteOutputChange?: NoteFoldChange;
  sessionMenu?: SessionMenu;
  sessionMode?: ColorMode;
}

interface NoteFoldChange {
  action: NoteFoldAction;
}

interface NoteFolds {
  path: string;
  refreshLayout: (() => void) | undefined;
  body?: NoteFoldChange;
  outputOwnerBody?: NoteFoldChange;
  output?: NoteFoldChange;
}

const readingScope = '.markdown-preview-view, .markdown-embed';
const sessionCallout = '.callout:is([data-callout="info" i], [data-callout="note" i])';

function addedPreElements(records: MutationRecord[]): Set<HTMLElement> {
  const added = new Set<HTMLElement>();
  for (const { addedNodes } of records) {
    for (const node of addedNodes) {
      if (!node.instanceOf(HTMLElement)) continue;
      if (node.matches('pre')) added.add(node);
      for (const pre of node.querySelectorAll<HTMLElement>('pre')) added.add(pre);
    }
  }
  return added;
}

export class ReadingHeaders {
  private readonly mounts = new Map<HTMLElement, Mount>();
  private readonly documents = new Map<string, ReadingDocument>();
  private readonly callouts = new Map<HTMLElement, {
    child: MarkdownRenderChild; document: ReadingDocument; start: number; end: number;
  }>();
  private readonly noteFolds = new WeakMap<HTMLElement, NoteFolds>();
  private noteFoldObserver?: MutationObserver;
  private readonly pendingScroll = new WeakMap<HTMLElement, AbortController>();
  private readonly readSource: (path: string) => Promise<string | undefined>;
  private readonly getSettings: () => MottoSettings;
  private readonly renderMarkdown: RenderSessionMarkdown | undefined;
  private disposed = false;

  constructor(
    readSource: (path: string) => Promise<string | undefined>,
    getSettings: () => MottoSettings,
    renderMarkdown?: RenderSessionMarkdown,
  ) {
    this.readSource = readSource;
    this.getSettings = getSettings;
    this.renderMarkdown = renderMarkdown;
  }

  async process(element: HTMLElement, context: MarkdownPostProcessorContext, previewSource?: string): Promise<void> {
    if (this.disposed || element.closest('.markdown-source-view, .motto-session-note-header')) return;
    this.foldsFor(element, context.sourcePath, true);
    const pres = [
      ...(element.matches('pre') ? [element] : []),
      ...element.querySelectorAll<HTMLElement>('pre'),
    ].filter((pre) => !pre.closest('.motto-command-view, .motto-ansi-view') &&
      (pre.querySelector(':scope > code') || !pre.textContent?.trim()));
    const callouts = [
      ...(element.matches(sessionCallout) ? [element] : []),
      ...element.querySelectorAll<HTMLElement>(sessionCallout),
    ];
    if (!pres.length && !callouts.length) return;
    const source = previewSource ?? await this.readSource(context.sourcePath);
    if (this.disposed || source === undefined) return;
    const settings = this.getSettings();
    const result = parseCodeBlocks(source, settings);
    reportDiagnostics(result.diagnostics, context.sourcePath);
    const document = this.documentFor(context, source, result.blocks, element.closest<HTMLElement>(readingScope));
    for (const callout of callouts) {
      const section = context.getSectionInfo(callout) ?? context.getSectionInfo(element);
      if (!section) {
        console.warn(`[Motto Code Block] Source positions unavailable for a session header in "${context.sourcePath}".`);
        continue;
      }
      const existing = this.callouts.get(callout);
      if (existing) {
        existing.document = document;
        existing.start = section.lineStart;
        existing.end = section.lineEnd;
        continue;
      }
      const child = new MarkdownRenderChild(callout);
      this.callouts.set(callout, { child, document, start: section.lineStart, end: section.lineEnd });
      child.register(() => {
        callout.classList.remove('motto-session-source-hidden');
        this.callouts.delete(callout);
      });
      context.addChild(child);
    }
    const used = new Set([...this.mounts.values()].filter((mount) => mount.document === document)
      .map((mount) => mount.block.from));
    for (const pre of pres) {
      const existing = this.mounts.get(pre);
      if (existing?.document === document) used.delete(existing.block.from);
      const code = pre.querySelector<HTMLElement>(':scope > code');
      const section = (code && context.getSectionInfo(code)) ?? context.getSectionInfo(pre);
      if (!section) {
        console.warn(`[Motto Code Block] Source positions unavailable for a code block in "${context.sourcePath}".`);
        continue;
      }
      const text = code?.textContent ?? undefined;
      const block = result.blocks.find((candidate) =>
        !used.has(candidate.from) && candidate.startLine >= section.lineStart && candidate.endLine <= section.lineEnd &&
        // Without a code element, a blank pre needs an exact source range before it can claim a command.
        (code || (candidate.startLine === section.lineStart && candidate.endLine === section.lineEnd)) &&
        matchesReadingCode(candidate, text));
      if (!block) {
        existing?.child.unload();
        continue;
      }
      used.add(block.from);
      if (existing) {
        this.setDocument(existing, document);
        this.updateBlock(existing, block);
        this.render(pre, existing);
        continue;
      }
      const child = new MarkdownRenderChild(pre);
      const mount: Mount = {
        child, header: null, block, document,
        foldState: 'expanded', foldOverride: undefined, expandFooter: null, layout: null, outputState: undefined,
        commandWraps: new Map(),
      };
      const folds = this.foldsFor(pre, context.sourcePath);
      if (folds) this.applyNoteFolds(pre, mount, settings, folds);
      const session = this.sessionFor(mount);
      const output = block.terminal?.output;
      if (output) {
        if (session?.expandOutputOwners) mount.foldOverride = noteFoldOverride(block, settings, 'open-outputs');
        if (session?.outputAction) mount.outputState = this.bulkOutputState(output, session.outputAction);
      }
      this.mounts.set(pre, mount);
      child.register(() => {
        mount.sessionMenu?.destroy();
        mount.header?.remove();
        mount.expandFooter?.remove();
        mount.layout?.destroy();
        pre.classList.remove('motto-code-block', 'motto-code-block-collapsed', 'motto-hippo-native');
        this.clearSessionPiece(pre);
        this.mounts.delete(pre);
        if (!this.disposed) this.renderOutputs();
      });
      this.render(pre, mount);
      context.addChild(child);
    }
    this.renderOutputs();
  }

  private documentFor(
    { docId, sourcePath: path }: MarkdownPostProcessorContext, source: string, blocks: CodeBlock[],
    container: HTMLElement | null,
  ): ReadingDocument {
    const registered = this.documents.get(docId);
    const current = registered?.path === path && registered.source === source ? registered : undefined;
    if (current && (!container || current.container === container)) return current;
    const document: ReadingDocument = current ?? {
      docId, path, source, blocks: new Map(blocks.map((block) => [block.from, block])), sessions: new Map(),
    };
    if (container) document.container = container;
    this.documents.set(docId, document);
    this.pruneDocuments(document);
    return document;
  }

  private pruneDocuments(current: ReadingDocument): void {
    // Keep session defaults through lazy unmounts, but not after the view starts another rendering.
    const mounted = new Set([...this.mounts.values()].map((mount) => mount.document));
    for (const [id, document] of this.documents) {
      if (document !== current && !mounted.has(document) &&
          (!document.sessions.size || !document.container?.isConnected || document.container === current.container)) {
        this.documents.delete(id);
      }
    }
  }

  private setDocument(mount: Mount, document: ReadingDocument): void {
    if (mount.document === document) return;
    mount.sessionMenu?.destroy();
    delete mount.sessionMenu;
    mount.document = document;
  }

  private sessionFor(mount: Mount): SessionState | undefined {
    const from = mount.block.terminal?.sessionFrom;
    return from === undefined ? undefined : mount.document.sessions.get(from);
  }

  private sessionMembers(mount: Mount): CodeBlock[] {
    const from = mount.block.terminal?.sessionFrom;
    return from === undefined ? [] : [...mount.document.blocks.values()]
      .filter((block) => block.terminal?.sessionFrom === from);
  }

  private renderSessionMenu(pre: HTMLElement, mount: Mount, settings: MottoSettings): void {
    if (!settings.commandBlocks || mount.block.terminal?.sessionFrom !== mount.block.from) return;
    const members = this.sessionMembers(mount);
    const content = mount.block.terminal.sessionHeader;
    const mode = colorMode(pre.ownerDocument);
    const markdown = this.renderMarkdown;
    const presentation = {
      display: content ? 'header' as const : settings.sessionMenuDisplay,
      label: settings.sessionLabel,
      commandCount: sessionCommandCopies(members, terminalContinuationMatcher(settings.terminalContinuationPatterns)).length,
      hasOutputs: members.some((block) => block.terminal?.output),
      colors: settings.sessionMenuColors,
      outputToggleIcons: settings.sessionOutputToggleIcons,
      ...(content ? { header: {
        content, settings: settings.sessionHeader, mode, folded: this.sessionFor(mount)?.folded === true,
        ...(markdown ? { descriptionRenderer: { render: markdown, path: mount.document.path } } : {}),
      } } : {}),
    };
    const menu = mount.sessionMenu ??= new SessionMenu(pre.ownerDocument, presentation, () => {
      const from = mount.block.terminal?.sessionFrom;
      if (from === undefined) return;
      const settings = this.getSettings();
      const blocks = this.sessionMembers(mount);
      const commands = sessionCommandCopies(blocks, terminalContinuationMatcher(settings.terminalContinuationPatterns));
      const document = mount.document;
      const act = (update: (state: SessionState) => void, redraw: () => void) => {
        if (this.mounts.get(pre) !== mount || mount.document !== document || mount.block.terminal?.sessionFrom !== from) return;
        const container = pre.closest<HTMLElement>(readingScope);
        if (container && container !== document.container) {
          document.container = container;
          this.pruneDocuments(document);
        }
        const state = this.sessionFor(mount) ?? {};
        document.sessions.set(from, state);
        update(state);
        this.preserveScroll(pre, redraw);
      };
      return {
        hasCommands: commands.length > 0,
        hasOutputs: blocks.some((block) => block.terminal?.output),
        changeOutputs: (action, options) => {
          let expanded = false;
          act((state) => {
            if (options?.expandSession && state.folded) {
              state.folded = false;
              expanded = true;
            }
            state.outputAction = action;
            if (action === 'open-outputs') state.expandOutputOwners = true;
          }, () => {
            const folds = this.foldsFor(pre, document.path);
            this.updateSession(document, blocks, action, folds);
            if (expanded) {
              this.renderSessionMenu(pre, mount, settings);
              folds?.refreshLayout?.();
            }
          });
        },
        changeWrap: (wrap) => act((state) => {
          state.wrap = wrap;
        }, () => {
          for (const [memberPre, member] of this.mounts) {
            if (member.document !== document || member.block.terminal?.sessionFrom !== from) continue;
            member.commandWraps.clear();
            this.renderBody(memberPre, member);
          }
          this.syncSessionPresentation(settings);
        }),
        toggleFold: () => act((state) => {
          state.folded = !state.folded;
        }, () => {
          this.renderSessionMenu(pre, mount, settings);
          this.syncSessionPresentation(settings);
          this.foldsFor(pre, document.path)?.refreshLayout?.();
        }),
        changePrompt: (mode) => act((state) => {
          state.prompt = mode;
        }, () => this.updateSession(document, blocks)),
        copyCommands: () => { void copyCode(pre.ownerDocument, commands.join('\n')); },
      };
    });
    mount.sessionMode = mode;
    menu.update(presentation);
    const anchor = mount.header ?? (mount.layout instanceof ReadingCommandView ? mount.layout.element : pre);
    menu.element.hidden = pre.hidden;
    if (menu.element.nextElementSibling !== anchor) anchor.before(menu.element);
    menu.attach();
  }

  private updateSession(
    document: ReadingDocument, commands: CodeBlock[], action?: SessionOutputAction, folds?: NoteFolds,
  ): void {
    const members = new Set(commands.map((block) => block.from));
    const settings = this.getSettings();
    for (const [pre, mount] of this.mounts) {
      if (mount.document !== document || !members.has(mount.block.from)) continue;
      if (!action) this.render(pre, mount);
      else if (mount.block.terminal?.output) {
        if (folds) this.applyNoteFolds(pre, mount, settings, folds);
        this.setOutputState(mount, this.bulkOutputState(mount.block.terminal.output, action));
        if (action === 'open-outputs') this.setBodyFold(pre, mount, settings, noteFoldOverride(mount.block, settings, action));
      }
    }
    this.renderOutputs((mount, _pre, ownerFrom) => mount.document === document && members.has(ownerFrom));
  }

  private bulkOutputState(output: CodeBlock, action: SessionOutputAction): OutputState {
    return action === 'reset-outputs' ? initialOutputState(output)
      : noteOutputOverride(action);
  }

  private setOutputState(mount: Mount, state: OutputState): void {
    // The existing output toggle retains this object.
    if (mount.outputState) Object.assign(mount.outputState, state);
    else mount.outputState = state;
    if (mount.layout instanceof ReadingCommandView) mount.layout.setOutputState(mount.outputState);
  }

  private setBodyFold(pre: HTMLElement, mount: Mount, settings: MottoSettings, override: FoldState | undefined): void {
    mount.foldOverride = override;
    const state = resolveFoldState(mount.block, settings, override);
    if (mount.foldState !== state) {
      mount.foldState = state;
      if (mount.header) setHeaderFoldState(mount.header, state);
      this.renderBody(pre, mount);
    }
  }

  setNoteFolds(container: HTMLElement, path: string, action: NoteFoldAction, refreshLayout?: () => void): void {
    const previous = this.noteFolds.get(container);
    const folds = previous?.path === path ? previous : { path, refreshLayout };
    folds.refreshLayout = refreshLayout;
    // Opening outputs also expands their owners; closing the outputs leaves that body change intact.
    const change = { action };
    if (action !== 'close-outputs' && action !== 'open-outputs') folds.body = change;
    if (action !== 'close-outputs') folds.outputOwnerBody = change;
    if (action !== 'fold-blocks' && action !== 'expand-blocks') folds.output = change;
    this.noteFolds.set(container, folds);
    this.noteFoldObserver ??= new MutationObserver((records) => this.applyNoteFoldsOnInsertion(records));
    this.noteFoldObserver.observe(container, { childList: true, subtree: true });

    const matches = (mount: Mount, pre: HTMLElement) =>
      mount.document.path === path && container.contains(pre) && !pre.closest('.markdown-embed');
    const documents = new Set<ReadingDocument>();
    for (const document of this.documents.values()) {
      const view = document.container;
      if (document.path === path && view && container.contains(view) && !view.closest('.markdown-embed')) {
        documents.add(document);
      }
    }
    for (const [pre, mount] of this.mounts) if (matches(mount, pre)) documents.add(mount.document);
    for (const document of documents) {
      for (const session of document.sessions.values()) {
        if (action !== 'fold-blocks' && action !== 'expand-blocks') delete session.outputAction;
        if (action !== 'close-outputs') delete session.expandOutputOwners;
      }
    }
    const settings = this.getSettings();
    let layoutChanged = false;
    for (const [pre, mount] of this.mounts) {
      if (matches(mount, pre) && this.applyNoteFolds(pre, mount, settings, folds)) layoutChanged = true;
    }
    this.renderOutputs(matches, () => { layoutChanged = true; });
    if (layoutChanged) folds.refreshLayout?.();
  }

  private applyNoteFolds(pre: HTMLElement, mount: Mount, settings: MottoSettings, folds: NoteFolds): boolean {
    const output = settings.commandBlocks ? mount.block.terminal?.output : undefined;
    const body = output ? folds.outputOwnerBody : folds.body;
    const outputChange = folds.output;
    const updateOutput = output && outputChange && mount.noteOutputChange !== outputChange;
    const updateBody = body && mount.noteBodyChange !== body && hasFoldableHeader(mount.block, settings);
    let layoutChanged = false;
    if (updateOutput) {
      mount.noteOutputChange = outputChange;
      const previous = mount.outputState;
      const state = noteOutputOverride(outputChange.action) ?? initialOutputState(output);
      layoutChanged = mount.foldState === 'expanded' && (previous?.open !== state.open ||
        (state.open && outputPreviewLineCount(output, previous) !== outputPreviewLineCount(output, state)));
      this.setOutputState(mount, state);
    }
    if (updateBody) {
      mount.noteBodyChange = body;
      const override = noteFoldOverride(mount.block, settings, body.action);
      const previous = mount.foldState;
      if (mount.header) this.setBodyFold(pre, mount, settings, override);
      else mount.foldOverride = override;
      if (mount.foldState !== previous) layoutChanged = true;
    }
    return layoutChanged;
  }

  private applyNoteFoldsOnInsertion(records: MutationRecord[]): void {
    const settings = this.getSettings();
    const outputs = new Set<HTMLElement>();
    const owners = new Map<ReadingDocument, Set<number>>();
    const changed = new Set<NoteFolds>();
    for (const pre of addedPreElements(records)) {
      const mount = this.mounts.get(pre);
      if (!mount) continue;
      const folds = this.foldsFor(pre, mount.document.path, true);
      if (!folds) continue;
      if (mount.block.commandFrom !== undefined) outputs.add(pre);
      if (!this.applyNoteFolds(pre, mount, settings, folds)) continue;
      changed.add(folds);
      if (mount.block.terminal?.output) {
        let changes = owners.get(mount.document);
        if (!changes) owners.set(mount.document, changes = new Set());
        changes.add(mount.block.from);
      }
    }
    if (outputs.size || owners.size) {
      this.renderOutputs((mount, pre, from) => outputs.has(pre) || (
        owners.get(mount.document)?.has(from) === true && this.foldsFor(pre, mount.document.path) !== undefined
      ), (mount, pre) => {
        const folds = this.foldsFor(pre, mount.document.path);
        if (folds) changed.add(folds);
      });
    }
    // Obsidian may have measured a reinserted section before these folds were applied.
    for (const { refreshLayout } of changed) refreshLayout?.();
  }

  private foldsFor(element: HTMLElement, path: string, clearIfChanged = false): NoteFolds | undefined {
    if (element.closest('.markdown-embed')) return;
    for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
      const folds = this.noteFolds.get(parent);
      if (!folds) continue;
      if (folds.path === path) return folds;
      if (clearIfChanged) this.noteFolds.delete(parent);
      return;
    }
  }

  refresh(): void {
    const parsed = new Map<string, Map<number, CodeBlock>>();
    const settings = this.getSettings();
    for (const mount of this.mounts.values()) {
      const source = mount.document.source;
      let blocks = parsed.get(source);
      if (!blocks) {
        blocks = new Map(parseCodeBlocks(source, settings)
          .blocks.map((block) => [block.from, block]));
        parsed.set(source, blocks);
      }
      const block = blocks.get(mount.block.from);
      mount.document.blocks = blocks;
      if (block) this.updateBlock(mount, block);
    }
    for (const [pre, mount] of this.mounts) this.render(pre, mount);
    this.renderOutputs();
  }

  refreshSessionTheme(): void {
    const settings = this.getSettings();
    let themeChanged = false;
    for (const [pre, mount] of this.mounts) {
      if (!mount.sessionMenu || !mount.block.terminal?.sessionHeader) continue;
      if (mount.sessionMode !== colorMode(pre.ownerDocument)) {
        this.renderSessionMenu(pre, mount, settings);
        themeChanged = true;
      } else mount.sessionMenu.refreshContrast();
    }
    if (themeChanged) this.syncSessionPresentation(settings);
  }

  destroy(): void {
    this.disposed = true;
    this.noteFoldObserver?.disconnect();
    for (const mount of [...this.mounts.values()]) mount.child.unload();
    for (const { child } of this.callouts.values()) child.unload();
    this.mounts.clear();
    this.documents.clear();
  }

  private updateBlock(mount: Mount, block: CodeBlock): void {
    if (mount.block.text !== block.text) mount.commandWraps.clear();
    if (mount.block.fold !== block.fold || mount.block.previewLines !== block.previewLines) {
      mount.foldOverride = undefined;
    }
    if (mount.block.terminal?.output?.fold !== block.terminal?.output?.fold ||
        mount.block.terminal?.output?.previewLines !== block.terminal?.output?.previewLines ||
        Boolean(mount.block.terminal?.output) !== Boolean(block.terminal?.output)) mount.outputState = undefined;
    mount.block = block;
  }

  private preserveScroll(pre: HTMLElement, update: () => void): void {
    const preview = pre.closest<HTMLElement>('.markdown-preview-view');
    const win = preview?.ownerDocument.defaultView;
    if (!preview || !win) {
      update();
      return;
    }

    this.pendingScroll.get(preview)?.abort();
    const top = preview.scrollTop;
    const restore = () => {
      if (preview.scrollTop !== top) preview.scrollTo({ top, behavior: 'instant' });
    };
    update();
    restore();

    const controller = new AbortController();
    this.pendingScroll.set(preview, controller);
    const { signal } = controller;
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown']) {
      preview.addEventListener(type, () => controller.abort(), { signal, capture: true, passive: true });
    }
    // Let the preview's layout and resize observers run before the final correction.
    win.requestAnimationFrame(() => {
      if (signal.aborted) return;
      win.requestAnimationFrame(() => {
        if (!signal.aborted && !this.disposed && preview.isConnected &&
            preview.contains(pre) && this.mounts.has(pre)) restore();
        controller.abort();
      });
    });
  }

  private render(pre: HTMLElement, mount: Mount): boolean | void {
    const settings = this.getSettings();
    mount.header?.remove();
    mount.header = null;
    if (!settings.commandBlocks || mount.block.terminal?.sessionFrom !== mount.block.from) {
      mount.sessionMenu?.destroy();
      delete mount.sessionMenu;
    }
    const enabled = isCodeBlockEnabled(mount.block, settings);
    if (enabled && isHippoBlock(mount.block)) {
      mount.expandFooter?.remove();
      mount.expandFooter = null;
      pre.classList.remove('motto-code-block', 'motto-code-block-collapsed');
      const current = mount.layout;
      let layout: HippoBlockView;
      if (current instanceof HippoBlockView && sameFarm(current.farm, mount.block.hippoFarm)) layout = current;
      else {
        current?.destroy();
        layout = new HippoBlockView(pre.ownerDocument, mount.block.hippoFarm);
        pre.before(layout.element);
        mount.layout = layout;
      }
      layout.element.hidden = pre.hidden;
      layout.setSpeech(settings.tapMyHippo);
      pre.classList.add('motto-hippo-native');
      return;
    }
    pre.classList.remove('motto-hippo-native');
    if (!enabled) {
      mount.expandFooter?.remove();
      mount.expandFooter = null;
      mount.layout?.destroy();
      mount.layout = null;
      mount.foldState = 'expanded';
      mount.foldOverride = undefined;
      mount.outputState = undefined;
      pre.classList.remove('motto-code-block', 'motto-code-block-collapsed');
      return;
    }
    const owner = settings.commandBlocks && mount.block.commandFrom !== undefined
      ? [...this.mounts.values()].find((candidate) =>
        candidate.document === mount.document &&
        candidate.block.from === mount.block.commandFrom && candidate.block.terminal?.output?.from === mount.block.from)
      : undefined;
    if (owner) {
      mount.expandFooter?.remove();
      mount.expandFooter = null;
      mount.foldOverride = undefined;
      pre.classList.remove('motto-code-block', 'motto-code-block-collapsed');
      const state = owner.outputState ??= initialOutputState(mount.block);
      const preview = outputPreviewLineCount(mount.block, state);
      const expand = () => this.preserveScroll(pre, () => {
        state.fullyExpanded = true;
        if (owner.layout instanceof ReadingCommandView) owner.layout.setOutputState(state);
        this.renderOutputs();
      });
      let output: ReadingOutputView;
      if (mount.layout instanceof ReadingOutputView && mount.layout.block.text === mount.block.text &&
          mount.layout.block.language === mount.block.language && mount.layout.block.ansiRaw === mount.block.ansiRaw &&
          mount.layout.block.lineCount === mount.block.lineCount) {
        output = mount.layout;
      } else {
        mount.layout?.destroy();
        output = new ReadingOutputView(pre, mount.block, expand);
        mount.layout = output;
      }
      return output.setOpen(state.open && owner.foldState === 'expanded', preview, expand,
        settings.outputBackgrounds, owner.block.terminal?.session);
    }
    if (settings.commandBlocks && mount.block.terminal?.output) {
      mount.outputState ??= initialOutputState(mount.block.terminal.output);
    } else mount.outputState = undefined;
    mount.foldState = resolveFoldState(mount.block, settings, mount.foldOverride);
    const prompt = this.sessionFor(mount)?.prompt;
    mount.header = createHeader(pre.ownerDocument, withSessionPrompt(mount.block, prompt), forcesPromptHeader(mount.block, prompt)
      ? { ...settings, headerDisplay: 'always' } : settings, hasFoldableHeader(mount.block, settings) ? {
      state: mount.foldState,
      toggle: () => this.preserveScroll(pre, () => {
        mount.foldState = nextFoldState(mount.block, this.getSettings(), mount.foldState);
        mount.foldOverride = mount.foldState;
        if (mount.header) setHeaderFoldState(mount.header, mount.foldState);
        this.renderBody(pre, mount);
        this.renderOutputs();
      }),
    } : undefined);
    if (!mount.header) {
      mount.foldState = 'expanded';
      mount.foldOverride = undefined;
    }
    pre.classList.toggle('motto-code-block', mount.header !== null);
    if (mount.header) {
      if (mount.block.terminal?.session) mount.header.dataset.commandSession = mount.block.terminal.session;
      pre.before(mount.header);
    }
    this.renderSessionMenu(pre, mount, settings);
    this.renderBody(pre, mount);
  }

  private renderBody(pre: HTMLElement, mount: Mount): void {
    const settings = this.getSettings();
    mount.layout?.destroy();
    mount.expandFooter?.remove();
    pre.classList.toggle('motto-code-block-collapsed', mount.foldState === 'folded');
    const preview = mount.foldState === 'partial' ? previewLineCount(mount.block, settings) : undefined;
    mount.expandFooter = preview !== undefined
      ? createExpandFooter(pre.ownerDocument, mount.block.lineCount - preview, () => {
        mount.header?.click();
        mount.header?.querySelector<HTMLButtonElement>('.motto-header-toggle')?.focus({ preventScroll: true });
      }) : null;
    if (mount.expandFooter) pre.after(mount.expandFooter);
    if (mount.expandFooter && mount.block.terminal?.session) {
      mount.expandFooter.dataset.commandSession = mount.block.terminal.session;
    }
    if (settings.commandBlocks && mount.block.terminal) {
      const output = mount.block.terminal.output;
      const outputState = mount.outputState;
      const session = this.sessionFor(mount);
      mount.layout = new ReadingCommandView(pre, withSessionPrompt(mount.block, session?.prompt),
        mount.commandWraps, session?.wrap, settings,
        mount.foldState, preview, outputState,
        output && outputState ? () => this.preserveScroll(pre, () => {
          Object.assign(outputState, nextOutputState(output, outputState));
          if (mount.layout instanceof ReadingCommandView) mount.layout.setOutputState(outputState);
          this.renderOutputs();
        }) : undefined);
      return;
    }
    if (mount.block.language === 'ansi') {
      pre.classList.add('motto-command-native');
      const view = mount.foldState === 'folded'
        ? null : ansiPreview(pre.ownerDocument, mount.block, settings, preview);
      if (view) {
        view.element.hidden = pre.hidden;
        pre.before(view.element);
      }
      mount.layout = {
        destroy: () => {
          view?.destroy();
          view?.element.remove();
          pre.classList.remove('motto-command-native');
        },
      };
      return;
    }
    const code = pre.querySelector<HTMLElement>(':scope > code')!;
    const numbered = shouldShowLineNumbers(settings.lineNumbers, mount.block.lineCount);
    mount.layout = numbered || preview !== undefined
      ? new ReadingCodeLayout(pre, code, mount.block.lineCount, numbered, preview)
      : null;
  }

  private renderOutputs(
    matches?: (mount: Mount, pre: HTMLElement, ownerFrom: number) => boolean,
    onLayoutChanged?: (mount: Mount, pre: HTMLElement) => void,
  ): void {
    for (const [pre, mount] of this.mounts) {
      const from = mount.block.commandFrom;
      if (from === undefined || (matches && !matches(mount, pre, from))) continue;
      if (this.render(pre, mount)) onLayoutChanged?.(mount, pre);
    }
    this.syncSessionPresentation(this.getSettings());
  }

  private clearSessionPiece(element: HTMLElement): void {
    if (!element.classList.contains('motto-session-piece')) return;
    element.classList.remove('motto-session-piece', 'motto-session-piece-highlight', 'motto-session-piece-last', 'motto-session-piece-folded');
    element.style.removeProperty('--motto-session-note-bg');
  }

  private syncSessionPresentation(settings: MottoSettings): void {
    type Group = { last?: HTMLElement; from: number; menu?: HTMLElement };
    const backgrounds = {
      light: sessionHeaderBackgroundCss(settings.sessionHeader.light),
      dark: sessionHeaderBackgroundCss(settings.sessionHeader.dark),
    };
    const groups = new Map<ReadingDocument, Map<number, Group>>();
    const active = new Set<HTMLElement>();
    for (const [pre, mount] of this.mounts) {
      const { document, block, layout } = mount;
      const command = block.commandFrom === undefined ? block : document.blocks.get(block.commandFrom);
      const from = command?.terminal?.sessionFrom;
      const first = from === undefined ? undefined : document.blocks.get(from);
      const pieces = [mount.header, layout instanceof ReadingCommandView || layout instanceof ReadingOutputView
        ? layout.element : pre, mount.expandFooter].filter((element) => element != null);
      this.clearSessionPiece(pre);
      if (!settings.commandBlocks || !first?.terminal?.sessionHeader || from === undefined) {
        for (const piece of pieces) this.clearSessionPiece(piece);
        continue;
      }
      // Keep Obsidian's independently mounted Markdown sections in place.
      const inDocument = groups.get(document) ?? new Map<number, Group>();
      groups.set(document, inDocument);
      const group = inDocument.get(from) ?? { from: -1 };
      inDocument.set(from, group);
      if (mount.sessionMenu) {
        group.menu = mount.sessionMenu.element;
        const { startLine, callout: type, title } = first.terminal.sessionHeader;
        let closest: HTMLElement | undefined;
        let closestStartsAtHeader = false;
        for (const [callout, range] of this.callouts) {
          if (range.document !== document || startLine < range.start || first.startLine - 1 > range.end ||
              callout.dataset.callout?.toLowerCase() !== type ||
              !(callout.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING) ||
              callout.contains(pre) || active.has(callout)) continue;
          const startsAtHeader = range.start === startLine;
          // A section can contain more than one callout, so its range alone is not always enough.
          if (!startsAtHeader && (!title ||
              callout.querySelector(':scope > .callout-title > .callout-title-inner')?.textContent?.trim() !== title)) continue;
          if (!closest || (startsAtHeader && !closestStartsAtHeader) ||
              (startsAtHeader === closestStartsAtHeader && (callout.contains(closest) ||
                (!closest.contains(callout) && (closest.compareDocumentPosition(callout) & Node.DOCUMENT_POSITION_FOLLOWING))))) {
            closest = callout;
            closestStartsAtHeader = startsAtHeader;
          }
        }
        if (closest) active.add(closest);
      }
      const folded = document.sessions.get(from)?.folded === true;
      const mode = colorMode(pre.ownerDocument);
      for (const piece of pieces) {
        piece.classList.add('motto-session-piece');
        piece.classList.toggle('motto-session-piece-highlight', settings.sessionHeader[mode].highlight);
        piece.classList.toggle('motto-session-piece-folded', folded);
        piece.classList.remove('motto-session-piece-last');
        piece.style.setProperty('--motto-session-note-bg', backgrounds[mode]);
        if (!folded && !pre.hidden && !piece.hidden && group.from <= block.from) {
          group.last = piece;
          group.from = block.from;
        }
      }
    }
    for (const inDocument of groups.values()) {
      for (const { last, menu } of inDocument.values()) {
        last?.classList.add('motto-session-piece-last');
        menu?.classList.toggle('motto-session-note-ended', !last);
      }
    }
    for (const callout of this.callouts.keys()) {
      callout.classList.toggle('motto-session-source-hidden', active.has(callout));
    }
  }
}
