import { Platform } from 'obsidian';
import type { CodeBlock, CommandSessionPosition } from './codeblock';
import { commandBodyRanges, commandContinuationPrefixes, commandCopyText, formatCommandPrompt, splitCommands, type CommandRange } from './commands';
import { cloneCodeRange, commandOutputPreview, commandPrompt, commandTools, highlightCode, inlinePromptColorClasses, outputBackgroundMixProperties, setOutputToggle } from './command-render';
import type { FoldState, MottoSettings } from './settings';
import { destroyHippoSpeech } from './hippo-speech';
import { createEl } from './dom';
import { outputPreviewLineCount, type OutputState } from './folding';
import type { SessionMenu } from './session-menu';
import { terminalContinuationMatcher } from './terminal-continuation';

export function matchesReadingCode(block: CodeBlock, renderedText?: string): boolean {
  const text = renderedText?.replaceAll('\r\n', '\n');
  if (text === block.text || text === `${block.text}\n`) return true;
  return Boolean((block.terminal?.output || block.hippoFarm) && !block.text.trim() && !text?.trim());
}

export class ReadingCommandView {
  private readonly pre: HTMLElement;
  private readonly view: HTMLElement;
  private readonly observer: MutationObserver;
  private readonly styles: MottoSettings['outputToggleStyles'];
  private readonly tapMyHippo: boolean;
  private readonly output: CodeBlock | undefined;
  private readonly expanded: boolean;
  private outputState: OutputState | undefined;

  constructor(
    pre: HTMLElement, block: CodeBlock, commandWraps: Map<number, boolean>,
    settings: Pick<MottoSettings, 'outputToggleStyles' | 'tapMyHippo' | 'commandSpacing' | 'colorInlinePrompts' |
      'terminalContinuationPatterns'>,
    foldState: FoldState, preview: number | undefined,
    outputState: OutputState | undefined, toggle?: () => void,
    sessionMenu?: SessionMenu,
  ) {
    this.pre = pre;
    this.styles = settings.outputToggleStyles;
    this.output = block.terminal?.output;
    this.outputState = outputState;
    this.expanded = foldState === 'expanded';
    this.tapMyHippo = settings.tapMyHippo;
    const mobile = Platform.isMobile;
    const document = pre.ownerDocument;
    const view = this.view = createEl(document, 'div');
    view.className = `motto-command-view motto-command-spacing-${settings.commandSpacing}`;
    view.classList.add(...inlinePromptColorClasses(settings.colorInlinePrompts));
    view.classList.toggle('motto-command-partial', preview !== undefined);
    view.classList.toggle('motto-command-output-open', this.outputState?.open === true && this.expanded);
    view.hidden = foldState === 'folded' || pre.hidden;
    pre.before(view);
    const prompt = formatCommandPrompt(block.language, block.terminal);
    const commands = splitCommands(block.text, block.language, block.terminal?.multi);
    const prefixes = commandContinuationPrefixes(block, terminalContinuationMatcher(settings.terminalContinuationPatterns));
    const cutoff = preview === undefined ? block.text.length
      : block.text.split('\n').slice(0, preview).join('\n').length;
    let highlightedCommand: Promise<HTMLElement | undefined> | undefined;
    const highlightCommand = async (text: string): Promise<HTMLElement | undefined> => {
      const code = createEl(document, 'code');
      code.className = `language-${block.language}`;
      code.textContent = text;
      if (await highlightCode(code, 'command') && code.textContent === text) return code;
    };
    if (block.terminal?.session) view.dataset.commandSession = block.terminal.session;
    const render = () => {
      const code = pre.querySelector<HTMLElement>(':scope > code');
      if (!matchesReadingCode(block, code?.textContent ?? undefined)) {
        console.warn('[Motto Code Block] Command content changed; waiting for Markdown reprocessing.');
        destroyHippoSpeech(view);
        view.hidden = true;
        pre.classList.remove('motto-command-native');
        return;
      }
      view.hidden = foldState === 'folded' || pre.hidden;
      pre.classList.add('motto-command-native');
      destroyHippoSpeech(view);
      view.replaceChildren();
      const renderRow = (command: CommandRange | undefined, first: boolean, toggleOutput?: () => void) => {
        const row = view.createDiv();
        row.className = 'motto-command-row';
        row.classList.toggle('motto-mobile-command-row', mobile);
        const text = command ? commandCopyText(block, command, prefixes) : toggleOutput ? '' : null;
        let commandPre: HTMLPreElement | null = null;
        if (command || toggleOutput) {
          row.classList.toggle('motto-command-inline-prompt', Boolean(prompt.inlineContext));
          row.classList.toggle('motto-command-wrap', command !== undefined && (commandWraps.get(command.from) ?? mobile));
          row.append(commandPrompt(document, prompt, command ? () => {
            commandWraps.set(command.from, row.classList.toggle('motto-command-wrap'));
          } : undefined));
          commandPre = row.createEl('pre');
          if (command && code) {
            const commandCode = commandPre.createEl('code');
            commandCode.className = code.className;
            const end = Math.min(command.to, cutoff);
            for (const { from, to } of commandBodyRanges(command.from, end, prefixes)) {
              commandCode.append(cloneCodeRange(code, from, to));
            }
            if (prefixes.length && text) {
              // Highlight the whole multiline command before clipping the preview: its syntax may close below the cutoff.
              const visibleLength = commandCopyText(block, { from: command.from, to: end }, prefixes).length;
              highlightedCommand ??= highlightCommand(text);
              void highlightedCommand.then((highlighted) => {
                if (highlighted && visibleLength > 0 && !view.hidden && view.parentNode && view.contains(commandCode)) {
                  commandCode.replaceChildren(cloneCodeRange(highlighted, 0, visibleLength));
                }
              });
            }
          } else commandPre.setAttribute('aria-hidden', 'true');
        }
        const tools = commandTools(document, text, this.outputState?.open === true, this.styles,
          toggleOutput, this.tapMyHippo, this.partialOutput);
        row.insertBefore(tools, mobile || prompt.inlineContext ? commandPre : null);
        if (first) sessionMenu?.attach(view, tools);
      };
      for (const [index, command] of commands.entries()) {
        if (!code || command.from >= cutoff) continue;
        renderRow(command, index === 0, index === commands.length - 1 && command.to <= cutoff ? toggle : undefined);
      }
      if (commands.length === 0 && (toggle || sessionMenu)) renderRow(undefined, true, toggle);
    };
    render();
    if (toggle) {
      view.addEventListener('click', (event) => {
        const window = document.defaultView;
        if (event.button !== 0 || !window || !(event.target instanceof window.Element)) return;
        if (event.target.closest('button, a, input, textarea, select')) return;
        if (document.getSelection()?.isCollapsed === false) return;
        toggle();
      });
    }
    this.observer = new MutationObserver(render);
    this.observer.observe(pre.querySelector(':scope > code') ?? pre, { childList: true, characterData: true, subtree: true });
  }

