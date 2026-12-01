import { Notice, type Editor, type EditorPosition } from 'obsidian';
import { ansiText } from './ansi-text';
import { padMarkdownBlock } from './markdown-insert';
import { terminalContinuationMatcher } from './terminal-continuation';
import type { MottoSettings } from './settings';
import { compilePromptPatterns, createPromptDetector, type TranscriptShellMode } from './terminal-prompt';
import { sessionForPaste, type EditTerminalSession } from './terminal-session';
import { formatTerminalTranscript, parseTerminalTranscript, splitTerminalTranscript } from './terminal-transcript';

export interface TerminalPasteOptions {
  mode?: TranscriptShellMode;
  keepAnsi: boolean;
}

export interface TerminalPasteStart {
  startLine: number;
  keepAnsi: boolean;
  mode: TranscriptShellMode;
}

export type ChooseTerminalPasteStart = (
  lines: readonly string[], keepAnsi: boolean, mode?: TranscriptShellMode,
) => Promise<TerminalPasteStart | undefined>;

function samePosition(a: EditorPosition, b: EditorPosition): boolean {
  return a.line === b.line && a.ch === b.ch;
}

export async function pasteTerminalTranscript(
  editor: Editor, readClipboard: () => Promise<string>, isCurrent: () => boolean,
  settings: Pick<MottoSettings, 'terminalPromptPatterns' | 'terminalContinuationPatterns' | 'terminalIgnoredCommandSuffixes'>,
  { keepAnsi, mode }: TerminalPasteOptions, chooseStart: ChooseTerminalPasteStart,
  editSession: EditTerminalSession, path: string,
): Promise<void> {
  const interactive = mode === undefined;
  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  const selected = editor.getSelection();
  const source = interactive ? editor.getValue() : undefined;
  const { patterns, invalid } = compilePromptPatterns(
    settings.terminalPromptPatterns.map(({ source, enabled }) => enabled ? source : ''),
  );
  const ignoredSuffixes = settings.terminalIgnoredCommandSuffixes.split(/\r?\n/).map((suffix) => suffix.trim()).filter(Boolean);
  if (invalid.length > 0) {
    new Notice(`Motto Code Block: Invalid terminal prompt pattern(s) at position ${invalid.join(', ')}.`);
    return;
  }
  let text: string;
  try {
    text = await readClipboard();
  } catch {
    new Notice('Motto Code Block: Could not read the clipboard.');
    return;
  }
  const ensurePasteLocation = () => {
    if (isCurrent() && samePosition(editor.getCursor('from'), from) &&
        samePosition(editor.getCursor('to'), to) && editor.getSelection() === selected &&
        (source === undefined || editor.getValue() === source)) return true;
    new Notice('Motto Code Block: The paste location changed. Run the command again.');
    return false;
  };
  if (!ensurePasteLocation()) return;

  const lines = splitTerminalTranscript(text);
  let startLine = 0;
  if (mode === undefined || !createPromptDetector(patterns, mode)(ansiText(lines[0] ?? ''), undefined)) {
    const choice = await chooseStart(lines, keepAnsi, mode);
    if (!choice || !ensurePasteLocation()) return;
    ({ startLine, keepAnsi } = choice);
    mode ??= choice.mode;
  }
  const parsed = parseTerminalTranscript(
    startLine === 0 ? lines : lines.slice(startLine), createPromptDetector(patterns, mode), ignoredSuffixes, interactive,
    terminalContinuationMatcher(settings.terminalContinuationPatterns),
  );
  if ('error' in parsed) {
    const messages = {
      'missing-prompt': `Line ${startLine + 1} must start with ${mode === 'powershell' ? 'a PowerShell' : 'a shell'} prompt.`,
      'missing-command': 'No commands were found in the copied transcript.',
      'output-before-command': 'The copied transcript contains output before the first command.',
      'all-commands-ignored': 'All copied commands match an ignored command suffix.',
    };
    new Notice(`Motto Code Block: ${messages[parsed.error]}`);
    return;
  }
  const markdown = interactive ? await editSession(sessionForPaste(parsed.entries, keepAnsi), path, 'paste')
    : formatTerminalTranscript(parsed.entries, keepAnsi);
  if (markdown === undefined || (interactive && !ensurePasteLocation())) return;
  editor.replaceSelection(padMarkdownBlock(editor, markdown, from, to));
}
