// @vitest-environment happy-dom
import { App, MarkdownRenderer, TFile, type Command, type Editor, type EditorPosition, type MarkdownFileInfo } from 'obsidian';
import { afterEach, expect, it, vi } from 'vitest';
import MottoCodeBlockPlugin from '../src/main';
import { parseSettings } from '../src/settings';
import type { TranscriptShellMode } from '../src/terminal-prompt';
import { MarkdownView, Modal, Notice } from './obsidian';

afterEach(() => {
  Modal.active?.close();
  Notice.messages.length = 0;
  vi.restoreAllMocks();
});

async function fixture(settings: Record<string, unknown> = {}) {
  let pos: EditorPosition = { line: 1, ch: 0 };
  const notebook = ['before', '', 'after'];
  const editor = Object.assign({} as Editor, {
    getCursor: () => pos,
    getSelection: () => '',
    getValue: () => notebook.join('\n'),
    replaceSelection: vi.fn(),
    getLine: (line: number) => notebook[line]!,
    lastLine: () => notebook.length - 1,
  });
  const file = Object.assign(new TFile(), { path: 'note.md' });
  const getMode = vi.fn<() => 'source' | 'preview'>(() => 'source');
  const app = new App();
  const view = Object.assign(new MarkdownView(), {
    editor, file, getMode, containerEl: document.body, app, hoverPopover: null,
  });
  Object.assign(app, {
    workspace: { on: vi.fn(), getActiveViewOfType: () => view },
  });
  const commands: Command[] = [];
  const plugin = Object.assign(new MottoCodeBlockPlugin(app, {
    id: 'motto-code-block', name: 'Motto Code Block', version: '0.1.1',
    minAppVersion: '1.5.0', author: '', description: '',
  }), {
    app, loadData: async () => ({ terminalPromptPatterns: '^custom!\\$', ...settings }), register: vi.fn(),
    registerMarkdownPostProcessor: vi.fn(), registerEvent: vi.fn(), registerEditorExtension: vi.fn(),
    addSettingTab: vi.fn(), addCommand: (command: Command) => commands.push(command),
  });
  await plugin.onload();
  const triggerCommand = (name: string, checking: boolean) => {
    const context: MarkdownFileInfo = view;
    return commands.find((command) => command.name === name)!.editorCheckCallback!(checking, editor, context);
  };
  return {
    editor, getMode, commands,
    chooseStart(checking = false) { return triggerCommand('Paste terminal output (interactive)', checking); },
    trigger(keepAnsi: boolean, checking = false, mode: TranscriptShellMode = 'shell') {
      const label = mode === 'shell' ? 'Shell' : 'PowerShell';
      const name = `Paste ${label} terminal output (${keepAnsi ? 'keep' : 'strip'} ANSI)`;
      return triggerCommand(name, checking);
    },
    move() { pos = { line: 2, ch: 0 }; },
  };
}

async function openSessionEditor() {
  return vi.waitFor(() => {
    const modal = Modal.active;
    expect(modal?.titleEl.textContent).toBe('Edit session boundaries');
    const content = modal!.contentEl;
    return {
      content,
      button: (label: string) => [...content.querySelectorAll('button')]
        .find((button) => button.textContent === label || button.getAttribute('aria-label') === label)!,
    };
  });
}

async function openPicker() {
  const modal = await vi.waitFor(() => {
    expect(Modal.active).toBeDefined();
    return Modal.active!;
  });
  const { contentEl } = modal;
  const button = (text: string) => Array.from(contentEl.querySelectorAll('button'))
    .find((element) => element.textContent === text)!;
  const rows = () => contentEl.querySelectorAll('label');
  const selectLine = (line: number) => rows()[line - 1]!.click();
  return {
    contentEl, rows, selectLine, button,
    paste: button('Continue to session editor') ?? button('Paste from selected line'),
    toggle: contentEl.querySelector<HTMLInputElement>('input[aria-label="ANSI"]')!,
    mode: contentEl.querySelector<HTMLSelectElement>('select[aria-label="Shell type"]'),
    close: () => modal.close(),
  };
}

