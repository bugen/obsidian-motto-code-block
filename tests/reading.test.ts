// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import * as obsidian from 'obsidian';
import { App, Platform, type Editor, type MarkdownPostProcessor, type MarkdownPostProcessorContext, type MarkdownRenderChild } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ansiIcon from '../src/ansi.svg';
import hippoIcon from '../src/hippo.svg';
import MottoCodeBlockPlugin from '../src/main';
import { ReadingHeaders } from '../src/reading';
import { DEFAULT_SETTINGS, parseSettings, type MottoSettings } from '../src/settings';
import { MarkdownView, Menu, TFile } from './obsidian';

const renderers: ReadingHeaders[] = [];

function fixture(source: string, initialSettings: MottoSettings = DEFAULT_SETTINGS) {
  let settings = { ...initialSettings };
  const children: MarkdownRenderChild[] = [];
  let currentSource = source;
  const readSource = vi.fn(async () => currentSource);
  const renderer = new ReadingHeaders(readSource, () => settings);
  renderers.push(renderer);
  const context: MarkdownPostProcessorContext = {
    docId: 'document-1',
    sourcePath: 'note.md',
    frontmatter: null,
    getSectionInfo: () => ({ text: currentSource, lineStart: 0, lineEnd: currentSource.split('\n').length - 1 }),
    addChild(child) { children.push(child); child.load(); },
  };
  return {
    renderer, context, children, readSource,
    updateSource(value: string) { currentSource = value; },
    updateSettings(value: typeof settings) { settings = value; renderer.refresh(); },
  };
}

function block(content: string, language = 'js') {
  const section = document.createElement('section');
  const pre = document.createElement('pre');
  const code = document.createElement('code');
  if (language) code.className = `language-${language}`;
  const token = document.createElement('span');
  token.className = 'token keyword';
  token.textContent = `${content}\n`;
  code.append(token);
  const copy = document.createElement('button');
  copy.className = 'copy-code-button';
  pre.append(code, copy);
  section.append(pre);
  document.body.append(section);
  return { section, pre, code, token, copy };
}

