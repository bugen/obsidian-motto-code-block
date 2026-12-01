import { ansiText, decodeAnsiSource, encodeAnsiSource } from './ansi-text';
import { parseCodeBlocks, withoutTerminalCommandOptions, type CodeBlock } from './codeblock';
import { formatCommandPrompt } from './commands';
import type { MottoSettings } from './settings';
import { createPromptDetector, literalPromptContext, type TranscriptPrompt } from './terminal-prompt';
import { terminalFence, terminalPromptOptions, type TranscriptEntry } from './terminal-transcript';

type RangeKind = 'command' | 'output';

interface OriginalRange {
  start: number;
  end: number;
  kind: RangeKind;
  block: CodeBlock;
  info: string;
  markdown: string;
  promptLength: number;
}

export interface TerminalRange {
  start: number;
  kind: RangeKind;
  promptLength: number;
  language: string;
  original?: OriginalRange;
}

export interface TerminalSession {
  lines: readonly string[];
  ranges: TerminalRange[];
  keepAnsi: boolean;
}

export type TerminalSessionOrigin = 'paste' | 'note';
export type EditTerminalSession = (session: TerminalSession, path: string, origin: TerminalSessionOrigin) => Promise<string | undefined>;

export function sessionForPaste(entries: readonly TranscriptEntry[], keepAnsi: boolean): TerminalSession {
  const lines: string[] = [];
  const ranges: TerminalRange[] = [];
  for (const { prompt, command, output, firstLine } of entries) {
    const [first, ...rest] = command.split('\n');
    const line = firstLine ?? `${prompt.text} ${first ?? ''}`;
    const promptLength = prompt.text.length + Number(/[ \t]/u.test(line.charAt(prompt.text.length)));
    ranges.push({ start: lines.length, kind: 'command', promptLength, language: prompt.language });
    lines.push(line, ...rest);
    if (output.length) {
      ranges.push({ start: lines.length, kind: 'output', promptLength: 0, language: prompt.language });
      lines.push(...output);
    }
  }
  return { lines, ranges, keepAnsi };
}