  private get partialOutput(): boolean {
    return this.outputState?.open === true && this.output !== undefined &&
      outputPreviewLineCount(this.output, this.outputState) !== undefined;
  }

  setOutputState(state: OutputState): void {
    this.outputState = state;
    this.view.classList.toggle('motto-command-output-open', state.open && this.expanded);
    const button = this.view.querySelector<HTMLButtonElement>('.motto-output-toggle');
    if (button) setOutputToggle(button, state.open, this.styles, this.tapMyHippo, this.partialOutput);
  }

  destroy(): void {
    this.observer.disconnect();
    destroyHippoSpeech(this.view);
    this.view.remove();
    this.pre.classList.remove('motto-command-native');
  }
}

export class ReadingOutputView {
  readonly block: CodeBlock;
  private readonly pre: HTMLElement;
  private view: ReturnType<typeof commandOutputPreview> | undefined;
  private preview: number | undefined;
  private expand: () => void;

  constructor(pre: HTMLElement, block: CodeBlock, expand: () => void) {
    this.pre = pre;
    this.block = block;
    this.expand = expand;
    pre.classList.add('motto-command-native');
  }

  setOpen(
    open: boolean, preview: number | undefined, expand: () => void,
    backgrounds: MottoSettings['outputBackgrounds'], session?: CommandSessionPosition,
  ): boolean {
    const wasVisible = this.view?.element.hidden === false;
    const visible = open && !this.pre.hidden;
    const layoutChanged = visible !== wasVisible || (visible && this.preview !== preview);
    this.expand = expand;
    if (this.view && this.preview !== preview) {
      this.view.destroy();
      this.view.element.remove();
      this.view = undefined;
    }
    this.preview = preview;
    if (open && !this.view) {
      this.view = commandOutputPreview(this.pre.ownerDocument, this.block, preview, () => { this.expand(); });
      this.pre.before(this.view.element);
    }
    if (this.view) {
      for (const [name, value] of outputBackgroundMixProperties(backgrounds)) this.view.element.style.setProperty(name, value);
      if (session) this.view.element.dataset.commandSession = session;
      else delete this.view.element.dataset.commandSession;
      this.view.element.hidden = !visible;
    }
    return layoutChanged;
  }

  destroy(): void {
    this.view?.destroy();
    this.view?.element.remove();
    this.pre.classList.remove('motto-command-native');
  }
}