it.each([true, false])('registers editor-only paste and inserts one adjacent Markdown session (keep=%s)', async (keep) => {
  const { editor, trigger, getMode } = await fixture();
  const read = vi.spyOn(navigator.clipboard, 'readText')
    .mockResolvedValue('custom!$ pwd\n\x1b[32m\tC:\\work\x1b[0m\ncustom!$ ls');
  getMode.mockReturnValue('preview');
  expect(trigger(keep, true)).toBe(false);
  getMode.mockReturnValue('source');
  expect(trigger(keep, true)).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(trigger(keep)).toBe(true);
  await vi.waitFor(() => {
    const output = keep ? '```ansi\n\\x1B[32m\\x09C:\\\\work\\x1B[0m\n```' : '```plaintext\n\tC:\\work\n```';
    const info = '```sh cmd prompt:"custom!$ " prompt-display:hide';
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      `\n${info}\npwd\n\`\`\`\n${output}\n${info}\nls\n\`\`\`\n\n`,
    );
  });
  expect(Modal.active).toBeUndefined();
});

it.each([
  ['shell', true], ['shell', false], ['powershell', true], ['powershell', false],
] as const)('uses the dedicated %s command for an ambiguous prompt (keep ANSI=%s)', async (mode, keep) => {
  const { editor, trigger } = await fixture();
  const prompt = 'tester@host ~/work>';
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(`${prompt} pwd\n\x1b[32mresult\x1b[0m\n${prompt} ls`);
  expect(trigger(keep, false, mode)).toBe(true);
  const language = mode === 'shell' ? 'sh' : 'powershell';
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledOnce();
    const markdown = editor.replaceSelection.mock.calls[0]?.[0];
    expect(markdown?.match(/^```\w+ cmd/gm)).toEqual([
      `\`\`\`${language} cmd`, `\`\`\`${language} cmd`,
    ]);
    expect(markdown).toContain(keep ? '```ansi\n\\x1B[32mresult\\x1B[0m\n```' : '```plaintext\nresult\n```');
    expect(markdown).toContain('\nls\n```');
  });
});

it.each([true, false])('keeps styling that starts after the command echo (keep ANSI=%s)', async (keep) => {
  const { editor, trigger } = await fixture();
  const prompt = '\x1b[1m\x1b[32mdemo@node\x1b[22m\x1b[39m:\x1b[1m\x1b[34m~/work\x1b[22m\x1b[39m$';
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue([
    `${prompt} ^C\x1b[1m\x1b[32m`,
    `${prompt} ls\x1b[1m\x1b[34m`,
    'ascii\x1b[22m\x1b[39m    \x1b[1m\x1b[34msrc',
    'lib\x1b[22m\x1b[39m',
    `${prompt} cd\x1b[0m`,
  ].join('\n'));
  expect(trigger(keep)).toBe(true);
  await vi.waitFor(() => {
    const markdown = editor.replaceSelection.mock.calls[0]?.[0];
    expect(markdown).toBe(
      '\n```sh cmd prompt:"demo@node:~/work$ " prompt-display:hide\nls\n```\n' +
      (keep ? '```ansi\n\\x1B[1m\\x1B[34mascii\\x1B[22m\\x1B[39m    \\x1B[1m\\x1B[34msrc\nlib\\x1B[22m\\x1B[39m\n```\n'
        : '```plaintext\nascii    src\nlib\n```\n') +
      '```sh cmd prompt:"demo@node:~/work$ " prompt-display:hide\ncd\n```\n\n',
    );
  });
});

it('skips the script header and uses the selected line and ANSI toggle after loading more rows', async () => {
  const { editor, trigger } = await fixture();
  const preamble = ['Script started on 2026-11-29 22:46:02+09:00',
    ...Array.from({ length: 28 }, () => 'preamble'), '\x1b[32mstill preamble'];
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(
    [...preamble, '$ pwd\x1b[0m', '\x1b[34mresult\x1b[0m', ''].join('\r\n'),
  );
  trigger(false);
  const picker = await openPicker();
  expect(picker.contentEl.textContent).toContain("The first line doesn't start with a shell prompt.");
  expect(picker.rows()).toHaveLength(30);
  expect(picker.toggle.checked).toBe(false);
  expect(picker.paste.disabled).toBe(true);
  picker.button('Show 2 more lines').click();
  const laterPrompt = picker.rows()[30]!;
  expect(picker.rows()).toHaveLength(32);
  expect(laterPrompt.querySelector('input')?.getAttribute('aria-label')).toBe('Line 31: $ pwd');
  expect(laterPrompt.querySelector<HTMLElement>('.motto-terminal-paste-colored > span')?.style.color)
    .toBe('var(--motto-ansi-green)');
  picker.selectLine(31);
  picker.toggle.click();
  expect(picker.contentEl.querySelector('.motto-terminal-paste-lines')?.classList.contains('is-ansi')).toBe(true);
  expect(laterPrompt.querySelector('input')?.checked).toBe(true);
  picker.paste.click();
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      '\n```sh cmd prompt:"$ " prompt-display:hide\npwd\n```\n```ansi\n\\x1B[0m\\x1B[34mresult\\x1B[0m\n```\n\n',
    );
  });
});