afterEach(() => {
  Menu.active?.hide();
  for (const renderer of renderers.splice(0)) renderer.destroy();
  document.body.replaceChildren();
  document.body.classList.remove('theme-dark');
  Platform.isMobile = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('authored session headers in Reading view', () => {
  const source = [
    '> [!Info] Working tree', '> Inspect the repository.', '>',
    '> - User: alex', '> - Host: localhost', '> - Directory: `/project`',
    '> - Timestamp: 2026-12-22 13:10:46', '> - Tag: shell, git', '> - Branch: main',
    '> - Warning: Keep local changes', '```sh cmd', 'pwd', '```', '```plaintext expand', '/project', '```',
    '```sh cmd', 'git status', '```',
  ].join('\n');

  it('replaces its source callout and folds late-mounted commands without altering paired output state', async () => {
    const { renderer, context, children, updateSettings } = fixture(source);
    const callout = document.createElement('div');
    callout.className = 'callout';
    callout.dataset.callout = 'info';
    const nested = callout.createDiv({ cls: 'callout', attr: { 'data-callout': 'info' } });
    document.body.append(callout);
    await renderer.process(callout, context);
    expect(callout.classList.contains('motto-session-source-hidden')).toBe(false);
    const first = block('pwd', 'sh');
    const output = block('/project', 'plaintext');
    const second = block('git status', 'sh');
    await renderer.process(first.section, context);
    await renderer.process(output.section, context);
    const header = first.section.querySelector<HTMLElement>('.motto-session-note-header')!;
    const shortcuts = header.querySelector<HTMLElement>('.motto-session-shortcuts')!;
    expect(shortcuts.hidden).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' });
    expect(first.section.querySelector('.motto-session-note-header')).toBe(header);
    expect(shortcuts.hidden).toBe(false);
    const command = first.section.querySelector('.motto-command-view')!;
    expect(header.nextElementSibling).toBe(command);
    expect(callout.classList.contains('motto-session-source-hidden')).toBe(true);
    expect(nested.classList.contains('motto-session-source-hidden')).toBe(false);
    expect(header.querySelector('.motto-session-note-title')?.textContent).toBe('Working tree');
    expect(header.querySelector('.motto-session-note-annotations [data-icon="alert-triangle"]')).not.toBeNull();
    const count = header.querySelector<HTMLButtonElement>('.motto-session-note-summary button')!;
    expect(count.textContent).toBe('2 commands');
    header.querySelector<HTMLElement>('.motto-session-note-field')!.click();
    expect(count.getAttribute('aria-expanded')).toBe('true');
    count.click();
    expect(count.getAttribute('aria-expanded')).toBe('false');
    expect(header.nextElementSibling).toBe(command);
    expect(header.classList.contains('motto-session-note-ended')).toBe(true);
    expect(output.section.querySelector('.motto-command-output.motto-session-piece-folded')).not.toBeNull();
    await renderer.process(second.section, context);
    expect(second.section.querySelector('.motto-command-view.motto-session-piece-folded')).not.toBeNull();
    count.click();
    expect(header.nextElementSibling).toBe(command);
    expect(output.section.querySelector('.motto-command-output:not([hidden]):not(.motto-session-piece-folded)')).not.toBeNull();
    expect(second.section.querySelector('.motto-command-view.motto-session-piece-last.motto-session-piece-highlight')).not.toBeNull();
    children[2]!.unload();
    expect(callout.classList.contains('motto-session-source-hidden')).toBe(false);
  });

  it('replaces its callout and folds a session containing one Command Block and its paired output', async () => {
    const { renderer, context, updateSettings } = fixture(source.slice(0, source.lastIndexOf('\n```sh cmd')));
    const callout = document.body.createDiv({ cls: 'callout', attr: { 'data-callout': 'info' } });
    const command = block('pwd', 'sh');
    const output = block('/project', 'plaintext');
    await renderer.process(callout, context);
    await renderer.process(command.section, context);
    await renderer.process(output.section, context);
    const header = command.section.querySelector('.motto-session-note-header');
    const count = header!.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    expect(callout.classList.contains('motto-session-source-hidden')).toBe(true);
    expect(count.textContent).toBe('1 command');
    expect(output.section.querySelector('.motto-command-output.motto-session-piece-last:not([hidden])')).not.toBeNull();
    count.click();
    expect(count.getAttribute('aria-expanded')).toBe('false');
    expect(command.section.querySelector('.motto-command-view.motto-session-piece-folded')).not.toBeNull();
    expect(output.section.querySelector('.motto-command-output.motto-session-piece-folded')).not.toBeNull();
    count.click();
    expect(count.getAttribute('aria-expanded')).toBe('true');
    expect(output.section.querySelector('.motto-command-output.motto-session-piece-last:not([hidden])')).not.toBeNull();
    updateSettings(parseSettings({ sessionHeader: { light: { background: 'note' } } }));
    expect(header?.getAttribute('style')).toContain('--motto-session-note-bg: var(--background-primary)');
    expect(output.section.querySelector('.motto-session-piece-last')?.getAttribute('style'))
      .toContain('--motto-session-note-bg: var(--background-primary)');
  });

  it('restyles the mounted header and frame on theme change without changing the session fold', async () => {
    const settings = parseSettings({ sessionHeader: {
      light: { background: 'code' },
      dark: { background: 'custom', backgroundColor: '#334455', highlight: false },
    } });
    const { renderer, context } = fixture(source, settings);
    const first = block('pwd', 'sh');
    const second = block('git status', 'sh');
    for (const { section } of [first, second]) await renderer.process(section, context);
    const header = first.section.querySelector<HTMLElement>('.motto-session-note-header')!;
    const command = second.section.querySelector<HTMLElement>('.motto-command-view')!;
    const count = header.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    expect(command.classList.contains('motto-session-piece-highlight')).toBe(true);
    count.click();

    document.body.classList.add('theme-dark');
    renderer.refreshSessionTheme();

    expect(count.getAttribute('aria-expanded')).toBe('false');
    expect(command.classList.contains('motto-session-piece-folded')).toBe(true);
    expect(command.classList.contains('motto-session-piece-highlight')).toBe(false);
    expect(header.classList.contains('motto-session-note-highlight')).toBe(false);
    expect(header.style.getPropertyValue('--motto-session-note-bg')).toBe('#334455');
  });

  it.each([
    ['Open all outputs', 'Close all outputs', true],
    ['Close all outputs', 'Open all outputs', false],
  ])('expands a folded session when the header shortcut %s is clicked', async (shortcut, menuAction, open) => {
    const { renderer, context } = fixture(source);
    const first = block('pwd', 'sh');
    const output = block('/project', 'plaintext');
    const second = block('git status', 'sh');
    for (const { section } of [first, output, second]) await renderer.process(section, context);
    const header = first.section.querySelector('.motto-session-note-header')!;
    const count = header.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    count.click();
    header.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    Menu.active!.choose(menuAction);
    expect(count.getAttribute('aria-expanded')).toBe('false');
    expect(second.section.querySelector('.motto-command-view.motto-session-piece-folded')).not.toBeNull();

    header.querySelector<HTMLButtonElement>(`.motto-session-shortcuts [aria-label="${shortcut}"]`)!.click();

    expect(count.getAttribute('aria-expanded')).toBe('true');
    expect(second.section.querySelector('.motto-command-view:not(.motto-session-piece-folded)')).not.toBeNull();
    expect(output.section.querySelector('.motto-command-output:not([hidden]):not(.motto-session-piece-folded)') !== null)
      .toBe(open);
  });

  it('leaves a separated Note visible even when the adjacent Note belongs to the same rendered section', async () => {
    const text = `> [!Note] Background\n\n${source.replace('[!Info]', '[!Note]')}`;
    const { renderer, context } = fixture(text);
    const parent = document.body.createDiv();
    const nativeCallout = (label: string) => {
      const callout = parent.createDiv({ cls: 'callout', attr: { 'data-callout': 'note' } });
      callout.createDiv({ cls: 'callout-title' }).createDiv({ cls: 'callout-title-inner', text: label });
      return callout;
    };
    const ordinary = nativeCallout('Background');
    const first = block('pwd', 'sh');
    await renderer.process(ordinary, context);
    await renderer.process(first.section, context);
    expect(ordinary.classList.contains('motto-session-source-hidden')).toBe(false);
    const attached = nativeCallout('Working tree');
    await renderer.process(attached, context);
    expect(attached.classList.contains('motto-session-source-hidden')).toBe(true);
    expect(ordinary.classList.contains('motto-session-source-hidden')).toBe(false);
  });

  it('moves metadata at the pane threshold and leaves the title and header controls in place', async () => {
    const { renderer, context, updateSettings } = fixture(source);
    const first = block('pwd', 'sh');
    await renderer.process(first.section, context);
    const header = first.section.querySelector<HTMLDivElement>('.motto-session-note-header')!;
    let width = 481;
    vi.spyOn(header, 'clientWidth', 'get').mockImplementation(() => width);
    const trigger = header.querySelector<HTMLButtonElement>('.motto-session-menu')!;
    const details = header.querySelector<HTMLElement>('.motto-session-note-details')!;
    const summary = header.querySelector('.motto-session-note-summary')!;
    renderer.refresh();
    expect(details.hidden).toBe(false);
    trigger.click();
    expect(Menu.active?.items.some((item) => item.isLabel)).toBe(false);
    Menu.active?.hide();
    width = 480;
    renderer.refresh();
    expect(details.hidden).toBe(true);
    expect(header.querySelector('.motto-session-count')?.textContent).toBe('2 commands');
    trigger.click();
    const labels = Menu.active?.items.filter((item) => item.isLabel);
    expect(labels?.map((item) => item.title)).toEqual([
      '2026-12-22 13:10:46', 'alex', 'localhost', '/project', 'shell git', 'Branch: main',
    ]);
    expect(labels?.[1]?.label?.querySelector('.motto-session-context-user')?.textContent).toBe('alex');
    expect(labels?.[2]?.label?.querySelector('.motto-session-context-host')?.textContent).toBe('localhost');
    expect(labels?.[3]?.label?.querySelector('.motto-session-context-cwd')?.textContent).toBe('/project');
    expect([...labels![4]!.label!.querySelectorAll('.motto-session-note-tag')].map((tag) => tag.textContent)).toEqual(['shell', 'git']);
    expect(labels?.[5]?.label?.querySelector('.motto-session-menu-parameter-value')?.textContent).toBe('main');
    expect(Menu.active?.items.some((item) => item.title === 'Open all outputs')).toBe(true);
    Menu.active?.hide();
    updateSettings(parseSettings({
      sessionHeader: { context: 'prompt', moveMetadata: false, light: { highlight: false } },
      sessionOutputToggleIcons: { light: 'none' },
    }));
    expect(details.hidden).toBe(false);
    expect(details.querySelector('code')?.textContent).toBe('alex@localhost:/project');
    expect([...details.querySelectorAll('code span')].map((span) => [span.className, span.textContent])).toEqual([
      ['motto-session-context-user', 'alex'], ['motto-session-context-host', 'localhost'], ['motto-session-context-cwd', '/project'],
    ]);
    expect(summary.nextElementSibling).toBe(header.querySelector('.motto-session-note-title'));
    expect(header.querySelector('.motto-session-menu')).toBe(trigger);
    expect(header.querySelector('.motto-session-no-shortcuts-light')).not.toBeNull();
    expect(header.classList.contains('motto-session-note-highlight')).toBe(false);
    updateSettings(parseSettings({ sessionHeader: { context: 'prompt' } }));
    trigger.click();
    const prompt = Menu.active?.items.find((item) => item.title === 'alex@localhost:/project');
    expect(prompt?.label?.querySelector('code .motto-session-context-host')?.textContent).toBe('localhost');
  });
});

describe('reading mode headers', () => {
  it('mounts an empty Farm fence with clamped count and height and removes it on unload', async () => {
    const { renderer, context, children } = fixture('```hippo farm hippo_num=50 farm_height=900\n```');
    const { section, pre } = block('', 'hippo');
    pre.replaceChildren();
    await renderer.process(section, context);
    const farm = section.querySelector<HTMLElement>('.motto-hippo-farm')!;
    expect(farm.style.height).toBe('800px');
    expect(farm.querySelectorAll('.motto-hippo-tap')).toHaveLength(30);
    expect(farm.querySelector('[aria-label="Edit Hippo block"]')).toBeNull();
    expect(farm.querySelector('[aria-label="Delete Hippo block"]')).toBeNull();
    expect(pre.classList.contains('motto-hippo-native')).toBe(true);
    children[0]!.unload();
    expect(farm.isConnected).toBe(false);
    expect(pre.classList.contains('motto-hippo-native')).toBe(false);
  });

  it('opens and closes the Farm option guide when the fence contains fallback text', async () => {
    const text = 'Sorry... To see this block, open this note in Obsidian with the Motto Code Block plugin installed.\n' +
      'https://github.com/bugen/obsidian-motto-code-block';
    const { renderer, context } = fixture(`\`\`\`hippo farm farm_height=120\n${text}\n\`\`\``);
    const { section, pre } = block(text, 'hippo');
    await renderer.process(section, context);
    expect(pre.classList.contains('motto-hippo-native')).toBe(true);
    const help = section.querySelector<HTMLButtonElement>('.motto-hippo-tools > [aria-label="Hippo Farm options"]')!;
    const dialog = section.querySelector('dialog')!;
    expect(dialog.open).toBe(false);
    help.click();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('pre')?.textContent).toContain('```hippo farm hippo_num=18 farm_height=360px');
    expect([...dialog.querySelectorAll('dt')].map((term) => term.textContent)).toEqual([
      'hippo_num', 'hippo_size', 'hippo_speed', 'hippo_color', 'farm_height', 'farm_color', 'tap_my_hippo', 'speech_bubble_color',
    ]);
    dialog.querySelector('button')!.click();
    expect(dialog.open).toBe(false);
  });

  it('lets the invited Farm hippo reply without another hippo taking its place', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { renderer, context } = fixture('```hippo farm hippo_num=2\n```', { ...DEFAULT_SETTINGS, tapMyHippo: true });
    const { section } = block('', 'hippo');
    await renderer.process(section, context);
    const buttons = [...section.querySelectorAll<HTMLButtonElement>('.motto-hippo-tap')];
    for (const button of buttons) vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 40, 28));
    const bubble = () => document.querySelector('.motto-hippo-speech');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelectorAll('.motto-hippo-speech')).toHaveLength(1);
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    buttons.find((button) => !('mottoHippoSpeaking' in button.dataset))!.click();
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    buttons.find((button) => 'mottoHippoSpeaking' in button.dataset)!.click();
    expect(bubble()?.textContent).toBe('You rang?');
  });

  it('honors Farm speech overrides and matches the bubble to its hippo by default', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const source = [
      '```hippo farm hippo_num=1 tap_my_hippo=true\n```',
      '```hippo farm hippo_num=1 tap_my_hippo=false speech_bubble_color=white\n```',
    ].join('\n\n');
    const { renderer, context, updateSettings, children } = fixture(source);
    const sections = [block('', 'hippo'), block('', 'hippo')];
    for (const { section } of sections) await renderer.process(section, context);
    const buttons = sections.map(({ section }) => section.querySelector<HTMLButtonElement>('.motto-hippo-tap')!);
    for (const button of buttons) vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 40, 28));
    const bubble = () => document.querySelector<HTMLElement>('.motto-hippo-speech');
    const color = () => bubble()?.style.getPropertyValue('--motto-hippo-bubble-color');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    expect(color()).toBe(buttons[0]!.style.color);
    const previous = color();
    buttons[0]!.click();
    expect(bubble()?.textContent).toBe('You rang?');
    expect(color()).not.toBe(previous);
    expect(color()).toBe(buttons[0]!.style.color);
    updateSettings({ ...DEFAULT_SETTINGS, tapMyHippo: true });
    children[0]!.unload();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(bubble()).toBeNull();
  });

  it('replaces only the big Hippo fence, changes color on tap, and preserves the fallback', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const text = 'Sorry... To see this block, open this note in Obsidian with the Motto Code Block plugin installed.\n' +
      'https://github.com/bugen/obsidian-motto-code-block';
    const source = `\`\`\`hippo big\n${text}\n\`\`\`\n\n\`\`\`hippo\nPlain fence\n\`\`\``;
    const settings = { ...DEFAULT_SETTINGS, headerDisplay: 'always', tapMyHippo: true } as const;
    const { renderer, context, children } = fixture(source, settings);
    const { section, pre, code } = block(text, 'hippo');
    const plain = block('Plain fence', 'hippo');
    section.append(plain.pre);
    await renderer.process(section, context);

    const tap = section.querySelector<HTMLButtonElement>('.motto-hippo-tap')!;
    const mark = tap.querySelector<HTMLElement>('.motto-hippo-mark')!;
    const preview = tap.closest('.motto-hippo-block')!;
    expect(tap.getAttribute('aria-label')).toBe('Tap to hip-po!');
    expect(mark.style.maskImage).toContain(hippoIcon);
    expect(pre.classList.contains('motto-hippo-native')).toBe(true);
    expect(plain.pre.classList.contains('motto-hippo-native')).toBe(false);
    expect(section.querySelector('.motto-header')).toBeNull();
    const firstColor = mark.style.color;
    tap.click();
    expect(mark.style.color).not.toBe(firstColor);
    expect(preview.textContent).toBe('');
    expect(preview.querySelectorAll('button')).toHaveLength(1);
    children[0]!.unload();
    expect(section.querySelector('.motto-hippo-block')).toBeNull();
    expect(pre.classList.contains('motto-hippo-native')).toBe(false);
    expect(code.textContent).toBe(`${text}\n`);
  });

  it('lets Big Hippo invite and reply in Reading view without Command Blocks', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const settings = { ...DEFAULT_SETTINGS, commandBlocks: false, tapMyHippo: true };
    const { renderer, context, children } = fixture('```hippo big\nFallback\n```', settings);
    const { section } = block('Fallback', 'hippo');
    await renderer.process(section, context);
    const button = section.querySelector<HTMLButtonElement>('.motto-hippo-tap')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 400, 275));
    const bubble = () => document.querySelector('.motto-hippo-speech');

    await vi.advanceTimersByTimeAsync(4_999);
    button.click();
    expect(bubble()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    button.click();
    expect(bubble()?.textContent).toBe('You rang?');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(bubble()).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    children[0]!.unload();
    expect(bubble()).toBeNull();
  });

  it('colors the captured positions in a custom prompt without replacing its text or displaying its trailing spaces', async () => {
    const prompt = 'lab/my work|lab:alice%';
    const source = `\`\`\`sh cmd pmt:"${prompt}  " host:explicit prompt-display:inline\npwd\n\`\`\``;
    const rule = { id: 'custom-1', enabled: true,
      source: String.raw`^lab/(?<cwd>[^|]+)\|(?<host>[\w-]+):(?<user>[\w-]+)%$` };
    const settings = parseSettings({ terminalPromptPatterns: [rule] });
    const { renderer, context, updateSettings } = fixture(source, settings);
    const shell = block('pwd', 'sh');
    await renderer.process(shell.section, context);
    const row = () => shell.section.querySelector('.motto-command-prompt');
    expect(row()?.textContent).toBe(prompt);
    expect(row()?.querySelector('.motto-command-prompt-host')?.textContent).toBe('lab');
    expect(row()?.querySelector('.motto-command-prompt-context')?.firstChild?.textContent).toBe('lab/');
    expect(row()?.querySelector('.motto-command-prompt-cwd')?.textContent).toBe('my work');
    updateSettings(parseSettings({ terminalPromptPatterns: [{ ...rule, enabled: false }] }));
    expect(row()?.textContent).toBe(prompt);
    expect(row()?.querySelector('.motto-command-prompt-host')).toBeNull();
  });

  it.each(['light', 'dark'] as const)('uses the %s setting for context colors without changing the symbol', async (mode) => {
    document.body.classList.toggle('theme-dark', mode === 'dark');
    const stylesheet = document.body.createEl('style');
    stylesheet.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
    const source = [
      '```bash cmd prompt:"(dev) alice@server:~/work$ " prompt-display:inline\npwd\n```',
      '```bash cmd pmt:"(custom) work$" prompt-display:inline\nls\n```',
      '```bash cmd pmt:"(custom) work$" prompt-display:hide\nwhoami\n```',
    ].join('\n\n');
    const { renderer, context, updateSettings } = fixture(source);
    const accent = 'rgb(35, 40, 100)';
    const faint = 'rgb(90, 90, 90)';
    const user = 'rgb(50, 80, 65)';
    const host = 'rgb(110, 75, 35)';
    const cwd = 'rgb(40, 70, 125)';
    const process = async (command: string) => {
      const { section } = block(command, 'bash');
      section.style.setProperty('--text-accent', accent);
      section.style.setProperty('--text-faint', faint);
      section.style.setProperty('--code-string', user);
      section.style.setProperty('--code-function', host);
      section.style.setProperty('--code-value', cwd);
      await renderer.process(section, context);
      return section.querySelector('.motto-command-prompt')!;
    };
    const structured = await process('pwd');
    expect(structured.textContent).toBe('(dev) alice@server:~/work$');
    expect(structured.querySelector('.motto-command-prompt-content')?.getAttribute('aria-label'))
      .toBe('(dev) alice@server:~/work$');
    expect(Array.from(structured.querySelector('.motto-command-prompt-context')!.children, (field) =>
      [field.textContent, getComputedStyle(field).color])).toEqual([['alice', user], ['server', host], ['~/work', cwd]]);

    const literal = await process('ls');
    expect(literal.textContent).toBe('(custom) work$');
    const inlineContext = literal.querySelector('.motto-command-prompt-context')!;
    expect(inlineContext.children).toHaveLength(0);
    expect(getComputedStyle(inlineContext).color).toBe(accent);
    const hidden = await process('whoami');
    expect(hidden.textContent).toBe('$');
    for (const prompt of [structured, literal, hidden]) {
      expect(getComputedStyle(prompt.querySelector('.motto-command-prompt-symbol')!).color).toBe(faint);
    }

    const sections = [structured, literal].map((prompt) => prompt.closest('section')!);
    updateSettings({ ...DEFAULT_SETTINGS, colorInlinePrompts: { ...DEFAULT_SETTINGS.colorInlinePrompts, [mode]: false } });
    for (const section of sections) {
      const current = section.querySelector('.motto-command-prompt-context')!;
      for (const element of [current, ...current.children]) expect(getComputedStyle(element).color).toBe(faint);
      expect(getComputedStyle(current.nextElementSibling!).color).toBe(faint);
      expect(current.textContent).not.toBe('');
    }
  });

  it('updates unsaved prompt options when entering a preview that reused its rendered sections', async () => {
    const saved = '```bash cmd user:demo host:server cwd:~ prompt-display:inline\npwd\n```';
    const updated = saved.replace('prompt-display:inline', 'prompt-display:hide');
    const { context } = fixture(saved);
    const shell = block('pwd', 'bash');
    const other = block('pwd', 'bash');
    const file = Object.assign(new TFile(), { path: context.sourcePath });
    const pane = (containerEl: HTMLElement, get: () => string) => Object.assign(new MarkdownView(), {
      file, containerEl, contentEl: containerEl, editor: {} as Editor,
      getMode: vi.fn<() => 'source' | 'preview'>(() => 'preview'),
      previewMode: { containerEl, get, rerender: vi.fn() },
    });
    let previewSource = saved;
    const active = pane(shell.section, () => previewSource);
    const inactive = pane(other.section, () => saved);
    const cachedRead = vi.fn(async () => saved);
    const on = vi.fn<(...args:
      ['editor-change', (editor: Editor, view: MarkdownView) => void] | ['layout-change', () => void]
    ) => void>();
    const app = Object.assign(new App(), {
      vault: { getAbstractFileByPath: () => file, cachedRead },
      workspace: { getLeavesOfType: () => [{ view: inactive }, { view: active }], on },
    });
    const postProcessor = vi.fn<(handler: MarkdownPostProcessor) => void>();
    const register = vi.fn<(cleanup: () => void) => void>();
    const plugin = Object.assign(new MottoCodeBlockPlugin(app, {
      id: 'motto-code-block', name: 'Motto Code Block', version: '0.1.1',
      minAppVersion: '1.5.0', author: '', description: '',
    }), {
      app, loadData: async () => null, register, registerMarkdownPostProcessor: postProcessor,
      registerEvent: vi.fn(), registerEditorExtension: vi.fn(), addCommand: vi.fn(), addSettingTab: vi.fn(),
    });
    try {
      await plugin.onload();
      const process = postProcessor.mock.calls[0]![0];
      const editorChange = on.mock.calls.find((args) => args[0] === 'editor-change')![1];
      const layoutChange = on.mock.calls.find((args) => args[0] === 'layout-change')![1];
      const render = active.previewMode.rerender.mockImplementation(() => { void process(shell.section, context); });
      await process(other.section, { ...context, docId: 'other' });
      await process(shell.section, context);
      expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe('demo@server:~$');

      active.getMode.mockReturnValue('source');
      shell.section.hidden = true;
      previewSource = updated;
      editorChange(active.editor, active);
      editorChange(active.editor, active);
      layoutChange();
      expect(render).not.toHaveBeenCalled();

      active.getMode.mockReturnValue('preview');
      shell.section.hidden = false;
      // The switch reused the old <pre> and did not invoke the postprocessor.
      await vi.waitFor(() => {
        expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
      });
      layoutChange();
      expect(render).toHaveBeenCalledExactlyOnceWith(true);
      expect(inactive.previewMode.rerender).not.toHaveBeenCalled();
      expect(other.section.querySelector('.motto-command-prompt')?.textContent).toBe('demo@server:~$');
      expect(cachedRead).not.toHaveBeenCalled();

      const embed = block('pwd', 'bash');
      embed.section.classList.add('markdown-embed');
      shell.section.append(embed.section);
      await process(embed.section, { ...context, docId: 'embed' });
      expect(embed.section.querySelector('.motto-command-prompt')?.textContent).toBe('demo@server:~$');
      expect(cachedRead).toHaveBeenCalledExactlyOnceWith(file);
    } finally {
      for (const [cleanup] of register.mock.calls) cleanup();
    }
  });

  it('compacts a session across individually rendered sections and keeps its output controls independent', async () => {
    const stylesheet = document.body.createEl('style');
    stylesheet.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
    const { renderer, context, updateSettings } = fixture([
      '```bash cmd user:demo host:server cwd:~ prompt-display:inline\npwd\n```',
      '```ansi\n/home/demo\n```',
      '```bash cmd user:root host:server cwd:/work prompt-display:inline\nls\n```',
      '```ansi\nresult\n```',
    ].join('\n'));
    const first = block('pwd', 'bash');
    const firstOutput = block('/home/demo', 'ansi');
    const last = block('ls', 'bash');
    const lastOutput = block('result', 'ansi');
    for (const { section } of [firstOutput, first, last, lastOutput]) await renderer.process(section, context);

    expect(first.section.querySelector('.motto-header')).toBeNull();
    const commandView = (native: typeof first) => native.section.querySelector<HTMLElement>('.motto-command-view')!;
    expect(getComputedStyle(commandView(first)).marginBlockEnd).toBe('0');
    expect(getComputedStyle(commandView(last)).marginBlockStart).toBe('0');
    const prompt = last.section.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    expect(prompt.textContent).toBe('root@server:/work#');
    expect(prompt.querySelector('.motto-command-prompt-content')?.getAttribute('aria-label')).toBe('root@server:/work#');
    expect(getComputedStyle(prompt.querySelector('.motto-command-prompt-context')!).textOverflow).toBe('ellipsis');
    const symbol = prompt.querySelector('.motto-command-prompt-symbol')!;
    expect(symbol.textContent).toBe('#');
    expect(getComputedStyle(symbol).flexShrink).toBe('0');
    const output = (native: typeof first) => native.section.querySelector<HTMLElement>('.motto-command-output');
    const toggle = (native: typeof first) => native.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    toggle(first);
    expect(output(firstOutput)?.dataset.commandSession).toBe('first');
    expect(getComputedStyle(output(firstOutput)!).marginBlockEnd).toBe('0');
    expect(output(lastOutput)).toBeNull();
    prompt.click();
    expect(last.section.querySelector('.motto-command-wrap')).not.toBeNull();
    expect(output(lastOutput)).toBeNull();
    toggle(last);
    expect(output(lastOutput)?.dataset.commandSession).toBe('last');
    toggle(first);
    expect(output(firstOutput)?.hidden).toBe(true);
    expect(output(lastOutput)?.hidden).toBe(false);

    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    last.section.querySelector<HTMLButtonElement>('[aria-label="Copy command"]')!.click();
    expect(write).toHaveBeenLastCalledWith('ls');
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'always' });
    expect(last.section.querySelector('.motto-command-header')).not.toBeNull();
    expect(last.section.querySelector('.motto-command-context')).toBeNull();
  });

  it('shows output shortcuts in Above block but not in Compact', async () => {
    const { renderer, context, updateSettings } = fixture('```bash cmd user:demo\npwd\n```\n```bash cmd\nls\n```');
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const first = block('pwd', 'bash');
    const last = block('ls', 'bash');
    pane.append(first.section, last.section);
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1200);
    const width = vi.spyOn(pane, 'clientWidth', 'get').mockReturnValue(1000);
    const getRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.motto-session-bar')) return new DOMRect(100, 50, 500, 42);
      if (this.matches('.motto-session-menu')) {
        return this.closest('.motto-session-menu-side') ? new DOMRect(606, 51, 38, 38) : new DOMRect(562, 52, 38, 38);
      }
      return getRect.call(this);
    });
    await renderer.process(last.section, context);
    await renderer.process(first.section, context);
    const button = first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!;
    const bar = first.section.querySelector<HTMLElement>('.motto-session-bar')!;
    const label = bar.querySelector<HTMLElement>('.motto-session-label')!;
    expect(label.textContent).toBe('Session');
    expect(pane.querySelectorAll('.motto-session-menu')).toHaveLength(1);
    expect(bar.nextElementSibling?.classList.contains('motto-command-header')).toBe(true);
    expect(button.closest('.motto-session-menu-side')).not.toBeNull();
    button.click();
    expect(Menu.active?.position).toMatchObject({ x: 606, y: 51, width: 38 });
    expect(Menu.active?.items.find((item) => item.title === 'Open all outputs')?.disabled).toBe(true);
    Menu.active?.hide();

    width.mockReturnValue(648);
    await renderer.process(first.section, context);
    expect(button.closest('.motto-session-menu-side')).not.toBeNull();

    width.mockReturnValue(647);
    await renderer.process(first.section, context);
    expect(button.closest('.motto-session-menu-side')).toBeNull();
    expect(bar.querySelector('.motto-session-count')?.textContent).toBe('2 commands');
    expect(bar.querySelector<HTMLElement>('.motto-session-shortcuts')?.hidden).toBe(true);
    button.click();
    expect(Menu.active?.position).toMatchObject({ x: 562, y: 90, width: 38, overlap: true });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    Menu.active?.hide();

    width.mockReturnValue(1000);
    const sessionLabel = '<history>';
    updateSettings({ ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above', sessionLabel });
    expect(button.closest('.motto-session-menu-side')).toBeNull();
    expect(label.textContent).toBe(sessionLabel);
    expect(label.childElementCount).toBe(0);
    width.mockReturnValue(647);
    await renderer.process(first.section, context);
    expect(button.closest('.motto-session-menu-side')).toBeNull();

    expect(bar.querySelector('.motto-session-menu')).toBe(button);
    expect(bar.classList.contains('motto-session-note-header')).toBe(false);
    expect(bar.querySelector('.motto-terminal-icon')).toBeNull();
    const shortcuts = bar.querySelector<HTMLElement>('.motto-session-shortcuts')!;
    expect(shortcuts.hidden).toBe(false);
    expect(shortcuts.querySelectorAll('button:disabled')).toHaveLength(2);
    updateSettings(parseSettings({
      sessionMenuDisplay: 'above',
      sessionLabel: '',
      sessionOutputToggleIcons: { light: 'monitor', dark: 'chevron' },
      outputToggleStyles: { light: { icon: 'book', reverseIcons: true }, dark: { icon: 'hippo' } },
    }));
    const icons = (mode: string) => [...shortcuts.querySelectorAll(`.motto-output-icon-${mode} svg`)]
      .map((icon) => icon.getAttribute('data-icon'));
    expect(icons('light')).toEqual(['monitor', 'monitor-off']);
    expect(icons('dark')).toEqual(['chevron-down', 'chevron-up']);
    expect(label.hidden).toBe(true);
    expect(bar.querySelector('.motto-session-count')?.textContent).toBe('2 commands');
  });

  it('updates and clears the colors of the existing session menu while it is open', async () => {
    const settings = { ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' } as const;
    const { renderer, context, updateSettings } = fixture('```bash cmd\npwd\n```\n```bash cmd\nls\n```', settings);
    const first = block('pwd', 'bash');
    await renderer.process(first.section, context);
    const button = first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!;
    const color = (key: string) => button.style.getPropertyValue(`--motto-session-menu-${key}`);
    button.click();
    updateSettings({
      ...settings, sessionMenuColors: { light: { background: '', stroke: 'accent' }, dark: { background: 'pink', stroke: '' } },
    });
    expect(first.section.querySelector('.motto-session-menu')).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(color('light-stroke')).toBe('var(--interactive-accent)');
    expect(color('dark-background')).toBe('var(--color-pink)');
    updateSettings(settings);
    expect(color('light-stroke')).toBe('');
    expect(color('dark-background')).toBe('');
  });

  it('opens, closes and resets only the chosen session, including outputs mounted later', async () => {
    const { renderer, context } = fixture([
      '```bash cmd fold\npwd\n```',
      '```ansi\n/home/demo\n```',
      '```bash cmd fold\nls\n```',
      '```ansi expand:1\none\ntwo\n```',
      '',
      '```bash cmd\nwhoami\n```',
      '```ansi expand\ndemo\n```',
      '```bash cmd\nid\n```',
    ].join('\n'), { ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' });
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const split = document.body.createDiv();
    split.className = 'markdown-preview-view';
    const first = block('pwd', 'bash');
    const firstOutput = block('/home/demo', 'ansi');
    const last = block('ls', 'bash');
    const lastOutput = block('one\ntwo', 'ansi');
    const other = block('whoami', 'bash');
    const otherOutput = block('demo', 'ansi');
    const splitFirst = block('pwd', 'bash');
    const splitOutput = block('/home/demo', 'ansi');
    pane.append(first.section, firstOutput.section, other.section, otherOutput.section);
    split.append(splitFirst.section, splitOutput.section);
    for (const { section } of [first, firstOutput, other, otherOutput]) {
      await renderer.process(section, context);
    }
    for (const { section } of [splitFirst, splitOutput]) {
      await renderer.process(section, { ...context, docId: 'split' });
    }
    const action = (title: string) => {
      first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
      Menu.active!.choose(title);
    };
    const output = ({ section }: typeof first) => section.querySelector<HTMLElement>('.motto-command-output:not([hidden])');
    expect(first.section.querySelector('.motto-session-bar + .motto-header')).not.toBeNull();
    const shortcut = (label: string) => first.section.querySelector<HTMLButtonElement>(
      `.motto-session-shortcuts:not([hidden]) button[aria-label="${label}"]`,
    )!.click();
    shortcut('Open all outputs');
    expect(output(firstOutput)?.textContent).toContain('/home/demo');
    expect(output(splitOutput)).toBeNull();
    pane.append(last.section, lastOutput.section);
    await renderer.process(lastOutput.section, context);
    await renderer.process(last.section, context);
    expect(output(lastOutput)?.textContent).toContain('two');
    expect(last.section.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('expanded');
    shortcut('Close all outputs');
    expect(output(firstOutput)).toBeNull();
    expect(output(lastOutput)).toBeNull();
    expect(output(otherOutput)?.textContent).toContain('demo');
    action('Reset output states');
    expect(output(firstOutput)).toBeNull();
    expect(output(lastOutput)?.querySelector('.motto-expand-button')?.textContent).toBe('Show all (1 more line)');
    expect(last.section.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('expanded');

    last.section.remove();
    lastOutput.section.remove();
    renderer.setNoteFolds(pane, context.sourcePath, 'close-outputs');
    action('Open all outputs');
    pane.append(last.section, lastOutput.section);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(output(lastOutput)?.textContent).toContain('two');
    expect(output(lastOutput)?.querySelector('.motto-expand-button')).toBeNull();
  });

  it('wraps and unwraps only the chosen session, including command rows mounted later', async () => {
    const command = 'printf \\\n  hello';
    const { renderer, context } = fixture([
      `\`\`\`bash cmd multi\n${command}\npwd\n\`\`\``, '```ansi expand\npaired output\n```',
      '```bash cmd\nls\n```',
      '',
      '```bash cmd\nwhoami\n```', '```bash cmd\nid\n```',
    ].join('\n'));
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const first = block(`${command}\npwd`, 'bash');
    const output = block('paired output', 'ansi');
    const other = block('whoami', 'bash');
    pane.append(first.section, output.section, other.section);
    for (const { section } of [first, output, other]) await renderer.process(section, context);

    const action = (title: string) => {
      first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
      Menu.active!.choose(title);
    };
    const wrapped = () => [...pane.querySelectorAll('.motto-command-row.motto-command-wrap code')].map((row) => row.textContent);
    const prompt = () => first.section.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    action('Wrap all commands');
    expect(wrapped()).toEqual([command, 'pwd']);

    const last = block('ls', 'bash');
    pane.insertBefore(last.section, other.section);
    await renderer.process(last.section, context);
    expect(wrapped()).toEqual([command, 'pwd', 'ls']);
    prompt().click();
    expect(wrapped()).toEqual(['pwd', 'ls']);
    action('Wrap all commands');
    expect(wrapped()).toEqual([command, 'pwd', 'ls']);
    action('Unwrap all commands');
    expect(wrapped()).toEqual([]);
    expect(output.section.querySelector('.motto-command-output:not([hidden]) code')?.textContent).toBe('paired output');
  });

  it('keeps session defaults through lazy unmounts until a bulk action in that pane replaces them', async () => {
    const { renderer, context, children } = fixture(
      '```bash cmd\npwd\n```\n```ansi\n/work\n```\n```bash cmd\nls\n```\n```ansi\nexample\n```',
    );
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const split = document.body.createDiv();
    split.className = 'markdown-preview-view';
    const first = block('pwd', 'bash');
    first.section.remove();
    await renderer.process(first.section, context);
    pane.append(first.section);
    first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    Menu.active!.choose('Open all outputs');
    children[0]!.unload();
    first.section.remove();

    const splitCommand = block('pwd', 'bash');
    split.append(splitCommand.section);
    await renderer.process(splitCommand.section, { ...context, docId: 'split' });

    const mountLater = async () => {
      const command = block('ls', 'bash');
      const output = block('example', 'ansi');
      pane.append(command.section, output.section);
      await renderer.process(command.section, context);
      await renderer.process(output.section, context);
      return { command, output };
    };
    const visible = (output: typeof first) => output.section.querySelector('.motto-command-output:not([hidden])');
    const before = await mountLater();
    expect(visible(before.output)?.textContent).toContain('example');
    for (const child of children.slice(-2)) child.unload();
    before.command.section.remove();
    before.output.section.remove();

    renderer.setNoteFolds(pane, context.sourcePath, 'close-outputs');
    const after = await mountLater();
    expect(visible(after.output)).toBeNull();
    expect(after.command.section.querySelector('.motto-output-toggle')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('switches prompts and copies commands without offering boundary edits in Reading view', async () => {
    const source = [
      '```bash cmd user:demo host:server cwd:~ prompt-display:inline\nprintf \\\n  hello\n```',
      '```ansi\nhello\n```',
      '```powershell cmd user:demo host:server cwd:C:/work prompt-display:hide\nGet-Location\n```',
      '',
      '```bash cmd\nwhoami\n```',
    ].join('\n');
    const { renderer, context, readSource, updateSource } = fixture(source);
    const first = block('printf \\\n  hello', 'bash');
    const last = block('Get-Location', 'powershell');
    await renderer.process(first.section, context);
    const action = (title: string) => {
      first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
      Menu.active!.choose(title);
    };
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    first.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    const titles = Menu.active!.items.map(({ title }) => title);
    expect(titles).not.toContain('Edit session boundaries');
    expect(titles).not.toContain('Add session header');
    Menu.active!.choose('Copy all commands');
    expect(write).toHaveBeenCalledExactlyOnceWith('printf \\\n  hello\nGet-Location');
    action('Prompt: Hide');
    expect(first.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(first.section.querySelector('.motto-command-prompt [aria-label]')?.getAttribute('aria-label')).toBe('demo@server:~$');
    action('Prompt: Header');
    expect(first.section.querySelector('.motto-command-context')?.textContent).toBe('demo@server:~');
    await renderer.process(last.section, context);
    expect(last.section.querySelector('.motto-command-context')?.textContent).toBe('demo@server:C:/work');
    action('Prompt: Inline');
    expect(last.section.querySelector('.motto-command-prompt')?.textContent).toBe('demo@server:C:/work>');
    expect(last.section.querySelector('.motto-command-context')).toBeNull();
    expect(await readSource()).toBe(source);

    updateSource(source.replace('prompt-display:inline', 'prompt-display:hide'));
    await renderer.process(first.section, context);
    expect(first.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
  });

  it('displays only the symbol and keeps the complete prompt in the hover text', async () => {
    const { renderer, context } = fixture('```bash cmd prompt:"demo@server:~/deep/path$" prompt-display:hide\npwd\n```');
    const shell = block('pwd', 'bash');
    await renderer.process(shell.section, context);

    const prompt = shell.section.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    expect(prompt.textContent).toBe('$');
    expect(prompt.lastElementChild?.getAttribute('aria-label')).toBe('demo@server:~/deep/path$');
    expect(shell.section.querySelector('.motto-command-inline-prompt, .motto-header')).toBeNull();
    prompt.click();
    expect(shell.section.querySelector('.motto-command-wrap')).not.toBeNull();
  });

  it('displays a literal transcript prompt in the tooltip, header and inline', async () => {
    const prompt = '(PROD) [dev@node-01 ~]#';
    const source = `\`\`\`bash cmd prompt:"${prompt}" prompt-display:hide\npwd\n\`\`\`\n\`\`\`bash cmd\nls\n\`\`\``;
    const { renderer, context } = fixture(source);
    const shell = block('pwd', 'bash');
    await renderer.process(shell.section, context);

    expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe('#');
    expect(shell.section.querySelector('.motto-command-prompt-symbol')?.getAttribute('aria-label')).toBe(prompt);
    const select = (title: string) => {
      shell.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
      Menu.active!.choose(title);
    };
    select('Prompt: Header');
    expect(shell.section.querySelector('.motto-command-context')?.textContent).toBe(prompt);
    select('Prompt: Inline');
    expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe(prompt);
  });

  it.each(['header', 'output'])('keeps the reading scroll position when the %s changes the preview height', async (control) => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const shell = control === 'output';
    const { renderer, context } = fixture(shell
      ? '```sh\npwd\n```\n```plaintext\n/work\n```'
      : '```js fold\nrun()\n```');
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const primary = shell ? block('pwd', 'sh') : block('run()');
    pane.append(primary.section);
    await renderer.process(primary.section, context);
    if (shell) {
      const output = block('/work', 'plaintext');
      pane.append(output.section);
      await renderer.process(output.section, context);
    }
    const toggle = primary.section.querySelector<HTMLButtonElement>(
      shell ? '.motto-output-toggle' : '.motto-header-toggle',
    )!;
    let max = 120;
    vi.spyOn(pane, 'scrollTo').mockImplementation((options: ScrollToOptions | number, y?: number) => {
      const top = typeof options === 'number' ? y : options.top;
      pane.scrollTop = Math.min(max, top ?? pane.scrollTop);
    });
    pane.scrollTop = max;
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    requestAnimationFrame(() => { pane.scrollTop = max = 400; });
    await vi.advanceTimersByTimeAsync(48);
    expect(pane.scrollTop).toBe(120);

    pane.scrollTop = 350;
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    requestAnimationFrame(() => { pane.scrollTop = max = 120; });
    await vi.advanceTimersByTimeAsync(48);
    expect(pane.scrollTop).toBe(120);

    toggle.click();
    pane.dispatchEvent(new WheelEvent('wheel'));
    pane.scrollTop = 55;
    await vi.advanceTimersByTimeAsync(48);
    expect(pane.scrollTop).toBe(55);
  });

  it('updates the theme mixes on a mounted partial output without recoloring standalone ANSI', async () => {
    const { renderer, context, updateSettings } = fixture(
      '```sh cmd\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```\n\n```ansi\nstandalone\n```',
    );
    const shell = block('pwd', 'sh');
    const paired = block('first\nsecond', 'ansi');
    const standalone = block('standalone', 'ansi');
    for (const { section } of [shell, paired, standalone]) await renderer.process(section, context);
    const output = paired.section.querySelector<HTMLElement>('.motto-command-output-partial');
    expect(output?.style.getPropertyValue('--motto-output-light-mix')).toBe('black 2%');
    updateSettings(parseSettings({ outputBackgrounds: {
      light: { background: 'warmer', amount: 20, lightness: 12 }, dark: { background: 'custom', color: '#234567' },
    } }));
    expect(paired.section.querySelector('.motto-command-output-partial')).toBe(output);
    expect(output?.style.getPropertyValue('--motto-output-light-mix')).toBe('#ff992e 20%');
    expect(output?.style.getPropertyValue('--motto-output-light-shade')).toBe('white 12%');
    expect(output?.style.getPropertyValue('--motto-output-dark-mix')).toBe('#234567 100%');
    const ansi = standalone.section.querySelector<HTMLElement>('.motto-ansi-standalone');
    expect(ansi?.style.getPropertyValue('--motto-output-light-mix')).toBe('');
  });

  it('opens full paired outputs, preserves manual toggles, and restores fence and setting defaults', async () => {
    const { renderer, context } = fixture([
      '```js title:Default\none()\ntwo()\n```',
      '```sh fold\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```',
      '```sh\nuname\n```\n```plaintext\nLinux\n```',
    ].join('\n\n'), { ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1 });
    const plain = block('one()\ntwo()');
    const shell = block('pwd', 'sh');
    const paired = block('first\nsecond', 'ansi');
    const headless = block('uname', 'sh');
    const headlessOutput = block('Linux', 'plaintext');
    const container = document.body.createDiv();
    for (const { section } of [plain, shell, paired, headless, headlessOutput]) {
      container.append(section);
      await renderer.process(section, context);
    }
    const state = ({ section }: typeof plain) => section.querySelector<HTMLElement>('.motto-header')?.dataset.foldState;
    const visible = ({ section }: typeof plain) =>
      section.querySelector<HTMLElement>('.motto-command-output')?.hidden === false;
    const pairedPreview = () => paired.section.querySelector('.motto-partial-codeblock');
    const toggle = () => headless.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    renderer.setNoteFolds(container, context.sourcePath, 'open-outputs');
    expect(state(plain)).toBe('partial');
    expect(state(shell)).toBe('expanded');
    expect(state(headless)).toBeUndefined();
    expect(visible(paired)).toBe(true);
    expect(pairedPreview()).toBeNull();
    expect(visible(headlessOutput)).toBe(true);

    renderer.setNoteFolds(container, context.sourcePath, 'fold-blocks');
    expect(visible(paired)).toBe(false);
    expect(visible(headlessOutput)).toBe(true);
    renderer.setNoteFolds(container, context.sourcePath, 'expand-blocks');
    expect(visible(paired)).toBe(true);
    expect(pairedPreview()).toBeNull();
    renderer.setNoteFolds(container, context.sourcePath, 'close-outputs');
    expect(state(shell)).toBe('expanded');
    expect(visible(paired)).toBe(false);
    expect(visible(headlessOutput)).toBe(false);
    toggle();
    expect(visible(headlessOutput)).toBe(true);

    renderer.setNoteFolds(container, context.sourcePath, 'reset-folds');
    expect(state(plain)).toBe('partial');
    expect(state(shell)).toBe('folded');
    expect(visible(headlessOutput)).toBe(false);
    renderer.setNoteFolds(container, context.sourcePath, 'expand-blocks');
    expect(visible(paired)).toBe(true);
    expect(pairedPreview()).not.toBeNull();
  });

  it('applies bulk actions to late sections only within the active note view', async () => {
    const { renderer, context } = fixture('```js title:Note\none()\n```\n\n```js title:Late\nlater()\n```');
    const active = document.body.createDiv();
    const other = document.body.createDiv();
    const embed = active.createDiv();
    embed.className = 'markdown-embed';
    const mount = async (container: HTMLElement, sectionContext: MarkdownPostProcessorContext, text = 'one()') => {
      const { section } = block(text);
      container.append(section);
      await renderer.process(section, sectionContext);
      return section.querySelector<HTMLElement>('.motto-header')!;
    };
    const otherHeader = await mount(other, { ...context, docId: 'other-pane' });
    const embedHeader = await mount(embed, { ...context, docId: 'embed' });
    renderer.setNoteFolds(active, context.sourcePath, 'fold-blocks');
    const lateHeader = await mount(active, context);
    expect(lateHeader.dataset.foldState).toBe('folded');
    expect(otherHeader.dataset.foldState).toBe('expanded');
    expect(embedHeader.dataset.foldState).toBe('expanded');
    lateHeader.click();
    expect(lateHeader.dataset.foldState).toBe('expanded');
    renderer.setNoteFolds(active, context.sourcePath, 'reset-folds');
    const afterReset = await mount(active, context, 'later()');
    expect(afterReset.dataset.foldState).toBe('expanded');

    renderer.setNoteFolds(active, context.sourcePath, 'fold-blocks');
    expect(lateHeader.dataset.foldState).toBe('folded');
    const navigated = await mount(active, { ...context, sourcePath: 'another.md', docId: 'another-note' });
    expect(navigated.dataset.foldState).toBe('expanded');
    const reopened = await mount(active, { ...context, docId: 'reopened-note' });
    expect(reopened.dataset.foldState).toBe('expanded');
  });

  it('composes body and output actions for command blocks rendered after the commands', async () => {
    const { renderer, context } = fixture(
      '```js title:Note\none()\n```\n\n```sh fold\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```',
    );
    const container = document.body.createDiv();
    renderer.setNoteFolds(container, context.sourcePath, 'fold-blocks');
    renderer.setNoteFolds(container, context.sourcePath, 'open-outputs');
    renderer.setNoteFolds(container, context.sourcePath, 'close-outputs');
    const plain = block('one()');
    const shell = block('pwd', 'sh');
    const output = block('first\nsecond', 'ansi');
    for (const { section } of [plain, output, shell]) {
      container.append(section);
      await renderer.process(section, context);
    }
    expect(plain.section.querySelector<HTMLElement>('.motto-header')?.dataset.foldState).toBe('folded');
    expect(shell.section.querySelector<HTMLElement>('.motto-header')?.dataset.foldState).toBe('expanded');
    expect(output.section.querySelector('.motto-command-output, .motto-ansi-standalone')).toBeNull();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(output.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    expect(output.section.querySelector('.motto-partial-codeblock')).not.toBeNull();
  });

  it.each(['cached sections', 'sections processed before insertion'])(
    'applies bulk output actions when %s enter the preview', async (mode) => {
      const { renderer, context } = fixture('```bash title:Command\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```');
      const pane = document.body.createDiv();
      pane.className = 'markdown-preview-view';
      const command = block('pwd', 'bash');
      const output = block('first\nsecond', 'ansi');
      const sections = document.createElement('div');
      sections.append(command.section, output.section);
      const process = async () => {
        await renderer.process(command.section, context);
        await renderer.process(output.section, context);
      };
      const button = () => command.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
      const visible = () => output.section.querySelector('.motto-command-output:not([hidden])');
      const refreshLayout = vi.fn(() => {
        if (button().getAttribute('aria-expanded') === 'false') expect(visible()).toBeNull();
      });
      if (mode === 'cached sections') {
        pane.append(sections);
        await process();
        expect(visible()?.querySelector('.motto-partial-codeblock')).not.toBeNull();
        sections.remove();
      }

      renderer.setNoteFolds(pane, context.sourcePath, 'close-outputs', refreshLayout);
      expect(refreshLayout).not.toHaveBeenCalled();
      if (mode === 'sections processed before insertion') await process();
      pane.append(sections);
      await vi.waitFor(() => expect(button().getAttribute('aria-expanded')).toBe('false'));
      expect(visible()).toBeNull();
      expect(refreshLayout).toHaveBeenCalledTimes(1);

      button().click();
      expect(visible()?.querySelector('.motto-partial-codeblock')).not.toBeNull();
      sections.remove();
      pane.append(sections);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(button().getAttribute('aria-expanded')).toBe('true');
      expect(refreshLayout).toHaveBeenCalledTimes(1);

      output.section.remove();
      renderer.setNoteFolds(pane, context.sourcePath, 'open-outputs', refreshLayout);
      sections.append(output.section);
      await vi.waitFor(() => expect(visible()?.querySelector('.motto-partial-codeblock')).toBeNull());
      expect(button().getAttribute('aria-label')).toBe('Hide output');
      expect(refreshLayout).toHaveBeenCalledTimes(3);

      command.section.remove();
      renderer.setNoteFolds(pane, context.sourcePath, 'close-outputs');
      sections.prepend(command.section);
      await vi.waitFor(() => expect(visible()).toBeNull());
    },
  );

  it('applies body, output and reset actions to cached sections without changing other panes or embeds', async () => {
    const { renderer, context } = fixture('```bash fold\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```');
    const mount = async (container: HTMLElement, docId: string) => {
      const section = container.createDiv();
      section.append(block('pwd', 'bash').section, block('first\nsecond', 'ansi').section);
      await renderer.process(section, { ...context, docId });
      const state = () => section.querySelector<HTMLElement>('.motto-header')?.dataset.foldState;
      const output = () => section.querySelector('.motto-command-output:not([hidden])');
      return { section, state, output };
    };
    const pane = document.body.createDiv();
    const other = await mount(document.body.createDiv(), 'other');
    const embed = pane.createDiv();
    embed.className = 'markdown-embed';
    const embedded = await mount(embed, 'embed');
    const cached = await mount(pane, context.docId);
    cached.section.remove();
    renderer.setNoteFolds(pane, context.sourcePath, 'open-outputs');
    renderer.setNoteFolds(pane, context.sourcePath, 'close-outputs');
    pane.append(cached.section);
    await vi.waitFor(() => expect(cached.state()).toBe('expanded'));
    expect(cached.output()).toBeNull();
    expect(other.state()).toBe('folded');
    expect(embedded.state()).toBe('folded');

    cached.section.remove();
    renderer.setNoteFolds(pane, context.sourcePath, 'reset-folds');
    pane.append(cached.section);
    await vi.waitFor(() => expect(cached.state()).toBe('folded'));
    renderer.setNoteFolds(pane, context.sourcePath, 'expand-blocks');
    expect(cached.output()?.querySelector('.motto-partial-codeblock')).not.toBeNull();
  });

  it('renders configured commands outside the general include list and restores native blocks when removed', async () => {
    const source = '```dash\npwd\n```\n```ansi expand\n/work\n```';
    const settings = parseSettings({ commandLanguages: ['dash'], languageIncludeList: ['ansi'] });
    const { renderer, context, updateSettings } = fixture(source, settings);
    const shell = block('pwd', 'dash');
    const native = block('/work', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(native.section, context);
    const prompt = () => shell.section.querySelector('.motto-command-prompt');
    const output = () => native.section.querySelector('.motto-command-output');
    expect(prompt()?.textContent).toBe('$');
    expect(output()?.querySelector('code')?.textContent).toBe('/work');
    updateSettings({ ...settings, languageExcludeList: ['dash'] });
    expect(prompt()).toBeNull();
    expect(output()).toBeNull();
    updateSettings(settings);
    expect(prompt()).not.toBeNull();
    expect(output()).not.toBeNull();
    updateSettings({ ...settings, commandLanguages: [] });
    expect(prompt()).toBeNull();
    expect(output()).toBeNull();
    expect(shell.pre.classList.contains('motto-command-native')).toBe(false);
    expect(shell.code.firstChild).toBe(shell.token);
    expect(shell.code.textContent).toBe('pwd\n');
  });

  it.each([
    ['text', 'line one\n\nline three\nline four'],
    ['json', '{\n  "ok": true,\n  "count": 2\n}'],
    ['xml', '<result>\n  <value>2</value>\n  <empty />\n</result>'],
  ])('renders configured %s output with previews, full copies and reversible pairing', async (language, text) => {
    const source = `\`\`\`sh title:Command\ncat result\n\`\`\`\n\`\`\`${language} expand:2\n${text}\n\`\`\``;
    const { renderer, context, updateSettings, updateSource } = fixture(source);
    const shell = block('cat result', 'sh');
    const native = block(text, language);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const process = async () => {
      await renderer.process(shell.section, context);
      await renderer.process(native.section, context);
    };
    await process();
    expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
    const settings = parseSettings({ outputLanguages: ['ansi', language] });
    updateSettings(settings);
    const output = () => native.section.querySelector<HTMLElement>('.motto-command-output')!;
    expect(output().querySelector('code')?.textContent).toBe(text);
    expect(output().querySelector('code')?.classList.contains(`language-${language}`)).toBe(true);
    expect(output().querySelector('.motto-partial-codeblock')).not.toBeNull();
    expect(output().querySelector('result, value, empty')).toBeNull();
    output().querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(text);
    output().querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(output().querySelector('.motto-partial-codeblock')).toBeNull();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(output()?.hidden ?? true).toBe(true);
    updateSettings(DEFAULT_SETTINGS);
    expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
    expect(native.pre.classList.contains('motto-command-native')).toBe(false);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.pre.querySelector('.copy-code-button')).toBe(native.copy);
    updateSettings(settings);
    expect(output().hidden).toBe(false);
    updateSource(source.replace(`\`\`\`${language}`, `\`\`\`${language} exclude`));
    await process();
    expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
    expect(native.section.querySelector('[class*="motto-"]')).toBeNull();
    expect(native.code.textContent).toBe(`${text}\n`);
  });

  it('shows and copies a multiline command without continuation prompts', async () => {
    const raw = 'if true\n>   echo ok\n> fi';
    const { renderer, context } = fixture(`\`\`\`sh cmd\n${raw}\n\`\`\``);
    const shell = block(raw, 'sh');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(shell.section, context);
    const rows = shell.section.querySelectorAll('.motto-command-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.querySelector('code')?.textContent).toBe('if true\n  echo ok\nfi');
    rows[0]!.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('if true\n  echo ok\nfi');
    expect(shell.code.textContent).toBe(`${raw}\n`);
  });

  it('uses the active continuation patterns for Reading view and session copy', async () => {
    const raw = 'first\nmore>   second';
    const { renderer, context, updateSettings } = fixture(`\`\`\`sh cmd\n${raw}\n\`\`\`\n\`\`\`sh cmd\nnext\n\`\`\``);
    const shell = block(raw, 'sh');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(shell.section, context);
    const text = () => shell.section.querySelector('.motto-command-row code')?.textContent;
    expect(text()).toBe(raw);
    updateSettings({ ...DEFAULT_SETTINGS, terminalContinuationPatterns: [{ id: 'custom-1', source: '^more> ', enabled: true }] });
    expect(text()).toBe('first\n  second');
    shell.section.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    Menu.active!.choose('Copy all commands');
    expect(write).toHaveBeenLastCalledWith('first\n  second\nnext');
    expect(shell.code.textContent).toBe(`${raw}\n`);
  });

  it.each([
    ['>', '', "'EOL'\naaa\nbbb\nEOL"],
    ['>', ' expand:2', "'EOL'\naaa"],
    ['heredoc>', '', "'EOL'\naaa\nbbb\nEOL"],
  ])('highlights a heredoc with the %s prefix removed before clipping the visible command (%j)', async (prefix, options, visibleString) => {
    const raw = `cat <<'EOL'\n${prefix} aaa\n${prefix} bbb\n${prefix} EOL`;
    const clean = "cat <<'EOL'\naaa\nbbb\nEOL";
    const { renderer, context } = fixture(`\`\`\`sh cmd${options}\n${raw}\n\`\`\``);
    const shell = block(raw, 'sh');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const highlightElement = vi.fn((code: HTMLElement) => {
      if (code.textContent !== clean || !code.classList.contains('language-sh')) return;
      const token = code.ownerDocument.createElement('span');
      token.className = 'token string';
      token.textContent = clean.slice('cat <<'.length);
      code.replaceChildren('cat <<', token);
    });
    vi.spyOn(obsidian, 'loadPrism').mockResolvedValue({ highlightElement });
    await renderer.process(shell.section, context);
    const row = shell.section.querySelector('.motto-command-row')!;
    await vi.waitFor(() => {
      expect(row.querySelector('code .token.string')?.textContent).toBe(visibleString);
    });
    expect(row.querySelector('code')?.textContent).toBe(`cat <<${visibleString}`);
    row.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(clean);
    expect(shell.code.firstChild).toBe(shell.token);
    expect(shell.code.textContent).toBe(`${raw}\n`);
  });

  it('refreshes output highlighting when only the fence language changes', async () => {
    const source = '```sh\nrun\n```\n```json expand\n{"ok":true}\n```';
    const settings = parseSettings({ outputLanguages: ['json', 'xml'] });
    const { renderer, context, updateSource } = fixture(source, settings);
    const shell = block('run', 'sh');
    const native = block('{"ok":true}', 'json');
    const container = document.createElement('div');
    container.append(shell.section, native.section);
    document.body.append(container);
    await renderer.process(container, context);
    expect(native.section.querySelector('.motto-command-output code')?.className).toBe('language-json');
    updateSource(source.replace('```json', '```xml'));
    native.code.className = 'language-xml';
    await renderer.process(container, context);
    expect(native.section.querySelector('.motto-command-output code')?.className).toBe('language-xml');
    expect(native.code.textContent).toBe('{"ok":true}\n');
  });

  it('updates spacing only between visible commands while preserving continuations, copies and open output', async () => {
    const commands = 'printf \\\n  "hello"\npwd\nwhoami';
    const source = `\`\`\`bash cmd multi\n${commands}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``;
    const { renderer, context, updateSettings, updateSource } = fixture(source);
    const shell = block(commands, 'bash');
    const ansi = block('/srv', 'ansi');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    expect(shell.section.querySelector('.motto-command-spacing-middle')).not.toBeNull();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    for (const commandSpacing of ['small', 'middle', 'large'] as const) {
      updateSettings({ ...DEFAULT_SETTINGS, commandSpacing });
      expect(shell.section.querySelector(`.motto-command-view.motto-command-spacing-${commandSpacing}`)).not.toBeNull();
      const rows = shell.section.querySelectorAll('.motto-command-row');
      expect([...rows].map((row) => row.querySelector('code')?.textContent)).toEqual([
        'printf \\\n  "hello"', 'pwd', 'whoami',
      ]);
      rows[0]!.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
      expect(write).toHaveBeenLastCalledWith('printf \\\n  "hello"');
      expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    }
    updateSource(source.replace('bash cmd', 'bash cmd expand:2'));
    await renderer.process(shell.section, context);
    expect(shell.section.querySelectorAll('.motto-command-row')).toHaveLength(1);
    expect(shell.section.querySelector('.motto-expand-button')).not.toBeNull();
    expect(shell.code.textContent).toBe(`${commands}\n`);
  });

  it('updates headers only when supported parameters are added or removed', async () => {
    const source = '```js arbitrary custom:"title:Ignored user:root fold" title user host\nrun()\n```';
    const { renderer, context, updateSource } = fixture(source);
    const native = block('run()');
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    updateSource(source.replace('\n', ' title:Shown\n'));
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header-title')?.textContent).toBe('Shown');
    updateSource(source);
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    expect(native.code.textContent).toBe('run()\n');
    expect(native.code.firstChild).toBe(native.token);
    expect(native.pre.querySelector('.copy-code-button')).toBe(native.copy);
  });

  it.each(['cmd', 'command'])('renders explicit %s commands without metadata or paired output', async (flag) => {
    const { renderer, context, updateSettings } = fixture(`\`\`\`bash ${flag}\npwd\n\`\`\``);
    const native = block('pwd', 'bash');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(native.section.querySelector('.motto-command-context, .motto-output-toggle')).toBeNull();
    expect(native.section.querySelector('.motto-header')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'always' });
    expect(native.section.querySelector('.motto-header')).not.toBeNull();
    updateSettings(DEFAULT_SETTINGS);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    native.section.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('pwd');
    expect(native.code.textContent).toBe('pwd\n');
    updateSettings({ ...DEFAULT_SETTINGS, commandBlocks: false });
    expect(native.section.querySelector('.motto-command-view, .motto-command-prompt')).toBeNull();
    expect(native.pre.classList.contains('motto-command-native')).toBe(false);
  });

  it.each(['js', 'ansi', 'bash', 'my-language', ''])(
    'honors exclude on %j blocks and restores native rendering when the flag is added', async (language) => {
      const settings = parseSettings({ languageIncludeList: [language || 'plaintext'] });
      const source = `\`\`\`${language} title:Test cmd expand:1\nfirst\nsecond\n\`\`\``;
      const excluded = source.replace('expand:1', 'expand:1 exclude');
      const { renderer, context, updateSource } = fixture(excluded, settings);
      const native = block('first\nsecond', language);
      native.pre.classList.add('foreign-codeblock');
      const before = native.section.innerHTML;
      await renderer.process(native.section, context);
      expect(native.section.innerHTML).toBe(before);
      updateSource(source);
      await renderer.process(native.section, context);
      expect(native.section.querySelector('.motto-header')).not.toBeNull();
      expect(native.section.querySelector('.motto-expand-button')).not.toBeNull();
      updateSource(excluded);
      await renderer.process(native.section, context);
      renderer.refresh();
      expect(native.section.querySelector('[class*="motto-"]')).toBeNull();
      expect(native.pre.hidden).toBe(false);
      expect(native.pre.classList.contains('foreign-codeblock')).toBe(true);
      expect(native.code.firstChild).toBe(native.token);
      expect(native.pre.querySelector('.copy-code-button')).toBe(native.copy);
      expect(native.code.textContent).toBe('first\nsecond\n');
    },
  );

  it.each(['sh', 'ansi'])('breaks and restores output pairing when %s gains or loses exclude', async (excluded) => {
    const source = '```sh cmd\npwd\n```\n```ansi\n/srv\n```';
    const { renderer, context, updateSource } = fixture(source);
    const shell = block('pwd', 'sh');
    const ansi = block('/srv', 'ansi');
    const process = async () => {
      await renderer.process(shell.section, context);
      await renderer.process(ansi.section, context);
    };
    await process();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(ansi.section.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    updateSource(source.replace(`\`\`\`${excluded}`, `\`\`\`${excluded} exclude`));
    await process();
    expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    if (excluded === 'sh') {
      expect(shell.section.querySelector('[class*="motto-"]')).toBeNull();
      expect(ansi.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv');
    } else {
      expect(ansi.section.querySelector('[class*="motto-"]')).toBeNull();
      expect(ansi.pre.hidden).toBe(false);
      expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    }
    updateSource(source);
    await process();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(ansi.section.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    expect(shell.code.firstChild).toBe(shell.token);
    expect(ansi.code.firstChild).toBe(ansi.token);
  });

  it('keeps excluded blocks in source matching when following blocks have identical content', async () => {
    const { renderer, context } = fixture('```js exclude title:Skip\nsame\n```\n\n```js title:Keep\nsame\n```');
    const skipped = block('same');
    const included = block('same');
    await renderer.process(skipped.section, context);
    await renderer.process(included.section, context);
    expect(skipped.section.querySelector('[class*="motto-"]')).toBeNull();
    expect(included.section.querySelector('.motto-header-title')?.textContent).toBe('Keep');
  });

  it.each(['pwd', ''])('keeps Hippo replies for command %j across opening and cleans up on refresh and unload', async (command) => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const settings = parseSettings({
      tapMyHippo: true, outputToggleStyles: { light: { icon: 'hippo' } },
    });
    const { renderer, context, updateSettings } = fixture(`\`\`\`sh cmd prompt:"demo@node:~$" prompt-display:hide\n${command}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``, settings);
    const shell = block(command, 'sh');
    const ansi = block('/srv', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const prompt = shell.section.querySelector('.motto-command-prompt');
    expect(prompt?.textContent).toBe('$');
    expect(prompt?.getAttribute('aria-description')).toBe('demo@node:~$');
    const button = shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 200, 32, 24));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.motto-hippo-speech')?.textContent).toBe('Tap my hip-po!');
    button.click();
    expect(document.querySelector('.motto-hippo-speech')?.textContent).toBe('You rang?');
    expect(ansi.section.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    updateSettings({ ...settings, tapMyHippo: false });
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    updateSettings(settings);
    const refreshed = shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    vi.spyOn(refreshed, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 200, 32, 24));
    refreshed.click();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.motto-hippo-speech')).not.toBeNull();
    renderer.destroy();
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    expect(shell.code.textContent).toBe(`${command}\n`);
    expect(ansi.code.textContent).toBe('/srv\n');
  });

  it.each(['js', 'ansi', 'bash', 'my-language', ''])(
    'leaves excluded %j blocks untouched and applies language changes to mounted blocks', async (language) => {
      const name = language || 'plaintext';
      const settings = parseSettings({ languageIncludeList: [] });
      const { renderer, context, updateSettings } = fixture(
        `\`\`\`${language} title:Test expand:1\nfirst\nsecond\n\`\`\``,
        settings,
      );
      const native = block('first\nsecond', language);
      native.pre.classList.add('foreign-codeblock');
      const before = native.section.innerHTML;
      await renderer.process(native.section, context);
      expect(native.section.innerHTML).toBe(before);
      updateSettings({ ...settings, languageIncludeList: [name] });
      expect(native.section.querySelector('.motto-header')).not.toBeNull();
      expect(native.section.querySelector('.motto-expand-button')).not.toBeNull();
      updateSettings({ ...settings, languageIncludeList: [name], languageExcludeList: [name] });
      expect(native.section.querySelector('[class*="motto-"]')).toBeNull();
      expect(native.pre.hidden).toBe(false);
      expect(native.pre.classList.contains('foreign-codeblock')).toBe(true);
      expect(native.code.firstChild).toBe(native.token);
      expect(native.pre.querySelector('.copy-code-button')).toBe(native.copy);
      updateSettings({ ...settings, languageIncludeList: [name] });
      expect(native.section.querySelector('.motto-header')).not.toBeNull();
      expect(native.section.querySelector('.motto-expand-button')).not.toBeNull();
      expect(native.code.textContent).toBe('first\nsecond\n');
    },
  );

  it.each([
    ['sh', ''], ['sh', ' user:root'], ['ansi', ''], ['ansi', ' user:root'],
  ])('rebuilds output pairing when excluding %s with metadata %j', async (excluded, metadata) => {
    const settings = parseSettings({ languageExcludeList: [excluded] });
    const { renderer, context, updateSettings } = fixture(
      `\`\`\`sh title:Command${metadata}\npwd\nwhoami\n\`\`\`\n\`\`\`ansi\n/srv\nroot\n\`\`\``, settings,
    );
    const shell = block('pwd\nwhoami', 'sh');
    const ansi = block('/srv\nroot', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const checkExcluded = () => {
      expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
      expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
      if (excluded === 'sh') {
        expect(shell.section.querySelector('[class*="motto-"]')).toBeNull();
        expect(ansi.section.querySelector('.motto-ansi-standalone')).not.toBeNull();
      } else {
        expect(ansi.section.querySelector('[class*="motto-"]')).toBeNull();
        expect(shell.section.querySelector('.motto-command-prompt') !== null).toBe(Boolean(metadata));
        expect(ansi.pre.hidden).toBe(false);
      }
    };
    checkExcluded();
    updateSettings(DEFAULT_SETTINGS);
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(ansi.section.querySelector('.motto-command-output code')?.textContent).toBe('/srv\nroot');
    updateSettings(settings);
    checkExcluded();
    expect(shell.code.firstChild).toBe(shell.token);
    expect(ansi.code.firstChild).toBe(ansi.token);
    expect(ansi.code.textContent).toBe('/srv\nroot\n');
  });

  it.each(['pwd', ''])('refreshes independent output styles without closing output for command %j', async (command) => {
    const { renderer, context, updateSettings } = fixture(`\`\`\`sh\n${command}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``);
    const shell = block(command, 'sh');
    const ansi = block('/srv', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    updateSettings(parseSettings({
      outputToggleStyles: {
        light: { icon: 'monitor', reverseIcons: true, overrideColor: true, color: '#123456' },
        dark: { icon: 'hippo', reverseIcons: true, overrideColor: true, color: '#abcdef' },
      },
    }));
    const toggle = shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('monitor');
    expect(toggle.querySelector('.motto-output-icon-dark .motto-output-hippo')).not.toBeNull();
    expect(toggle.querySelector('.motto-output-icon-dark .motto-output-hippo-flipped')).not.toBeNull();
    expect(toggle.style.getPropertyValue('--motto-output-light-color')).toBe('#123456');
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    toggle.click();
    expect(toggle.querySelector('.motto-output-hippo-flipped')).toBeNull();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(true);
    expect(shell.code.firstChild).toBe(shell.token);
    expect(shell.code.textContent).toBe(`${command}\n`);
  });

  it.each(['XXXXXXXXXXXX', '\x1b[32mXXXXXXXXXXXX\x1b[0m'])(
    'renders titled standalone ANSI while retaining the original DOM: %j', async (content) => {
      const { renderer, context, children } = fixture(`\`\`\`ansi title:テスト\n${content}\n\`\`\``, {
        ...DEFAULT_SETTINGS, showHeaderCopyButton: true,
      });
      const native = block(content, 'ansi');
      const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
      await renderer.process(native.section, context);
      expect(native.section.querySelector('.motto-header-title')?.textContent).toBe('テスト');
      expect(native.section.querySelector('.motto-header .motto-language-icon')?.getAttribute('src')).toBe(ansiIcon);
      expect(native.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('XXXXXXXXXXXX');
      expect(native.section.querySelector('.motto-command-output, .motto-command-prompt, .motto-output-toggle')).toBeNull();
      expect(native.code.firstChild).toBe(native.token);
      expect(native.code.textContent).toBe(`${content}\n`);
      native.section.querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
      expect(write).toHaveBeenLastCalledWith(content);
      native.section.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
      expect(write).toHaveBeenLastCalledWith('XXXXXXXXXXXX');
      await renderer.process(native.section, context);
      expect(children).toHaveLength(1);
      expect(native.section.querySelectorAll('.motto-ansi-standalone')).toHaveLength(1);
      expect(native.section.querySelectorAll('.motto-header')).toHaveLength(1);
      renderer.destroy();
      expect(native.section.querySelector('.motto-ansi-view, .motto-header')).toBeNull();
      expect(native.pre.classList.contains('motto-command-native')).toBe(false);
      expect(native.code.firstChild).toBe(native.token);
      expect(native.pre.querySelector('.copy-code-button')).toBe(native.copy);
    },
  );

  it('renders headerless standalone ANSI independently of the command setting and honors whole folding', async () => {
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, commandBlocks: false, headerDisplay: 'none' };
    const { renderer, context, updateSettings } = fixture('```ansi title:Log fold\nfirst\nsecond\n```', settings);
    const native = block('first\nsecond', 'ansi');
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    expect(native.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('first\nsecond');
    expect(native.section.querySelectorAll('.motto-ansi-standalone .motto-line-number')).toHaveLength(2);
    updateSettings({ ...settings, headerDisplay: 'default' });
    expect(native.section.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('folded');
    expect(native.section.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(native.pre.classList.contains('motto-command-native')).toBe(true);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    expect(native.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('first\nsecond');
  });

  it.each([false, true])('copies full plain or raw standalone ANSI from a partial preview (escaped=%s)', async (escaped) => {
    const content = '\x1b[31mfirst\nsecond\nthird\x1b[0m';
    const source = escaped ? '\\x1B[31mfirst\nsecond\nthird\\x1B[0m' : content;
    const { renderer, context } = fixture(`\`\`\`ansi title:Log expand:1\n${source}\n\`\`\``);
    const native = block(source, 'ansi');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(native.section, context);
    const preview = native.section.querySelector<HTMLElement>('.motto-ansi-standalone pre')!;
    expect(preview.classList.contains('motto-partial-codeblock')).toBe(true);
    expect(preview.style.getPropertyValue('--motto-preview-lines')).toBe('1');
    expect([...preview.querySelectorAll('.motto-line-number')].map((node) => node.textContent)).toEqual(['1']);
    expect(native.pre.querySelector('.motto-line-number')).toBeNull();
    native.section.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('first\nsecond\nthird');
    const raw = native.section.querySelector<HTMLButtonElement>('.motto-raw-copy')!;
    expect(raw.nextElementSibling?.classList.contains('motto-command-copy')).toBe(true);
    raw.click();
    expect(write).toHaveBeenLastCalledWith(content);
    expect(preview.classList.contains('motto-partial-codeblock')).toBe(true);
    native.section.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(native.section.querySelector('.motto-partial-codeblock, .motto-expand-button')).toBeNull();
    expect(native.section.querySelectorAll('.motto-line-number')).toHaveLength(3);
    expect(native.code.textContent).toBe(`${source}\n`);
  });

  it.each([
    ['user:root host:server cwd:/srv/app', 'root@server:/srv/app'],
    ['user:root host:server cwd:/srv/app', 'root@server:/srv/app'],
    ['user:root', 'root'],
    ['user:root host:server', 'root@server'],
  ])('renders and copies commands with %s', async (metadata, contextText) => {
    const commands = 'pwd\nprintf \\\n  "hello"';
    const output = '\x1b[32mUNIQUE OUTPUT\x1b[0m';
    const { renderer, context, children, updateSettings } = fixture(
      `\`\`\`sh multi ${metadata}\n${commands}\n\`\`\`\n\`\`\`ansi\n${output}\n\`\`\``,
      { ...DEFAULT_SETTINGS, showHeaderCopyButton: true },
    );
    const shell = block(commands, 'sh');
    const ansi = block(output, 'ansi');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    expect(shell.section.querySelector('.motto-command-context')?.textContent).toBe(contextText);
    expect([...shell.section.querySelectorAll('.motto-command-prompt')].map((node) => node.textContent)).toEqual(['#', '#']);
    expect(shell.section.querySelectorAll('.motto-command-row .token')).toHaveLength(2);
    expect(shell.section.querySelector('.motto-line-number')).toBeNull();
    expect(shell.code.firstChild).toBe(shell.token);
    expect(shell.pre.querySelector('.copy-code-button')).toBe(shell.copy);
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    expect(ansi.pre.classList.contains('motto-command-native')).toBe(true);
    const copies = shell.section.querySelectorAll<HTMLButtonElement>('.motto-command-copy');
    copies[1]!.click();
    expect(write).toHaveBeenLastCalledWith('printf \\\n  "hello"');
    shell.section.querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(commands);
    const toggle = shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.focus();
    toggle.click();
    expect(document.activeElement).toBe(toggle);
    const visual = ansi.section.querySelector<HTMLElement>('.motto-command-output')!;
    expect(visual.querySelector('code')?.textContent).toBe('UNIQUE OUTPUT');
    expect(visual.querySelector('code span')?.getAttribute('style')).toContain('color');
    visual.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('UNIQUE OUTPUT');
    toggle.click();
    expect(visual.hidden).toBe(true);
    toggle.click();
    expect(ansi.section.querySelector('.motto-command-output')).toBe(visual);
    await renderer.process(shell.section, context);
    expect(children).toHaveLength(2);
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(shell.section.querySelector('.motto-header, .motto-terminal-icon')).toBeNull();
    expect([...shell.section.querySelectorAll('.motto-command-prompt')].map((node) => node.textContent)).toEqual(['#', '#']);
    for (const child of children) child.unload();
    expect(shell.section.querySelector('.motto-command-view')).toBeNull();
    expect(shell.code.firstChild).toBe(shell.token);
    expect(shell.pre.classList.contains('motto-command-native')).toBe(false);
    expect(ansi.pre.classList.contains('motto-command-native')).toBe(false);
    expect(ansi.code.textContent).toBe(`${output}\n`);
  });

  it.each([
    ['sh', 'pwd', 'printf \\\n  "hello"', '$'],
    ['powershell', 'Get-Location', 'Get-ChildItem `\n  -Force', '>'],
  ])('toggles wrapping for just the clicked %s command without opening output or changing copied text', async (language, first, command, symbol) => {
    const commands = `${first}\n${command}`;
    const { renderer, context, updateSettings } = fixture(`\`\`\`${language} multi\n${commands}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``);
    const shell = block(commands, language);
    const ansi = block('/srv', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const rows = () => [...shell.section.querySelectorAll('.motto-command-row')];
    const prompt = () => rows()[1]!.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    const wrapped = () => rows().map((row) => row.classList.contains('motto-command-wrap'));
    expect(rows().map((row) => row.querySelector('code')?.textContent)).toEqual([first, command]);
    expect(prompt().textContent).toBe(symbol);
    expect(wrapped()).toEqual([false, false]);
    prompt().click();
    expect(wrapped()).toEqual([false, true]);
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, commandSpacing: 'large' });
    expect(wrapped()).toEqual([false, true]);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    rows()[1]!.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(command);
    prompt().click();
    expect(wrapped()).toEqual([false, false]);
    expect(shell.code.textContent).toBe(`${commands}\n`);
  });

  it('reclaims prompt space in Reading view only for wrapped rows with visible inline context', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
    document.head.append(style);
    try {
      const command = 'ls ./weekly-archive --sort=size';
      for (const [options, wrappedLayout] of [
        ['prompt-display:inline user:dev', 'flow-root'],
        ['prompt-display:inline', 'grid'],
        ['user:dev', 'grid'],
      ]) {
        const { renderer, context } = fixture(`\`\`\`sh cmd ${options}\n${command}\n\`\`\``);
        const shell = block(command, 'sh');
        await renderer.process(shell.section, context);
        const row = shell.section.querySelector('.motto-command-row')!;
        const prompt = row.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
        const layout = () => getComputedStyle(row).display;
        expect(layout()).toBe('grid');
        prompt.click();
        expect(layout()).toBe(wrappedLayout);
        expect(row.querySelector('code')?.textContent).toBe(command);
        prompt.click();
        expect(layout()).toBe('grid');
      }
    } finally {
      style.remove();
    }
  });

  it('toggles inline wrapping from both the prompt text and the symbol without toggling paired output', async () => {
    const command = 'ls ./weekly-archive --sort=size';
    const { renderer, context } = fixture(
      `\`\`\`sh cmd prompt-display:inline user:dev\n${command}\n\`\`\`\n\`\`\`ansi expand\noutput\n\`\`\``,
    );
    const shell = block(command, 'sh');
    const ansi = block('output', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const row = shell.section.querySelector('.motto-command-row')!;
    const wrapped = () => row.classList.contains('motto-command-wrap');
    const output = row.querySelector('.motto-output-toggle')!;
    row.querySelector<HTMLElement>('.motto-command-prompt-symbol')!.click();
    expect(wrapped()).toBe(true);
    row.querySelector<HTMLElement>('.motto-command-prompt-context')!.click();
    expect(wrapped()).toBe(false);
    expect(output.getAttribute('aria-expanded')).toBe('true');
  });

  it.each(['prompt-display:inline user:dev', 'prompt-display:inline'])(
    'defaults to wrapping around the mobile toolbar and remembers an unwrapped command (%s)', async (options) => {
      Platform.isMobile = true;
      const commands = 'ls ./weekly-archive --sort=size\npwd';
      const { renderer, context, updateSettings } = fixture(
        `\`\`\`sh cmd multi ${options}\n${commands}\n\`\`\``,
      );
      const shell = block(commands, 'sh');
      shell.section.classList.add('markdown-rendered');
      const stylesheet = document.createElement('style');
      stylesheet.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
      document.head.append(stylesheet);
      try {
        await renderer.process(shell.section, context);
        const rows = () => [...shell.section.querySelectorAll('.motto-command-row')];
        const layouts = () => rows().map((row) => getComputedStyle(row).display);
        const toggle = () => rows()[0]!.querySelector<HTMLButtonElement>('.motto-command-prompt')!.click();
        expect(layouts()).toEqual(['flow-root', 'flow-root']);
        toggle();
        updateSettings({ ...DEFAULT_SETTINGS, commandSpacing: 'large' });
        const firstPre = rows()[0]!.querySelector('pre')!;
        expect(getComputedStyle(firstPre).whiteSpace).toBe('pre');
        expect(getComputedStyle(firstPre).overflow).toBe('auto');
        expect(layouts()).toEqual(['grid', 'flow-root']);
        toggle();
        expect(layouts()).toEqual(['flow-root', 'flow-root']);
        expect(rows().map((row) => row.querySelector('code')?.textContent)).toEqual(commands.split('\n'));
      } finally {
        stylesheet.remove();
      }
    },
  );

  it.each(['expand', 'unfold'])('pairs separately rendered output-first sections and honors ANSI %s', async (option) => {
    const { renderer, context, children } = fixture(`\`\`\`sh\npwd\n\`\`\`\n\`\`\`ansi ${option}\n/srv/app\n\`\`\``);
    const shell = block('pwd', 'sh');
    const ansi = block('/srv/app', 'ansi');
    await renderer.process(ansi.section, context);
    expect(ansi.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv/app');
    await renderer.process(shell.section, context);
    expect(ansi.section.querySelector('.motto-header')).toBeNull();
    expect(ansi.section.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    expect(shell.section.querySelector('.motto-header, .motto-terminal-icon')).toBeNull();
    expect(shell.section.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    children[1]!.unload();
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    expect(ansi.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv/app');
  });

  it.each(['command', 'output', 'full pair'])('pairs the %s before it is inserted into the preview', async (detached) => {
    const { renderer, context } = fixture('```bash title:Command\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```');
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const otherPane = document.body.createDiv();
    otherPane.className = 'markdown-preview-view';
    const other = block('pwd', 'bash');
    otherPane.append(other.section);
    await renderer.process(other.section, { ...context, docId: 'other-pane' });

    const shell = block('pwd', 'bash');
    const ansi = block('first\nsecond', 'ansi');
    shell.section.remove();
    ansi.section.remove();
    if (detached === 'command') pane.append(ansi.section);
    if (detached === 'output') pane.append(shell.section);
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);

    const output = () => ansi.section.querySelector('.motto-command-output:not([hidden])');
    const press = (section: HTMLElement) => section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(output()?.querySelector('.motto-partial-codeblock') ?? null).not.toBeNull();
    expect(ansi.section.querySelector('.motto-ansi-standalone')).toBeNull();
    pane.append(shell.section, ansi.section);
    press(other.section);
    press(other.section);
    expect(output()?.querySelector('.motto-partial-codeblock') ?? null).not.toBeNull();
    ansi.section.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(output()?.querySelector('.motto-partial-codeblock')).toBeNull();
    press(shell.section);
    expect(output()).toBeNull();
  });

  it.each(['different render', 'embed'])('does not cross into a %s when an output is inserted', async (target) => {
    const { renderer, context } = fixture('```bash cmd\npwd\n```\n```ansi expand\nexample\n```');
    const pane = document.body.createDiv();
    pane.className = 'markdown-preview-view';
    const shell = block('pwd', 'bash');
    const ansi = block('example', 'ansi');
    const parent = target === 'embed' ? pane.createDiv() : pane;
    if (target === 'embed') parent.className = 'markdown-embed';
    pane.append(shell.section);
    ansi.section.remove();
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, { ...context, docId: target });
    parent.append(ansi.section);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ansi.section.querySelector('.motto-ansi-standalone')).not.toBeNull();
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
  });

  it.each([4, 5, 6])('previews up to five paired ANSI lines without a header (%s output lines)', async (count) => {
    const text = ['first', '', 'third', 'fourth', 'fifth', 'sixth'].slice(0, count).join('\n');
    const content = `\x1b[31m${text}\x1b[0m`;
    const { renderer, context } = fixture(`\`\`\`bash\npwd\n\`\`\`\n\`\`\`ansi expand:5\n${content}\n\`\`\``, {
      ...DEFAULT_SETTINGS, headerDisplay: 'none',
    });
    const shell = block('pwd', 'bash');
    const ansi = block(content, 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const output = ansi.section.querySelector<HTMLElement>('.motto-command-output')!;
    expect(output.hidden).toBe(false);
    expect(output.querySelector('code')?.textContent).toBe(text);
    expect(output.querySelector('.motto-partial-codeblock') !== null).toBe(count > 5);
    expect(output.querySelector('.motto-expand-button') !== null).toBe(count > 5);
    expect(output.querySelectorAll('.motto-line-number')).toHaveLength(0);
    if (count > 5) {
      expect(output.querySelector('pre')?.style.getPropertyValue('--motto-preview-lines')).toBe('5');
      expect(output.querySelector('.motto-expand-button')?.textContent).toBe('Show all (1 more line)');
      output.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
      expect(ansi.section.querySelector('.motto-partial-codeblock')).toBeNull();
      shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden ?? true).toBe(true);
      shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(ansi.section.querySelector<HTMLElement>('.motto-partial-codeblock')?.style.getPropertyValue('--motto-preview-lines')).toBe('5');
      expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    } else {
      shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(output.hidden).toBe(true);
      shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(output.hidden).toBe(false);
      expect(output.querySelector('.motto-partial-codeblock')).toBeNull();
    }
    expect(shell.section.querySelector('.motto-header')).toBeNull();
  });

  it.each(['expand', 'unfold'])('cycles %s output through all three states and resets changed counts', async (option) => {
    const text = 'first\nsecond\nthird\nfourth';
    const source = `\`\`\`sh\npwd\n\`\`\`\n\`\`\`ansi ${option}:2\n\x1b[32m${text}\x1b[0m\n\`\`\``;
    const { renderer, context, updateSettings, updateSource } = fixture(source);
    const shell = block('pwd', 'sh');
    const ansi = block(`\x1b[32m${text}\x1b[0m`, 'ansi');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const process = async () => {
      await renderer.process(shell.section, context);
      await renderer.process(ansi.section, context);
    };
    const button = () => shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    const toggle = () => button().click();
    const preview = () => ansi.section.querySelector<HTMLElement>('.motto-partial-codeblock');
    const visible = () => ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden === false;
    await process();
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    expect(button().getAttribute('aria-label')).toBe('Show full output');
    ansi.section.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(text);
    toggle();
    expect(visible()).toBe(true);
    expect(preview()).toBeNull();
    expect(button().getAttribute('aria-label')).toBe('Hide output');
    toggle();
    expect(visible()).toBe(false);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    toggle();
    expect(visible()).toBe(true);
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    toggle();
    updateSettings(parseSettings({ headerDisplay: 'none', outputToggleStyles: { light: { icon: 'hippo' } } }));
    expect(preview()).toBeNull();
    toggle();
    expect(visible()).toBe(false);
    toggle();
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    ansi.section.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(preview()).toBeNull();
    expect(button().getAttribute('aria-label')).toBe('Hide output');
    updateSource(source.replace(`${option}:2`, `${option}:1`));
    await process();
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('1');
    expect(ansi.code.textContent).toBe(`\x1b[32m${text}\x1b[0m\n`);
    renderer.destroy();
    expect(ansi.section.querySelector('.motto-command-output, .motto-expand-button')).toBeNull();
    expect(ansi.pre.classList.contains('motto-command-native')).toBe(false);
  });

  it('does not toggle output while copying or selecting text and keeps standalone ANSI when commands are disabled', async () => {
    const { renderer, context, updateSettings } = fixture('```sh\npwd\n```\n```ansi\n/srv\n```');
    const shell = block('pwd', 'sh');
    const ansi = block('/srv', 'ansi');
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    const row = shell.section.querySelector<HTMLElement>('.motto-command-row')!;
    const toggle = shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    row.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    document.getSelection()!.selectAllChildren(row.querySelector('code')!);
    row.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    document.getSelection()!.removeAllRanges();
    row.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    updateSettings({ ...DEFAULT_SETTINGS, commandBlocks: false });
    expect(shell.section.querySelector('.motto-command-view')).toBeNull();
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    expect(shell.pre.classList.contains('motto-command-native')).toBe(false);
    expect(ansi.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv');
    expect(shell.code.firstChild).toBe(shell.token);
  });

  it('hides paired output during a command partial preview and refreshes native token clones', async () => {
    const { renderer, context } = fixture('```sh multi user:root expand:1\npwd\nuname\n```\n```ansi expand\nLinux\n```');
    const shell = block('pwd\nuname', 'sh');
    const ansi = block('Linux', 'ansi');
    await renderer.process(shell.section, context);
    await renderer.process(ansi.section, context);
    expect(shell.section.querySelectorAll('.motto-command-row')).toHaveLength(1);
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    shell.section.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    shell.token.className = 'token function';
    shell.token.replaceChildren(document.createTextNode('pwd\nuname\n'));
    await vi.waitFor(() => {
      expect(shell.section.querySelectorAll('.motto-command-row .token.function')).toHaveLength(2);
    });
    shell.section.querySelector<HTMLElement>('.motto-header')!.click();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(true);
  });

  it('restores a command view after an asynchronous native highlighter temporarily changes its text', async () => {
    const { renderer, context } = fixture('```sh user:root\npwd\n```');
    const shell = block('pwd', 'sh');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await renderer.process(shell.section, context);
    shell.token.textContent = '';
    await vi.waitFor(() => {
      expect(shell.section.querySelector<HTMLElement>('.motto-command-view')?.hidden).toBe(true);
      expect(shell.pre.classList.contains('motto-command-native')).toBe(false);
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Command content changed'));
    shell.token.textContent = 'pwd\n';
    await vi.waitFor(() => {
      expect(shell.section.querySelector<HTMLElement>('.motto-command-view')?.hidden).toBe(false);
      expect(shell.pre.classList.contains('motto-command-native')).toBe(true);
      expect(shell.section.querySelector('.motto-command-row code')?.textContent).toBe('pwd');
    });
  });

  it('resets changed output policies and renders standalone ANSI when pairing is broken', async () => {
    let source = '```sh user:root\npwd\n```\n```ansi expand:1\n/srv\n```';
    const { renderer, context, updateSource } = fixture(source);
    const shell = block('pwd', 'sh');
    const ansi = block('/srv', 'ansi');
    const process = async () => {
      await renderer.process(shell.section, context);
      await renderer.process(ansi.section, context);
    };
    await process();
    shell.section.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(true);
    source = source.replace('expand:1', 'expand:2');
    updateSource(source);
    await process();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
    source = source.replace('```\n```ansi', '```\n\n```ansi');
    updateSource(source);
    await process();
    expect(shell.section.querySelector('.motto-output-toggle')).toBeNull();
    expect(ansi.section.querySelector('.motto-command-output')).toBeNull();
    expect(ansi.section.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv');
    source = source.replace('```\n\n```ansi', '```\n```ansi');
    updateSource(source);
    await process();
    expect(shell.section.querySelector('.motto-output-toggle')).not.toBeNull();
    expect(ansi.section.querySelector<HTMLElement>('.motto-command-output')?.hidden).toBe(false);
  });

  it('updates conditional headers on reused blocks while preserving native code and copy controls', async () => {
    const content = 'first()\nsecond()';
    const source = `\`\`\`js\n${content}\n\`\`\``;
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1 };
    const { renderer, context, updateSettings, updateSource } = fixture(source, settings);
    const native = block(content);
    const copied: string[] = [];
    native.copy.addEventListener('click', () => { copied.push(native.code.textContent ?? ''); });
    await renderer.process(native.section, context);
    const header = () => native.section.querySelector<HTMLElement>('.motto-header');
    expect(header()).toBeNull();
    expect(native.pre.classList.contains('motto-code-block')).toBe(false);
    expect(native.pre.querySelectorAll('.motto-line-number')).toHaveLength(2);
    updateSettings({ ...settings, headerDisplay: 'always' });
    expect(header()?.dataset.foldState).toBe('partial');
    native.copy.click();
    expect(copied).toEqual([`${content}\n`]);
    updateSettings({ ...settings, headerDisplay: 'none' });
    expect(header()).toBeNull();
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(false);
    expect(native.section.querySelector('.motto-expand-button')).toBeNull();
    updateSettings(settings);
    updateSource(`\`\`\`js title:""\n${content}\n\`\`\``);
    await renderer.process(native.section, context);
    expect(header()?.dataset.foldState).toBe('partial');
    updateSource(`\`\`\`js fold\n${content}\n\`\`\``);
    await renderer.process(native.section, context);
    expect(header()?.dataset.foldState).toBe('folded');
    updateSettings({ ...settings, headerDisplay: 'none' });
    expect(header()).toBeNull();
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    updateSettings(settings);
    updateSource(source);
    await renderer.process(native.section, context);
    expect(header()).toBeNull();
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(false);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.code.textContent).toBe(`${content}\n`);
    expect(native.pre.querySelector('button')).toBe(native.copy);
  });

  it.each(['fold', 'expand:1'])('copies all source body lines from a %s header and updates reused blocks', async (option) => {
    const content = 'first()\n\nlast()\n';
    const { renderer, context, updateSource, updateSettings } = fixture(`\`\`\`js ${option}\n${content}\n\`\`\``);
    const native = block(content);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    await renderer.process(native.section, context);
    const copy = () => native.section.querySelector<HTMLButtonElement>('.motto-header-copy')!;
    const state = native.section.querySelector<HTMLElement>('.motto-header')!.dataset.foldState;
    expect(native.section.querySelector('.motto-header-copy')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, showHeaderCopyButton: true });
    copy().click();
    expect(write).toHaveBeenLastCalledWith(content);
    expect(native.section.querySelector<HTMLElement>('.motto-header')!.dataset.foldState).toBe(state);
    const updated = content.replace('last()', 'changed()');
    updateSource(`\`\`\`js ${option}\n${updated}\n\`\`\``);
    native.token.textContent = `${updated}\n`;
    await renderer.process(native.section, context);
    copy().click();
    expect(write).toHaveBeenLastCalledWith(updated);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.pre.querySelector('button')).toBe(native.copy);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSettings(DEFAULT_SETTINGS);
    expect(native.section.querySelector('.motto-header-copy')).toBeNull();
    expect(native.section.querySelector<HTMLElement>('.motto-header')!.dataset.foldState).toBe('expanded');
  });

  it.each([4, 5, 6])('clips only longer bodies and preserves native content with %i logical lines', async (count) => {
    const lines = ['a long wrapped line '.repeat(40), '', 'third()', 'fourth()', 'fifth()', 'last()'];
    const content = lines.slice(0, count).join('\n');
    const { renderer, context } = fixture(`\`\`\`js expand:5\n${content}\n\`\`\``);
    const native = block(content);
    await renderer.process(native.section, context);
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(count > 5);
    expect(native.pre.querySelectorAll('.motto-line-number')).toHaveLength(Math.min(5, count));
    expect(native.section.querySelector('.motto-expand-button') !== null).toBe(count > 5);
    expect(native.section.querySelector('.motto-expand-footer > .motto-expand-button') !== null).toBe(count > 5);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.code.textContent).toBe(`${content}\n`);
    expect(native.pre.querySelector('button')).toBe(native.copy);
  });

  it('cycles partial, full and hidden code while preserving full native copy text', async () => {
    const content = 'first()\nsecond()\nthird()\nlast()';
    const { renderer, context, updateSettings, children } = fixture(`\`\`\`js expand:2\n${content}\n\`\`\``);
    const native = block(content);
    const copied: string[] = [];
    native.copy.addEventListener('click', () => { copied.push(native.code.textContent ?? ''); });
    await renderer.process(native.section, context);
    const header = () => native.section.querySelector<HTMLElement>('.motto-header')!;
    native.copy.click();
    header().click();
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'folded', partialFoldLines: 1, lineNumbers: 'none' });
    expect(header().dataset.foldState).toBe('expanded');
    header().click();
    expect(header().dataset.foldState).toBe('folded');
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    header().click();
    expect(header().dataset.foldState).toBe('partial');
    expect(native.pre.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    expect(native.pre.querySelector('.motto-line-number')).toBeNull();
    native.section.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(header().dataset.foldState).toBe('expanded');
    expect(native.section.querySelector('.motto-expand-footer')).toBeNull();
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(false);
    expect(native.pre.style.getPropertyValue('--motto-preview-lines')).toBe('');
    native.copy.click();
    expect(copied).toEqual([`${content}\n`, `${content}\n`]);
    header().click();
    children[0]!.unload();
    expect(native.section.querySelector('.motto-expand-footer, .motto-expand-button')).toBeNull();
    expect(native.pre.className).toBe('');
    expect(native.code.firstChild).toBe(native.token);
  });

  it('updates default preview lengths without overriding explicit choices and reveals blocks without headers', async () => {
    const content = 'first()\nsecond()\nthird()\nlast()';
    const source = ['fold', 'expand', 'expand:2', 'title:Default']
      .map((option) => `\`\`\`js ${option}\n${content}\n\`\`\``).join('\n\n');
    const { renderer, context, updateSettings } = fixture(source, {
      ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 3,
    });
    const natives = [0, 1, 2, 3].map(() => block(content));
    for (const native of natives) await renderer.process(native.section, context);
    const states = () => natives.map(({ section }) => section.querySelector<HTMLElement>('.motto-header')?.dataset.foldState);
    expect(states()).toEqual(['folded', 'expanded', 'partial', 'partial']);
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1 });
    expect(natives[2]!.pre.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    expect(natives[3]!.pre.style.getPropertyValue('--motto-preview-lines')).toBe('1');
    const defaultHeader = natives[3]!.section.querySelector<HTMLElement>('.motto-header')!;
    for (const state of ['expanded', 'folded', 'partial', 'expanded']) {
      defaultHeader.click();
      expect(defaultHeader.dataset.foldState).toBe(state);
    }
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'partial', headerDisplay: 'none' });
    expect(natives.every(({ pre }) => !pre.classList.contains('motto-partial-codeblock'))).toBe(true);
    expect(document.querySelector('.motto-expand-button')).toBeNull();
  });

  it('reapplies a changed explicit preview length to a reused native block', async () => {
    const content = 'first()\nsecond()\nthird()\nlast()';
    const { renderer, context, updateSource } = fixture(`\`\`\`js expand:2\n${content}\n\`\`\``);
    const native = block(content);
    await renderer.process(native.section, context);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSource(`\`\`\`js expand:1\n${content}\n\`\`\``);
    await renderer.process(native.section, context);
    expect(native.pre.classList.contains('motto-partial-codeblock')).toBe(true);
    expect(native.pre.querySelectorAll('.motto-line-number')).toHaveLength(1);
    expect(native.code.textContent).toBe(`${content}\n`);
  });

  it.each(['expanded', 'folded'] as const)('prioritizes explicit folding options over the %s default', async (defaultFoldState) => {
    const source = ['fold', 'expand', 'unfold', 'title:Default']
      .map((option, index) => `\`\`\`js ${option}\nblock${index}()\n\`\`\``).join('\n\n');
    const { renderer, context } = fixture(source, { ...DEFAULT_SETTINGS, defaultFoldState });
    const natives = [0, 1, 2, 3].map((index) => block(`block${index}()`));
    for (const native of natives) await renderer.process(native.section, context);
    expect(natives.map(({ pre }) => pre.classList.contains('motto-code-block-collapsed')))
      .toEqual([true, false, false, defaultFoldState === 'folded']);
    expect(natives.map(({ section }) => section.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')))
      .toEqual(['false', 'true', 'true', String(defaultFoldState === 'expanded')]);
    expect(natives.every(({ code, token, pre, copy }) => code.firstChild === token && pre.querySelector('button') === copy))
      .toBe(true);
  });

  it('updates untouched defaults while preserving manual overrides across reprocessing and refresh', async () => {
    const source = '```js title:First\nfirst()\n```\n\n```js title:Second\nsecond()\n```';
    const { renderer, context, updateSettings, updateSource } = fixture(source);
    const first = block('first()');
    const second = block('second()');
    await renderer.process(first.section, context);
    await renderer.process(second.section, context);
    first.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'folded' });
    expect(first.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    expect(second.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    first.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSource(`Intro\n\n${source}`);
    await renderer.process(first.section, context);
    await renderer.process(second.section, context);
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'folded', showIcon: false });
    expect(first.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    expect(second.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    updateSettings(DEFAULT_SETTINGS);
    expect(first.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    expect(second.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
  });

  it('reapplies changed folding options without resetting manual state for unrelated edits', async () => {
    const { renderer, context, updateSource } = fixture('```js fold title:First\nrun()\n```');
    const native = block('run()');
    await renderer.process(native.section, context);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSource('```js fold title:Changed\nrun()\n```');
    await renderer.process(native.section, context);
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    updateSource('```js expand title:Changed\nrun()\n```');
    await renderer.process(native.section, context);
    updateSource('```js fold title:Changed\nrun()\n```');
    await renderer.process(native.section, context);
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    updateSource('```js title:Changed\nrun()\n```');
    await renderer.process(native.section, context);
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
  });

  it('never hides initially folded code without a header and restores native content on unload', async () => {
    const { renderer, context, updateSettings, children } = fixture('```js fold\nrun()\n```');
    const native = block('run()');
    await renderer.process(native.section, context);
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS, showIcon: false, showLanguage: false });
    expect(native.section.querySelector('.motto-header-copy')).toBeNull();
    expect(native.section.querySelector('.motto-header-toggle')).not.toBeNull();
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    updateSettings(DEFAULT_SETTINGS);
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    children[0]!.unload();
    expect(native.pre.className).toBe('');
    expect(native.pre.querySelector('code')).toBe(native.code);
    expect(native.code.textContent).toBe('run()\n');
  });

  it('applies each mode to zero, one and two logical lines without changing native code', async () => {
    const single = 'a long single line '.repeat(40);
    const source = `\`\`\`js\n\`\`\`\n\n\`\`\`js\n${single}\n\`\`\`\n\n\`\`\`js\ntwo()\n\n\`\`\``;
    const { renderer, context, updateSettings } = fixture(source);
    const natives = [block(''), block(single), block('two()\n')];
    for (const native of natives) await renderer.process(native.section, context);
    for (const [lineNumbers, expected] of [
      ['default', [0, 0, 2]],
      ['always', [0, 1, 2]],
      ['none', [0, 0, 0]],
    ] as const) {
      updateSettings({ ...DEFAULT_SETTINGS, lineNumbers });
      expect(natives.map(({ pre }) => pre.querySelectorAll('.motto-line-number').length)).toEqual(expected);
      expect(natives.every(({ code, token }) => code.firstChild === token)).toBe(true);
      expect(natives[1]!.code.textContent).toBe(`${single}\n`);
    }
  });

  it('numbers blank and trailing body lines without modifying native code, highlighting or copy text', async () => {
    const { renderer, context, updateSettings, children } = fixture('```js title:Numbers\nfirst()\n\nlast()\n\n```');
    const native = block('first()\n\nlast()\n');
    const original = native.code.textContent;
    await renderer.process(native.section, context);
    const numbers = () => [...native.pre.querySelectorAll('.motto-line-number')].map((n) => n.textContent);
    expect(numbers()).toEqual(['1', '2', '3', '4']);
    expect(native.pre.querySelector('.motto-line-numbers')?.getAttribute('aria-hidden')).toBe('true');
    expect(native.pre.querySelector('.motto-line-numbers')?.parentElement).toBe(native.pre);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.code.textContent).toBe(original);
    expect(native.pre.querySelector('button')).toBe(native.copy);
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(numbers()).toEqual(['1', '2', '3', '4']);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'none' });
    expect(numbers()).toEqual([]);
    expect(native.pre.classList.contains('motto-numbered-codeblock')).toBe(false);
    expect(native.pre.style.getPropertyValue('--motto-line-number-width')).toBe('');
    expect(native.section.querySelector('.motto-header')).not.toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS });
    children[0]!.unload();
    expect(numbers()).toEqual([]);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.code.textContent).toBe(original);
    expect(native.pre.className).toBe('');
  });

  it('does not add numbers to an empty block and refreshes the count on reused native code', async () => {
    const { renderer, context, updateSource } = fixture('```js\n```');
    const native = block('');
    await renderer.process(native.section, context);
    expect(native.pre.querySelector('.motto-line-number')).toBeNull();
    updateSource('```js\n\n```');
    await renderer.process(native.section, context);
    expect(native.pre.querySelector('.motto-line-number')).toBeNull();
    updateSource('```js\n\n\n```');
    native.token.textContent = '\n\n';
    await renderer.process(native.section, context);
    expect([...native.pre.querySelectorAll('.motto-line-number')].map((n) => n.textContent)).toEqual(['1', '2']);
    updateSource('```js\n\n```');
    native.token.textContent = '\n';
    await renderer.process(native.section, context);
    expect(native.pre.querySelector('.motto-line-number')).toBeNull();
    expect(native.pre.classList.contains('motto-numbered-codeblock')).toBe(false);
  });

  it('reserves a missing trailing blank row without adding characters to copied code', async () => {
    const { renderer, context, updateSettings } = fixture('```js\nfirst()\n\n\n```');
    const native = block('first()\n');
    await renderer.process(native.section, context);
    expect(native.pre.querySelectorAll('.motto-line-number')).toHaveLength(3);
    expect(native.pre.classList.contains('motto-trailing-empty-line')).toBe(true);
    expect(native.code.textContent).toBe('first()\n\n');
    native.token.textContent += '\n';
    await vi.waitFor(() => { expect(native.pre.classList.contains('motto-trailing-empty-line')).toBe(false); });
    expect(native.pre.querySelectorAll('.motto-line-number')).toHaveLength(3);
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'none' });
    expect(native.pre.classList.contains('motto-trailing-empty-line')).toBe(false);
    expect(native.code.textContent).toBe('first()\n\n\n');
  });

  it('updates and removes header styles without replacing native code or copy controls', async () => {
    const { renderer, context, updateSource } = fixture('```js header-style:warning\nsame()\n```');
    const native = block('same()');
    await renderer.process(native.section, context);
    const background = () => native.section.querySelector<HTMLElement>('.motto-header-background');
    expect(background()?.dataset.callout).toBe('warning');
    updateSource('```js header-style:error\nsame()\n```');
    await renderer.process(native.section, context);
    expect(background()?.dataset.callout).toBe('error');
    updateSource('```js\nsame()\n```');
    await renderer.process(native.section, context);
    expect(background()).toBeNull();
    expect(native.pre.style.background).toBe('');
    expect(native.code.firstChild).toBe(native.token);
    expect(native.pre.querySelector('button')).toBe(native.copy);
  });

  it('refreshes per-mode appearance on folded blocks without changing the native pre', async () => {
    const { renderer, context, updateSettings } = fixture('```js file:main.js\nsame()\n```');
    const native = block('same()');
    await renderer.process(native.section, context);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSettings({
      ...DEFAULT_SETTINGS,
      headerStyles: {
        ...DEFAULT_SETTINGS.headerStyles,
        light: { ...DEFAULT_SETTINGS.headerStyles.light, titleBold: true, titleColor: '#abcdef', overrideTitleColor: true },
      },
    });
    const header = native.section.querySelector<HTMLElement>('.motto-header')!;
    expect(header.style.getPropertyValue('--motto-light-title-color')).toBe('#abcdef');
    expect(header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    expect(native.pre.querySelector('code')).toBe(native.code);
    header.click();
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    expect(native.code.firstChild).toBe(native.token);
  });

  it('toggles only the clicked block while preserving native code and copy controls', async () => {
    const { renderer, context } = fixture('```js title:First\nfirst()\n```\n\n```js title:Second\nsecond()\n```');
    const first = block('first()');
    const second = block('second()');
    await renderer.process(first.section, context);
    await renderer.process(second.section, context);
    const header = first.section.querySelector<HTMLElement>('.motto-header')!;
    header.querySelector<HTMLElement>('.motto-header-language')!.click();
    expect(header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(first.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    expect(second.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    expect(first.code.firstChild).toBe(first.token);
    expect(first.pre.querySelector('button')).toBe(first.copy);
    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(first.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    expect(first.code.textContent).toBe('first()\n');
  });

  it('preserves folding on visual refresh but reveals code when controls are removed or unloaded', async () => {
    const { renderer, context, updateSettings, children } = fixture('```js file:main.js\nsame()\n```');
    const native = block('same()');
    await renderer.process(native.section, context);
    native.section.querySelector<HTMLElement>('.motto-header')!.click();
    updateSettings({ ...DEFAULT_SETTINGS, showIcon: false });
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(true);
    expect(native.section.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(native.pre.classList.contains('motto-code-block-collapsed')).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS });
    const header = native.section.querySelector<HTMLElement>('.motto-header')!;
    expect(header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    header.click();
    children[0]!.unload();
    expect(native.pre.className).toBe('');
    expect(native.pre.querySelector('code')).toBe(native.code);
  });

  it('preserves native code, highlighting, and copy controls across refresh and unload', async () => {
    const { renderer, context, updateSettings, children } = fixture('```js file:main.js\nconst n = 1;\n```');
    const native = block('const n = 1;');
    const copy = vi.fn();
    native.copy.addEventListener('click', copy);
    await renderer.process(native.section, context);
    await renderer.process(native.section, context);
    expect(native.section.querySelectorAll('.motto-header')).toHaveLength(1);
    expect(native.section.querySelector('.motto-header-title')?.textContent).toBe('main.js');
    expect(native.code.firstChild).toBe(native.token);
    native.copy.click();
    expect(copy).toHaveBeenCalledOnce();

    updateSettings({ ...DEFAULT_SETTINGS, showIcon: false, showLanguage: false });
    expect(native.section.querySelector('.motto-header')?.textContent).toBe('main.js');
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(native.section.querySelector('.motto-header')).toBeNull();
    expect(native.pre.classList.contains('motto-code-block')).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS });
    expect(native.section.querySelector('.motto-header')).not.toBeNull();
    children[0]!.unload();
    expect(native.section.querySelector('.motto-header')).toBeNull();
    expect(native.pre.className).toBe('');
    expect(native.pre.querySelector('code')).toBe(native.code);
    expect(native.code.firstChild).toBe(native.token);
    expect(native.pre.querySelector('button')).toBe(native.copy);
  });

  it('matches duplicate code in separate renders without reusing the first title', async () => {
    const { renderer, context } = fixture('```js title:First\nsame()\n```\n\n```js title:Second\nsame()\n```');
    const first = block('same()');
    const second = block('same()');
    await renderer.process(first.section, context);
    await renderer.process(second.section, context);
    await renderer.process(first.section, context);
    expect(first.section.querySelector('.motto-header-title')?.textContent).toBe('First');
    expect(second.section.querySelector('.motto-header-title')?.textContent).toBe('Second');
  });

  it('uses source ranges for out-of-order sections and handles a pre root', async () => {
    const { renderer, context } = fixture('```js title:First\nsame()\n```\n\n```js title:Second\nsame()\n```');
    const first = block('same()');
    const second = block('same()');
    const getSectionInfo = context.getSectionInfo;
    context.getSectionInfo = (element) => ({
      ...getSectionInfo(element)!,
      lineStart: element === second.code ? 4 : 0,
      lineEnd: element === second.code ? 6 : 2,
    });
    await renderer.process(second.pre, context);
    await renderer.process(first.pre, context);
    expect(first.pre.previousElementSibling?.textContent).toBe('JavaScriptFirst');
    expect(second.pre.previousElementSibling?.textContent).toBe('JavaScriptSecond');
  });

  it.each(['whitespace', 'no code element'])('keeps empty commands and their output in a session (%s)', async (variant) => {
    const source = [
      '```bash cmd', 'date', '```',
      '```bash cmd prompt:"demo@node:~$" prompt-display:hide', '```',
      '```plaintext', 'logout', 'Connection to node closed.', '```',
      '```bash cmd', 'pwd', '```',
    ].join('\n');
    const { renderer, context } = fixture(source);
    const first = block('date', 'bash');
    const empty = block('', 'bash');
    const output = block('logout\nConnection to node closed.', 'plaintext');
    const last = block('pwd', 'bash');
    if (variant === 'no code element') empty.code.remove();
    else empty.code.textContent = '\n \n';
    const ranges = new Map<HTMLElement, readonly [number, number]>([
      [first.code, [0, 2]], [empty.pre, [3, 4]], [output.code, [5, 8]], [last.code, [9, 11]],
    ]);
    context.getSectionInfo = (element) => {
      const range = ranges.get(element);
      return range ? { text: source, lineStart: range[0], lineEnd: range[1] } : null;
    };

    // The output may be mounted before its owner block.
    for (const native of [first, output, empty, last]) await renderer.process(native.pre, context);

    const command = empty.section.querySelector<HTMLElement>('.motto-command-view');
    expect(command?.dataset.commandSession).toBe('middle');
    expect(command?.querySelector('.motto-command-prompt')?.getAttribute('aria-description')).toBe('demo@node:~$');
    const toggle = command!.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    const copy = toggle.nextElementSibling;
    expect(copy?.matches('button.motto-command-copy:disabled')).toBe(true);
    expect(copy?.querySelector('[data-icon="copy"]')).not.toBeNull();
    expect(first.section.querySelector<HTMLButtonElement>('.motto-command-copy')?.disabled).toBe(false);
    expect(empty.pre.classList.contains('motto-command-native')).toBe(true);
    expect(output.pre.classList.contains('motto-command-native')).toBe(true);
    expect(output.section.querySelector('.motto-command-output:not([hidden])')).toBeNull();
    toggle.click();
    const paired = output.section.querySelector<HTMLElement>('.motto-command-output:not([hidden])');
    expect(paired?.dataset.commandSession).toBe('middle');
    expect(paired?.querySelector('code')?.textContent).toBe('logout\nConnection to node closed.');
    expect(last.section.querySelector('.motto-command-view')?.getAttribute('data-command-session')).toBe('last');
  });

  it('does not decorate indented or independently rendered code', async () => {
    const { renderer, context } = fixture('    indented\n\n```js\nreal()\n```');
    const indented = block('indented', '');
    const external = block('generated()');
    await renderer.process(indented.section, context);
    await renderer.process(external.section, context);
    expect(document.querySelector('.motto-header')).toBeNull();
  });

  it('updates titles on a reused native block and removes a stale header when it is no longer fenced', async () => {
    const { renderer, context, updateSource } = fixture('```js title:First\nsame()\n```');
    const native = block('same()');
    await renderer.process(native.section, context);
    updateSource('```js title:Changed\nsame()\n```');
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header-title')?.textContent).toBe('Changed');
    updateSource('    same()');
    await renderer.process(native.section, context);
    expect(native.section.querySelector('.motto-header')).toBeNull();
    expect(native.pre.classList.contains('motto-code-block')).toBe(false);
  });

  it('does not mount an async result after the plugin is unloaded', async () => {
    let resolve: (value: string) => void = () => { throw new Error('Uninitialized source reader.'); };
    const pending = new Promise<string>((done) => { resolve = done; });
    const renderer = new ReadingHeaders(() => pending, () => DEFAULT_SETTINGS);
    const native = block('real()');
    const { context } = fixture('```js\nreal()\n```');
    const process = renderer.process(native.section, context);
    renderer.destroy();
    resolve('```js\nreal()\n```');
    await process;
    expect(document.querySelector('.motto-header')).toBeNull();
  });

  it('reports missing source positions and propagates source read failures', async () => {
    const { renderer, context, readSource } = fixture('```js\nreal()\n```');
    const native = block('real()');
    context.getSectionInfo = () => null;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await renderer.process(native.section, context);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Source positions unavailable'));
    readSource.mockRejectedValueOnce(new Error('Read failed'));
    await expect(renderer.process(native.section, context)).rejects.toThrow('Read failed');
  });
});
