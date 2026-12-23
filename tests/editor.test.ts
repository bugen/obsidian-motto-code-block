// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import { EditorSelection, EditorState, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, highlightActiveLine, keymap, runScopeHandlers, WidgetType } from '@codemirror/view';
import { App, editorInfoField, editorLivePreviewField, Platform, type Editor } from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ansiIcon from '../src/ansi.svg';
import { createEditorHeaders } from '../src/editor';
import { DEFAULT_SETTINGS, parseSettings, type MottoSettings } from '../src/settings';
import type { EditTerminalSession } from '../src/terminal-session';
import { Menu, Notice, setLivePreview } from './obsidian';

const views: EditorView[] = [];
const source = 'Intro\n\n```ts file:main.ts\nconst n = 1;\n```\n\n```bash title:Install\nnpm install\n```';

function fixture(
  livePreview = true, doc = source, initialSettings: MottoSettings = DEFAULT_SETTINGS,
  editSession?: EditTerminalSession, extensions: Extension[] = [],
) {
  let settings = { ...initialSettings };
  const headers = createEditorHeaders(() => settings, editSession);
  const mount = (preview = livePreview) => {
    const editor = {} as Editor;
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          editorInfoField.init(() => ({ app: new App(), file: null, hoverPopover: null, editor })),
          editorLivePreviewField.init(() => preview), ...extensions, headers.extension,
        ],
      }),
      parent: document.body,
    });
    views.push(view);
    return { view, editor };
  };
  return {
    ...mount(), headers, mount,
    updateSettings(value: typeof settings) { settings = value; headers.refresh(); },
  };
}

afterEach(() => {
  Menu.active?.hide();
  Notice.messages.length = 0;
  for (const view of views.splice(0)) view.destroy();
  document.body.replaceChildren();
  document.body.classList.remove('theme-dark');
  Platform.isMobile = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function chooseSession(view: EditorView, title: string): void {
  view.dom.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
  Menu.active!.choose(title);
}

describe('authored session headers in Live Preview', () => {
  const intro = 'Intro\n\n';
  const callout = '> [!Note] Working tree\n>\n> Inspect the repository.\n> - User: alex\n';
  const first = '```sh cmd\npwd\n```';
  const second = '```sh cmd\nls\n```';
  const hover = (element: Element) => {
    for (const type of ['pointerover', 'pointermove']) {
      element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }));
    }
  };

  it('inserts a session header with metadata from the first prompt and focuses its title for editing', () => {
    const command = '```sh cmd prompt:"alex@localhost:/project$"\npwd\n```';
    const doc = `${intro}${command}\n\`\`\`sh cmd user:other\nls\n\`\`\``;
    const { view } = fixture(true, doc);
    chooseSession(view, 'Add session header');
    const title = '> [!Note] ';
    const anchor = intro.length + title.length;
    expect(view.state.doc.toString()).toBe(
      `${intro}${title}\n>\n> - User: alex\n> - Host: localhost\n> - Directory: \`/project\`\n${doc.slice(intro.length)}`,
    );
    expect(view.state.selection.main).toMatchObject({ anchor, head: anchor });
    expect(view.hasFocus).toBe(true);
    expect(view.contentDOM.querySelector('.motto-session-note-header')).toBeNull();

    view.dispatch({ changes: { from: anchor, insert: 'Working tree' }, selection: { anchor: 0 } });
    expect(view.contentDOM.querySelector('.motto-session-note-title')?.textContent).toBe('Working tree');
    expect(view.contentDOM.querySelector('.motto-session-context-cwd')?.textContent).toBe('/project');
    view.contentDOM.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    expect(Menu.active!.items.some(({ title }) => title === 'Add session header')).toBe(false);
  });

  it.each([
    {
      label: 'after another callout',
      doc: `> [!Warning] Keep this\n${first}\n${second}`,
      expected: `> [!Warning] Keep this\n\n> [!Note] \n>\n${first}\n${second}`,
    },
    {
      label: 'inside a list item',
      doc: `- ${`${first}\n${second}`.replaceAll('\n', '\n  ')}`,
      expected: `- > [!Note] \n  >\n  ${`${first}\n${second}`.replaceAll('\n', '\n  ')}`,
    },
  ])('inserts a separate header without inventing fields $label', ({ doc, expected }) => {
    const { view } = fixture(true, doc);
    chooseSession(view, 'Add session header');
    expect(view.state.doc.toString()).toBe(expected);
    expect(view.state.selection.main.head).toBe(expected.indexOf('[!Note] ') + '[!Note] '.length);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const header = view.contentDOM.querySelector('.motto-session-note-header');
    expect(header?.querySelector('button.motto-session-count')?.textContent).toBe('2 commands');
  });

  it('does not offer to insert a header in a read-only session', () => {
    const { view } = fixture(true, `${intro}${first}\n${second}`, DEFAULT_SETTINGS, undefined, [EditorState.readOnly.of(true)]);
    view.contentDOM.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
    expect(Menu.active!.items.some(({ title }) => title === 'Add session header')).toBe(false);
  });

  it('edits the title or description on click, restores the preview on exit, and respects a blank separator', () => {
    const start = intro.length + callout.length;
    const doc = `${intro}${callout}${first}\n${second}`;
    const nativeCallout = Decoration.set([Decoration.replace({
      block: true, widget: new class extends WidgetType {
        toDOM(view: EditorView) {
          const element = view.dom.ownerDocument.createElement('div');
          element.className = 'callout';
          return element;
        }
      }(),
    }).range(intro.length, start - 1)]);
    const nativePreview = (state: EditorState) => state.selection.main.head >= intro.length && state.selection.main.head < start
      ? Decoration.none : nativeCallout;
    const nativeField = StateField.define({
      create: nativePreview,
      update: (_, transaction) => nativePreview(transaction.state),
      provide: (field) => EditorView.decorations.from(field),
    });
    const { view, updateSettings } = fixture(true, doc, DEFAULT_SETTINGS, undefined, [nativeField]);
    const title = () => view.contentDOM.querySelector('.motto-session-note-title')?.textContent;
    const header = view.contentDOM.querySelector('.motto-session-note-header')!;
    const shortcuts = header.querySelector<HTMLElement>('.motto-session-shortcuts')!;
    expect(shortcuts.hidden).toBe(false);
    updateSettings({ ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' });
    expect(view.contentDOM.querySelector('.motto-session-note-header')).toBe(header);
    expect(shortcuts.hidden).toBe(false);
    expect(title()).toBe('Working tree');
    expect(view.contentDOM.querySelector('.callout')).toBeNull();
    const titleElement = view.contentDOM.querySelector<HTMLElement>('.motto-session-note-title')!;
    const description = view.contentDOM.querySelector<HTMLElement>('.motto-session-note-description')!;
    hover(titleElement);
    hover(description);
    expect(title()).toBe('Working tree');
    expect(view.state.selection.main.head).toBe(0);
    titleElement.click();
    expect(view.contentDOM.textContent).toContain('> [!Note] Working tree');
    expect(title()).toBeUndefined();
    expect(view.state.selection.main.head).toBe(doc.indexOf('\n', intro.length));
    view.dispatch({ selection: { anchor: 0 } });
    expect(title()).toBe('Working tree');
    view.contentDOM.querySelector<HTMLElement>('.motto-session-note-description')!.click();
    expect(title()).toBeUndefined();
    expect(view.state.selection.main.head).toBe(doc.indexOf('\n> - User:'));
    view.dispatch({ selection: { anchor: 0 } });
    view.dispatch({ changes: { from: start, insert: '\n' } });
    expect(title()).toBeUndefined();
    expect(view.contentDOM.querySelector('.callout')).not.toBeNull();
    view.dispatch({ changes: { from: start, to: start + 1 } });
    expect(title()).toBe('Working tree');
  });

  it('keeps the session controls separate from editing and supports clicking the description', () => {
    const doc = `${intro}${callout}${first}\n\`\`\`plaintext\n/project\n\`\`\`\n${second}`;
    const { view } = fixture(true, doc);
    const control = (selector: string) => view.contentDOM.querySelector<HTMLButtonElement>(selector)!;
    const activate = (selector: string) => {
      const button = control(selector);
      hover(button);
      button.click();
      expect(view.contentDOM.querySelector('.motto-session-note-title')?.textContent).toBe('Working tree');
      expect(view.state.selection.main.head).toBe(0);
    };
    activate('.motto-session-menu');
    expect(Menu.active?.items.some(({ title }) => title === 'Edit session header')).toBe(false);
    Menu.active?.hide();
    activate('[aria-label="Open all outputs"]');
    expect(view.contentDOM.querySelector('.motto-command-output')?.textContent).toContain('/project');
    activate('[aria-label="Close all outputs"]');
    expect(view.contentDOM.querySelector('.motto-command-output')).toBeNull();
    activate('.motto-session-note-summary button');
    expect(control('.motto-session-note-summary button').getAttribute('aria-expanded')).toBe('false');
    view.contentDOM.querySelector<HTMLElement>('.motto-session-note-description')!.click();
    expect(view.contentDOM.textContent).toContain('> Inspect the repository.');
  });

  it('keeps the callout rendered in a read-only editor', () => {
    const doc = `${intro}${callout}${first}\n${second}`;
    const { view } = fixture(true, doc);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
    const title = view.contentDOM.querySelector<HTMLElement>('.motto-session-note-title')!;
    expect(title.hasAttribute('tabindex')).toBe(false);
    hover(title);
    title.click();
    expect(view.contentDOM.contains(title)).toBe(true);
    expect(view.state.selection.main.head).toBe(0);
  });

  it.each(['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'])('enters the callout when %s moves the caret toward it', (key) => {
    const { view } = fixture(true, `${intro}${callout}${first}\n${second}`);
    const before = intro.length - 1;
    const after = intro.length + callout.length;
    const forward = key === 'ArrowDown' || key === 'ArrowRight';
    view.dispatch({ selection: { anchor: forward ? before : after } });
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      vi.spyOn(view, 'moveVertically').mockReturnValue(EditorSelection.cursor(forward ? after : before));
    }
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key }), 'editor')).toBe(true);
    expect(view.contentDOM.textContent).toContain('> [!Note] Working tree');
    expect(view.state.selection.main.head).toBe(forward ? intro.length : after - 1);
  });

  it('folds only the session body and preserves manually opened output when expanded', () => {
    const doc = `${intro}${callout}${first}\n\`\`\`plaintext\n/project\n\`\`\`\n${second}\n\nAfter`;
    const fenceBackground = Decoration.line({ class: 'HyperMD-codeblock-bg' });
    const nativeFenceLines = EditorView.decorations.of(Decoration.set([
      fenceBackground.range(doc.indexOf(first)), fenceBackground.range(doc.lastIndexOf('```')),
    ]));
    const { view } = fixture(true, doc, DEFAULT_SETTINGS, undefined, [nativeFenceLines]);
    const count = () => view.contentDOM.querySelector<HTMLButtonElement>('.motto-session-note-summary button')!;
    const visibleLines = () => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
    chooseSession(view, 'Open all outputs');
    expect(view.contentDOM.querySelector('.motto-command-output')?.textContent).toContain('/project');
    view.dispatch({ selection: { anchor: doc.indexOf('pwd') } });
    count().click();
    expect(count().getAttribute('aria-expanded')).toBe('false');
    expect(visibleLines()).toEqual(['Intro', '', '', 'After']);
    expect(view.contentDOM.textContent).not.toContain('pwd');
    expect(view.contentDOM.querySelector('.motto-command-output')).toBeNull();
    view.dispatch({ changes: { from: 0, insert: 'An ' } });
    expect(count().getAttribute('aria-expanded')).toBe('false');
    count().click();
    expect(count().getAttribute('aria-expanded')).toBe('true');
    expect(view.contentDOM.textContent).toContain('pwd');
    expect(view.contentDOM.querySelector('.motto-command-output')?.textContent).toContain('/project');
  });

  it.each([
    ['Open all outputs', 'Close all outputs', true],
    ['Close all outputs', 'Open all outputs', false],
  ])('expands a folded session when the header shortcut %s is clicked', (shortcut, menuAction, open) => {
    const doc = `${intro}${callout}${first}\n\`\`\`plaintext\n/project\n\`\`\`\n${second}`;
    const { view } = fixture(true, doc);
    const count = () => view.contentDOM.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    count().click();
    chooseSession(view, menuAction);
    expect(count().getAttribute('aria-expanded')).toBe('false');
    expect(view.contentDOM.querySelector('.motto-command-line')).toBeNull();

    view.contentDOM.querySelector<HTMLButtonElement>(`.motto-session-shortcuts [aria-label="${shortcut}"]`)!.click();

    expect(count().getAttribute('aria-expanded')).toBe('true');
    expect([...view.contentDOM.querySelectorAll('.motto-command-line')].map((line) => line.textContent))
      .toEqual(['$pwd', '$ls']);
    expect(view.contentDOM.querySelector('.motto-command-output')?.textContent).toBe(open ? '/project' : undefined);
  });

  it('frames only the visible session and moves the bottom edge between the command, output, and folded header', () => {
    const doc = `${intro}${callout}${first}\n${second}\n\`\`\`plaintext\nresult\n\`\`\`\n\n${first}\n${second}`;
    const settings = parseSettings({ sessionHeader: { light: { background: 'custom', backgroundColor: '#367a8a' } } });
    const { view, updateSettings } = fixture(true, doc, settings);
    const content = view.contentDOM;
    const header = () => content.querySelector('.motto-session-note-header');
    const pieces = () => [...content.querySelectorAll(':scope > .motto-session-piece-highlight')];
    const last = () => pieces().filter((piece) => piece.classList.contains('motto-session-piece-last'));
    const count = () => content.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    expect(view.dom.style.getPropertyValue('--motto-session-frame-color')).toBe('#367a8a');
    expect(content.querySelectorAll('.motto-command-line')).toHaveLength(4);
    expect(pieces().filter((piece) => piece.classList.contains('motto-command-line')).map((piece) => piece.textContent))
      .toEqual(['$pwd', '$ls']);
    expect(last()).toEqual(pieces().slice(-1));
    expect(last()[0]?.textContent).toBe('```');

    chooseSession(view, 'Open all outputs');
    expect(last()).toEqual([content.querySelector('.motto-command-output')]);
    view.dispatch({ selection: { anchor: doc.indexOf('result') } });
    expect(last()).toEqual(pieces().slice(-1));
    expect(last()[0]?.classList.contains('motto-command-output-source')).toBe(true);
    expect(last()[0]?.textContent).toBe('```');
    view.dispatch({ selection: { anchor: 0 } });
    chooseSession(view, 'Close all outputs');
    expect(last()[0]?.classList.contains('motto-command-output')).toBe(false);
    expect(last()[0]?.textContent).toBe('```');

    count().click();
    expect(pieces()).toHaveLength(0);
    expect(header()?.classList.contains('motto-session-note-ended')).toBe(true);
    count().click();
    expect(last()).toHaveLength(1);
    expect(header()?.classList.contains('motto-session-note-ended')).toBe(false);

    updateSettings(parseSettings({ sessionHeader: { light: { background: 'code' } } }));
    expect(view.dom.style.getPropertyValue('--motto-session-frame-color')).toBe('var(--code-background)');
    expect(header()?.getAttribute('style')).toContain('--motto-session-note-bg: var(--code-background)');
    updateSettings(parseSettings({ sessionHeader: { light: { highlight: false } } }));
    expect(header()?.classList.contains('motto-session-note-highlight')).toBe(false);
    expect(pieces()).toHaveLength(0);
  });

  it.each([
    ['```sh cmd fold\nls\n```', '.motto-header[data-fold-state="folded"]'],
    ['```sh cmd multi expand:1\npwd\nls\n```', '.motto-expand-footer'],
    ['```sh cmd\n```\n```plaintext\nresult\n```', '.motto-command-empty-line'],
  ])('ends the session frame on the visible widget for %j', (block, selector) => {
    const { view } = fixture(true, `${intro}${callout}${first}\n${block}`, { ...DEFAULT_SETTINGS, headerDisplay: 'always' });
    const last = view.contentDOM.querySelectorAll('.motto-session-piece-highlight.motto-session-piece-last');
    expect(last).toHaveLength(1);
    expect(last[0]?.matches(selector)).toBe(true);
  });

  it('keeps session controls when a header has only one Command Block and removes them when separated', () => {
    const doc = `${intro}${callout}${first}\n\`\`\`plaintext\n/project\n\`\`\``;
    const { view } = fixture(true, `${doc}\n${second}`);
    const content = view.contentDOM;
    const count = () => content.querySelector<HTMLButtonElement>('button.motto-session-count')!;
    expect(count().textContent).toBe('2 commands');
    view.dispatch({ changes: { from: doc.length, to: view.state.doc.length } });
    expect(count().textContent).toBe('1 command');
    expect(content.querySelector('.motto-session-piece-last')?.textContent).toBe('```');

    chooseSession(view, 'Open all outputs');
    expect(content.querySelector('.motto-command-output.motto-session-piece-last')?.textContent).toContain('/project');
    count().click();
    expect(count().getAttribute('aria-expanded')).toBe('false');
    expect(content.textContent).not.toContain('pwd');
    expect(content.querySelector('.motto-command-output')).toBeNull();
    count().click();
    expect(content.querySelector('.motto-command-output.motto-session-piece-last')?.textContent).toContain('/project');

    view.dispatch({ changes: { from: intro.length + callout.length, insert: '\n' } });
    expect(content.querySelector('.motto-session-bar')).toBeNull();
    expect(content.querySelector('.motto-command-line')?.textContent).toContain('pwd');
  });

  it('switches the open session header and frame when the active theme changes', () => {
    const settings = parseSettings({ sessionHeader: {
      light: { textColorMode: 'monotone', textColor: '#b469ea', background: 'code' },
      dark: { textColorMode: 'fixed', background: 'note', iconColor: '#aabbcc',
        titleBold: false, titleItalic: true, titleFontSize: 19, highlight: false },
    } });
    const { view, headers } = fixture(true, `${intro}${callout}${first}`, settings);
    const header = () => view.contentDOM.querySelector<HTMLElement>('.motto-session-note-header')!;
    expect(header().dataset.textColorMode).toBe('monotone');
    expect(header().style.getPropertyValue('--motto-session-monotone-color')).toBe('#b469ea');
    expect(view.dom.style.getPropertyValue('--motto-session-frame-color')).toBe('var(--code-background)');

    document.body.classList.add('theme-dark');
    headers.refreshSessionTheme();

    expect(header().dataset.textColorMode).toBe('fixed');
    expect(header().style.getPropertyValue('--motto-session-monotone-color')).toBe('');
    expect(header().style.getPropertyValue('--motto-session-note-bg')).toBe('var(--background-primary)');
    expect(header().style.getPropertyValue('--motto-session-icon-color')).toBe('#aabbcc');
    expect(header().style.getPropertyValue('--motto-session-title-size')).toBe('19px');
    const title = header().querySelector<HTMLElement>('.motto-session-note-title')!;
    expect(title.style.fontWeight).toBe('normal');
    expect(title.style.fontStyle).toBe('italic');
    expect(header().classList.contains('motto-session-note-highlight')).toBe(false);
    expect(view.contentDOM.querySelector('.motto-session-piece-highlight')).toBeNull();
    expect(view.dom.style.getPropertyValue('--motto-session-frame-color')).toBe('');

    document.body.classList.remove('theme-dark');
    headers.refreshSessionTheme();
    expect(header().dataset.textColorMode).toBe('monotone');
    expect(view.contentDOM.querySelector('.motto-session-piece-highlight')).not.toBeNull();
  });

  it('leaves the Markdown unchanged in Source mode', () => {
    const { view } = fixture(false, `${intro}${callout}${first}\n${second}`);
    expect(view.contentDOM.querySelector('.motto-session-bar')).toBeNull();
    expect(view.contentDOM.textContent).toContain('> [!Note] Working tree');
  });
});