it('registers only dedicated and interactive terminal paste commands', async () => {
  const { commands } = await fixture();
  expect(commands.filter(({ id }) => id.startsWith('paste-')).map(({ name }) => name).sort()).toEqual([
    'Paste PowerShell terminal output (keep ANSI)',
    'Paste PowerShell terminal output (strip ANSI)',
    'Paste Shell terminal output (keep ANSI)',
    'Paste Shell terminal output (strip ANSI)',
    'Paste terminal output (interactive)',
  ]);
});

it.each(['shell', 'powershell'] as const)('uses the %s choice in the interactive picker', async (mode) => {
  const { editor, chooseStart, getMode } = await fixture();
  const read = vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('work> pwd\n\x1b[32mresult\x1b[0m');
  getMode.mockReturnValue('preview');
  expect(chooseStart(true)).toBe(false);
  getMode.mockReturnValue('source');
  expect(chooseStart(true)).toBe(true);
  expect(read).not.toHaveBeenCalled();
  expect(chooseStart()).toBe(true);
  const picker = await openPicker();
  expect(picker.toggle.checked).toBe(true);
  expect(picker.mode?.value).toBe('shell');
  expect(picker.paste.disabled).toBe(true);
  expect(editor.replaceSelection).not.toHaveBeenCalled();
  picker.toggle.click();
  expect(picker.contentEl.querySelector('.motto-terminal-paste-lines')?.classList.contains('is-ansi')).toBe(false);
  picker.mode!.value = mode;
  picker.selectLine(1);
  picker.paste.click();
  const session = await openSessionEditor();
  expect(session.button('Preview').getAttribute('aria-selected')).toBe('true');
  expect(session.content.querySelector<HTMLElement>('.motto-session-transcript')?.hidden).toBe(true);
  expect(editor.replaceSelection).not.toHaveBeenCalled();
  session.button('Apply').click();
  const language = mode === 'shell' ? 'sh' : 'powershell';
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      `\n\`\`\`${language} cmd prompt:"work> " prompt-display:hide\npwd\n\`\`\`\n\`\`\`plaintext\nresult\n\`\`\`\n\n`,
    );
  });
});

