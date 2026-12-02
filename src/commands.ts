import type { CodeBlock, TerminalContext } from './codeblock';
import { continuationPadding, terminalContinuationMatcher, type ContinuationMatcher } from './terminal-continuation';
import { promptWithoutSeparator, type PromptFieldRange } from './terminal-prompt';

export const DEFAULT_COMMAND_LANGUAGES = ['sh', 'bash', 'zsh', 'csh', 'fish', 'powershell'] as const;

interface PromptPart {
  field?: 'user' | 'host' | 'cwd';
  text: string;
}

export interface CommandPrompt {
  symbol: string;
  inlineContext: string;
  inlineParts?: readonly PromptPart[];
  tooltip: string;
}

function promptParts({ user, host, cwd }: TerminalContext): PromptPart[] {
  const parts: PromptPart[] = [];
  if (user) parts.push({ field: 'user', text: user });
  if (user && host) parts.push({ text: '@' });
  if (host) parts.push({ field: 'host', text: host });
  if ((user || host) && cwd) parts.push({ text: ':' });
  if (cwd) parts.push({ field: 'cwd', text: cwd });
  return parts;
}

export function literalPromptParts(text: string, fields: readonly PromptFieldRange[] = []): PromptPart[] {
  const parts: PromptPart[] = [];
  let end = 0;
  for (const { field, from, to } of fields) {
    if (from < end) continue;
    if (from > end) parts.push({ text: text.slice(end, from) });
    parts.push({ field, text: text.slice(from, to) });
    end = to;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}

export function formatCommandPrompt(language: string, terminal?: TerminalContext): CommandPrompt {
  const text = terminal?.promptText && promptWithoutSeparator(terminal.promptText);
  const symbol = text?.slice(-1) || (language === 'powershell' ? '>' : terminal?.user === 'root' ? '#' : '$');
  const generatedParts = terminal ? promptParts(terminal) : [];
  const generated = generatedParts.map((part) => part.text).join('');
  const context = text ? text.slice(0, -1) : generated;
  const inlineContext = terminal?.promptDisplay === 'inline' ? context : '';
  const parts = inlineContext ? (text ? literalPromptParts(context, terminal?.promptFields) : generatedParts) : undefined;
  return {
    symbol,
    inlineContext,
    ...(parts ? { inlineParts: parts } : {}),
    tooltip: context && terminal?.promptDisplay ? `${context}${symbol}` : '',
  };
}

export function commandPromptPrefix(language: string, terminal: TerminalContext): string {
  const raw = terminal.promptText;
  if (raw) return /[ \t]$/u.test(raw) ? raw : `${raw} `;
  if (!terminal.user && !terminal.host && !terminal.cwd) return '';
  const { inlineContext, symbol } = formatCommandPrompt(language, { ...terminal, promptDisplay: 'inline' });
  return `${inlineContext}${symbol} `;
}

export interface CommandRange {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
}

export function continuesCommand(line: string, language: string): boolean {
  const suffix = language === 'powershell' ? /`+$/ : /\\+$/;
  return (line.match(suffix)?.[0].length ?? 0) % 2 === 1;
}

export function splitCommands(text: string, language: string, multi = false): CommandRange[] {
  if (!multi) return text.trim()
    ? [{ from: 0, to: text.length, startLine: 0, endLine: text.split('\n').length - 1 }] : [];
  const commands: CommandRange[] = [];
  let offset = 0;
  let from = 0;
  let startLine = 0;
  let continued = false;
  for (const [lineNumber, line] of text.split('\n').entries()) {
    if (!continued) {
      from = offset;
      startLine = lineNumber;
    }
    const to = offset + line.length;
    continued = continuesCommand(line, language);
    if ((!continued || to === text.length) && text.slice(from, to).trim()) {
      commands.push({ from, to, startLine, endLine: lineNumber });
    }
    offset = to + 1;
  }
  return commands;
}

type CommandSource = Pick<CodeBlock, 'text' | 'language' | 'terminal'>;

export function commandContinuationPrefixes(
  { text, language, terminal }: CommandSource, match = terminalContinuationMatcher(),
): {
  line: number; from: number; to: number;
}[] {
  if (!terminal || terminal.multi || !text.includes('\n')) return [];
  const padding = continuationPadding(commandPromptPrefix(language, terminal));
  const prefixes: { line: number; from: number; to: number }[] = [];
  let from = 0;
  for (const [line, value] of text.split('\n').entries()) {
    if (line > 0) {
      const length = match(value, language, padding);
      if (length) prefixes.push({ line, from, to: from + length });
    }
    from += value.length + 1;
  }
  return prefixes;
}

export function commandBodyRanges(from: number, to: number, prefixes: ReturnType<typeof commandContinuationPrefixes>): {
  from: number; to: number;
}[] {
  const ranges: { from: number; to: number }[] = [];
  for (const prefix of prefixes) {
    if (prefix.to <= from) continue;
    if (prefix.from >= to) break;
    if (prefix.from > from) ranges.push({ from, to: prefix.from });
    from = prefix.to;
  }
  if (from < to) ranges.push({ from, to });
  return ranges;
}

export function commandCopyText(
  block: CommandSource, range = { from: 0, to: block.text.length }, prefixes = commandContinuationPrefixes(block),
): string {
  return commandBodyRanges(range.from, range.to, prefixes).map(({ from, to }) => block.text.slice(from, to)).join('');
}

export function sessionCommandCopies(blocks: readonly CommandSource[], match: ContinuationMatcher): string[] {
  return blocks.flatMap((block) => {
    const prefixes = commandContinuationPrefixes(block, match);
    return splitCommands(block.text, block.language, block.terminal?.multi)
      .map((range) => commandCopyText(block, range, prefixes));
  });
}