export function sessionForNote(source: string, blocks: readonly CodeBlock[]): {
  session: TerminalSession; from: number; to: number;
} | undefined {
  if (!blocks.length) return;
  const lines: string[] = [];
  const ranges: TerminalRange[] = [];
  const endOfFence = (block: CodeBlock) =>
    source.slice(block.to - 1, block.to + 1) === '\r\n' ? block.to - 1 : block.to;
  const append = (block: CodeBlock, kind: RangeKind, language: string): boolean => {
    const opening = source.slice(block.from, source.indexOf('\n', block.from));
    const fence = /^(?:`{3,}|~{3,})(.*)$/u.exec(opening.trimEnd());
    if (!fence || block.unclosed) return false;
    const raw = block.language === 'ansi' ? decodeAnsiSource(block.text, block.ansiRaw) : block.text;
    const body = raw.split('\n');
    const terminal = kind === 'command' ? block.terminal : undefined;
    let promptLength = 0;
    if (terminal && (terminal.promptText || terminal.user || terminal.host || terminal.cwd)) {
      const { inlineContext, symbol } = formatCommandPrompt(block.language, { ...terminal, promptDisplay: 'inline' });
      const prefix = `${inlineContext}${symbol} `;
      promptLength = prefix.length;
      body[0] = prefix + body[0];
    }
    const start = lines.length;
    lines.push(...body);
    ranges.push({ start, kind, promptLength, language, original: {
      kind, start, end: lines.length, block, info: fence[1]!.trim(), promptLength,
      markdown: source.slice(block.from, endOfFence(block)).replaceAll('\r\n', '\n'),
    } });
    return true;
  };
  for (const block of blocks) {
    if (!append(block, 'command', block.language)) return;
    if (block.terminal?.output && !append(block.terminal.output, 'output', block.language)) return;
  }
  const first = blocks[0]!;
  const last = blocks[blocks.length - 1]!;
  return {
    session: { lines, ranges,
      keepAnsi: !ranges.some(({ kind }) => kind === 'output') ||
        ranges.some(({ original }) => original?.kind === 'output' && original.block.language === 'ansi') },
    from: first.from, to: endOfFence(last.terminal?.output ?? last),
  };
}

export function sessionRangeEnd(session: TerminalSession, index: number): number {
  return session.ranges[index + 1]?.start ?? session.lines.length;
}

export function makeSessionPromptFinder(session: TerminalSession, patterns: readonly RegExp[]): (range: TerminalRange) => number {
  const references: { start: number; prompt: TranscriptPrompt }[] = [];
  const modeFor = (range: TerminalRange) => range.language === 'powershell' ? 'powershell' : 'shell';
  for (const range of session.ranges) {
    if (range.kind !== 'command' || !range.promptLength) continue;
    const text = ansiText(session.lines[range.start]!).slice(0, range.promptLength).trimEnd();
    const result = createPromptDetector(patterns, modeFor(range))(text, undefined);
    if (result?.prompt.text === text) references.push({ start: range.start, prompt: result.prompt });
  }
  return (range) => {
    const mode = modeFor(range);
    const text = ansiText(session.lines[range.start]!);
    const language = mode === 'powershell' ? 'powershell' : 'sh';
    let reference: TranscriptPrompt | undefined;
    for (const entry of references) {
      if (entry.prompt.language !== language) continue;
      if (entry.start > range.start) {
        reference ??= entry.prompt;
        break;
      }
      reference = entry.prompt;
    }
    const result = createPromptDetector(patterns, mode)(text, reference);
    return result ? text.length - result.command.length : 0;
  };
}

type RangeChange = 'grow' | 'shrink' | 'delete' | 'toggle' | { split: number };

export function changeSessionRange(
  session: TerminalSession, index: number, change: RangeChange, findPrompt: (range: TerminalRange) => number,
): number {
  const range = session.ranges[index]!;
  const next = session.ranges[index + 1];
  const opposite = range.kind === 'command' ? 'output' : 'command';
  if (typeof change === 'object') {
    if (change.split <= range.start || change.split >= sessionRangeEnd(session, index)) return range.start;
    const added: TerminalRange = { start: change.split, kind: opposite, promptLength: 0, language: range.language };
    if (added.kind === 'command') added.promptLength = findPrompt(added);
    session.ranges.splice(index + 1, 0, added);
    return added.start;
  }
  if (change === 'toggle') {
    range.kind = opposite;
    range.promptLength = opposite === 'command' ? findPrompt(range) : 0;
  } else if (change === 'delete' && index > 0) {
    session.ranges.splice(index, 1);
    return session.ranges[index - 1]!.start;
  } else if (next && ((change === 'grow' && sessionRangeEnd(session, index + 1) - next.start > 1) ||
      (change === 'shrink' && next.start - range.start > 1))) {
    next.start += change === 'grow' ? 1 : -1;
    if (next.kind === 'command') next.promptLength = findPrompt(next);
  }
  return range.start;
}

export function sessionChanged(session: TerminalSession, initial: readonly TerminalRange[]): boolean {
  return session.ranges.length !== initial.length || session.ranges.some(({ start, kind, promptLength }, index) => {
    const other = initial[index];
    return start !== other?.start || kind !== other.kind || promptLength !== other.promptLength;
  });
}

export function sessionError(session: TerminalSession): string | undefined {
  if (session.ranges[0]?.kind !== 'command') return 'The session must begin with a command range.';
  if (session.ranges.some(({ kind }, index) => kind === 'output' && session.ranges[index - 1]?.kind !== 'command')) {
    return 'Each command range can have only one output range.';
  }
  for (const range of session.ranges) {
    if (range.kind !== 'command' || !range.promptLength) continue;
    const prompt = ansiText(session.lines[range.start]!).slice(0, range.promptLength).trimEnd();
    if (!/[$#>%]$/u.test(prompt)) return `The prompt on line ${range.start + 1} must end with $, #, % or >.`;
  }
}

export function formatTerminalSession(session: TerminalSession): string {
  return session.ranges.map((range, index) => {
    const { start, kind, promptLength, language } = range;
    const end = sessionRangeEnd(session, index);
    const original = range.original?.kind === kind ? range.original : undefined;
    const resized = !original || original.start !== start || original.end !== end;
    const changedPrompt = !original || original.start !== start || original.promptLength !== promptLength;
    if (!resized && !changedPrompt) return original.markdown;
    const lines = session.lines.slice(start, end);
    if (kind === 'output') {
      const outputLanguage = original?.block.language ?? (session.keepAnsi ? 'ansi' : 'plaintext');
      const raw = lines.join('\n');
      const body = outputLanguage === 'ansi' ? (original?.block.ansiRaw ? raw : encodeAnsiSource(raw)) : ansiText(raw);
      return terminalFence(original?.info ?? outputLanguage, body);
    }
    const line = ansiText(lines[0]!);
    const prompt = line.slice(0, promptLength).trimEnd();
    let info = original ? withoutTerminalCommandOptions(original.info, changedPrompt, resized) : `${language} cmd`;
    if (resized && lines.length > 1) info += ' multiline';
    if (changedPrompt && /[$#>%]$/u.test(prompt)) {
      info += terminalPromptOptions(language, prompt, literalPromptContext(prompt), lines.length > 1, !original);
    } else if (changedPrompt && promptLength) {
      // Show the original line in Preview when its selected prompt cannot be saved.
      return terminalFence(info, lines.map(ansiText).join('\n'));
    }
    lines[0] = line.slice(promptLength);
    return terminalFence(info, lines.map(ansiText).join('\n'));
  }).join('\n');
}

export function noteSessionReplacement(
  source: string, from: number, to: number, markdown: string, settings: MottoSettings,
): string {
  const endOfLine = source.indexOf('\n', to);
  const lineBreak = source.slice(from, source.indexOf('\n', from)).endsWith('\r') ? '\r\n' : '\n';
  const insert = markdown.replaceAll('\n', lineBreak);
  if (endOfLine === -1) return insert;
  const updated = source.slice(0, from) + insert + source.slice(to);
  const next = endOfLine + 1 + insert.length - (to - from);
  const following = parseCodeBlocks(updated, settings).blocks.find((block) => block.from === next);
  // If the last command lost its output, it must not claim an unrelated neighboring fence.
  return following?.commandFrom !== undefined ? insert + lineBreak : insert;
}
