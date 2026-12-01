import { Modal, ToggleComponent, type App } from 'obsidian';
import { ansiText, createAnsiRenderer } from './ansi';
import type { TerminalPasteStart } from './terminal-paste';
import type { TranscriptShellMode } from './terminal-prompt';

const pageSize = 30;

export class TerminalPasteModal extends Modal {
  private readonly lines: readonly string[];
  private readonly keepAnsi: boolean;
  private readonly mode: TranscriptShellMode | undefined;
  private readonly onFinish: (choice?: TerminalPasteStart) => void;
  private choice: TerminalPasteStart | undefined;

  constructor(
    app: App, lines: readonly string[], keepAnsi: boolean, mode: TranscriptShellMode | undefined,
    onFinish: (choice?: TerminalPasteStart) => void,
  ) {
    super(app);
    this.lines = lines;
    this.keepAnsi = keepAnsi;
    this.mode = mode;
    this.onFinish = onFinish;
  }

  override onOpen(): void {
    this.setTitle('Choose a start line');
    this.modalEl.classList.add('motto-terminal-paste-modal');
    const description = this.contentEl.createEl('p');
    description.textContent = this.lines.length === 0
      ? 'The clipboard is empty.'
      : `${this.mode === 'powershell' ? "The first line doesn't start with a PowerShell prompt. " :
        this.mode === 'shell' ? "The first line doesn't start with a shell prompt. " : ''}` +
        'Select the line with the first prompt. Any lines above it will be skipped.';

    const header = this.contentEl.createDiv();
    header.className = 'motto-terminal-paste-header';
    const count = header.createSpan();
    count.setAttribute('role', 'status');
    const options = header.createDiv();
    options.className = 'motto-terminal-paste-options';
    const shellPicker = this.mode === undefined ? options.createEl('select') : undefined;
    if (shellPicker) {
      shellPicker.className = 'dropdown';
      shellPicker.setAttribute('aria-label', 'Shell type');
      const shellOption = shellPicker.createEl('option');
      shellOption.value = 'shell';
      shellOption.textContent = 'Shell';
      const powerShellOption = shellPicker.createEl('option');
      powerShellOption.value = 'powershell';
      powerShellOption.textContent = 'PowerShell';
    }
    const ansiOption = options.createDiv();
    ansiOption.className = 'motto-terminal-paste-ansi';
    const ansiLabel = ansiOption.createSpan();
    ansiLabel.setAttribute('aria-hidden', 'true');
    for (const letter of 'ANSI') ansiLabel.createSpan().textContent = letter;
    const toggle = new ToggleComponent(ansiOption).setValue(this.keepAnsi);
    toggle.toggleEl.setAttribute('aria-label', 'ANSI');
    ansiLabel.addEventListener('click', () => toggle.onClick());

    const list = this.contentEl.createDiv();
    list.className = 'motto-terminal-paste-lines';
    list.style.setProperty('--motto-terminal-paste-gutter', `${Math.max(3, String(this.lines.length).length)}ch`);
    list.hidden = this.lines.length === 0;
    const setAnsi = (value: boolean) => { list.classList.toggle('is-ansi', value); };
    setAnsi(this.keepAnsi);
    toggle.onChange(setAnsi);
    const group = list.createDiv();
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Start line');
    const more = list.createEl('button');
    more.type = 'button';
    more.className = 'motto-terminal-paste-more';

    const footer = this.contentEl.createDiv();
    footer.className = 'motto-terminal-paste-footer';
    const selection = footer.createSpan();
    selection.setAttribute('role', 'status');
    selection.textContent = 'No start line selected.';
    const actions = footer.createDiv();
    actions.className = 'motto-terminal-paste-actions';
    const cancel = actions.createEl('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => this.close());
    const paste = actions.createEl('button');
    paste.type = 'button';
    paste.className = 'mod-cta';
    paste.textContent = this.mode === undefined ? 'Continue to session editor' : 'Paste from selected line';
    paste.disabled = true;

    const renderAnsiLine = createAnsiRenderer(this.contentEl.ownerDocument);
    const rows: HTMLLabelElement[] = [];
    let startLine: number | undefined;
    const addLines = () => {
      const start = rows.length;
      const end = Math.min(start + pageSize, this.lines.length);
      let first: HTMLInputElement | undefined;
      for (let index = start; index < end; index++) {
        const raw = this.lines[index]!;
        const text = ansiText(raw);
        const row = group.createEl('label');
        row.className = 'motto-terminal-paste-line';
        rows.push(row);
        const radio = row.createEl('input');
        first ??= radio;
        radio.type = 'radio';
        radio.name = 'motto-terminal-paste-start-line';
        radio.setAttribute('aria-label', `Line ${index + 1}: ${text || 'blank line'}`);
        const number = row.createSpan();
        number.className = 'motto-terminal-paste-line-number';
        number.textContent = String(index + 1);
        const code = row.createEl('code');
        const plain = code.createSpan();
        plain.className = 'motto-terminal-paste-plain';
        plain.textContent = text;
        const colored = code.createSpan();
        colored.className = 'motto-terminal-paste-colored';
        colored.append(renderAnsiLine(raw));
        radio.addEventListener('change', () => {
          startLine = index;
          rows.forEach((element, other) => element.classList.toggle('is-skipped', other < index));
          selection.textContent = `Start at line ${index + 1} · ${index} ${index === 1 ? 'line' : 'lines'} skipped`;
          paste.disabled = false;
        });
      }
      const remaining = this.lines.length - end;
      count.textContent = end === 0 ? 'No lines to show' : `Showing the first ${end} of ${this.lines.length} lines`;
      more.hidden = remaining === 0;
      more.textContent = `Show ${Math.min(pageSize, remaining)} more lines`;
      return first;
    };
    addLines();
    more.addEventListener('click', () => {
      const first = addLines();
      first?.focus({ preventScroll: true });
      first?.parentElement?.scrollIntoView({ block: 'nearest' });
    });
    paste.addEventListener('click', () => {
      if (startLine === undefined) return;
      const mode = this.mode ?? (shellPicker?.value === 'powershell' ? 'powershell' : 'shell');
      this.choice = { startLine, keepAnsi: toggle.getValue(), mode };
      this.close();
    });
    this.titleEl.tabIndex = -1;
    this.titleEl.focus({ preventScroll: true });
  }

  override onClose(): void {
    this.contentEl.replaceChildren();
    this.onFinish(this.choice);
  }
}