it('previews an invalid draft and applies the corrected ranges only after Apply', async () => {
  const { editor, chooseStart } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ pwd\n/work\ncustom!$ ls\n\x1b[32mresult\x1b[0m');
  const render = vi.spyOn(MarkdownRenderer, 'render').mockImplementation((_app, markdown, container) => {
    for (const match of markdown.matchAll(/^```(\w+).*\n([\s\S]*?)\n```$/gm)) {
      const code = container.createEl('pre').createEl('code');
      code.className = `language-${match[1]}`;
      code.textContent = `${match[2]}\n`;
    }
    return Promise.resolve();
  });
  chooseStart();
  const picker = await openPicker();
  picker.selectLine(1);
  picker.paste.click();
  const session = await openSessionEditor();
  await vi.waitFor(() => expect(session.content.querySelectorAll('.motto-command-view')).toHaveLength(2));
  session.button('Edit').click();
  session.button('Command on line 1: switch to output').click();
  expect(session.button('Apply').disabled).toBe(true);
  expect(session.content.querySelector('[role="status"]')?.textContent).toContain('must begin with a command');
  session.button('Preview').click();
  await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
  expect(render.mock.lastCall?.[1]).toContain('$ pwd');
  expect(editor.replaceSelection).not.toHaveBeenCalled();
  session.button('Edit').click();
  session.button('Output on line 1: switch to command').click();
  session.button('Preview').click();
  await vi.waitFor(() => expect(session.content.querySelectorAll('.motto-command-view')).toHaveLength(2));
  session.content.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
  expect(session.content.querySelector('.motto-command-output code')?.textContent).toBe('/work');
  expect(session.button('Apply').disabled).toBe(false);
  session.button('Apply').click();
  await vi.waitFor(() => expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
    '\n```sh cmd prompt:"$ " prompt-display:hide\npwd\n```\n```ansi\n/work\n```\n```sh cmd prompt:"custom!$ " prompt-display:hide\nls\n```\n' +
    '```ansi\n\\x1B[32mresult\\x1B[0m\n```\n\n',
  ));
});

it.each([false, true])('uses the enabled continuation pattern in both paste modes (interactive=%s)', async (interactive) => {
  const { editor, chooseStart, trigger } = await fixture({
    terminalContinuationPatterns: [
      { id: 'custom-1', source: '^more> ', enabled: true },
      { id: 'custom-2', source: '^skip> ', enabled: false },
    ],
  });
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ start\nmore> first\nskip> result\nmore> still output\n$ next');
  if (interactive) {
    chooseStart();
    const picker = await openPicker();
    picker.toggle.click();
    picker.selectLine(1);
    picker.paste.click();
    const session = await openSessionEditor();
    session.button('Apply').click();
  } else trigger(false);
  await vi.waitFor(() => expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
    '\n```sh cmd multiline prompt:"$ " prompt-display:hide\nstart\nmore> first\n```\n' +
    '```plaintext\nskip> result\nmore> still output\n```\n```sh cmd prompt:"$ " prompt-display:hide\nnext\n```\n\n',
  ));
});

it.each(['Cancel', 'move cursor'])('does not paste after %s in the session editor', async (action) => {
  const { editor, chooseStart, move } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ pwd');
  chooseStart();
  const picker = await openPicker();
  picker.selectLine(1);
  picker.paste.click();
  const session = await openSessionEditor();
  if (action === 'move cursor') move();
  session.button(action === 'Cancel' ? 'Cancel' : 'Apply').click();
  await Promise.resolve();
  expect(editor.replaceSelection).not.toHaveBeenCalled();
  expect(Notice.messages).toEqual(action === 'move cursor'
    ? ['Motto Code Block: The paste location changed. Run the command again.'] : []);
});
it('keeps PowerShell mode when the dedicated command needs a start line', async () => {
  const { editor, trigger } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('Transcript started\nwork> pwd');
  trigger(false, false, 'powershell');
  const picker = await openPicker();
  expect(picker.mode).toBeNull();
  picker.selectLine(2);
  picker.paste.click();
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      '\n```powershell cmd prompt:"work> " prompt-display:hide\npwd\n```\n\n',
    );
  });
});

it('shows only the redrawn prompt and does not paste the erased prompt as a command', async () => {
  const { editor, trigger } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue([
    'Script started',
    '\x1b[?2004h\x1b[32m$ \x1b[H\x1b[2J$ \x1b[0m',
    '$ printf "$ "',
  ].join('\n'));
  trigger(true);
  const picker = await openPicker();
  const row = picker.rows()[1]!;
  expect(row.querySelector('input')?.getAttribute('aria-label')).toBe('Line 2: $ ');
  expect(row.querySelector('.motto-terminal-paste-plain')?.textContent).toBe('$ ');
  const colored = row.querySelector<HTMLElement>('.motto-terminal-paste-colored > span');
  expect(colored?.textContent).toBe('$ ');
  expect(colored?.style.color).toBe('var(--motto-ansi-green)');
  picker.selectLine(2);
  picker.paste.click();
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith('\n```sh cmd prompt:"$ " prompt-display:hide\nprintf "$ "\n```\n\n');
  });
});

it('rejects a selected line without a prompt even when a later line has one', async () => {
  const { editor, trigger } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('Script started\n\n$ pwd');
  trigger(true);
  const picker = await openPicker();
  picker.selectLine(2);
  picker.paste.click();
  await vi.waitFor(() => { expect(Notice.messages[0]).toContain('Line 2 must start with a shell prompt.'); });
  expect(Modal.active).toBeUndefined();
  expect(editor.replaceSelection).not.toHaveBeenCalled();
});