it.each([true, false])('separates boundary editing from copying when available (editable=%s)', (editable) => {
  const doc = '```sh cmd\npwd\n```\n```sh cmd\nls\n```';
  const edit = editable ? vi.fn<EditTerminalSession>().mockResolvedValue(undefined) : undefined;
  const { view } = fixture(true, doc, DEFAULT_SETTINGS, edit);
  view.dom.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
  const { items, separatorPositions } = Menu.active!;
  const copy = items.findIndex(({ title }) => title === 'Copy all commands');
  const boundary = items.findIndex(({ title }) => title === 'Edit session boundaries');
  expect(copy).toBeGreaterThan(0);
  expect(separatorPositions.filter((position) => position === copy)).toHaveLength(1);
  expect(boundary).toBe(editable ? copy - 1 : -1);
});

it.each([false, true])('edits only the Live Preview session, refusing a stale source (stale=%s)', async (stale) => {
  const doc = 'Before\n\n```sh cmd\npwd\n```\n```ansi\n/work\n```\n```sh cmd\nls\n```\n\nAfter';
  let apply: (markdown: string) => void = () => { throw new Error('Editor did not open.'); };
  const open = vi.fn<EditTerminalSession>(() => new Promise((resolve) => { apply = resolve; }));
  const { view } = fixture(true, doc, DEFAULT_SETTINGS, open);
  chooseSession(view, 'Edit session boundaries');
  expect(open.mock.calls[0]?.[0].lines).toEqual(['pwd', '/work', 'ls']);
  expect(open.mock.calls[0]?.[2]).toBe('note');
  if (stale) view.dispatch({ changes: { from: doc.length, insert: ' changed' } });
  apply('```sh cmd\npwd\n/work\n```\n```sh cmd\nls\n```');
  await Promise.resolve();
  expect(view.state.doc.toString()).toBe(stale ? `${doc} changed`
    : 'Before\n\n```sh cmd\npwd\n/work\n```\n```sh cmd\nls\n```\n\nAfter');
  expect(Notice.messages).toEqual(stale ? [expect.stringContaining('This session has changed')] : []);
});

describe('pasting into ANSI fences', () => {
  function paste(view: EditorView, text: string): void {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }

  it.each([true, false])('encodes a pasted transcript inside an ANSI body (Live Preview=%s)', (livePreview) => {
    const doc = 'Intro\n\n```sh\npwd\n```\n```ansi\nreplace me\n```\n';
    const { view } = fixture(livePreview, doc);
    const from = doc.indexOf('replace me');
    const encoded = String.raw`\x1B[32mC:\\work\x09\x0Ddone\x1B[0m` + '\nnext';
    view.dispatch({ selection: { anchor: from, head: from + 'replace me'.length } });
    paste(view, '\x1b[32mC:\\work\t\rdone\x1b[0m\r\nnext');
    expect(view.state.doc.toString()).toBe(doc.replace('replace me', encoded));
    expect(view.state.selection.main).toMatchObject({ from: from + encoded.length, to: from + encoded.length });
  });

  it('encodes only the ANSI destination of a paste with multiple cursors', () => {
    const doc = 'Outside\n\n```ansi\n\n```';
    const { view } = fixture(false, doc);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)) });
    view.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(7), EditorSelection.cursor(view.state.doc.line(4).from)]),
    });
    paste(view, 'C:\\outside\n\x1b[31mred');
    expect(view.state.doc.toString()).toBe('OutsideC:\\outside\n\n```ansi\n\\x1B[31mred\n```');
  });

  it.each([
    ['explicit raw', '```ansi encoding:raw\n', 'output', '\n```'],
    ['legacy raw', '```ansi\n\x1b[0m', 'output', '\n```'],
    ['the opening fence', '```ansi title:', 'label', '\noutput\n```'],
    ['the closing fence', '```ansi\noutput\n', '```', ''],
    ['a selection crossing a fence', '```ansi\n', 'output\n```', ''],
    ['another language', '```plaintext\n', 'output', '\n```'],
  ])('does not convert a paste in %s', (_label, before, selected, after) => {
    const { view } = fixture(false, before + selected + after);
    const text = '\x1b[31mC:\\work\x1b[0m';
    view.dispatch({ selection: { anchor: before.length, head: before.length + selected.length } });
    paste(view, text);
    expect(view.state.doc.toString()).toBe(before + text + after);
  });
});

