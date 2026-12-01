import { ansiText, encodeAnsiSource, normalizeTerminalLine, trailingAnsiSgr } from './ansi-text';
import { continuesCommand, formatCommandPrompt } from './commands';
import { continuationPadding, terminalContinuationMatcher } from './terminal-continuation';
import { createPromptDetector, type PromptDetector, type TranscriptPrompt } from './terminal-prompt';

export interface TranscriptEntry {
  prompt: TranscriptPrompt;
  command: string;
  output: readonly string[];
  firstLine?: string;
}

export type TranscriptResult = { entries: TranscriptEntry[] } |
  { error: 'missing-prompt' | 'missing-command' | 'output-before-command' | 'all-commands-ignored' };

// eslint-disable-next-line no-control-regex -- Fish's Ctrl-C redraw can contain a literal ETX.
const fishInterruptRedraw = /^(?:\^C|\u0003)\u00b6[ \t]*/u;

export function splitTerminalTranscript(text: string): string[] {
  const lines = text.replace(/\r+\n/gu, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map(normalizeTerminalLine);
}

export function parseTerminalTranscript(
  text: string | readonly string[], detect: PromptDetector = createPromptDetector(), ignoredCommandSuffixes: readonly string[] = [],
  editable = false, matchContinuation = terminalContinuationMatcher(),
): TranscriptResult {
  const lines = typeof text === 'string' ? splitTerminalTranscript(text) : text;
  let lastCommandLine = lines[0] ?? '';
  const first = detect(ansiText(lastCommandLine), undefined);
  if (!first) return { error: 'missing-prompt' };

  const entries: TranscriptEntry[] = [];
  let reference = first.prompt;
  let prompt = first.prompt;
  let padding = continuationPadding(prompt.text);
  let firstLine = ansiText(lastCommandLine);
  let command = first.command.trim() ? [first.command] : [];
  let output: string[] = [];
  let hasOutput = false;
  let seenCommand = command.length > 0;
  let continued = seenCommand && continuesCommand(first.command, prompt.language);
  let ignored = false;
  const flush = () => {
    if (command.length === 0 && !hasOutput) return;
    const text = command.join('\n');
    const input = text.trimEnd();
    if (ignoredCommandSuffixes.some((suffix) =>
      suffix && (input.endsWith(suffix) || (suffix === '^C' && input.endsWith('\u0003'))))) {
      ignored = true;
      return;
    }
    entries.push({ prompt, command: text, output: hasOutput || editable ? output : [],
      ...(editable ? { firstLine } : {}) });
  };

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = ansiText(raw);
    const redraw = prompt.language === 'sh' && command.length > 0 ? fishInterruptRedraw.exec(line) : null;
    const afterInterrupt = redraw ? detect(line.slice(redraw[0].length), reference) : undefined;
    const next = afterInterrupt ?? (continued ? undefined : detect(line, reference));
    if (!next && (continued || (command.length > 0 && output.length === 0 &&
        matchContinuation(line, prompt.language, padding)))) {
      command.push(line);
      lastCommandLine = raw;
      continued = continuesCommand(line, prompt.language);
      continue;
    }
    if (next) {
      if (afterInterrupt) {
        output.push('^C');
        hasOutput = true;
      }
      flush();
      prompt = next.prompt;
      padding = continuationPadding(prompt.text);
      firstLine = afterInterrupt && redraw ? line.slice(redraw[0].length) : line;
      if (!next.approximate) reference = prompt;
      command = next.command.trim() ? [next.command] : [];
      lastCommandLine = raw;
      output = [];
      hasOutput = false;
      seenCommand ||= command.length > 0;
      continued = command.length > 0 && continuesCommand(next.command, prompt.language);
    } else if (seenCommand) {
      output.push(output.length === 0 ? trailingAnsiSgr(lastCommandLine) + raw : raw);
      hasOutput ||= line.trim().length > 0;
    } else if (line.trim()) {
      return { error: 'output-before-command' };
    }
  }
  flush();
  return entries.length > 0 ? { entries } : { error: ignored ? 'all-commands-ignored' : 'missing-command' };
}

function quoteTerminalOption(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function terminalFence(info: string, body: string): string {
  let length = 3;
  const tilde = info.includes('`');
  for (const match of body.matchAll(tilde ? /~{3,}/g : /`{3,}/g)) length = Math.max(length, match[0].length + 1);
  const mark = (tilde ? '~' : '`').repeat(length);
  return `${mark}${info}\n${body}\n${mark}`;
}

export function formatTerminalTranscript(entries: readonly TranscriptEntry[], keepAnsi: boolean): string {
  const fences: string[] = [];
  for (const { prompt, command, output } of entries) {
    const multiline = command.includes('\n');
    const info = `${prompt.language} cmd${multiline ? ' multiline' : ''}`;
    fences.push(terminalFence(info + terminalPromptOptions(prompt.language, prompt.text, prompt.context, multiline), command));
    if (output.length > 0) {
      const body = output.join('\n');
      fences.push(terminalFence(keepAnsi ? 'ansi' : 'plaintext', keepAnsi ? encodeAnsiSource(body) : ansiText(body)));
    }
  }
  return fences.join('\n');
}

export function terminalPromptOptions(
  language: string, text: string, context: TranscriptPrompt['context'], multiline: boolean, hide = true,
): string {
  let info = '';
  if (context?.user && context.host && context.cwd) {
    info += ` prompt:${quoteTerminalOption(`${context.user}@${context.host}:${context.cwd}`)}`;
  } else if (context?.cwd) {
    info += ` cwd:${quoteTerminalOption(context.cwd)}`;
  }
  const formatted = formatCommandPrompt(language, { ...context, promptDisplay: 'hide' });
  // Multiline commands need the original width even when the prompt is just a symbol.
  const needsText = text !== (formatted.tooltip || formatted.symbol) || (multiline && !context?.cwd);
  if (needsText) info += ` prompt-text:${quoteTerminalOption(text)}`;
  if (hide && (needsText || context?.cwd)) info += ' prompt-display:hide';
  return info;
}