it.each(['Cancel', 'dismiss', 'move cursor'])('does not edit after %s while the picker is open', async (action) => {
  const { editor, chooseStart, move } = await fixture();
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ pwd');
  chooseStart();
  const picker = await openPicker();
  picker.selectLine(1);
  if (action === 'Cancel') {
    picker.button('Cancel').click();
  } else if (action === 'dismiss') {
    picker.close();
  } else {
    move();
    picker.paste.click();
  }
  await Promise.resolve();
  expect(Modal.active).toBeUndefined();
  expect(editor.replaceSelection).not.toHaveBeenCalled();
  expect(Notice.messages).toEqual(action === 'move cursor'
    ? ['Motto Code Block: The paste location changed. Run the command again.'] : []);
});

it('notifies without editing on clipboard errors or cursor changes', async () => {
  const { editor, trigger, move } = await fixture();
  const read = vi.spyOn(navigator.clipboard, 'readText')
    .mockRejectedValueOnce(new Error('permission denied')).mockResolvedValueOnce('$ pwd');
  trigger(true);
  await vi.waitFor(() => { expect(Notice.messages[0]).toContain('Could not read the clipboard'); });
  trigger(true);
  move();
  await vi.waitFor(() => { expect(Notice.messages[1]).toContain('paste location changed'); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(editor.replaceSelection).not.toHaveBeenCalled();
});

it.each([
  [undefined, ['pwd', 'ls [skip]']],
  ['^C\n[skip]', ['pwd']],
  ['', ['cd ^C', 'pwd', 'ls [skip]']],
] as const)('uses the saved suffix list when pasting (%s)', async (setting, commands) => {
  const { editor, trigger } = await fixture(setting === undefined ? {} : { terminalIgnoredCommandSuffixes: setting });
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ cd ^C\n$ pwd\n$ ls [skip]');
  trigger(false);
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      `\n${commands.map((command) => `\`\`\`sh cmd prompt:"$ " prompt-display:hide\n${command}\n\`\`\``).join('\n')}\n\n`,
    );
  });
});

it.each([true, false])('separates commands across a fish Ctrl-C redraw (keep ANSI=%s)', async (keep) => {
  const { editor, trigger } = await fixture();
  const prompt = 'tester@c087f32afc22 ~/work>';
  const art = [
    ' _            _',
    '| |_ ___  ___| |_',
    String.raw`| __/ _ \/ __| __|`,
    String.raw`| ||  __/\__ \ |_`,
    String.raw` \__\___||___/\__|`,
  ].join('\n');
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue([
    `${prompt} figlet |test |lolcat`,
    `^C\x1b[7m\u00b6\x1b[0m${' '.repeat(152)}${prompt} figlet test |lolcat`,
    `\x1b[32m${art}\x1b[0m`, '', prompt,
  ].join('\n'));
  trigger(keep);
  const output = keep ? `\`\`\`ansi\n\\x1B[32m${art.replaceAll('\\', '\\\\')}\\x1B[0m\n\n\`\`\``
    : `\`\`\`plaintext\n${art}\n\n\`\`\``;
  const info = `\`\`\`sh cmd prompt:"${prompt} " prompt-display:hide`;
  const interrupt = `\`\`\`${keep ? 'ansi' : 'plaintext'}\n^C\n\`\`\``;
  await vi.waitFor(() => {
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      `\n${info}\nfiglet |test |lolcat\n\`\`\`\n${interrupt}\n${info}\nfiglet test |lolcat\n\`\`\`\n${output}\n\n`,
    );
  });
});

it.each([true, false])('uses only enabled prompt patterns when pasting (host%% enabled=%s)', async (enabled) => {
  const { terminalPromptPatterns } = parseSettings({ terminalPromptPatterns: '(' });
  terminalPromptPatterns[0]!.enabled = false;
  terminalPromptPatterns.find(({ id }) => id === 'zsh-host')!.enabled = enabled;
  const { editor, trigger } = await fixture({ terminalPromptPatterns });
  vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('$ pwd\n100% finished\nhost% ls');
  trigger(false);
  await vi.waitFor(() => {
    const output = `100% finished${enabled ? '' : '\nhost% ls'}`;
    const next = enabled ? '\n```sh cmd prompt:"host% " prompt-display:hide\nls\n```' : '';
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      `\n\`\`\`sh cmd prompt:"$ " prompt-display:hide\npwd\n\`\`\`\n\`\`\`plaintext\n${output}\n\`\`\`${next}\n\n`,
    );
  });
});