describe('live preview headers', () => {
  it('applies edited Farm options in Live Preview and preserves the source in Source mode', () => {
    const doc = 'Intro\n\n```hippo farm hippo_num=2 farm_height=320 hippo_speed=1 hippo_size=40 hippo_color=blue\n```';
    const { view } = fixture(true, doc);
    const farm = () => view.dom.querySelector<HTMLElement>('.motto-hippo-farm');
    expect(farm()?.style.height).toBe('320px');
    expect(farm()?.querySelectorAll('.motto-hippo-tap')).toHaveLength(2);
    const from = doc.indexOf('hippo_num=2');
    view.dispatch({ changes: { from, to: from + 'hippo_num=2'.length, insert: 'hippo_num=4' } });
    expect(farm()?.querySelectorAll('.motto-hippo-tap')).toHaveLength(4);
    const colorFrom = view.state.doc.toString().indexOf('blue');
    view.dispatch({ changes: { from: colorFrom, to: colorFrom + 4, insert: 'red' } });
    const hippo = farm()?.querySelector<HTMLButtonElement>('.motto-hippo-tap');
    expect(hippo?.style.color).toBe('#cc4449');
    hippo?.click();
    expect(hippo?.style.color).toBe('#cc4449');
    expect(farm()?.style.getPropertyValue('--motto-farm-hippo-size')).toBe('40px');
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(farm()).toBeNull();
    expect(view.contentDOM.textContent).toContain('hippo_num=4 farm_height=320 hippo_speed=1 hippo_size=40 hippo_color=red');
  });

  it('opens Farm options from the Live Preview toolbar without selecting or editing the fence', () => {
    const doc = 'Intro\n\n```hippo farm\n```';
    const { view } = fixture(true, doc);
    const buttons = [...view.dom.querySelectorAll<HTMLButtonElement>('.motto-hippo-tools > button')];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Hippo Farm options', 'Edit Hippo block', 'Delete Hippo block',
    ]);
    const help = buttons[0]!;
    help.click();
    const dialog = view.dom.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    dialog.querySelector('h2')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(dialog.open).toBe(false);
    expect(view.state.selection.main.head).toBe(0);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('shows only tappable Hippo artwork and icon controls until its fence is edited or Source mode is enabled', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const doc = 'Intro\n\n```hippo big\nPlugin required.\n```\n\nOutro';
    const { view } = fixture(true, doc, { ...DEFAULT_SETTINGS, tapMyHippo: true });
    const preview = view.dom.querySelector('.motto-hippo-block')!;
    const tap = preview.querySelector<HTMLButtonElement>('.motto-hippo-tap')!;
    tap.click();
    expect(preview.textContent).toBe('');
    expect([...preview.querySelectorAll('.motto-hippo-tools svg')].map((svg) => svg.getAttribute('data-icon')))
      .toEqual(['pencil', 'trash-2']);
    expect(view.contentDOM.textContent).not.toContain('Plugin required.');
    expect(view.state.doc.toString()).toBe(doc);

    preview.querySelector<HTMLButtonElement>('[aria-label="Edit Hippo block"]')!.click();
    expect(view.state.selection.main.head).toBe(doc.indexOf('```'));
    expect(view.dom.querySelector('.motto-hippo-block')).toBeNull();
    expect(view.contentDOM.textContent).toContain('Plugin required.');
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.dom.querySelector('.motto-hippo-block')).not.toBeNull();
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-hippo-block')).toBeNull();
    expect(view.contentDOM.textContent).toContain('Plugin required.');
  });

  it.each([0, 1])('deletes only the chosen Hippo block, including at the end of the note (%s)', (index) => {
    const hippos = ['```hippo big\nFirst fallback.\n```', '```hippo big\nSecond fallback.\n```'];
    const before = 'Intro\n\n';
    const { view } = fixture(true, before + hippos.join('\n'));
    const buttons = view.dom.querySelectorAll<HTMLButtonElement>('[aria-label="Delete Hippo block"]');
    expect(buttons).toHaveLength(2);
    buttons[index]!.click();
    expect(view.state.doc.toString()).toBe(before + hippos[1 - index]);
  });

  it('starts and stops Big Hippo speech in Live Preview without remounting its artwork', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const doc = 'Intro\n\n```hippo big\nFallback\n```';
    const { view, updateSettings } = fixture(true, doc);
    const button = view.dom.querySelector<HTMLButtonElement>('.motto-hippo-tap')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 120, 400, 275));
    const bubble = () => document.querySelector('.motto-hippo-speech');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bubble()).toBeNull();
    const settings = { ...DEFAULT_SETTINGS, tapMyHippo: true };
    updateSettings(settings);
    expect(view.dom.querySelector('.motto-hippo-tap')).toBe(button);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bubble()?.textContent).toBe('Tap my hip-po!');
    button.click();
    expect(bubble()?.textContent).toBe('You rang?');
    updateSettings(DEFAULT_SETTINGS);
    expect(bubble()).toBeNull();
    updateSettings(settings);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(bubble()).not.toBeNull();
    button.parentElement!.querySelector<HTMLButtonElement>('[aria-label="Edit Hippo block"]')!.click();
    expect(bubble()).toBeNull();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(bubble()).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('toggles the menu from its trigger even if Obsidian dismisses it before the click', () => {
    const { view } = fixture(true, '```sh cmd\npwd\n```\n```sh cmd\nls\n```');
    const button = view.dom.querySelector<HTMLButtonElement>('.motto-session-menu')!;
    const click = () => {
      button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    };
    click();
    expect(button.getAttribute('aria-expanded')).toBe('true');

    document.addEventListener('pointerdown', () => { Menu.active?.hide(); }, { capture: true, once: true });
    click();
    expect(Menu.active).toBeUndefined();
    expect(button.getAttribute('aria-expanded')).toBe('false');

    click();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    button.click();
    expect(Menu.active).toBeUndefined();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps adjacent commands separate while preserving inline prompts and output controls', () => {
    const doc = [
      'Intro', '',
      '```bash cmd prompt:"demo@server:~$" prompt-display:inline', 'pwd', '```',
      '```ansi', '/home/demo', '```',
      '```bash cmd prompt:"demo@server:~/work$" prompt-display:inline title:Files', 'ls', '```',
      '', '```bash cmd', 'date', '```',
    ].join('\n');
    const { view } = fixture(true, doc);
    const commands = () => [...view.dom.querySelectorAll<HTMLElement>('.motto-command-line')];
    expect([...view.dom.querySelectorAll('.motto-command-prompt')].map((prompt) => prompt.textContent))
      .toEqual(['demo@server:~$', 'demo@server:~/work$', '$']);
    expect(view.dom.querySelectorAll('.motto-command-header')).toHaveLength(1);
    expect(view.dom.querySelector('.motto-command-context')).toBeNull();
    const sourceLines = () => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
    const initialLines = sourceLines();
    expect(initialLines.filter((line) => line === '```')).toHaveLength(3);
    expect(initialLines).toContain('```bash cmd prompt:"demo@server:~/work$" prompt-display:inline title:Files');
    view.dispatch({ selection: { anchor: doc.indexOf('\nls') + 1 } });
    expect(sourceLines()).toEqual(initialLines);

    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    commands()[1]!.querySelector<HTMLButtonElement>('[aria-label="Copy command"]')!.click();
    expect(write).toHaveBeenLastCalledWith('ls');
    commands()[0]!.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/home/demo');
    expect(view.dom.querySelector('[data-command-session]')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('lets the user enter a command in an empty second block in the same session', () => {
    const doc = ['```bash cmd', 'ls', '```', '```bash cmd', '```'].join('\n');
    const { view } = fixture(true, doc);
    const sourceLines = () => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    expect(sourceLines().filter((text) => text === '```bash cmd')).toHaveLength(2);
    expect(sourceLines().filter((text) => text === '```')).toHaveLength(2);

    const closing = view.state.doc.line(5).from;
    view.dispatch({ selection: { anchor: closing } });
    view.dispatch(view.state.replaceSelection('pwd\n'));
    expect(sourceLines().filter((text) => text === '```bash cmd')).toHaveLength(2);
    expect([...view.contentDOM.querySelectorAll('.motto-command-line')].map((line) => line.textContent))
      .toEqual(['$ls', '$pwd']);
    expect(view.state.doc.toString()).toBe(doc.slice(0, closing) + 'pwd\n' + doc.slice(closing));
  });

  it('updates both theme background mixes for rendered and editable paired output', () => {
    const doc = 'Intro\n\n```sh cmd\npwd\n```\n```ansi expand\nresult\n```';
    const { view, updateSettings } = fixture(true, doc);
    const mix = (mode: 'light' | 'dark') => view.dom.style.getPropertyValue(`--motto-output-${mode}-mix`);
    const shade = (mode: 'light' | 'dark') => view.dom.style.getPropertyValue(`--motto-output-${mode}-shade`);
    const output = view.dom.querySelector('.motto-command-output');
    expect(output).not.toBeNull();
    expect(mix('light')).toBe('black 2%');
    expect(mix('dark')).toBe('black 5%');
    updateSettings(parseSettings({ outputBackgrounds: {
      light: { background: 'lighter', amount: 12, lightness: 15 },
      dark: { background: 'cooler', amount: 25, lightness: -15 },
    } }));
    expect(view.dom.querySelector('.motto-command-output')).toBe(output);
    expect(mix('light')).toBe('white 12%');
    expect(shade('light')).toBe('black 0%');
    expect(mix('dark')).toBe('#26adc4 25%');
    expect(shade('dark')).toBe('black 15%');

    view.dispatch({ selection: { anchor: doc.indexOf('result') } });
    const sourceLine = view.dom.querySelector('.motto-command-output-source');
    expect(sourceLine?.closest('.cm-editor')).toBe(view.dom);
    updateSettings(parseSettings({ outputBackgrounds: { dark: { background: 'custom', color: '#234567', lightness: -15 } } }));
    expect(mix('dark')).toBe('#234567 100%');
    expect(shade('dark')).toBe('black 0%');
    expect(view.dom.querySelector('.motto-command-output-source')).not.toBeNull();
  });

  it('only changes one session and resets only the output paired with edited source', () => {
    const doc = [
      'Intro', '',
      '```sh cmd fold', 'pwd', '```', '```ansi expand:1', 'first', 'second', '```',
      '```sh cmd', 'date', '```', '```ansi expand:1', 'third', 'more', '```',
      '', '```sh cmd', 'ls', '```', '```ansi expand', 'fourth', '```',
      '```sh cmd', 'id', '```',
    ].join('\n');
    const { view, mount } = fixture(true, doc);
    const split = mount().view;
    const outputs = (editor = view) => [...editor.dom.querySelectorAll('.motto-command-output code')].map((node) => node.textContent);
    expect(view.dom.querySelectorAll('.motto-session-menu')).toHaveLength(2);
    const bar = view.dom.querySelector('.motto-session-bar');
    expect(bar?.nextElementSibling?.classList.contains('motto-command-header')).toBe(true);
    chooseSession(view, 'Open all outputs');
    expect(outputs()).toEqual(['first\nsecond', 'third\nmore', 'fourth']);
    expect(view.dom.querySelector('.motto-command-output-partial')).toBeNull();
    expect(outputs(split)).toEqual(['third\nmore', 'fourth']);
    expect(view.dom.querySelector('.motto-session-bar')).toBe(bar);
    chooseSession(view, 'Reset output states');
    expect(view.dom.querySelector('.motto-command-output-partial')).not.toBeNull();
    chooseSession(view, 'Close all outputs');
    expect(outputs()).toEqual(['fourth']);

    view.dispatch({ changes: { from: 0, insert: 'Note\n\n' } });
    expect(outputs()).toEqual(['fourth']);
    const pwd = view.state.doc.toString().indexOf('pwd');
    view.dispatch({ changes: { from: pwd, to: pwd + 3, insert: 'whoami' } });
    expect(outputs()).toEqual(['first\nsecond', 'fourth']);
    expect(view.dom.querySelector('.motto-command-output-partial')).not.toBeNull();

    const third = view.state.doc.toString().indexOf('third');
    view.dispatch({ selection: { anchor: third } });
    view.dispatch(view.state.replaceSelection('edited '));
    view.dispatch(view.state.replaceSelection('again '));
    expect(view.dom.querySelector('.motto-command-output-source')?.textContent).toBe('```ansi expand:1');
    expect(outputs()).toEqual(['first\nsecond', 'fourth']);
    view.dispatch({ selection: { anchor: 0 } });
    expect(outputs()).toEqual(['first\nsecond', 'edited again third\nmore', 'fourth']);
    expect(view.dom.querySelectorAll('.motto-command-output-partial')).toHaveLength(2);
  });

  it('keeps temporary prompts on existing blocks through edits and session splits and merges', () => {
    const first = '```sh cmd user:demo prompt-display:inline\npwd\n```';
    const second = '```sh cmd user:demo prompt-display:inline\ndate\n```';
    const { view, mount } = fixture(true, `${first}\n${second}`);
    const split = mount().view;
    const prompts = (editor = view) => [...editor.dom.querySelectorAll('.motto-command-prompt')].map((node) => node.textContent);
    chooseSession(view, 'Prompt: Hide');
    expect(prompts()).toEqual(['$', '$']);
    expect(prompts(split)).toEqual(['demo$', 'demo$']);
    expect(view.state.doc.toString()).toBe(`${first}\n${second}`);
    const opening = first.indexOf('\n');
    view.dispatch({ changes: { from: 0, to: opening, insert: '```SH cmd user:demo prompt-display:inline' } });
    expect(prompts()).toEqual(['$', '$']);
    view.dispatch({ changes: { from: first.length + 1, insert: '\n' } });
    expect(view.dom.querySelector('.motto-session-menu')).toBeNull();
    expect(prompts()).toEqual(['$', '$']);
    view.dispatch({ changes: [
      { from: first.length, to: first.length + 1 },
      { from: view.state.doc.length, insert: `\n${second.replace('date', 'ls')}` },
    ] });
    expect(prompts()).toEqual(['$', '$', 'demo$']);
    chooseSession(view, 'Prompt: Header');
    expect([...view.dom.querySelectorAll('.motto-command-context')].map((node) => node.textContent))
      .toEqual(['demo', 'demo', 'demo']);
    view.dispatch({ effects: setLivePreview.of(false) });
    view.dispatch({ effects: setLivePreview.of(true) });
    expect(prompts()).toEqual(['demo$', 'demo$', 'demo$']);
  });

  it('applies the pencil to only the session fences in a single undoable Markdown change', () => {
    const first = '> ~~~sh cmd title:"Literal prompt-display:hide" user:demo prompt-display = \'hide\'';
    const second = '> ```sh command -u demo -s hide --prompt-display=hide';
    const outside = '```sh cmd user:demo prompt-display:hide\nid\n```';
    const doc = [first, '> pwd', '> ~~~', '> ```ansi', '> result', '> ```', second, '> ls', '> ```', '', outside].join('\n');
    const { view } = fixture(true, doc);
    const edits: string[] = [];
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((update) => {
      for (const transaction of update.transactions) {
        if (transaction.docChanged) edits.push(transaction.changes.invert(transaction.startState.doc).apply(transaction.newDoc).toString());
      }
    })) });
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    chooseSession(view, 'Copy all commands');
    expect(write).toHaveBeenLastCalledWith('pwd\nls');
    chooseSession(view, 'Open all outputs');
    chooseSession(view, 'Prompt: Header');
    expect(view.state.doc.toString()).toBe(doc);
    const apply = (mode: string) => {
      view.dom.querySelector<HTMLButtonElement>('.motto-session-menu')!.click();
      const prompts = Menu.active!.items.filter((item) => item.title.startsWith('Prompt: '));
      expect(prompts.filter((item) => item.checked)).toEqual([]);
      prompts.find((item) => item.title === `Prompt: ${mode}`)!.label!
        .querySelector<HTMLButtonElement>('[aria-label="Write to all grouped blocks"]')!.click();
    };
    apply('Inline');
    const inline = doc.replace("prompt-display = 'hide'", 'prompt-display:inline').replace('-s hide --prompt-display=hide', '-s inline');
    expect(view.state.doc.toString()).toBe(inline);
    expect(edits).toEqual([doc]);
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('result');
    apply('Header');
    expect(view.state.doc.toString()).toBe(inline
      .replace(/(> ~~~[^\n]+|> ```sh[^\n]+) (?:prompt-display:inline|-s inline)/g, '$1'));
    expect(edits).toEqual([doc, inline]);
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('result');
  });

  it.each([0, 1, 2])('deletes only the selected command fence and its output (session position %s)', (position) => {
    Platform.isMobile = true;
    const groups = [
      '```bash cmd\npwd\n```\n```ansi\n/work\n```  ',
      '```bash cmd\nprintf \\\n  hello\necho done\n```\n```plaintext expand\nhello\ndone\n```',
      '```bash cmd\npwd\n```\n```ansi\n/work\n```',
    ];
    const { view } = fixture(true, groups.join('\n'));
    const buttons = () => [...view.dom.querySelectorAll<HTMLButtonElement>('[aria-label="Delete command block and its output"]')];
    expect(buttons()).toHaveLength(0);
    const commandLine = groups.slice(0, position).reduce((line, group) => line + group.split('\n').length, 2);
    view.dispatch({ selection: { anchor: view.state.doc.line(commandLine).from } });
    expect(buttons()).toHaveLength(1);
    const button = buttons()[0]!;
    expect(button.closest('.cm-line')?.classList.contains('motto-command-line')).toBe(position !== 1);
    expect(button.closest('.motto-command-tools')).toBeNull();
    button.click();
    expect(view.state.doc.toString()).toBe(groups.filter((_, index) => index !== position).join('\n'));
  });

  it.each(['expand', 'expand:1'])('deletes only the %s output without pairing a following fence', (option) => {
    const command = '```bash cmd\nls\n```';
    const paired = `\`\`\`ansi ${option}\nfile\nmore\n\`\`\``;
    const unrelated = '```plaintext\nstandalone\n```';
    const { view } = fixture(true, ['Intro', '', command, paired, unrelated, '', 'Tail'].join('\n'));
    const button = view.dom.querySelector<HTMLButtonElement>('.motto-output-tools > [aria-label="Delete output only"]');
    expect(button?.previousElementSibling?.getAttribute('aria-label')).toBe('Edit source');
    expect(button?.nextElementSibling?.matches('.motto-raw-copy')).toBe(true);
    button!.click();
    expect(view.state.doc.toString()).toBe(['Intro', '', command, '', unrelated, '', 'Tail'].join('\n'));
    expect(view.dom.querySelector('.motto-output-toggle, .motto-command-output')).toBeNull();
  });

  it('previews only the command and paired output or only the output when hovering its delete control', () => {
    const doc = 'Intro\n\n```sh cmd multi\nls\npwd\n```\n```ansi expand:1\nfile\nmore\n```\n```sh cmd\nid\n```';
    const { view } = fixture(true, doc);
    const commandDelete = view.dom.querySelector<HTMLButtonElement>('.motto-command-delete')!;
    const outputDelete = view.dom.querySelector<HTMLButtonElement>('[aria-label="Delete output only"]')!;
    const output = view.dom.querySelector('.motto-command-output')!;
    const highlighted = () => [...view.contentDOM.querySelectorAll(':scope > .motto-delete-preview')];
    const over = (target: Element, pointerType: string) => target.dispatchEvent(new PointerEvent('pointerover', {
      bubbles: true, pointerType,
    }));
    const leave = (target: Element, relatedTarget: Element | null = null) => target.dispatchEvent(new PointerEvent('pointerout', {
      bubbles: true, pointerType: 'mouse', relatedTarget,
    }));
    over(commandDelete, 'touch');
    expect(highlighted()).toEqual([]);
    const icon = commandDelete.querySelector('svg')!;
    over(icon, 'mouse');
    expect(highlighted().map((line) => line === output ? line : line.textContent))
      .toEqual(['```sh cmd multi', '$ls', '$pwd', '```', output]);
    leave(icon, commandDelete);
    expect(highlighted()).toContain(commandDelete.parentElement);
    leave(commandDelete, outputDelete);
    expect(highlighted()).toEqual([output]);
    leave(outputDelete);
    expect(highlighted()).toEqual([]);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('previews a folded command header and keeps closed or neighboring blocks hidden and untinted', () => {
    const doc = '```sh cmd fold\npwd\n```\n```ansi expand\noutput\n```\n```sh cmd\nid\n```';
    const { view } = fixture(true, doc);
    const header = view.dom.querySelector('.motto-command-header')!;
    const button = header.querySelector('.motto-command-delete')!;
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    expect([...view.contentDOM.querySelectorAll('.motto-delete-preview')]).toEqual([header]);
    expect(view.dom.querySelector('.motto-command-output')).toBeNull();
    button.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
    expect(view.dom.querySelector('.motto-delete-preview')).toBeNull();
  });

  it.each([
    ['```bash cmd\n```', '.motto-command-start', 3],
    ['```bash cmd\n```\n```ansi\n/work\n```', '.motto-command-start', 3],
    ['```bash cmd\n\n```\n```ansi\n/work\n```', '.cm-line.motto-command-line', 4],
    ['```bash cmd fold\npwd\n```\n```ansi\n/work\n```', '.cm-line.motto-command-line', 4],
  ] as const)('allows removing an empty or previously folded command block only once editing it', (doc, anchor, line) => {
    Platform.isMobile = true;
    const { view } = fixture(true, `Intro\n\n${doc}\n\nTail\n`);
    const button = () => view.dom.querySelector<HTMLButtonElement>('[aria-label="Delete command block and its output"]');
    expect(button()).toBeNull();
    view.dispatch({ selection: { anchor: view.state.doc.line(line).to } });
    expect(button()?.closest('.cm-line')?.matches(anchor)).toBe(true);
    button()!.click();
    expect(view.state.doc.toString()).toBe('Intro\n\n\nTail\n');
  });

  it('does not offer deletion for unclosed fences or in source mode', () => {
    const unfinished = fixture(true, '```bash cmd\nls\n```\n```ansi expand\nincomplete');
    unfinished.view.dispatch({ selection: { anchor: unfinished.view.state.doc.line(2).from } });
    expect(unfinished.view.dom.querySelector('.motto-command-output')).not.toBeNull();
    expect(unfinished.view.dom.querySelector('.motto-terminal-delete')).toBeNull();
    const sourceMode = fixture(false, '```bash cmd\nls\n```\n```ansi expand\nfile\n```');
    expect(sourceMode.view.dom.querySelector('.motto-terminal-delete')).toBeNull();
  });

  it.each([true, false])('places deletion beside the active inline prompt as gutter space changes (mobile=%s)', async (mobile) => {
    Platform.isMobile = mobile;
    const { view } = fixture(true, 'Intro\n\n```sh cmd user:demo prompt-display:inline\npwd\n```');
    const row = view.contentDOM.querySelector<HTMLElement>('.motto-command-line')!;
    const prompt = row.querySelector<HTMLButtonElement>('.motto-command-marker > button.motto-command-prompt')!;
    const button = () => row.querySelector<HTMLButtonElement>(':scope > .motto-command-delete');
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(130, 80, 250, 28));
    let paneLeft = 100;
    vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockImplementation(() => new DOMRect(paneLeft, 50, 300, 300));
    const measure = () => new Promise<void>((resolve) => {
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      view.requestMeasure({ read: () => undefined, write: () => { resolve(); } });
    });
    const initialButton = button();
    expect(initialButton === null).toBe(mobile);
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from } });
    expect(row.querySelector('.motto-command-marker > .motto-command-prompt')).toBe(prompt);
    expect(prompt.textContent).toBe('demo$');
    await measure();
    expect(button()?.classList.contains('motto-delete-outside')).toBe(true);
    for (const space of [29, 20, 19]) {
      paneLeft = 130 - space;
      await measure();
      expect(button()?.classList.contains('motto-delete-outside')).toBe(false);
      expect(button()?.classList.contains('motto-delete-compact')).toBe(mobile && space >= 20);
    }
    const wasWrapped = row.classList.contains('motto-command-wrap');
    prompt.click();
    expect(row.classList.contains(wasWrapped ? 'motto-command-nowrap' : 'motto-command-wrap')).toBe(true);
    view.dispatch({ selection: { anchor: 0 } });
    expect(button()).toBe(initialButton);
    expect(row.querySelector('.motto-command-marker > .motto-command-prompt')).toBe(prompt);
  });

  it('positions desktop delete targets for expanded, empty, and folded blocks without a caret in them', async () => {
    const first = '```sh cmd\npwd\n```';
    const empty = '```sh cmd\n```\n```ansi\nlogout\n```';
    const folded = '```sh cmd fold\nls\n```\n```ansi\nfile\n```';
    const { view } = fixture(true, ['Intro', first, empty, folded].join('\n\n'));
    const buttons = [...view.contentDOM.querySelectorAll<HTMLButtonElement>('.motto-command-delete')];
    expect(buttons.map((button) => button.parentElement?.matches('.cm-line, .motto-command-empty-line, .motto-command-header')))
      .toEqual([true, true, true]);
    expect(buttons[1]?.parentElement?.matches('.motto-command-empty-line')).toBe(true);
    expect(buttons[2]?.parentElement?.matches('.motto-command-header')).toBe(true);
    vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 500, 300));
    for (const [index, button] of buttons.entries()) {
      vi.spyOn(button.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(index === 1 ? 120 : 140, 80, 250, 28));
    }
    await new Promise<void>((resolve) => {
      view.scrollDOM.dispatchEvent(new Event('scroll'));
      view.requestMeasure({ read: () => undefined, write: () => { resolve(); } });
    });
    expect(buttons.map((button) => button.classList.contains('motto-delete-outside'))).toEqual([true, false, true]);
    buttons[2]!.click();
    expect(view.state.doc.toString().trimEnd()).toBe(['Intro', first, empty].join('\n\n'));
  });

  it('reveals the desktop gutter target only for the block with the editing caret', () => {
    const doc = 'Intro\n\n```sh cmd multi\nls\npwd\n```\n```ansi\n/work\n```\n\n```sh cmd\nid\n```';
    const { view } = fixture(true, doc);
    const [first, second] = view.contentDOM.querySelectorAll('.motto-command-delete');
    const active = () => [...view.contentDOM.querySelectorAll('.motto-command-delete-editing > .motto-command-delete')];
    const moveTo = (text: string) => view.dispatch({ selection: { anchor: doc.indexOf(text) } });
    expect(active()).toEqual([]);
    moveTo('pwd');
    expect(active()).toEqual([first]);
    moveTo('/work');
    expect(active()).toEqual([]);
    moveTo('id');
    expect(active()).toEqual([second]);
    moveTo('Intro');
    expect(active()).toEqual([]);
  });

  it('keeps the session menu outside clipped editor content until the gutter is too narrow', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8') + `
      .markdown-source-view.mod-cm6 .cm-content > [contenteditable="false"] {
        display: block;
        overflow: hidden;
        contain: paint;
      }
      .markdown-source-view.mod-cm6 .cm-content { overflow-x: clip; }
    `;
    document.head.append(style);
    try {
      const { view, updateSettings } = fixture(true, '```bash cmd\npwd\n```\n```bash cmd\nls\n```\n```ansi expand\noutput\n```\n```bash cmd fold\nid\n```');
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const [first, second] = [...view.contentDOM.querySelectorAll('.motto-command-line')];
      let paneWidth = 550;
      const clientWidth = (element: HTMLElement, width: () => number) => {
        Object.defineProperty(element, 'clientWidth', { configurable: true, get: width });
      };
      clientWidth(view.scrollDOM, () => paneWidth);
      clientWidth(view.contentDOM, () => 460);
      clientWidth(document.documentElement, () => 1000);
      vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockImplementation(() => new DOMRect(100, 50, paneWidth, 300));
      vi.spyOn(view.contentDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(140, 50, 460, 300));
      const rect = HTMLElement.prototype.getBoundingClientRect;
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return this.matches('.motto-session-bar') ? new DOMRect(140, 80 - view.scrollDOM.scrollTop, 460, 42) : rect.call(this);
      });
      const measure = () => new Promise<void>((resolve) => {
        view.scrollDOM.dispatchEvent(new Event('scroll'));
        view.requestMeasure({ read: () => undefined, write: () => { resolve(); } });
      });
      const bar = () => view.dom.querySelector<HTMLElement>('.motto-session-bar')!;
      const placement = () => bar().classList.contains('motto-session-menu-side');
      await measure();
      expect(placement()).toBe(true);
      expect(getComputedStyle(bar()).blockSize).toBe('0');
      const menu = view.scrollDOM.querySelector<HTMLButtonElement>(':scope > .motto-session-gutter .motto-session-menu')!;
      expect(menu.parentElement!.style.left).toBe('506px');
      expect(menu.parentElement!.style.top).toBe('31px');
      expect(getComputedStyle(menu.previousElementSibling!).display).toBe('none');
      view.scrollDOM.scrollTop = 20;
      await measure();
      expect(menu.parentElement!.style.top).toBe('31px');
      view.dispatch({
        effects: StateEffect.appendConfig.of(highlightActiveLine()),
        selection: { anchor: view.state.doc.line(2).from },
      });
      expect(first!.classList.contains('cm-activeLine')).toBe(true);
      expect(placement()).toBe(true);
      expect(getComputedStyle(first!).paddingInlineStart).toBe(getComputedStyle(second!).paddingInlineStart);
      paneWidth = 546;
      await measure();
      expect(placement()).toBe(true);
      menu.focus();
      updateSettings(parseSettings({ sessionMenuColors: { light: { background: 'error' }, dark: { stroke: '#c04a72' } } }));
      expect(view.scrollDOM.querySelector(':scope > .motto-session-gutter .motto-session-menu')).toBe(menu);
      expect(menu.style.getPropertyValue('--motto-session-menu-light-background')).toBe('var(--text-error)');
      expect(menu.style.getPropertyValue('--motto-session-menu-dark-stroke')).toBe('#c04a72');
      paneWidth = 543;
      await measure();
      expect(placement()).toBe(false);
      expect(bar().querySelector('.motto-session-menu')).toBe(menu);
      expect(document.activeElement).toBe(menu);
      expect(getComputedStyle(bar()).display).toBe('flex');
      expect(getComputedStyle(bar()).justifyContent).toBe('flex-end');
      paneWidth = 546;
      await measure();
      expect(placement()).toBe(false);
      paneWidth = 548;
      await measure();
      expect(placement()).toBe(true);
      expect(menu.parentElement?.parentElement).toBe(view.scrollDOM);
      const above = { ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' } as const;
      updateSettings(above);
      await measure();
      expect(placement()).toBe(false);
      expect(view.scrollDOM.querySelector('.motto-session-gutter')).toBeNull();
      expect(bar().querySelector('.motto-session-menu')).not.toBeNull();
      expect(getComputedStyle(bar()).justifyContent).toBe('flex-end');
      expect(bar().querySelector<HTMLElement>('.motto-session-shortcuts')?.hidden).toBe(false);
      const label = bar().querySelector('.motto-session-label')!;
      updateSettings({ ...above, sessionLabel: 'Terminal history' });
      expect(label.textContent).toBe('Terminal history');
      paneWidth = 543;
      await measure();
      expect(placement()).toBe(false);
    } finally {
      Reflect.deleteProperty(document.documentElement, 'clientWidth');
      style.remove();
    }
  });

  it('offers bulk output shortcuts above the block and keeps prompt choices in the session menu', () => {
    const doc = [
      '```sh cmd multi user:demo prompt-display:inline', 'ls', 'pwd', '```', '```ansi', 'one', '```',
      '```sh cmd user:demo prompt-display:inline', 'id', '```', '```ansi', 'two', '```',
    ].join('\n');
    const { view, updateSettings } = fixture(true, doc, { ...DEFAULT_SETTINGS, sessionMenuDisplay: 'above' });
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    const bar = view.contentDOM.querySelector('.motto-session-bar')!;
    expect(bar.querySelector('.motto-session-count')?.textContent).toBe('3 commands');
    const shortcuts = bar.querySelector('.motto-session-shortcuts')!;
    expect([...shortcuts.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')))
      .toEqual(['Open all outputs', 'Close all outputs']);
    const trigger = bar.querySelector<HTMLButtonElement>('.motto-session-menu')!;
    expect(shortcuts.nextElementSibling).toBe(trigger);
    expect(trigger.querySelector('svg path')?.getAttribute('d')).toBe('M4 8.5h16 M4 15.5h16');
    const open = shortcuts.querySelector<HTMLButtonElement>('button[aria-label="Open all outputs"]')!;
    const close = shortcuts.querySelector<HTMLButtonElement>('button[aria-label="Close all outputs"]')!;
    expect(open.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('chevrons-up-down');
    open.focus();
    const settings = parseSettings({
      sessionMenuDisplay: 'above',
      sessionOutputToggleIcons: { light: 'book', dark: 'hippo' },
    });
    updateSettings(settings);
    expect(document.activeElement).toBe(open);
    expect(open.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('book-open');
    expect(close.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('book');
    expect(open.querySelector('.motto-output-icon-dark .motto-output-hippo-flipped')).not.toBeNull();
    expect(close.querySelector('.motto-output-icon-dark .motto-output-hippo:not(.motto-output-hippo-flipped)')).not.toBeNull();
    updateSettings({
      ...settings, outputToggleStyles: {
        ...settings.outputToggleStyles, light: { ...settings.outputToggleStyles.light, icon: 'monitor', reverseIcons: true },
      },
    });
    expect(bar.querySelector('button[aria-label="Open all outputs"]')).toBe(open);
    expect(open.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('book-open');
    expect(view.contentDOM.querySelector('.motto-output-toggle .motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('monitor-off');
    open.click();
    expect([...view.contentDOM.querySelectorAll('.motto-command-output code')].map((el) => el.textContent)).toEqual(['one', 'two']);
    close.click();
    expect(view.contentDOM.querySelector('.motto-command-output')).toBeNull();
    trigger.click();
    const items = Menu.active!.items.map(({ title }) => title);
    const promptIndex = items.indexOf('Prompt: Hide');
    expect(promptIndex).toBeGreaterThanOrEqual(0);
    expect(items.slice(promptIndex, promptIndex + 5))
      .toEqual(['Prompt: Hide', 'Prompt: Inline', 'Prompt: Header', 'Wrap all commands', 'Unwrap all commands']);
    Menu.active!.choose('Prompt: Hide');
    expect(view.contentDOM.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('wraps and unwraps a single session, including continuations and folded command rows', () => {
    const doc = [
      'Intro', '',
      '```sh cmd multi', 'printf \\', '  hello', 'pwd', '```', '```ansi expand', 'paired output', '```',
      '```sh cmd fold', 'ls', '```',
      '',
      '```sh cmd', 'whoami', '```', '```sh cmd', 'id', '```',
    ].join('\n');
    const { view } = fixture(true, doc);
    const lines = (className: string) => [...view.contentDOM.querySelectorAll(`.motto-command-line.${className}`)]
      .map((line) => line.textContent?.trim().replace(/^\$\s*/, ''));
    chooseSession(view, 'Wrap all commands');
    expect(lines('motto-command-wrap')).toEqual(['printf \\', 'hello', 'pwd']);
    const fold = view.contentDOM.querySelector<HTMLButtonElement>('.motto-header-toggle[aria-expanded="false"]')!;
    fold.click();
    expect(lines('motto-command-wrap')).toEqual(['printf \\', 'hello', 'pwd', 'ls']);
    chooseSession(view, 'Unwrap all commands');
    expect(lines('motto-command-wrap')).toEqual([]);
    expect(lines('motto-command-nowrap')).toEqual(['printf \\', 'hello', 'pwd', 'ls']);
    view.contentDOM.querySelector<HTMLButtonElement>('.motto-command-prompt[aria-label="Toggle command wrapping"]')!.click();
    expect(lines('motto-command-wrap')).toEqual(['printf \\', 'hello']);
    expect(view.contentDOM.querySelector('.motto-command-output code')?.textContent).toBe('paired output');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('reserves inline prompt space only in inline mode and updates the tooltip when metadata changes', async () => {
    const doc = '```powershell cmd cwd:"C:/a/very/long/directory" prompt-display:hide\nGet-Location\n```';
    const { view } = fixture(true, doc);
    const prompt = () => view.dom.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    const hoverText = () => prompt().querySelector('.motto-command-prompt-symbol')?.getAttribute('aria-label');
    const promptWidth = () => prompt().closest<HTMLElement>('.cm-line')!.style.getPropertyValue('--motto-command-prompt-width');
    expect(prompt().textContent).toBe('>');
    expect(hoverText()).toBe('C:/a/very/long/directory>');
    expect(promptWidth()).toBe('');
    expect(view.dom.querySelector('.motto-header')).toBeNull();

    const changedPath = doc.indexOf('directory');
    view.dispatch({ changes: { from: changedPath, to: changedPath + 'directory'.length, insert: 'elsewhere' } });
    expect(hoverText()).toBe('C:/a/very/long/elsewhere>');
    const mode = view.state.doc.toString().indexOf('hide');
    view.dispatch({ changes: { from: mode, to: mode + 'hide'.length, insert: 'inline' } });
    expect(prompt().querySelector('.motto-command-prompt-context')?.textContent).toBe('C:/a/very/long/elsewhere');
    expect(prompt().querySelector('.motto-command-prompt-content')?.getAttribute('aria-label')).toBe('C:/a/very/long/elsewhere>');
    expect(promptWidth()).toMatch(/^var\(--motto-inline-prompt-width-\d+\)$/);
    const ruler = view.contentDOM.querySelector<HTMLElement>('[data-motto-prompt-width]')!;
    expect(ruler.dataset.context).toBe('C:/a/very/long/elsewhere');
    expect(ruler.dataset.symbol).toBe('>');
    ruler.style.width = '200.015625px';
    await vi.waitFor(() => {
      expect(view.scrollDOM.style.getPropertyValue(ruler.dataset.mottoPromptWidth!)).toBe('201px');
    });
    view.dispatch({ changes: { from: mode, to: mode + 'inline'.length, insert: 'hide' } });
    expect(promptWidth()).toBe('');
    await vi.waitFor(() => {
      expect(view.scrollDOM.style.getPropertyValue(ruler.dataset.mottoPromptWidth!)).toBe('');
    });
  });

  it('keeps continuation lines and empty commands in the same inline prompt layout', async () => {
    const doc = [
      'Intro', '', '```sh cmd prompt:"dev@server:~$" prompt-display:inline',
      'printf \\', '  test', '```',
      '```sh cmd prompt:"dev@server:~/work$" prompt-display:inline', '```',
      '```plaintext', 'logout', '```',
    ].join('\n');
    const { view } = fixture(true, doc);
    const [start, continuation, empty] = view.contentDOM.querySelectorAll<HTMLElement>('.motto-command-line');
    expect(start?.querySelector('.motto-command-prompt')?.textContent).toBe('dev@server:~$');
    expect(continuation?.querySelector('.motto-command-prompt')).toBeNull();
    expect(empty?.querySelector('.motto-command-prompt')?.textContent).toBe('dev@server:~/work$');
    const setWidth = (line: HTMLElement, width: string) => {
      const ruler = line.querySelector<HTMLElement>('[data-motto-prompt-width]')!;
      ruler.style.width = width;
      return ruler.dataset.mottoPromptWidth!;
    };
    const property = setWidth(start!, '112.25px');
    expect(setWidth(continuation!, '112.25px')).toBe(property);
    const emptyProperty = setWidth(empty!, '160px');
    expect(emptyProperty).not.toBe(property);
    await vi.waitFor(() => {
      expect(view.scrollDOM.style.getPropertyValue(property)).toBe('113px');
      expect(view.scrollDOM.style.getPropertyValue(emptyProperty)).toBe('160px');
    });
  });

  it('updates prompt colors when field metadata changes without changing the displayed text', () => {
    const literal = 'pmt:"dev@server:repo$"';
    const doc = `\`\`\`sh cmd ${literal} prompt-display:inline\npwd\n\`\`\``;
    const { view } = fixture(true, doc);
    const context = () => view.contentDOM.querySelector('.motto-command-prompt-context')!;
    expect(context().textContent).toBe('dev@server:repo');
    expect(context().children).toHaveLength(0);

    const from = doc.indexOf(literal);
    view.dispatch({ changes: { from, to: from + literal.length, insert: 'user:dev host:server cwd:repo' } });
    expect(context().textContent).toBe('dev@server:repo');
    expect(context().querySelector('.motto-command-prompt-user')?.textContent).toBe('dev');
    expect(context().querySelector('.motto-command-prompt-host')?.textContent).toBe('server');
    expect(context().querySelector('.motto-command-prompt-cwd')?.textContent).toBe('repo');
  });

  it('updates the inline prompt palette without replacing the Live Preview prompt', () => {
    const { view, updateSettings } = fixture(true, '```sh cmd user:dev prompt-display:inline\npwd\n```');
    const field = view.dom.querySelector('.motto-command-prompt-user')!;
    expect(field.closest('.motto-color-inline-prompts-light.motto-color-inline-prompts-dark')).toBe(view.dom);

    updateSettings({ ...DEFAULT_SETTINGS, colorInlinePrompts: { light: false, dark: true } });
    expect(view.dom.querySelector('.motto-command-prompt-user')).toBe(field);
    expect(field.closest('.motto-color-inline-prompts-light')).toBeNull();
    expect(field.closest('.motto-color-inline-prompts-dark')).toBe(view.dom);

    updateSettings({ ...DEFAULT_SETTINGS, colorInlinePrompts: { light: true, dark: false } });
    expect(field.closest('.motto-color-inline-prompts-light')).toBe(view.dom);
    expect(field.closest('.motto-color-inline-prompts-dark')).toBeNull();
  });

  it('still folds blocks and toggles output on older CodeMirror hosts without scrollSnapshot', () => {
    const doc = 'Intro\n\n```js fold\nrun()\n```\n\n```sh\npwd\n```\n```plaintext\n/work\n```';
    const { view } = fixture(true, doc);
    Object.defineProperty(view, 'scrollSnapshot', { value: undefined });
    const header = view.dom.querySelector<HTMLElement>('.motto-header')!;
    const toggle = () => view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();

    header.click();
    expect(header.dataset.foldState).toBe('expanded');
    toggle();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/work');
    toggle();
    expect(view.dom.querySelector('.motto-command-output')).toBeNull();
    header.click();
    expect(header.dataset.foldState).toBe('folded');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('changes headed bodies and paired outputs independently in the active Live Preview editor', () => {
    const doc = [
      'Intro', '```js fold\nfolded()\n```', '```js title:Default\none()\ntwo()\n```',
      '```js\nheaderless()\n```', '```js fold exclude\nexcluded()\n```',
      '```sh expand:1\npwd\nls\n```\n```ansi expand:1\n/work\nfile\n```',
      '```sh\nuname\n```\n```plaintext\nLinux\n```',
    ].join('\n\n');
    const { view, editor, headers, mount } = fixture(true, doc, {
      ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1,
    });
    const other = mount();
    const sourceEditor = mount(false);
    const states = (pane = view) => [...pane.dom.querySelectorAll<HTMLElement>('.motto-header')]
      .map((header) => header.dataset.foldState);
    const outputs = () => [...view.dom.querySelectorAll('.motto-command-output code')].map((code) => code.textContent);
    view.dispatch({ selection: { anchor: doc.indexOf('two()') } });
    expect(headers.setNoteFolds(editor, 'fold-blocks', true)).toBe(true);
    expect(states()).toEqual(['folded', 'expanded', 'partial']);
    expect(headers.setNoteFolds(sourceEditor.editor, 'open-outputs', false)).toBe(false);
    expect(states(sourceEditor.view)).toEqual([]);
    headers.setNoteFolds(editor, 'fold-blocks', false);
    expect(states()).toEqual(['folded', 'folded', 'folded']);
    expect(view.state.selection.main.head).toBe(doc.indexOf('```js title:Default'));
    expect(view.dom.textContent).toContain('headerless()');
    expect(view.dom.textContent).toContain('excluded()');
    expect(outputs()).toEqual([]);

    headers.setNoteFolds(editor, 'expand-blocks', false);
    expect(states()).toEqual(['expanded', 'expanded', 'expanded']);
    expect(outputs()).toEqual(['/work\nfile']);
    expect(view.dom.querySelector('.motto-command-output .motto-partial-codeblock')).not.toBeNull();
    headers.setNoteFolds(editor, 'fold-blocks', false);
    headers.setNoteFolds(editor, 'open-outputs', false);
    expect(states()).toEqual(['folded', 'folded', 'expanded']);
    expect(outputs()).toEqual(['/work\nfile', 'Linux']);
    expect(view.dom.querySelector('.motto-command-output .motto-partial-codeblock')).toBeNull();
    const cursor = doc.indexOf('Linux');
    view.dispatch({ selection: { anchor: cursor } });
    headers.setNoteFolds(editor, 'open-outputs', false);
    expect(view.state.selection.main.head).toBe(cursor);
    headers.setNoteFolds(editor, 'close-outputs', false);
    expect(view.state.selection.main.head).toBe(doc.indexOf('```sh\nuname'));
    expect(states()).toEqual(['folded', 'folded', 'expanded']);
    expect(outputs()).toEqual([]);

    headers.setNoteFolds(editor, 'reset-folds', false);
    expect(states()).toEqual(['folded', 'partial', 'partial']);
    expect(outputs()).toEqual([]);
    headers.setNoteFolds(editor, 'expand-blocks', false);
    expect(outputs()).toEqual(['/work\nfile']);
    expect(view.dom.querySelector('.motto-command-output .motto-partial-codeblock')).not.toBeNull();
    expect(states(other.view)).toEqual(['folded', 'partial', 'partial']);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('restores a partial output default even when the editor selection is inside that output', () => {
    const doc = 'Intro\n\n```sh\npwd\n```\n```ansi expand:1\nfirst\nsecond\n```';
    const { view, editor, headers } = fixture(true, doc);
    view.dispatch({ selection: { anchor: doc.indexOf('second') } });
    expect(view.dom.querySelector('.motto-command-output-source')).not.toBeNull();
    headers.setNoteFolds(editor, 'reset-folds', false);
    expect(view.dom.querySelector('.motto-command-output-source')).toBeNull();
    expect(view.dom.querySelector('.motto-command-output .motto-partial-codeblock')).not.toBeNull();
    expect(view.state.selection.main.head).toBe(doc.indexOf('```sh'));
  });

  it('updates configured command languages without requiring them in the general include list', () => {
    const doc = 'Intro\n\n```dash\npwd\n```\n```ansi expand\n/work\n```';
    const { view, updateSettings } = fixture(true, doc);
    const prompt = () => view.dom.querySelector('.motto-command-prompt');
    const output = () => view.dom.querySelector('.motto-command-output');
    expect(prompt()).toBeNull();
    const settings = parseSettings({ commandLanguages: ['dash'], languageIncludeList: ['ansi'] });
    updateSettings(settings);
    expect(prompt()?.textContent).toBe('$');
    expect(output()?.querySelector('code')?.textContent).toBe('/work');
    updateSettings({ ...settings, languageExcludeList: ['dash'] });
    expect(prompt()).toBeNull();
    expect(output()).toBeNull();
    updateSettings(settings);
    expect(output()).not.toBeNull();
    updateSettings({ ...settings, commandLanguages: [] });
    expect(prompt()).toBeNull();
    expect(output()).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('only uses a configured ANSI fence as a command when it meets the activation conditions', () => {
    const doc = 'Intro\n\n```ansi cmd title:Command\nrun\n```\n\n```ansi\noutput\n```';
    const settings = parseSettings({ commandLanguages: ['ansi'] });
    const { view } = fixture(true, doc, settings);
    expect(view.dom.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(view.dom.querySelector('.motto-command-header .motto-language-icon')?.getAttribute('src')).toBe(ansiIcon);
    expect([...view.dom.querySelectorAll('.motto-ansi-standalone code')].map((code) => code.textContent))
      .toEqual(['output']);
  });

  it('hides multiline prompt prefixes in preview but reveals all of them during source editing', () => {
    const raw = 'if true\n>   echo ok\n> fi';
    const doc = `Intro\n\n\`\`\`sh cmd\n${raw}\n\`\`\``;
    const { view } = fixture(true, doc);
    const rows = () => [...view.contentDOM.querySelectorAll('.motto-command-line')].map((line) => line.textContent);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(rows()[1]).toBe('  echo ok');
    expect(view.dom.querySelectorAll('.motto-command-copy')).toHaveLength(1);
    view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('if true\n  echo ok\nfi');
    view.dispatch({ selection: { anchor: doc.indexOf('echo') } });
    expect(rows()).toEqual([]);
    expect([...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent))
      .toEqual(['Intro', '', '```sh cmd', 'if true', '>   echo ok', '> fi', '```']);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('keeps prompts and continuation rows in place while editing a multi-command block', () => {
    const body = 'pwd\nprintf \\\n  "hello"\nwhoami';
    const doc = `Intro\n\n\`\`\`sh cmd multi\n${body}\n\`\`\`\n\`\`\`sh cmd\ndate\n\`\`\``;
    const { view } = fixture(true, doc);
    const commandRows = () => [...view.contentDOM.querySelectorAll('.motto-command-line')].map((line) => line.textContent);
    expect(commandRows()).toEqual(['$pwd', '$printf \\', '  "hello"', '$whoami', '$date']);
    const prompts = () => [...view.contentDOM.querySelectorAll('.motto-command-prompt')];
    const before = prompts();
    const from = doc.indexOf('hello');
    view.dispatch({ selection: { anchor: from } });
    expect(prompts()[1]).toBe(before[1]);
    expect(commandRows()).toEqual(['$pwd', '$printf \\', '  "hello"', '$whoami', '$date']);
    view.dispatch({ changes: { from, to: from + 'hello'.length, insert: 'world' } });
    view.dispatch({ selection: { anchor: doc.indexOf('pwd') } });
    expect(prompts()[0]).toBe(before[0]);
    expect(commandRows()).toEqual(['$pwd', '$printf \\', '  "world"', '$whoami', '$date']);
    expect(view.state.doc.toString()).toBe(doc.replace('hello', 'world'));
  });

  it('keeps a partial multi-command preview folded until the selection reaches hidden commands', () => {
    const body = 'pwd\nls\nwhoami';
    const doc = `Intro\n\n\`\`\`sh cmd multi expand:2\n${body}\n\`\`\``;
    const { view } = fixture(true, doc);
    const commandRows = () => [...view.contentDOM.querySelectorAll('.motto-command-line')].map((line) => line.textContent);
    const footer = () => view.contentDOM.querySelector('.motto-expand-footer');
    view.dispatch({ selection: { anchor: doc.indexOf('pwd') } });
    expect(commandRows()).toEqual(['$pwd', '$ls']);
    expect(footer()).not.toBeNull();
    const selectAll = new KeyboardEvent('keydown', { key: 'a', ctrlKey: true });
    expect(runScopeHandlers(view, selectAll, 'editor')).toBe(true);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(body);
    expect(commandRows()).toEqual(['$pwd', '$ls', '$whoami']);
    expect(footer()).toBeNull();
  });

  it.each([false, true])('keeps the Command Block background through the closing fence after Show all (mobile=%s)', (mobile) => {
    Platform.isMobile = mobile;
    const doc = 'Intro\n\n```sh cmd -p sato@localhost:/home/sato$ title:test -m expand:3\nls\nls\npwd\ntest\nsss\n```\n\nAfter';
    const { view } = fixture(true, doc);
    const rows = () => [...view.contentDOM.querySelectorAll('.motto-command-line')].map((row) => row.textContent);
    const background = () => [...view.contentDOM.querySelectorAll('.HyperMD-codeblock-bg')].map((line) => line.textContent);
    const closing = () => view.contentDOM.querySelector('.HyperMD-codeblock-end-bg');
    const selection = view.state.selection;
    expect(rows()).toEqual(['$ls', '$ls', '$pwd']);
    expect(closing()).toBeNull();
    view.contentDOM.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(rows()).toEqual(['$ls', '$ls', '$pwd', '$test', '$sss']);
    expect(background()).toEqual([...rows(), '```']);
    expect(closing()?.textContent).toBe('```');
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('shows a prompt at the cursor immediately after inserting an empty command line', () => {
    const doc = 'Intro\n\n```sh cmd multi\npwd\n```';
    const { view } = fixture(true, doc);
    const rows = () => [...view.contentDOM.querySelectorAll('.motto-command-line')];
    view.dispatch({ selection: { anchor: doc.indexOf('pwd') + 'pwd'.length } });
    view.dispatch(view.state.replaceSelection('\n'));
    const draft = view.state.doc.line(5);
    expect(rows().map((row) => row.textContent)).toEqual(['$pwd', '$']);
    expect(view.state.selection.main.head).toBe(draft.from);
    expect(view.posAtDOM(rows()[1]!.querySelector('.motto-command-prompt')!)).toBe(draft.from);
    view.dispatch({ selection: { anchor: 0 } });
    expect(rows()[1]?.querySelector('.motto-command-prompt')).toBeNull();
    view.dispatch({ selection: { anchor: draft.from } });
    view.dispatch(view.state.replaceSelection('ls'));
    expect(rows().map((row) => row.textContent)).toEqual(['$pwd', '$ls']);
    expect(view.state.doc.toString()).toBe(doc.replace('pwd', 'pwd\nls'));
  });

  it('does not insert an extra prompt when the new line continues a command', () => {
    const doc = 'Intro\n\n```powershell cmd multi\nGet-ChildItem `\n```';
    const { view } = fixture(true, doc);
    view.dispatch({ selection: { anchor: view.state.doc.line(4).to } });
    view.dispatch(view.state.replaceSelection('\n'));
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(view.contentDOM.querySelectorAll('.motto-command-prompt')).toHaveLength(1);
    view.dispatch(view.state.replaceSelection('  -Force'));
    expect([...view.contentDOM.querySelectorAll('.motto-command-line')].map((row) => row.textContent))
      .toEqual(['>Get-ChildItem `', '  -Force']);
  });

  it('refreshes visible continuations and all command copy actions when continuation settings change', () => {
    const body = 'first\nmore>   second';
    const doc = `Intro\n\n\`\`\`sh cmd title:Demo\n${body}\n\`\`\`\n\`\`\`sh cmd\nnext\n\`\`\``;
    const settings = { ...DEFAULT_SETTINGS, showHeaderCopyButton: true };
    const { view, updateSettings } = fixture(true, doc, settings);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const continuation = () => view.contentDOM.querySelectorAll('.motto-command-line')[1]?.textContent;
    expect(continuation()).toBe('more>   second');
    updateSettings({ ...settings, terminalContinuationPatterns: [{ id: 'custom-1', source: '^more> ', enabled: true }] });
    expect(continuation()).toBe('  second');
    view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('first\n  second');
    view.dom.querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('first\n  second');
    chooseSession(view, 'Copy all commands');
    expect(write).toHaveBeenLastCalledWith('first\n  second\nnext');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each([
    ['text', 'line one\n\nline three\nline four'],
    ['json', '{\n  "ok": true,\n  "count": 2\n}'],
    ['xml', '<result>\n  <value>2</value>\n  <empty />\n</result>'],
  ])('previews, copies and edits configured %s output without changing other source', async (language, text) => {
    const doc = `Intro\n\n\`\`\`sh title:Command\ncat result\n\`\`\`\n\`\`\`${language} expand:2\n${text}\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelector('.motto-output-toggle')).toBeNull();
    const settings = parseSettings({ outputLanguages: ['ansi', language] });
    updateSettings(settings);
    const output = () => view.dom.querySelector<HTMLElement>('.motto-command-output')!;
    expect(output().querySelector('code')?.classList.contains(`language-${language}`)).toBe(true);
    expect(output().querySelector('code')?.textContent).toBe(text);
    expect(output().querySelector('.motto-partial-codeblock')).not.toBeNull();
    output().querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(text);
    output().querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(output().querySelector('.motto-partial-codeblock')).toBeNull();
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(output()).toBeNull();
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    output().querySelector<HTMLButtonElement>('[aria-label="Edit source"]')!.click();
    expect(view.dom.querySelector('.motto-command-output-source')).not.toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
    view.dispatch({ changes: { from: doc.indexOf(text), insert: 'X' } });
    view.dispatch({ selection: { anchor: 0 } });
    await vi.waitFor(() => { expect(output().querySelector('code')?.textContent).toBe(`X${text}`); });
    updateSettings(DEFAULT_SETTINGS);
    expect(view.dom.querySelector('.motto-output-toggle, .motto-command-output')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc.replace(text, `X${text}`));
    updateSettings(settings);
    expect(output().querySelector('.motto-partial-codeblock')).not.toBeNull();
    expect(output().querySelector('code')?.textContent).toBe(`X${text}`);
  });

  it('replaces cached output when only its language changes', () => {
    const doc = 'Intro\n\n```sh\nrun\n```\n```json expand\n{"ok":true}\n```';
    const { view } = fixture(true, doc, parseSettings({ outputLanguages: ['json', 'xml'] }));
    expect(view.dom.querySelector('.motto-command-output code')?.className).toBe('language-json');
    const from = doc.indexOf('json');
    view.dispatch({ changes: { from, to: from + 4, insert: 'xml' } });
    expect(view.dom.querySelector('.motto-command-output code')?.className).toBe('language-xml');
    expect(view.state.doc.toString()).toBe(doc.replace('```json', '```xml'));
  });

  it.each([
    ['sh', 'pwd', 'printf \\\n  "hello"', '#'],
    ['powershell', 'Get-Location', 'Get-ChildItem `\n  -Force', '>'],
  ])('toggles wrapping for a %s command and its continuation without editing or toggling output', (language, first, command, symbol) => {
    const doc = `Intro\n\n\`\`\`${language} multi user:root\n${first}\n${command}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``;
    const { view, headers } = fixture(true, doc);
    const prompts = () => [...view.dom.querySelectorAll<HTMLButtonElement>('.motto-command-prompt')];
    const lines = () => [...view.dom.querySelectorAll('.motto-command-line')];
    const wrapped = () => lines().map((line) => line.classList.contains('motto-command-wrap'));
    const output = view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    const start = view.state.selection;
    expect(prompts().map((prompt) => prompt.textContent)).toEqual([symbol, symbol]);
    expect(prompts()[1]?.getAttribute('aria-label')).toBe('Toggle command wrapping');
    expect(prompts()[1]?.hasAttribute('title')).toBe(false);
    expect(wrapped()).toEqual([false, false, false]);
    prompts()[1]!.click();
    expect(wrapped()).toEqual([false, true, true]);
    expect(output.getAttribute('aria-expanded')).toBe('false');
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    lines()[1]!.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(command);
    expect(view.state.selection.eq(start)).toBe(true);
    expect(view.state.doc.toString()).toBe(doc);
    view.dispatch({ changes: { from: 0, insert: 'Preface\n' } });
    headers.refresh();
    expect(wrapped()).toEqual([false, true, true]);
    prompts()[1]!.click();
    expect(wrapped()).toEqual([false, false, false]);
    expect(lines()[1]?.classList.contains('motto-command-nowrap')).toBe(true);
  });

  it('toggles mobile wrapping directly without editing the command or its output', () => {
    Platform.isMobile = true;
    const doc = '```sh cmd\nls ./weekly-archive \\\n  --sort=size\n```\n```ansi expand\nnotes.md\n```';
    const { view } = fixture(true, doc);
    const prompt = () => view.contentDOM.querySelector<HTMLButtonElement>('.motto-command-prompt')!;
    const words = () => [...view.contentDOM.querySelectorAll('.motto-command-word')].map((word) => word.textContent);
    expect(view.contentDOM.querySelector('.motto-command-delete')).toBeNull();
    expect(words()).toEqual(['ls', './weekly-archive', '\\', '--sort=size']);
    prompt().click();
    expect(Menu.active).toBeUndefined();
    expect(words()).toEqual([]);
    expect(view.contentDOM.querySelectorAll('.motto-command-nowrap .motto-command-scroll')).toHaveLength(2);
    prompt().click();
    expect(words()).toEqual(['ls', './weekly-archive', '\\', '--sort=size']);
    expect(view.contentDOM.querySelector('.motto-output-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('reclaims prompt space for wrapped mobile commands only when inline context is visible', () => {
    Platform.isMobile = true;
    const style = document.createElement('style');
    style.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
    document.head.append(style);
    try {
      const doc = ['prompt-display:inline user:dev', 'prompt-display:inline', 'user:dev']
        .map((options) => `\`\`\`sh cmd ${options}\nls ./weekly-archive --sort=size\n\`\`\``).join('\n\n');
      const { view } = fixture(true, doc);
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const layouts = () => [...view.contentDOM.querySelectorAll('.motto-command-line')].map((row) => getComputedStyle(row).display);
      const toggle = () => view.contentDOM.querySelector<HTMLButtonElement>('.motto-command-prompt')!.click();
      expect(layouts()).toEqual(['flow-root', 'block', 'block']);
      toggle();
      expect(layouts()).toEqual(['block', 'block', 'block']);
      toggle();
      expect(layouts()).toEqual(['flow-root', 'block', 'block']);
    } finally {
      style.remove();
    }
  });

  it('moves the mobile delete button with the caret, not with a text selection or paired output', () => {
    Platform.isMobile = true;
    const next = '```sh cmd\nid\n```';
    const first = '```sh cmd multi\nls\npwd\n```\n```ansi\n/work\n```';
    const { view } = fixture(true, `${first}\n${next}`);
    const button = () => view.contentDOM.querySelector<HTMLButtonElement>('[aria-label="Delete command block and its output"]');
    const move = (line: number) => view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
    expect(button()).toBeNull();
    move(3);
    expect(button()?.closest('.cm-line')?.textContent).toContain('ls');
    move(6);
    expect(button()).toBeNull();
    move(9);
    expect(button()?.closest('.cm-line')?.textContent).toContain('id');
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    expect(button()).toBeNull();
    move(3);
    button()!.click();
    expect(view.state.doc.toString()).toBe(next);
  });

  it.each([true, false])('does not offer mobile deletion in read-only or unclosed blocks (read-only=%s)', (readOnly) => {
    Platform.isMobile = true;
    const { view } = fixture(true, `\`\`\`sh cmd\nls${readOnly ? '\n```' : ''}`);
    if (readOnly) view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) });
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    expect(view.contentDOM.querySelector('.motto-command-delete')).toBeNull();
  });

  it('sizes wrapping overrides to the editor only while their command rows are shown', () => {
    const style = document.createElement('style');
    style.textContent = readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8');
    document.head.append(style);
    try {
      const { view } = fixture(true, 'Intro\n\n```sh cmd title:Terminal\npwd\n```');
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const containerType = () => getComputedStyle(view.scrollDOM).getPropertyValue('container-type');
      const toggleWrap = () => view.dom.querySelector<HTMLButtonElement>('.motto-command-prompt')!.click();
      const fold = () => view.dom.querySelector<HTMLButtonElement>('.motto-header-toggle')!.click();

      expect(containerType()).not.toBe('inline-size');
      toggleWrap();
      expect(containerType()).toBe('inline-size');
      toggleWrap();
      expect(containerType()).toBe('inline-size');
      fold();
      expect(containerType()).not.toBe('inline-size');
      fold();
      expect(containerType()).toBe('inline-size');
      view.dispatch({ effects: setLivePreview.of(false) });
      expect(containerType()).not.toBe('inline-size');
    } finally {
      style.remove();
    }
  });

  it('spaces only visible command boundaries and preserves continuations, copies and output focus on refresh', () => {
    const commands = 'printf \\\n  "hello"\npwd\nwhoami';
    const doc = `Intro\n\n\`\`\`bash cmd multi\n${commands}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelectorAll('.motto-command-gap')).toHaveLength(2);
    const toggle = view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    toggle.click();
    toggle.focus();
    for (const commandSpacing of ['small', 'middle', 'large'] as const) {
      updateSettings({ ...DEFAULT_SETTINGS, commandSpacing });
      const gaps = view.dom.querySelectorAll('.motto-command-gap');
      expect(gaps).toHaveLength(commandSpacing === 'small' ? 0 : 2);
      if (commandSpacing !== 'small') {
        expect(gaps[0]?.textContent).toContain('  "hello"');
        expect(gaps[1]?.textContent).toContain('pwd');
        for (const gap of gaps) expect(gap.classList.contains(`motto-command-spacing-${commandSpacing}`)).toBe(true);
      }
      view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
      expect(write).toHaveBeenLastCalledWith('printf \\\n  "hello"');
      expect(view.dom.querySelector('.motto-output-toggle')).toBe(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(toggle);
      expect(view.state.doc.toString()).toBe(doc);
    }
    const from = doc.indexOf('cmd') + 'cmd'.length;
    view.dispatch({ changes: { from, insert: ' expand:2' } });
    expect(view.dom.querySelector('.motto-command-gap')).toBeNull();
    expect(view.dom.querySelector('.motto-expand-button')).not.toBeNull();
  });

  it('updates headers only when supported parameters are added or removed', () => {
    const doc = 'Intro\n\n```js arbitrary custom:"title:Ignored user:root fold" title user host\nrun()\n```';
    const { view } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    const from = doc.indexOf('\nrun()');
    const parameter = ' title:Shown';
    view.dispatch({ changes: { from, insert: parameter } });
    expect(view.dom.querySelector('.motto-header-title')?.textContent).toBe('Shown');
    view.dispatch({ changes: { from, to: from + parameter.length } });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['cmd', 'command'])('renders explicit %s commands without metadata or paired output', (flag) => {
    const doc = `Intro\n\n\`\`\`bash ${flag}\npwd\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(view.dom.querySelector('.motto-command-context, .motto-output-toggle')).toBeNull();
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'always' });
    expect(view.dom.querySelector('.motto-header')).not.toBeNull();
    updateSettings(DEFAULT_SETTINGS);
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('pwd');
    updateSettings({ ...DEFAULT_SETTINGS, commandBlocks: false });
    expect(view.dom.querySelector('.motto-command-marker, .motto-command-prompt')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['js', 'ansi', 'bash', 'my-language', ''])(
    'honors exclude on %j blocks across edits, refresh and selection changes', (language) => {
      const settings = parseSettings({ languageIncludeList: [language || 'plaintext'] });
      const doc = `Intro\n\n\`\`\`${language} title:Test cmd expand:1 exclude\nfirst\nsecond\n\`\`\``;
      const { view, headers } = fixture(true, doc, settings);
      expect(view.dom.querySelector('[class*="motto-"]')).toBeNull();
      const from = doc.indexOf(' exclude');
      view.dispatch({ changes: { from, to: from + ' exclude'.length } });
      expect(view.dom.querySelector('.motto-header')).not.toBeNull();
      expect(view.dom.querySelector('.motto-expand-button')).not.toBeNull();
      view.dispatch({ changes: { from, insert: ' exclude' } });
      headers.refresh();
      expect(view.dom.querySelector('[class*="motto-"]')).toBeNull();
      expect(view.contentDOM.textContent).toContain('second');
      view.dispatch({ selection: { anchor: doc.indexOf('first') } });
      expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }), 'editor')).toBe(false);
      expect(view.state.selection.main.empty).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
    },
  );

  it.each(['sh', 'ansi'])('breaks and restores output pairing when %s gains or loses exclude', (excluded) => {
    const doc = 'Intro\n\n```sh cmd\npwd\n```\n```ansi\n/srv\n```';
    const { view } = fixture(true, doc);
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    const from = doc.indexOf(`\`\`\`${excluded}`) + `\`\`\`${excluded}`.length;
    view.dispatch({ changes: { from, insert: ' exclude' } });
    expect(view.dom.querySelector('.motto-output-toggle, .motto-command-output')).toBeNull();
    if (excluded === 'sh') {
      expect(view.dom.querySelector('.motto-command-prompt')).toBeNull();
      expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('/srv');
      expect(view.contentDOM.textContent).toContain('```sh exclude cmd');
    } else {
      expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
      expect(view.dom.querySelector('.motto-command-prompt')?.textContent).toBe('$');
      expect(view.contentDOM.textContent).toContain('```ansi exclude');
    }
    view.dispatch({ changes: { from, to: from + ' exclude'.length } });
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['pwd', ''])('keeps Hippo replies for command %j across widget updates and removes them in source mode', async (command) => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const settings = parseSettings({
      tapMyHippo: true, outputToggleStyles: { light: { icon: 'hippo' } },
    });
    const doc = `Intro\n\n\`\`\`sh\n${command}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc, settings);
    const button = view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 200, 32, 24));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.motto-hippo-speech')?.textContent).toBe('Tap my hip-po!');
    button.click();
    expect(view.dom.querySelector('.motto-output-toggle')).toBe(button);
    expect(document.querySelector('.motto-hippo-speech')?.textContent).toBe('You rang?');
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    updateSettings({ ...settings, tapMyHippo: false });
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    updateSettings(settings);
    button.click();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(document.querySelector('.motto-hippo-speech')).not.toBeNull();
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(document.querySelector('.motto-hippo-speech')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['js', 'ansi', 'bash', 'my-language', ''])(
    'leaves excluded %j source and selection behavior alone and refreshes eligibility', (language) => {
      const name = language || 'plaintext';
      const doc = `Intro\n\n\`\`\`${language} title:Test expand:1\nfirst\nsecond\n\`\`\`\n\nAfter`;
      const settings = parseSettings({ languageIncludeList: [] });
      const { view, updateSettings } = fixture(true, doc, settings);
      expect(view.dom.querySelector('[class*="motto-"]')).toBeNull();
      updateSettings({ ...settings, languageIncludeList: [name] });
      expect(view.dom.querySelector('.motto-header')).not.toBeNull();
      expect(view.dom.querySelector('.motto-expand-button')).not.toBeNull();
      updateSettings({ ...settings, languageIncludeList: [name], languageExcludeList: [name] });
      expect(view.dom.querySelector('[class*="motto-"]')).toBeNull();
      expect(view.contentDOM.textContent).toContain('second');
      const from = doc.indexOf('first');
      view.dispatch({ selection: { anchor: from } });
      expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }), 'editor')).toBe(false);
      expect(view.state.selection.main.empty).toBe(true);
      view.dispatch({ selection: { anchor: 0 } });
      updateSettings({ ...settings, languageIncludeList: [name] });
      expect(view.dom.querySelector('.motto-header')).not.toBeNull();
      expect(view.dom.querySelector('.motto-expand-button')).not.toBeNull();
      view.dispatch({ effects: setLivePreview.of(false) });
      expect(view.dom.querySelector('[class*="motto-"]')).toBeNull();
      expect(view.state.doc.toString()).toBe(doc);
    },
  );

  it.each([
    ['sh', ''], ['sh', ' user:root'], ['ansi', ''], ['ansi', ' user:root'],
  ])('rebuilds output pairing when excluding %s with metadata %j', (excluded, metadata) => {
    const doc = `Intro\n\n\`\`\`sh title:Command${metadata}\npwd\nwhoami\n\`\`\`\n\`\`\`ansi\n/srv\nroot\n\`\`\``;
    const settings = parseSettings({ languageExcludeList: [excluded] });
    const { view, updateSettings } = fixture(true, doc, settings);
    const checkExcluded = () => {
      expect(view.dom.querySelector('.motto-output-toggle, .motto-command-output')).toBeNull();
      if (excluded === 'sh') {
        expect(view.dom.querySelector('.motto-command-prompt')).toBeNull();
        expect(view.dom.querySelector('.motto-ansi-standalone')).not.toBeNull();
        expect(view.contentDOM.textContent).toContain('```sh title:Command');
      } else {
        expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
        expect(view.dom.querySelector('.motto-command-prompt') !== null).toBe(Boolean(metadata));
        expect(view.contentDOM.textContent).toContain('```ansi');
      }
    };
    checkExcluded();
    updateSettings(DEFAULT_SETTINGS);
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/srv\nroot');
    updateSettings(settings);
    checkExcluded();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['pwd', ''])('refreshes output appearance without losing state, focus or source for command %j', (command) => {
    const doc = `Intro\n\n\`\`\`sh\n${command}\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const toggle = view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    toggle.focus();
    toggle.click();
    const settings = parseSettings({
      outputToggleStyles: {
        light: { icon: 'monitor', reverseIcons: true, overrideColor: true, color: '#123456' },
        dark: { icon: 'hippo', reverseIcons: true, overrideColor: true, color: '#abcdef' },
      },
    });
    updateSettings(settings);
    expect(view.dom.querySelector('.motto-output-toggle')).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('monitor');
    expect(toggle.querySelector('.motto-output-icon-dark .motto-output-hippo')).not.toBeNull();
    expect(toggle.querySelector('.motto-output-icon-dark .motto-output-hippo-flipped')).not.toBeNull();
    expect(toggle.style.getPropertyValue('--motto-output-dark-color')).toBe('#abcdef');
    expect(toggle.parentElement?.classList.contains('motto-output-wide-dark')).toBe(true);
    if (command) {
      expect(toggle.closest('.motto-command-line')?.classList.contains('motto-output-wide-dark')).toBe(true);
    }
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('/srv');
    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.querySelector('.motto-output-hippo-flipped')).toBeNull();
    updateSettings(DEFAULT_SETTINGS);
    expect(toggle.style.getPropertyValue('--motto-output-dark-color')).toBe('');
    expect(toggle.parentElement?.classList.contains('motto-output-wide-dark')).toBe(false);
    if (command) {
      expect(toggle.closest('.motto-command-line')?.classList.contains('motto-output-wide-dark')).toBe(false);
    }
    expect(toggle.querySelector('.motto-output-icon-light svg')?.getAttribute('data-icon')).toBe('eye');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('previews titled standalone ANSI and edits its source after preceding changes without altering source mode', () => {
    const content = '\x1b[32mXXXXXXXXXXXX\x1b[0m';
    const doc = `Intro\n\n\`\`\`ansi title:テスト\n${content}\n\`\`\``;
    const { view } = fixture(true, doc, { ...DEFAULT_SETTINGS, showHeaderCopyButton: true });
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelector('.motto-header-title')?.textContent).toBe('テスト');
    expect(view.dom.querySelector('.motto-header-language')?.textContent).toBe('ANSI');
    expect(view.dom.querySelector('.motto-header .motto-language-icon')?.getAttribute('src')).toBe(ansiIcon);
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('XXXXXXXXXXXX');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    expect(view.dom.querySelector('.motto-header')?.nextElementSibling)
      .toBe(view.dom.querySelector('.motto-ansi-standalone'));
    expect(view.dom.querySelector('.motto-command-output, .motto-command-prompt, .motto-output-toggle')).toBeNull();
    view.dom.querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(content);
    view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('XXXXXXXXXXXX');
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    const edit = view.dom.querySelector<HTMLButtonElement>('.motto-output-tools button[aria-label="Edit source"]')!;
    expect(edit.textContent).toBe('');
    expect(edit.hasAttribute('title')).toBe(false);
    expect(edit.querySelector('svg')?.getAttribute('data-icon')).toBe('pencil');
    edit.click();
    expect(view.state.selection.main.anchor).toBe(view.state.doc.toString().indexOf('\x1b[32m'));
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(view.contentDOM.textContent).toContain('```ansi title:テスト');
    expect(view.contentDOM.textContent).toContain(content);
    const from = view.state.doc.toString().indexOf('XXXXXXXXXXXX');
    view.dispatch({ changes: { from, to: from + 12, insert: 'CHANGED' } });
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('CHANGED');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-ansi-view, .motto-header')).toBeNull();
    expect(view.contentDOM.textContent).toContain('```ansi title:テスト');
    expect(view.state.doc.toString()).toBe(`Before\n\n${doc}`.replace('XXXXXXXXXXXX', 'CHANGED'));
  });

  it('keeps ANSI fence metadata editable across cursor movement and preceding edits, then previews after folding', () => {
    const doc = 'Intro\n\n```ansi title:test\nbody\n```\n\nAfter';
    const { view } = fixture(true, doc);
    view.dom.querySelector<HTMLButtonElement>('[aria-label="Edit source"]')!.click();
    view.dispatch({ selection: { anchor: doc.indexOf('```ansi') } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(view.contentDOM.textContent).toContain('```ansi title:test');
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    const from = view.state.doc.toString().indexOf('title:test') + 'title:'.length;
    view.dispatch({ changes: { from, to: from + 4, insert: 'renamed' } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(view.contentDOM.textContent).toContain('```ansi title:renamed');
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(view.dom.querySelector('.motto-header-title')?.textContent).toBe('renamed');
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('body');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('title:renamed') } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('folded');
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('body');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    expect(view.state.doc.toString()).toBe(`Before\n\n${doc}`.replace('title:test', 'title:renamed'));
  });

  it('updates headerless ANSI previews on cursor movement with commands disabled and restores previews after folding', () => {
    const doc = '```ansi\nfirst\nsecond\n```\n\nAfter';
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, commandBlocks: false, defaultFoldState: 'folded' };
    const { view, updateSettings } = fixture(true, doc, settings);
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('first\nsecond');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    view.dispatch({ selection: { anchor: doc.indexOf('second') } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).not.toBeNull();
    updateSettings({ ...settings, headerDisplay: 'always' });
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('folded');
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    for (let count = 0; count < 2; count++) {
      view.dom.querySelector<HTMLElement>('.motto-header')!.click();
      expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('first\nsecond');
      view.dom.querySelector<HTMLElement>('.motto-header')!.click();
      expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    }
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('supports standalone ANSI partial previews without overlapping replacements and expands before editing', () => {
    const doc = 'Intro\n\n```ansi title:Log expand:1\nfirst\nsecond\nthird\n```';
    const { view } = fixture(true, doc);
    const preview = view.dom.querySelector<HTMLElement>('.motto-ansi-standalone pre')!;
    expect(preview.style.getPropertyValue('--motto-preview-lines')).toBe('1');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(1);
    view.dom.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(view.dom.querySelector('.motto-partial-codeblock, .motto-expand-button')).toBeNull();
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(3);
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('partial');
    view.dom.querySelector<HTMLButtonElement>('.motto-output-tools button')!.click();
    expect(view.dom.querySelector('.motto-ansi-standalone, .motto-expand-button')).toBeNull();
    expect(view.state.selection.main.anchor).toBe(doc.indexOf('first'));
    expect(view.contentDOM.textContent).toContain('third');
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('first\nsecond\nthird');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(3);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['fold', 'expand:1'])('reveals standalone ANSI at the closing fence end with %s', (option) => {
    const doc = `Intro\n\n\`\`\`ansi ${option}\nfirst\nsecond\n\`\`\``;
    const { view } = fixture(true, doc);
    view.dispatch({ selection: { anchor: doc.length } });
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('expanded');
    expect(view.dom.querySelector('.motto-ansi-standalone, .motto-expand-button')).toBeNull();
    expect(view.contentDOM.textContent).toContain('second');
  });

  it.each(['```ansi\n```', '```ansi'])('keeps empty ANSI editable without modifying its source: %j', (doc) => {
    const { view } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-ansi-standalone code')?.textContent).toBe('');
    expect(view.contentDOM.textContent).not.toContain('```ansi');
    view.dom.querySelector<HTMLButtonElement>('.motto-output-tools button')!.click();
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector('.motto-ansi-standalone')).toBeNull();
    expect(view.contentDOM.textContent).toContain('```ansi');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['sh', 'sh user:root'])('hides native copyable language labels only for commands: %s', (info) => {
    const stylesheet = document.createElement('style');
    stylesheet.textContent = `${readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8')}
      .markdown-source-view.mod-cm6 .code-block-flair { display: inline-block; }`;
    document.head.append(stylesheet);
    try {
      const doc = `Intro\n\n\`\`\`${info}\npwd\n\`\`\`\n\`\`\`ansi\n/srv\n\`\`\`\n\n\`\`\`bash title:Ordinary\necho ordinary\n\`\`\``;
      const { view, updateSettings } = fixture(true, doc);
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const flairDisplay = (fence: string) => {
        const line = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')]
          .find((line) => line.textContent === fence)!;
        const flair = document.createElement('span');
        flair.className = 'code-block-flair';
        flair.textContent = 'Shell';
        line.append(flair);
        const display = getComputedStyle(flair).display;
        flair.remove();
        return display;
      };
      expect(flairDisplay(`\`\`\`${info}`)).toBe('none');
      expect(flairDisplay('```bash title:Ordinary')).toBe('inline-block');
      expect(getComputedStyle(view.dom.querySelector('.motto-command-copy')!).display).toBe('inline-flex');
      updateSettings({ ...DEFAULT_SETTINGS, commandBlocks: false });
      expect(flairDisplay(`\`\`\`${info}`)).toBe('inline-block');
      updateSettings(DEFAULT_SETTINGS);
      expect(flairDisplay(`\`\`\`${info}`)).toBe('none');
      view.dispatch({ effects: setLivePreview.of(false) });
      expect(flairDisplay(`\`\`\`${info}`)).toBe('inline-block');
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      stylesheet.remove();
    }
  });

  it.each([
    ['user:root host:server cwd:/srv/app', 'root@server:/srv/app'],
    ['user:root host:server cwd:/srv/app', 'root@server:/srv/app'],
    ['user:root', 'root'],
    ['user:root host:server', 'root@server'],
  ])('keeps commands editable and preserves copies and toggle focus with %s', (metadata, contextText) => {
    const commands = 'pwd\nprintf \\\n  "hello"';
    const output = '\x1b[32mUNIQUE OUTPUT\x1b[0m';
    const doc = `Intro\n\n\`\`\`sh multi ${metadata}\n${commands}\n\`\`\`\n\`\`\`ansi\n${output}\n\`\`\``;
    const { view } = fixture(true, doc, { ...DEFAULT_SETTINGS, showHeaderCopyButton: true });
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelector('.motto-command-context')?.textContent).toBe(contextText);
    expect([...view.dom.querySelectorAll('.motto-command-prompt')].map((node) => node.textContent)).toEqual(['#', '#']);
    expect(view.dom.querySelector('.motto-line-number')).toBeNull();
    expect(view.contentDOM.textContent).toContain('pwd');
    expect(view.contentDOM.textContent).not.toContain('UNIQUE OUTPUT');
    const copies = view.dom.querySelectorAll<HTMLButtonElement>('.motto-command-copy');
    copies[1]!.click();
    expect(write).toHaveBeenLastCalledWith('printf \\\n  "hello"');
    view.dom.querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(commands);
    const toggle = view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    expect(toggle.textContent).toBe('');
    expect(toggle.closest('.motto-command-line')?.getAttribute('style')).toContain('--motto-command-tools-width: 68px');
    toggle.focus();
    toggle.click();
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('UNIQUE OUTPUT');
    view.dom.querySelector<HTMLButtonElement>('.motto-output-tools .motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('UNIQUE OUTPUT');
    view.dom.querySelector<HTMLButtonElement>('.motto-command-output .motto-raw-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(output);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const from = doc.indexOf('pwd');
    view.dispatch({ changes: { from, to: from + 3, insert: 'whoami' } });
    view.dom.querySelector<HTMLButtonElement>('.motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('whoami');
    expect(view.dom.querySelector('.motto-output-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(view.state.doc.toString()).toBe(doc.replace('pwd', 'whoami'));
  });

  it('refreshes paired ANSI output and copying when only the raw override changes', () => {
    const source = String.raw`\x1B[32moutput\x1B[0m`;
    const override = 'encoding:raw';
    const doc = `Intro\n\n\`\`\`sh\npwd\n\`\`\`\n\`\`\`ansi expand ${override}\n${source}\n\`\`\``;
    const { view } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe(source);
    view.dom.querySelector<HTMLButtonElement>('.motto-raw-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(source);

    const from = doc.indexOf(override);
    view.dispatch({ changes: { from, to: from + override.length, insert: ' '.repeat(override.length) } });
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('output');
    view.dom.querySelector<HTMLButtonElement>('.motto-raw-copy')!.click();
    expect(write).toHaveBeenLastCalledWith('\x1b[32moutput\x1b[0m');
  });

  it.each(['expand', 'unfold'])('honors ANSI %s, maps its edit control through preceding edits and previews updated output', (option) => {
    const doc = `Intro\n\n\`\`\`sh\npwd\n\`\`\`\n\`\`\`ansi ${option}\n\x1b[32mUNIQUE OUTPUT\x1b[0m\n\`\`\``;
    const { view } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-header, .motto-terminal-icon')).toBeNull();
    expect(view.dom.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('UNIQUE OUTPUT');
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    const edit = view.dom.querySelector<HTMLButtonElement>('.motto-output-tools button[aria-label="Edit source"]')!;
    expect(edit.textContent).toBe('');
    expect(edit.hasAttribute('title')).toBe(false);
    expect(edit.querySelector('svg')?.getAttribute('data-icon')).toBe('pencil');
    edit.click();
    expect(view.state.selection.main.anchor).toBe(view.state.doc.toString().indexOf('\x1b[32m'));
    expect(view.dom.querySelector('.motto-command-output')).toBeNull();
    expect(view.dom.querySelector('.motto-command-output-source')).not.toBeNull();
    const from = view.state.doc.toString().indexOf('UNIQUE OUTPUT');
    view.dispatch({ changes: { from, to: from + 13, insert: 'CHANGED OUTPUT' } });
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('CHANGED OUTPUT');
    expect(view.state.doc.toString()).toBe(`Before\n\n${doc}`.replace('UNIQUE OUTPUT', 'CHANGED OUTPUT'));
  });

  it.each([4, 5, 6])('previews up to five paired ANSI lines without a header (%s output lines)', (count) => {
    const text = ['first', '', 'third', 'fourth', 'fifth', 'sixth'].slice(0, count).join('\n');
    const doc = `Intro\n\n\`\`\`bash\npwd\n\`\`\`\n\`\`\`ansi expand:5\n\x1b[31m${text}\x1b[0m\n\`\`\``;
    const { view } = fixture(true, doc, { ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    const output = view.dom.querySelector<HTMLElement>('.motto-command-output')!;
    expect(output.querySelector('code')?.textContent).toBe(text);
    expect(output.querySelector('.motto-partial-codeblock') !== null).toBe(count > 5);
    expect(output.querySelector('.motto-expand-button') !== null).toBe(count > 5);
    expect(output.querySelectorAll('.motto-line-number')).toHaveLength(0);
    if (count > 5) {
      expect(output.querySelector('pre')?.style.getPropertyValue('--motto-preview-lines')).toBe('5');
      expect(output.querySelector('.motto-expand-button')?.textContent).toBe('Show all (1 more line)');
      view.dispatch({ selection: { anchor: 2 } });
      const selection = view.state.selection;
      expect(view.hasFocus).toBe(false);
      output.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
      expect(view.dom.querySelector('.motto-partial-codeblock')).toBeNull();
      expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe(text);
      expect(view.state.selection.eq(selection)).toBe(true);
      expect(view.hasFocus).toBe(false);
      view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(view.dom.querySelector('.motto-command-output')).toBeNull();
      view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(view.dom.querySelector<HTMLElement>('.motto-partial-codeblock')?.style.getPropertyValue('--motto-preview-lines')).toBe('5');
      expect(view.dom.querySelector('.motto-output-toggle')?.getAttribute('aria-expanded')).toBe('true');
    } else {
      view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(view.dom.querySelector('.motto-command-output')).toBeNull();
      view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe(text);
      expect(view.dom.querySelector('.motto-partial-codeblock')).toBeNull();
    }
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['expand', 'unfold'])('cycles %s output through all three states and resets changed counts', (option) => {
    const text = 'first\nsecond\nthird\nfourth';
    const doc = `Intro\n\n\`\`\`sh\npwd\n\`\`\`\n\`\`\`ansi ${option}:2\n\x1b[32m${text}\x1b[0m\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const button = () => view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    const toggle = () => button().click();
    const preview = () => view.dom.querySelector<HTMLElement>('.motto-partial-codeblock');
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    expect(button().getAttribute('aria-label')).toBe('Show full output');
    view.dom.querySelector<HTMLButtonElement>('.motto-output-tools .motto-command-copy')!.click();
    expect(write).toHaveBeenLastCalledWith(text);
    toggle();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe(text);
    expect(preview()).toBeNull();
    expect(button().getAttribute('aria-label')).toBe('Hide output');
    toggle();
    expect(view.dom.querySelector('.motto-command-output')).toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    toggle();
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    toggle();
    updateSettings(parseSettings({ headerDisplay: 'none', outputToggleStyles: { light: { icon: 'hippo' } } }));
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    expect(preview()).toBeNull();
    toggle();
    expect(view.dom.querySelector('.motto-command-output')).toBeNull();
    toggle();
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('2');
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe(text);
    view.dom.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(preview()).toBeNull();
    expect(button().getAttribute('aria-label')).toBe('Hide output');
    const from = view.state.doc.toString().indexOf(`${option}:2`) + option.length + 1;
    view.dispatch({ changes: { from, to: from + 1, insert: '1' } });
    expect(preview()?.style.getPropertyValue('--motto-preview-lines')).toBe('1');
    expect(view.state.doc.toString()).toBe(`Before\n\n${doc}`.replace(`${option}:2`, `${option}:1`));
  });

  it('reveals all paired partial output before source editing and preserves source mode', () => {
    const doc = 'Intro\n\n```sh\npwd\n```\n```ansi expand:1\nfirst\nsecond\nthird\n```';
    const { view } = fixture(true, doc);
    view.dom.querySelector<HTMLButtonElement>('[aria-label="Edit source"]')!.click();
    expect(view.dom.querySelector('.motto-command-output, .motto-expand-button')).toBeNull();
    expect(view.contentDOM.textContent).toContain('third');
    expect(view.state.selection.main.anchor).toBe(doc.indexOf('first'));
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector('.motto-partial-codeblock, .motto-expand-button')).toBeNull();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('first\nsecond\nthird');
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-command-output, .motto-expand-button, .motto-command-marker')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['body', 'closing fence end'])('reveals folded paired output for a cursor at its %s and leaves source mode unmodified', (position) => {
    const doc = 'Intro\n\n```sh user:root fold\npwd\n```\n```ansi\nUNIQUE OUTPUT\n```';
    const { view } = fixture(true, doc);
    expect(view.contentDOM.textContent).not.toContain('pwd');
    expect(view.contentDOM.textContent).not.toContain('UNIQUE OUTPUT');
    view.dispatch({ selection: { anchor: position === 'body' ? doc.indexOf('UNIQUE OUTPUT') : doc.length } });
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state')).toBe('expanded');
    expect(view.dom.querySelector('.motto-command-output-source')).not.toBeNull();
    expect(view.contentDOM.textContent).toContain('pwd');
    expect(view.contentDOM.textContent).toContain('UNIQUE OUTPUT');
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-command-marker, .motto-command-output, .motto-header')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('supports empty headerless commands and restores ordinary rendering when disabled', () => {
    const doc = 'Intro\n\n```sh cmd pmt:"(PROD) [demo@node ~]$" prompt-display:hide\n```\n```ansi\nlogout\n```';
    const { view, updateSettings } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-header, .motto-terminal-icon')).toBeNull();
    const prompt = view.dom.querySelector('.motto-command-empty-line .motto-command-prompt');
    expect(prompt?.textContent).toBe('$');
    expect(prompt?.getAttribute('aria-description')).toBe('(PROD) [demo@node ~]$');
    view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
    expect(view.dom.querySelector('.motto-command-output code')?.textContent).toBe('logout');
    updateSettings({ ...DEFAULT_SETTINGS, commandBlocks: false });
    expect(view.dom.querySelector('.motto-command-empty-line, .motto-command-output')).toBeNull();
    expect(view.contentDOM.textContent).toContain('logout');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('aligns command prompts when the host centers button contents', () => {
    const style = document.createElement('style');
    style.textContent = `${readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8')}
      button:not(.clickable-icon) { justify-content: center; }`;
    document.head.append(style);
    try {
      const { view } = fixture(true, 'Intro\n\n```sh cmd\npwd\n```\n```sh cmd\n```\n```plaintext\nlogout\n```');
      const normal = view.contentDOM.querySelector('button.motto-command-prompt');
      const empty = view.contentDOM.querySelector('.motto-command-empty-line span.motto-command-prompt');
      expect(normal?.textContent).toBe('$');
      expect(empty?.textContent).toBe('$');
      expect(getComputedStyle(normal!).justifyContent).toBe('flex-start');
      expect(getComputedStyle(empty!).justifyContent).toBe('flex-start');
    } finally {
      style.remove();
    }
  });

  it.each([
    ['', false], ['', true], ['> ', false], ['> ', true], ['  ', false], ['  ', true],
  ] as const)('opens an editable line inside the empty command fence (%j prefix, existing body=%s)', (prefix, hasBody) => {
    const info = `${prefix}\`\`\`bash cmd prompt:"demo@node:~$" prompt-display:hide`;
    const body = hasBody ? `${prefix}\n` : '';
    const command = `${info}\n${body}${prefix}\`\`\``;
    const intro = prefix === '  ' ? 'Intro\n\n- Item\n' : 'Intro\n\n';
    const doc = `${intro}${command}\n${prefix}\`\`\`plaintext\n${prefix}logout\n${prefix}\`\`\`\n\nTail`;
    const { view } = fixture(true, doc);
    const edit = () => view.contentDOM.querySelector<HTMLButtonElement>('[aria-label="Edit command source"]');
    const row = () => edit()?.closest('.motto-command-line');
    expect(row()?.matches('.motto-command-empty-line')).toBe(!hasBody);
    expect(row()?.matches('.cm-line')).toBe(hasBody);
    expect(row()?.querySelector('.motto-command-prompt')?.textContent).toBe('$');
    expect(row()?.querySelector(':scope > [aria-label="Delete command block and its output"]')).not.toBeNull();
    expect(row()?.querySelector('.motto-command-tools .motto-terminal-delete')).toBeNull();
    const toggle = row()!.querySelector<HTMLButtonElement>('.motto-output-toggle')!;
    const copy = toggle.nextElementSibling;
    expect(copy?.matches('button.motto-command-copy:disabled')).toBe(true);
    expect(copy?.querySelector('[data-icon="copy"]')).not.toBeNull();
    toggle.click();
    expect(view.contentDOM.querySelector('.motto-command-output code')?.textContent).toBe('logout');
    expect(view.state.doc.toString()).toBe(doc);

    edit()!.click();
    expect(row()?.matches('.cm-line')).toBe(true);
    expect(view.contentDOM.querySelector('.motto-command-empty-line')).toBeNull();
    expect(view.contentDOM.querySelector('.motto-command-output code')?.textContent).toBe('logout');
    const editable = doc.replace(command, `${info}\n${prefix}\n${prefix}\`\`\``);
    expect(view.state.doc.toString()).toBe(editable);
    const bodyLine = view.state.doc.line(intro.split('\n').length + 1);
    expect(bodyLine.text).toBe(prefix);
    expect(view.state.selection.main.head).toBe(bodyLine.to);
    expect(row()?.querySelector(':scope > [aria-label="Delete command block and its output"]')).not.toBeNull();
    view.dispatch({ selection: { anchor: 0 } });
    expect(row()?.matches('.cm-line')).toBe(true);
    edit()!.click();
    view.dispatch(view.state.replaceSelection('pwd'));
    expect(view.state.doc.toString()).toBe(editable.replace(`${info}\n${prefix}\n`, `${info}\n${prefix}pwd\n`));
    expect(view.contentDOM.querySelector('.motto-command-line')?.textContent).toContain('pwd');
    expect(view.contentDOM.querySelector<HTMLButtonElement>('.motto-command-line .motto-command-copy')?.disabled).toBe(false);
    expect(view.contentDOM.querySelector('.motto-command-output')).toBeNull();
  });

  it('updates visibility with modes and fence parameters without hiding headerless code', () => {
    const doc = 'Intro\n\n```js\nfirst()\nsecond()\n```';
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1 };
    const { view, updateSettings } = fixture(true, doc, settings);
    const header = () => view.dom.querySelector<HTMLElement>('.motto-header');
    expect(header()).toBeNull();
    expect(view.dom.querySelector('.motto-expand-button')).toBeNull();
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    expect(view.contentDOM.textContent).toContain('second()');
    updateSettings({ ...settings, headerDisplay: 'always' });
    expect(header()?.dataset.foldState).toBe('partial');
    expect(view.dom.querySelector('.motto-expand-button')).not.toBeNull();
    updateSettings({ ...settings, headerDisplay: 'none' });
    expect(header()).toBeNull();
    expect(view.dom.querySelector('.motto-expand-button')).toBeNull();
    expect(view.contentDOM.textContent).toContain('second()');
    updateSettings(settings);
    const from = view.state.doc.line(3).to;
    view.dispatch({ changes: { from, insert: ' fold' } });
    expect(header()?.dataset.foldState).toBe('folded');
    expect(view.contentDOM.textContent).not.toContain('first()');
    updateSettings({ ...settings, headerDisplay: 'none' });
    expect(header()).toBeNull();
    expect(view.contentDOM.textContent).toContain('first()');
    updateSettings(settings);
    expect(header()?.dataset.foldState).toBe('folded');
    view.dispatch({ changes: { from, to: from + 5 } });
    expect(header()).toBeNull();
    expect(view.contentDOM.textContent).toContain('second()');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['fold', 'expand:1'])('copies the current complete body from a %s header after edits', (option) => {
    const content = 'first()\n\nlast()\n';
    const doc = `Intro\n\n\`\`\`js ${option}\n${content}\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const header = () => view.dom.querySelector<HTMLElement>('.motto-header')!;
    const copy = () => header().querySelector<HTMLButtonElement>('.motto-header-copy')!.click();
    const state = header().dataset.foldState;
    expect(header().querySelector('.motto-header-copy')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, showHeaderCopyButton: true });
    copy();
    expect(write).toHaveBeenLastCalledWith(content);
    expect(header().dataset.foldState).toBe(state);
    expect(view.state.selection.main.anchor).toBe(0);
    const from = view.state.doc.toString().indexOf('last()');
    view.dispatch({ changes: { from, to: from + 6, insert: 'changed()' } });
    copy();
    expect(write).toHaveBeenLastCalledWith(content.replace('last()', 'changed()'));
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    copy();
    expect(write).toHaveBeenLastCalledWith(content.replace('last()', 'changed()'));
    expect(header().dataset.foldState).toBe(state);
    header().click();
    updateSettings(DEFAULT_SETTINGS);
    expect(header().querySelector('.motto-header-copy')).toBeNull();
    expect(header().dataset.foldState).toBe('expanded');
  });

  it.each([4, 5, 6])('previews five logical lines only when the body has more than five lines: %i', (count) => {
    const lines = ['a long wrapped source line '.repeat(40), '', 'third()', 'fourth()', 'fifth()', 'last()'];
    const doc = `Intro\n\n\`\`\`js expand:5\n${lines.slice(0, count).join('\n')}\n\`\`\``;
    const { view } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-header')?.getAttribute('data-fold-state'))
      .toBe(count > 5 ? 'partial' : 'expanded');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(Math.min(5, count));
    expect(view.dom.querySelector('.motto-expand-button') !== null).toBe(count > 5);
    expect(view.dom.querySelector('.motto-expand-footer > .motto-expand-button') !== null).toBe(count > 5);
    expect(view.dom.querySelectorAll('.motto-preview-end')).toHaveLength(count > 5 ? 1 : 0);
    if (count > 5) expect(view.dom.querySelector('.motto-preview-end')?.textContent).toContain('fifth()');
    expect(view.contentDOM.textContent?.includes('last()')).toBe(false);
    expect(view.contentDOM.textContent?.includes('fifth()')).toBe(count >= 5);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('cycles partial, full and hidden code from the header and preserves manual expansion through refresh', () => {
    const doc = 'Intro\n\n```js expand:2\nfirst()\nsecond()\nthird()\nlast()\n```';
    const { view, updateSettings } = fixture(true, doc);
    const header = () => view.dom.querySelector<HTMLElement>('.motto-header')!;
    expect(header().dataset.foldState).toBe('partial');
    expect(view.dom.querySelector('.motto-preview-end')?.textContent).toContain('second()');
    expect(view.dom.querySelector('.motto-expand-button')?.textContent).toContain('2 more lines');
    header().click();
    expect(header().dataset.foldState).toBe('expanded');
    expect(view.dom.querySelector('.motto-preview-end')).toBeNull();
    expect(view.contentDOM.textContent).toContain('last()');
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'folded', partialFoldLines: 1 });
    expect(header().dataset.foldState).toBe('expanded');
    header().click();
    expect(header().dataset.foldState).toBe('folded');
    expect(view.contentDOM.textContent).not.toContain('first()');
    header().click();
    expect(header().dataset.foldState).toBe('partial');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    view.dispatch({ selection: { anchor: 1, head: 4 } });
    const selection = view.state.selection;
    expect(view.hasFocus).toBe(false);
    view.dom.querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
    expect(header().dataset.foldState).toBe('expanded');
    expect(view.dom.querySelector('.motto-preview-end')).toBeNull();
    expect(view.dom.querySelector('.motto-expand-footer, .motto-expand-button')).toBeNull();
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(view.hasFocus).toBe(false);
  });

  it('uses the default preview length only for unmarked blocks and updates untouched previews', () => {
    const doc = 'Intro\n\n' + ['expand', 'expand:2', 'title:Default']
      .map((option) => `\`\`\`js ${option}\n${Array.from({ length: 4 }, (_, i) => `line${i + 1}()`).join('\n')}\n\`\`\``)
      .join('\n\n');
    const { view, updateSettings } = fixture(true, doc, {
      ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 3,
    });
    const states = () => [...view.dom.querySelectorAll<HTMLElement>('.motto-header')].map((h) => h.dataset.foldState);
    expect(states()).toEqual(['expanded', 'partial', 'partial']);
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(9);
    updateSettings({ ...DEFAULT_SETTINGS, defaultFoldState: 'partial', partialFoldLines: 1 });
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(7);
    expect([...view.dom.querySelectorAll('.motto-expand-button')].map((button) => button.textContent))
      .toEqual(['Show all (2 more lines)', 'Show all (3 more lines)']);
    const defaultHeader = [...view.dom.querySelectorAll<HTMLElement>('.motto-header')][2]!;
    for (const state of ['expanded', 'folded', 'partial', 'expanded']) {
      defaultHeader.click();
      expect(defaultHeader.dataset.foldState).toBe(state);
    }
  });

  it('keeps visible lines editable but expands for hidden cursors and whole-body selections', () => {
    const doc = 'Intro\n\n```js expand:2\nfirst()\nsecond()\nthird()\nlast()\n```';
    const { view } = fixture(true, doc);
    const state = () => view.dom.querySelector<HTMLElement>('.motto-header')?.dataset.foldState;
    const from = doc.indexOf('first()') + 1;
    view.dispatch({ selection: { anchor: from }, changes: { from, insert: 'x' } });
    expect(state()).toBe('partial');
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('last()') } });
    expect(state()).toBe('expanded');
    view.dispatch({ selection: { anchor: 0 } });
    const option = view.state.doc.toString().indexOf('expand:2') + 7;
    view.dispatch({ changes: { from: option, to: option + 1, insert: '1' } });
    expect(state()).toBe('partial');
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from + 1 } });
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }), 'editor')).toBe(true);
    expect(state()).toBe('expanded');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toContain('last()');
  });

  it('replaces an unfinished trailing blank row with the expand footer and removes previews in source mode', () => {
    const doc = 'Intro\n\n```js expand:2\nfirst()\nsecond()\n';
    const { view } = fixture(true, doc);
    const lines = [...view.contentDOM.querySelectorAll('.cm-line')];
    expect(lines[lines.length - 1]?.querySelector('.motto-line-number')?.textContent).toBe('2');
    expect(view.dom.querySelector('.motto-expand-button')?.textContent).toContain('1 more line');
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-expand-button')).toBeNull();
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each(['expanded', 'folded'] as const)('prioritizes explicit folding options over the %s default', (defaultFoldState) => {
    const doc = 'Intro\n\n' + ['fold', 'expand', 'unfold', 'title:Default']
      .map((option, index) => `\`\`\`js ${option}\nblock${index}()\nsecond()\n\`\`\``).join('\n\n');
    const { view } = fixture(true, doc, { ...DEFAULT_SETTINGS, defaultFoldState });
    expect([...view.dom.querySelectorAll('.motto-header-toggle')].map((toggle) => toggle.getAttribute('aria-expanded')))
      .toEqual(['false', 'true', 'true', String(defaultFoldState === 'expanded')]);
    expect(view.contentDOM.textContent).not.toContain('block0()');
    expect(view.contentDOM.textContent).toContain('block1()');
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(defaultFoldState === 'folded' ? 4 : 6);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('keeps manual overrides through edits and refreshes while initializing newly inserted blocks', () => {
    const doc = 'Intro\n\n```js title:First\nfirst()\n```\n\n```js title:Second\nsecond()\n```';
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, defaultFoldState: 'folded' };
    const { view, updateSettings } = fixture(true, doc, settings);
    const headers = () => [...view.dom.querySelectorAll<HTMLElement>('.motto-header')];
    const expanded = () => headers().map((header) => header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded'));
    headers()[0]!.click();
    view.dispatch({ changes: { from: 0, insert: 'Before\n\n' } });
    updateSettings({ ...settings, showIcon: false });
    expect(expanded()).toEqual(['true', 'false']);
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\n\n```js title:Third\nthird()\n```' } });
    expect(expanded()).toEqual(['true', 'false', 'false']);
    updateSettings({ ...settings, defaultFoldState: 'expanded' });
    expect(expanded()).toEqual(['true', 'true', 'true']);
    headers()[0]!.click();
    updateSettings(settings);
    updateSettings({ ...settings, defaultFoldState: 'expanded' });
    expect(expanded()).toEqual(['false', 'true', 'true']);
  });

  it('reapplies the initial policy when folding options change but not on unrelated fence edits', () => {
    const { view } = fixture(true, 'Intro\n\n```js fold title:First\nrun()\n```');
    const header = () => view.dom.querySelector<HTMLElement>('.motto-header')!;
    header().click();
    let from = view.state.doc.toString().indexOf('First');
    view.dispatch({ changes: { from, to: from + 5, insert: 'Changed' } });
    expect(header().querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    from = view.state.doc.toString().indexOf(' fold');
    view.dispatch({ changes: { from, to: from + 5, insert: ' expand' } });
    view.dispatch({ changes: { from, to: from + 7, insert: ' fold' } });
    expect(header().querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    view.dispatch({ changes: { from, to: from + 5 } });
    expect(header().querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps the cursor visible and reveals initially folded code when headers or live preview are disabled', () => {
    const settings: MottoSettings = { ...DEFAULT_SETTINGS, defaultFoldState: 'folded' };
    const { view, updateSettings } = fixture(true, 'Intro\n\n```js fold\nrun()\n```', settings);
    const expanded = () => view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded');
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('run()') } });
    expect(expanded()).toBe('true');
    updateSettings(settings);
    expect(expanded()).toBe('true');
    view.dispatch({ selection: { anchor: 0 }, effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.contentDOM.textContent).toContain('run()');
    view.dispatch({ effects: setLivePreview.of(true) });
    expect(expanded()).toBe('false');
    updateSettings({ ...settings, headerDisplay: 'none' });
    expect(view.contentDOM.textContent).toContain('run()');
    updateSettings({ ...settings, showIcon: false, showLanguage: false });
    expect(view.dom.querySelector('.motto-header-copy')).toBeNull();
    expect(view.dom.querySelector('.motto-header-toggle')).not.toBeNull();
    expect(view.contentDOM.textContent).not.toContain('run()');
    updateSettings(settings);
    expect(expanded()).toBe('false');
  });

  it('selects only the current block body, then delegates the next select-all to the editor', () => {
    const doc = 'Intro\n\n```js\nfirst()\n\nlast()\n```\n\n```py\nprint(1)\n```\n\nOutro';
    const { view } = fixture(true, doc);
    view.dispatch({ effects: StateEffect.appendConfig.of(keymap.of([{
      key: 'Mod-a',
      run(view) {
        view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
        return true;
      },
    }])) });
    view.dispatch({ selection: { anchor: doc.indexOf('first()') + 2 } });
    const event = () => new KeyboardEvent('keydown', { key: 'a', ctrlKey: true });
    expect(runScopeHandlers(view, event(), 'editor')).toBe(true);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to))
      .toBe('first()\n\nlast()');
    expect(runScopeHandlers(view, event(), 'editor')).toBe(true);
    expect(view.state.selection.main.from).toBe(0);
    expect(view.state.selection.main.to).toBe(doc.length);
    view.dispatch({ selection: { anchor: doc.indexOf('print(1)') + 2 } });
    expect(runScopeHandlers(view, event(), 'editor')).toBe(true);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('print(1)');
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each([
    ['```js\nfirst()\nlast()', 'first()\nlast()'],
    ['```js\nfirst()\n\n```', 'first()\n'],
    ['  ```js\n  first()\n  last()\n  ```', '  first()\n  last()'],
  ])('selects unfinished and blank body lines without requiring headers or numbers in %j', (doc, expected) => {
    const { view, updateSettings } = fixture(true, doc);
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none', lineNumbers: 'none' });
    const anchor = doc.indexOf('first()') + 1;
    view.dispatch({ selection: { anchor: anchor + 2, head: anchor } });
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }), 'editor')).toBe(true);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(expected);
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('leaves select-all unchanged outside the body, across blocks, in source mode and with multiple cursors', () => {
    const { view } = fixture();
    const selectAll = () => runScopeHandlers(view,
      new KeyboardEvent('keydown', { key: 'a', ctrlKey: true }), 'editor');
    for (const anchor of [0, source.indexOf('```ts') + 2, source.indexOf('\n```') + 2]) {
      view.dispatch({ selection: { anchor } });
      expect(selectAll()).toBe(false);
    }
    view.dispatch({ selection: { anchor: source.indexOf('const n'), head: source.indexOf('npm install') } });
    expect(selectAll()).toBe(false);
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.allowMultipleSelections.of(true)) });
    view.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(source.indexOf('const n')),
        EditorSelection.cursor(source.indexOf('npm install')),
      ]),
    });
    expect(selectAll()).toBe(false);
    view.dispatch({
      effects: setLivePreview.of(false),
      selection: { anchor: source.indexOf('const n') },
    });
    expect(selectAll()).toBe(false);
  });

  it('numbers body lines and blanks per block, updates edits, and excludes fences', () => {
    const doc = '```js title:First\nfirst()\n\nlast()\n```\n\n```py\nprint(1)\n```';
    const { view, updateSettings } = fixture(true, doc);
    const numbers = () => [...view.dom.querySelectorAll('.motto-line-number')].map((n) => n.textContent);
    expect(numbers()).toEqual(['1', '2', '3']);
    expect([...view.dom.querySelectorAll('.motto-line-number')].every((n) =>
      n.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(view.contentDOM.querySelectorAll('.motto-numbered-line')).toHaveLength(3);
    const from = doc.indexOf('last()');
    view.dispatch({ changes: { from, insert: 'added()\n' } });
    expect(numbers()).toEqual(['1', '2', '3', '4']);
    expect(view.state.doc.sliceString(0)).toBe(doc.slice(0, from) + 'added()\n' + doc.slice(from));
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(numbers()).toEqual([]);
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'always' });
    expect(numbers()).toEqual(['1']);
    expect(view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    expect(numbers()).toEqual(['1', '2', '3', '4', '1']);
  });

  it('applies each mode to zero, one and two logical lines', () => {
    const single = 'a long single line '.repeat(40);
    const doc = `\`\`\`js\n\`\`\`\n\n\`\`\`js\n${single}\n\`\`\`\n\n\`\`\`js\ntwo()\n\n\`\`\``;
    const { view, updateSettings } = fixture(true, doc);
    for (const [lineNumbers, expected] of [
      ['default', ['1', '2']],
      ['always', ['1', '1', '2']],
      ['none', []],
    ] as const) {
      updateSettings({ ...DEFAULT_SETTINGS, lineNumbers });
      expect([...view.dom.querySelectorAll('.motto-line-number')].map((n) => n.textContent)).toEqual(expected);
    }
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('shows and removes the default gutter when edits cross the two-line threshold', () => {
    const doc = '```js\nfirst()\n```';
    const { view } = fixture(true, doc);
    expect(view.dom.querySelector('.motto-numbered-line')).toBeNull();
    const from = doc.indexOf('\n```');
    const insert = '\nsecond()';
    view.dispatch({ changes: { from, insert } });
    expect([...view.dom.querySelectorAll('.motto-line-number')].map((n) => n.textContent)).toEqual(['1', '2']);
    view.dispatch({ changes: { from, to: from + insert.length } });
    expect(view.dom.querySelector('.motto-line-number')).toBeNull();
    expect(view.dom.querySelector('.motto-numbered-line')).toBeNull();
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('toggles numbers independently of headers and removes them in source mode', () => {
    const { view, updateSettings } = fixture();
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'always', headerDisplay: 'none' });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'none' });
    expect(view.dom.querySelectorAll('.motto-header')).toHaveLength(2);
    expect(view.dom.querySelector('.motto-line-number')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, lineNumbers: 'always' });
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-line-number')).toBeNull();
    view.dispatch({ effects: setLivePreview.of(true) });
    expect(view.dom.querySelectorAll('.motto-line-number')).toHaveLength(2);
    expect(view.state.doc.toString()).toBe(source);
  });

  it('reserves enough gutter space for three-digit numbers and numbers unfinished body lines', () => {
    const doc = `\`\`\`js\n${Array.from({ length: 100 }, (_,n) => `line${n + 1}()`).join('\n')}`;
    const { view } = fixture(true, doc);
    expect(view.contentDOM.querySelector<HTMLElement>('.motto-numbered-line')!
      .style.getPropertyValue('--motto-line-number-width')).toBe('3ch');
    expect(view.dom.querySelector('.motto-line-number')?.textContent).toBe('1');
    const from = doc.indexOf('line2');
    view.dispatch({ selection: { anchor: from } });
    expect(view.state.doc.toString()).toBe(doc);
  });

  it('updates and removes per-block styles while retaining folded code and other metadata', () => {
    const doc = '```ts file:main.ts header-style:warning\nconst n = 1;\n```';
    const { view } = fixture(true, doc);
    const header = () => view.dom.querySelector<HTMLElement>('.motto-header')!;
    const background = () => header().querySelector<HTMLElement>('.motto-header-background');
    expect(background()?.dataset.callout).toBe('warning');
    header().click();
    const from = doc.indexOf('warning');
    view.dispatch({ changes: { from, to: from + 'warning'.length, insert: 'error' } });
    expect(background()?.dataset.callout).toBe('error');
    expect(header().querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(header().querySelector('.motto-header-title')?.textContent).toBe('main.ts');
    expect(view.contentDOM.textContent).not.toContain('const n = 1;');
    const optionStart = view.state.doc.toString().indexOf(' header-style:');
    view.dispatch({ changes: { from: optionStart, to: optionStart + ' header-style:error'.length } });
    expect(background()).toBeNull();
    expect(header().hasAttribute('data-header-style')).toBe(false);
    expect(header().querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    header().click();
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    expect(view.state.doc.toString()).toBe('```ts file:main.ts\nconst n = 1;\n```');
  });

  it('updates per-mode appearance in place without losing the folded state or source', () => {
    const { view, updateSettings } = fixture();
    const header = view.dom.querySelector<HTMLElement>('.motto-header')!;
    header.click();
    updateSettings({
      ...DEFAULT_SETTINGS,
      headerStyles: {
        light: { ...DEFAULT_SETTINGS.headerStyles.light, titleFontSize: 20, iconSize: 'large' },
        dark: { ...DEFAULT_SETTINGS.headerStyles.dark, background: 'custom', backgroundColor: '#112233' },
      },
    });
    expect(view.dom.querySelector('.motto-header')).toBe(header);
    expect(header.style.getPropertyValue('--motto-light-title-size')).toBe('20px');
    expect(header.style.getPropertyValue('--motto-dark-background')).toBe('#112233');
    expect(header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(view.contentDOM.textContent).not.toContain('const n = 1;');
    header.click();
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    expect(view.state.doc.toString()).toBe(source);
  });

  it('does not leave empty code lines above or below a folded whole-document block', () => {
    const doc = '```python file:main.py\nprint(1)\n```';
    const { view } = fixture(true, doc);
    const header = view.dom.querySelector<HTMLElement>('.motto-header')!;
    header.click();
    expect(view.contentDOM.querySelectorAll('.cm-line')).toHaveLength(0);
    expect(view.state.doc.toString()).toBe(doc);
    header.click();
    expect(view.contentDOM.querySelectorAll('.cm-line')).toHaveLength(3);
    expect(view.contentDOM.textContent).toContain('print(1)');
  });

  it('folds whole blocks with a stable keyboard-focusable fold control without modifying Markdown', () => {
    const { view } = fixture();
    const header = view.dom.querySelector<HTMLElement>('.motto-header')!;
    const toggle = header.querySelector<HTMLButtonElement>('.motto-header-toggle')!;
    toggle.focus();
    header.querySelector<HTMLElement>('.motto-header-language')!.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(view.contentDOM.textContent).not.toContain('const n = 1;');
    expect(view.contentDOM.textContent).not.toContain('```ts');
    expect(view.contentDOM.textContent).toContain('npm install');
    expect(view.state.doc.toString()).toBe(source);
    expect(view.dom.querySelector('.motto-header')).toBe(header);
    expect(document.activeElement).toBe(toggle);
    toggle.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    expect(view.state.doc.toString()).toBe(source);
  });

  it('maps folded blocks and header click targets through preceding edits', () => {
    const { view } = fixture();
    const allHeaders = () => [...view.dom.querySelectorAll<HTMLElement>('.motto-header')];
    allHeaders()[0]!.click();
    allHeaders()[1]!.click();
    view.dispatch({ changes: { from: 0, insert: 'New paragraph\n\n' } });
    expect(allHeaders().map((header) => header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    allHeaders()[1]!.click();
    expect(allHeaders().map((header) => header.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
    expect(view.contentDOM.textContent).not.toContain('const n = 1;');
    expect(view.contentDOM.textContent).toContain('npm install');
    const from = view.state.doc.toString().indexOf('```ts');
    const to = view.state.doc.toString().indexOf('```bash');
    view.dispatch({ changes: { from, to } });
    expect(allHeaders()).toHaveLength(1);
    expect(allHeaders()[0]!.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    allHeaders()[0]!.click();
    expect(view.contentDOM.textContent).not.toContain('npm install');
  });

  it('reveals folded code when the cursor is moved into it', () => {
    const { view } = fixture();
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('const n') } });
    expect(view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    expect(view.state.doc.toString()).toBe(source);
  });

  it('reveals folded code when headers are disabled or source mode is entered', () => {
    const { view, updateSettings } = fixture();
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    updateSettings({ ...DEFAULT_SETTINGS, showIcon: false });
    expect(view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('false');
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    updateSettings({ ...DEFAULT_SETTINGS });
    expect(view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    view.dom.querySelector<HTMLElement>('.motto-header')!.click();
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    view.dispatch({ effects: setLivePreview.of(true) });
    expect(view.dom.querySelector('.motto-header-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(view.state.doc.toString()).toBe(source);
  });

  it('keeps headers horizontal despite the native block-widget display rule', () => {
    const style = document.createElement('style');
    style.textContent = `${readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8')}
      .markdown-source-view.mod-cm6 .cm-content > * {
        margin: 0 !important;
        display: block;
      }`;
    document.head.append(style);
    try {
      const { view } = fixture();
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const header = view.dom.querySelector<HTMLElement>('.motto-header')!;
      expect(header.parentElement).toBe(view.contentDOM);
      expect(getComputedStyle(header).display).toBe('flex');
      expect(getComputedStyle(view.contentDOM.querySelector('.cm-line')!).display).toBe('block');
    } finally {
      style.remove();
    }
  });

  it('preserves ordinary and terminal block indentation with the native block-widget styles', () => {
    const style = document.createElement('style');
    style.textContent = `${readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8')}
      .markdown-source-view.mod-cm6 .cm-content > * {
        margin: 0;
        margin-left: 12px !important;
        display: block;
      }`;
    document.head.append(style);
    try {
      const doc = [
        '```python title:test.py', 'print(1)', '```', '',
        '```sh title:Command', 'pwd', '```', '```ansi expand:2', 'first', 'second', 'third', '```', '',
        '```sh cmd expand:1', 'ls', 'id', '```',
      ].join('\n');
      const { view } = fixture(true, doc);
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const output = () => view.dom.querySelector<HTMLElement>('.motto-command-output')!;
      const toggle = () => view.dom.querySelector<HTMLButtonElement>('.motto-output-toggle')!.click();
      const command = view.contentDOM.querySelector('.motto-command-line')!;
      const ordinary = view.contentDOM.querySelector('.motto-header:not(.motto-command-header)')!;
      const header = view.contentDOM.querySelector('.motto-command-header')!;
      const footer = view.contentDOM.querySelector(':scope > .motto-expand-footer')!;
      const expectSameGutter = () => {
        expect(output().parentElement).toBe(view.contentDOM);
        for (const block of [command, header, footer, output()]) {
          expect(getComputedStyle(block).marginLeft).toBe(getComputedStyle(ordinary).marginLeft);
        }
      };
      expectSameGutter();
      expect(getComputedStyle(output()).display).toBe('grid');
      output().querySelector<HTMLButtonElement>('.motto-expand-button')!.click();
      expect(output().classList.contains('motto-command-output-partial')).toBe(false);
      expectSameGutter();
      toggle();
      expect(view.dom.querySelector('.motto-command-output')).toBeNull();
      toggle();
      expect(output().classList.contains('motto-command-output-partial')).toBe(true);
      expect(getComputedStyle(output()).display).toBe('grid');
      expect(getComputedStyle(view.contentDOM.querySelector('.cm-line')!).display).toBe('block');
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      style.remove();
    }
  });

  it('reserves gutter padding despite the native code-line indentation rule', () => {
    const style = document.createElement('style');
    style.textContent = `${readFileSync(new NodeURL('../styles.css', import.meta.url), 'utf8')}
      .markdown-source-view.mod-cm6 .cm-line.HyperMD-codeblock:not(.HyperMD-list-line) {
        padding-inline-start: 16px;
      }`;
    document.head.append(style);
    try {
      const { view } = fixture(true, '```js\nfirst()\nsecond()\n```');
      const sourceView = document.createElement('div');
      sourceView.className = 'markdown-source-view mod-cm6';
      view.dom.before(sourceView);
      sourceView.append(view.dom);
      const line = view.contentDOM.querySelector<HTMLElement>('.motto-numbered-line')!;
      line.classList.add('HyperMD-codeblock');
      expect(getComputedStyle(line).paddingInlineStart).toBe('calc(16px + 2ch + 2.25ch)');
    } finally {
      style.remove();
    }
  });

  it('displays headers at fence starts without replacing code or changing Markdown', () => {
    const { view } = fixture();
    expect([...view.dom.querySelectorAll('.motto-header-title')].map((title) => title.textContent)).toEqual([
      'main.ts', 'Install',
    ]);
    expect(view.state.doc.toString()).toBe(source);
    expect(view.contentDOM.textContent).toContain('const n = 1;');
    expect(view.contentDOM.textContent).toContain('npm install');
  });

  it('updates titles and locations when text before and within a fence changes', () => {
    const { view } = fixture();
    view.dispatch({ changes: { from: 0, insert: 'New paragraph\n\n' } });
    const from = view.state.doc.toString().indexOf('main.ts');
    view.dispatch({ changes: { from, to: from + 'main.ts'.length, insert: 'renamed.ts' } });
    expect(view.dom.querySelector('.motto-header-title')?.textContent).toBe('renamed.ts');
    expect(view.dom.querySelectorAll('.motto-header')).toHaveLength(2);
    expect(view.state.doc.toString()).toContain('file:renamed.ts');
    const end = view.state.doc.toString().indexOf('```bash');
    view.dispatch({ changes: { from: end, to: view.state.doc.length } });
    expect(view.dom.querySelectorAll('.motto-header')).toHaveLength(1);
  });

  it('leaves source mode untouched and responds to native mode switches', () => {
    const { view } = fixture(false);
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    view.dispatch({ effects: setLivePreview.of(true) });
    expect(view.dom.querySelectorAll('.motto-header')).toHaveLength(2);
    view.dispatch({ effects: setLivePreview.of(false) });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(view.state.doc.toString()).toBe(source);
  });

  it('applies settings immediately to every editor and stops tracking destroyed views', () => {
    const { view, updateSettings, headers } = fixture();
    const second = new EditorView({
      state: EditorState.create({ doc: source, extensions: [editorLivePreviewField, headers.extension] }),
      parent: document.body,
    });
    views.push(second);
    updateSettings({ ...DEFAULT_SETTINGS, showIcon: false });
    expect(view.dom.querySelector('.motto-header-icon')).toBeNull();
    expect(second.dom.querySelector('.motto-header-icon')).toBeNull();
    updateSettings({ ...DEFAULT_SETTINGS, headerDisplay: 'none' });
    expect(view.dom.querySelector('.motto-header')).toBeNull();
    expect(second.dom.querySelector('.motto-header')).toBeNull();
    second.destroy();
    views.splice(views.indexOf(second), 1);
    updateSettings({ ...DEFAULT_SETTINGS });
    expect(view.dom.querySelectorAll('.motto-header')).toHaveLength(2);
  });
});
