import { parser } from '@lezer/markdown';
import { solidHippoColor } from './hippo-colors';
import { parseSessionHeader, type SessionHeader } from './session-header';
import { DEFAULT_SETTINGS, isLanguageEnabled, type MottoSettings } from './settings';
import { configuredPromptPatterns, isLiteralPrompt, literalPromptFields, promptMetadata, promptWithoutSeparator,
  type PromptFieldRange } from './terminal-prompt';

export interface TerminalContext {
  user?: string;
  host?: string;
  cwd?: string;
  promptText?: string;
  promptFields?: readonly PromptFieldRange[];
  promptDisplay?: 'inline' | 'hide';
}

export type CommandSessionPosition = 'single' | 'first' | 'middle' | 'last';

export interface TerminalBlock extends TerminalContext {
  multi?: true;
  output?: CodeBlock;
  session?: CommandSessionPosition;
  sessionFrom?: number;
  sessionHeader?: SessionHeader;
}

export interface HippoFarmOptions {
  count: number;
  size: number;
  height: number;
  speed: number;
  hippoColor: string;
  farmColor: string;
  tapMyHippo?: boolean;
  speechBubbleColor: string;
}

export interface CodeBlock {
  from: number;
  to: number;
  startLine: number;
  endLine: number;
  lineCount: number;
  language: string;
  title: string;
  hasParameters: boolean;
  exclude?: boolean;
  unclosed?: true;
  terminal?: TerminalBlock;
  infoRange?: { from: number; to: number };
  commandFrom?: number;
  headerStyle?: string;
  fold?: boolean;
  previewLines?: number;
  ansiRaw?: true;
  hippoBig?: true;
  hippoFarm?: HippoFarmOptions;
  text: string;
}

export function isHippoBlock(block: CodeBlock): boolean {
  return Boolean(block.hippoBig || block.hippoFarm);
}

function boundedInteger(value: string | undefined, min: number, max: number, fallback: number): number {
  return value !== undefined && /^[+-]?\d+$/.test(value) ? Math.min(max, Math.max(min, Number(value))) : fallback;
}

const farmOptionNames = new Set([
  'hippo_num', 'hippo_size', 'hippo_speed', 'hippo_color', 'farm_height', 'farm_color', 'tap_my_hippo', 'speech_bubble_color',
]);
const farmColorOptions = new Set(['hippo_color', 'farm_color', 'speech_bubble_color']);

const foldOptions = new Map([['fold', true], ['expand', false], ['unfold', false]]);
const valueOptions = new Map([
  ['title', 'title'], ['file', 'file'], ['header-style', 'header-style'], ['prompt', 'prompt'],
  ['prompt-display', 'prompt-display'], ['pmt', 'prompt'],
  ['user', 'user'], ['host', 'host'], ['cwd', 'cwd'],
  ['directory', 'cwd'], ['dir', 'cwd'], ['wd', 'cwd'], ['pwd', 'cwd'],
]);
const cliOptions = new Map([
  ['-u', 'user'], ['--user', 'user'], ['-h', 'host'], ['--host', 'host'],
  ['-d', 'cwd'], ['--cwd', 'cwd'], ['-p', 'prompt'], ['--prompt', 'prompt'],
  ['-s', 'prompt-display'], ['--prompt-display', 'prompt-display'], ['-m', 'multi'], ['--multi', 'multi'],
]);

interface InfoOption {
  key: string;
  alias?: string;
  space: number;
  from: number;
  to: number;
  value?: string;
  unclosed?: boolean;
}

export interface Diagnostic {
  line: number;
  message: string;
}

function infoLanguage(info: string): { language: string; optionsFrom: number } {
  const trimmed = info.trimStart();
  const languageMatch = /^([^\s:=]+)(?=\s|$)/.exec(trimmed);
  const firstToken = languageMatch?.[1]?.toLowerCase() ?? '';
  const language = foldOptions.has(firstToken) || firstToken === 'exclude' ? '' : firstToken;
  return { language, optionsFrom: info.length - trimmed.length + (language ? languageMatch![0].length : 0) };
}

function* infoOptions(info: string, index: number, hippo = false, allowCli = true): Generator<InfoOption> {
  let cli = false;
  while (index < info.length) {
    const space = index;
    while (index < info.length && /\s/.test(info[index]!)) index++;
    if (index === info.length) break;
    const from = index;
    while (index < info.length && !/[\s:=]/.test(info[index]!)) index++;
    const keyEnd = index;
    const name = info.slice(from, keyEnd).toLowerCase();
    const canonical = cli && space < from ? cliOptions.get(name) : undefined;
    const key = canonical ?? name;
    const option = { key, space, from, ...(canonical ? { alias: name } : {}) };
    while (index < info.length && /\s/.test(info[index]!)) index++;
    const next = info[index];
    const assigned = next === ':' || next === '=';
    const cliValue = canonical !== undefined && key !== 'multi';
    let valueFrom: number | undefined;
    if (!cliValue) {
      if (assigned) valueFrom = index + 1;
    } else if (name.startsWith('--')) {
      if (info[keyEnd] === '=') valueFrom = keyEnd + 1;
    } else if (index > keyEnd && next !== undefined && !/^[-:=]/.test(next)) {
      valueFrom = index;
    }
    if (valueFrom === undefined) {
      if (allowCli && !assigned && (key === 'cmd' || key === 'command')) cli = true;
      index = keyEnd;
      yield { ...option, to: index };
      continue;
    }
    index = valueFrom;
    if (cliValue) {
      if (index === info.length || /\s/.test(info[index]!)) {
        yield { ...option, to: index };
        continue;
      }
    } else {
      while (index < info.length && /\s/.test(info[index]!)) index++;
      if (hippo && farmOptionNames.has(key) && index > valueFrom && /^[^\s:=]+[=:]/.test(info.slice(index))) {
        yield { ...option, to: valueFrom };
        continue;
      }
    }
    const quote = info[index];
    let value = '';
    if (quote === '"' || quote === "'") {
      index++;
      while (index < info.length && info[index] !== quote) {
        const char = info[index++]!;
        if (char === '\\' && (info[index] === quote || info[index] === '\\')) {
          value += info[index++]!;
        } else value += char;
      }
      if (info[index] !== quote) {
        yield { ...option, to: index, value, unclosed: true };
        break;
      }
      index++;
    } else {
      const valueStart = index;
      const rgb = hippo && farmColorOptions.has(key) ? /^rgb\([^()]*\)(?=\s|$)/i.exec(info.slice(index)) : null;
      if (rgb) index += rgb[0].length;
      else while (index < info.length && !/\s/.test(info[index]!)) index++;
      value = info.slice(valueStart, index);
    }
    yield { ...option, to: index, value };
  }
}

export function updatePromptDisplayInfo(info: string, mode: 'hide' | 'inline' | 'header'): string | undefined {
  const options = [...infoOptions(info, infoLanguage(info).optionsFrom)];
  if (options.some(({ unclosed }) => unclosed)) return;
  const displays = options.filter(({ key }) => key === 'prompt-display');
  const displayOption = (alias?: string) =>
    `${alias ?? 'prompt-display'}${alias === '-s' ? ' ' : alias ? '=' : ':'}${mode}`;
  if (mode !== 'header' && displays.length === 0) {
    const end = info.trimEnd().length;
    const alias = options.some((option) => option.alias) ? '--prompt-display' : undefined;
    return `${info.slice(0, end)} ${displayOption(alias)}${info.slice(end)}`;
  }
  let edited = info;
  for (let index = displays.length - 1; index >= 0; index--) {
    const { alias, space, from, to, value } = displays[index]!;
    const adjacent = to < edited.length && !/\s/.test(edited[to]!);
    if (index === 0 && mode !== 'header') {
      if (value?.toLowerCase() !== mode) {
        edited = `${edited.slice(0, from)}${displayOption(alias)}${adjacent ? ' ' : ''}${edited.slice(to)}`;
      }
    } else {
      edited = edited.slice(0, adjacent ? from : space) + edited.slice(to);
    }
  }
  return edited;
}

export function withoutTerminalCommandOptions(info: string, prompt: boolean, removeMulti: boolean): string {
  const { optionsFrom } = infoLanguage(info);
  const options = [...infoOptions(info, optionsFrom)].filter(({ key }) =>
    (removeMulti && key === 'multi') ||
    (prompt && valueOptions.get(key) === 'prompt'));
  for (const { space, to } of options.reverse()) {
    info = info.slice(0, space) + info.slice(to);
  }
  return info.trimEnd();
}

export function parseInfo(
  info: string, patterns = configuredPromptPatterns(DEFAULT_SETTINGS.terminalPromptPatterns).patterns,
  isCommandLanguage = (language: string) => DEFAULT_SETTINGS.commandLanguages.includes(language),
): {
  language: string; title: string; hasParameters: boolean;
  exclude?: boolean;
  explicitCommand?: true;
  multi?: true;
  hippoBig?: true;
  hippoFarm?: HippoFarmOptions;
  context?: TerminalContext;
  headerStyle?: string; fold?: boolean; previewLines?: number; ansiRaw?: true; diagnostics: string[];
} {
  const { language, optionsFrom } = infoLanguage(info);
  const values = new Map<string, string>();
  const farmValues = new Map<string, string | undefined>();
  const diagnostics: string[] = [];
  let hasParameters = false;
  let hasPromptParameters = false;
  let fold: boolean | undefined;
  let previewLines: number | undefined;
  let command = false;
  let multi = false;
  let exclude = false;
  let hippoBig = false;
  let farm = false;
  for (const { key, alias, value, unclosed } of infoOptions(info, optionsFrom, language === 'hippo', isCommandLanguage(language))) {
    if (language === 'hippo' && farmOptionNames.has(key)) {
      farmValues.set(key, unclosed ? undefined : value?.trim().toLowerCase());
      continue;
    }
    const hasValue = value !== undefined;
    const valueKey = key === 'encoding' && language === 'ansi' ? key : valueOptions.get(key);
    if (hasValue && (valueKey === 'prompt' ||
      valueKey === 'user' || valueKey === 'host' || valueKey === 'cwd')) {
      hasPromptParameters = true;
    } else if (foldOptions.has(key) ||
      (hasValue && valueKey !== undefined && valueKey !== 'prompt-display' && valueKey !== 'encoding')) {
      hasParameters = true;
    }
    if (!hasValue) {
      if (foldOptions.has(key)) {
        fold = foldOptions.get(key);
        previewLines = undefined;
      } else if (key === 'cmd' || key === 'command') command = true;
      else if (key === 'multi') multi = true;
      else if (key === 'exclude') exclude = true;
      else if (key === 'big' && language === 'hippo') hippoBig = true;
      else if (key === 'farm' && language === 'hippo') farm = true;
      else if (key === 'prompt-display') diagnostics.push(`The "${alias ?? key}" option requires "inline" or "hide".`);
      else if (valueKey === 'encoding') diagnostics.push('The "encoding" option requires "raw".');
      else if (alias) diagnostics.push(`The "${alias}" option requires a value.`);
      continue;
    }
    if (unclosed) {
      diagnostics.push(`Unclosed quote in "${alias ?? key}" option.`);
      break;
    }
    if (valueKey !== undefined) values.set(valueKey, value);
    if (key === 'expand' || key === 'unfold') {
      const count = Number(value);
      if (/^\d+$/.test(value) && Number.isSafeInteger(count) && count > 0) {
        fold = false;
        previewLines = count;
      } else diagnostics.push(`Invalid "${key}" line count. Use a positive whole number.`);
    } else if (key === 'fold' || key === 'cmd' || key === 'command' || key === 'exclude' || key === 'multi') {
      diagnostics.push(`The "${alias ?? key}" option does not take a value.`);
    }
  }
  const headerStyle = values.get('header-style')?.toLowerCase();
  const validStyle = headerStyle !== undefined && /^[a-z0-9_-]+$/.test(headerStyle);
  if (headerStyle !== undefined && !validStyle) {
    diagnostics.push('Invalid "header-style" option. Use a callout type containing only letters, numbers, hyphens, or underscores.');
  }
  const context: TerminalContext = {};
  const prompt = values.get('prompt');
  if (prompt !== undefined) {
    if (isLiteralPrompt(prompt)) {
      const text = promptWithoutSeparator(prompt);
      const fields = literalPromptFields(text, patterns);
      Object.assign(context, promptMetadata(text, fields));
      context.promptText = prompt;
      if (fields.length) context.promptFields = fields;
    } else diagnostics.push('Invalid "prompt" option. End the prompt with "$", "#", ">", or "%".');
  }
  for (const key of ['user', 'host', 'cwd'] as const) {
    const value = values.get(key);
    if (value !== undefined) context[key] = value;
  }
  const promptDisplay = values.get('prompt-display')?.toLowerCase();
  if (promptDisplay === 'inline' || promptDisplay === 'hide') context.promptDisplay = promptDisplay;
  else if (promptDisplay !== undefined) {
    diagnostics.push('Invalid "prompt-display" value. Use "inline" or "hide".');
  }
  const encoding = values.get('encoding')?.toLowerCase();
  if (encoding !== undefined && encoding !== 'raw') diagnostics.push('Invalid "encoding" value. Use "raw".');
  const tap = farmValues.get('tap_my_hippo');
  const bubble = farmValues.get('speech_bubble_color');
  return {
    language,
    title: values.get('file') || values.get('title') || '',
    hasParameters: hasParameters || (hasPromptParameters && context.promptDisplay === undefined),
    ...(exclude ? { exclude: true } : {}),
    ...(command ? { explicitCommand: true } : {}),
    ...(multi ? { multi: true } : {}),
    ...(farm ? { hippoFarm: {
      count: boundedInteger(farmValues.get('hippo_num'), 1, 30, 10),
      size: boundedInteger(farmValues.get('hippo_size')?.replace(/px$/, ''), 16, 96, 46),
      height: boundedInteger(farmValues.get('farm_height')?.replace(/px$/, ''), 120, 800, 240),
      speed: boundedInteger(farmValues.get('hippo_speed'), 1, 5, 3),
      hippoColor: solidHippoColor(farmValues.get('hippo_color')) ?? 'random',
      farmColor: solidHippoColor(farmValues.get('farm_color'), true) ?? 'default',
      ...(tap === 'true' || tap === 'false' ? { tapMyHippo: tap === 'true' } : {}),
      speechBubbleColor: bubble === 'random' ? bubble : solidHippoColor(bubble) ?? 'same',
    } } : hippoBig ? { hippoBig: true } : {}),
    ...(command || Object.keys(context).length ? { context } : {}),
    ...(validStyle ? { headerStyle } : {}),
    ...(fold !== undefined ? { fold } : {}),
    ...(previewLines !== undefined ? { previewLines } : {}),
    ...(encoding === 'raw' ? { ansiRaw: true } : {}),
    diagnostics,
  };
}

export function frontmatterEnd(source: string): number {
  const opening = /^(?:\uFEFF)?---[ \t]*\r?\n/.exec(source);
  if (!opening) return 0;
  const closing = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
  closing.lastIndex = opening[0].length;
  const match = closing.exec(source);
  return match ? match.index + match[0].length : source.length;
}

function lineAt(starts: number[], position: number): number {
  let low = 0;
  let high = starts.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= position) low = middle;
    else high = middle;
  }
  return low;
}

export function isCodeBlockEnabled(
  block: CodeBlock, settings: Pick<MottoSettings, 'commandBlocks' | 'languageIncludeList' | 'languageExcludeList'>,
): boolean {
  if (isHippoBlock(block)) return !block.exclude && !settings.languageExcludeList.includes(block.language);
  return !block.exclude && (Boolean(settings.commandBlocks && block.terminal) || isLanguageEnabled(block.language, settings));
}

export function parseCodeBlocks(
  source: string,
  settings: Pick<MottoSettings, 'commandBlocks' | 'commandLanguages' | 'outputLanguages' |
    'languageIncludeList' | 'languageExcludeList' | 'terminalPromptPatterns'> = DEFAULT_SETTINGS,
): { blocks: CodeBlock[]; diagnostics: Diagnostic[] } {
  const { patterns } = configuredPromptPatterns(settings.terminalPromptPatterns);
  const starts = [0];
  for (let index = 0; index < source.length; index++) {
    if (source[index] === '\n') starts.push(index + 1);
  }
  const base = frontmatterEnd(source);
  const blocks: CodeBlock[] = [];
  const pendingDiagnostics = new Map<number, string[]>();
  const adjacent = new Set<number>();
  const explicitCommands = new Set<number>();
  const sessionHeaders = new Map<number, SessionHeader>();
  const isCommandLanguage = (language: string) => settings.commandBlocks &&
    settings.commandLanguages.includes(language) && !settings.languageExcludeList.includes(language);
  parser.parse(source.slice(base)).iterate({
    enter(ref) {
      if (ref.name !== 'FencedCode') return;
      const node = ref.node;
      const infoNode = node.getChild('CodeInfo');
      const info = parseInfo(infoNode ? source.slice(base + infoNode.from, base + infoNode.to) : '', patterns, isCommandLanguage);
      const startLine = lineAt(starts, base + node.from);
      const endLine = lineAt(starts, base + node.to);
      const closed = node.getChildren('CodeMark').length > 1;
      const hippoBig = closed && info.hippoBig;
      const hippoFarm = closed && info.hippoFarm;
      const terminal = !info.hippoBig && !info.hippoFarm && !info.exclude && isCommandLanguage(info.language);
      const isExplicitCommand = terminal && info.explicitCommand;
      if (isExplicitCommand) {
        explicitCommands.add(starts[startLine]!);
        let previous = node.prevSibling;
        while (previous?.name === 'QuoteMark') previous = previous.prevSibling;
        if (previous?.name === 'Blockquote' && lineAt(starts, base + previous.to - 1) === startLine - 1) {
          const from = base + previous.from;
          const line = lineAt(starts, from);
          const quoteDepth = (source.slice(starts[line], from).match(/>/g)?.length ?? 0) + 1;
          const header = parseSessionHeader(source.slice(from, base + previous.to), line, quoteDepth);
          if (header) sessionHeaders.set(starts[startLine]!, header);
        }
      }
      if (info.diagnostics.length > 0) pendingDiagnostics.set(startLine, info.diagnostics);
      blocks.push({
        from: starts[startLine]!,
        to: base + node.to,
        startLine,
        endLine,
        lineCount: Math.max(0, endLine - startLine - (closed ? 1 : 0)),
        language: info.language,
        title: info.title,
        hasParameters: info.hasParameters,
        ...(isExplicitCommand && infoNode ? { infoRange: { from: base + infoNode.from, to: base + infoNode.to } } : {}),
        ...(info.exclude ? { exclude: true } : {}),
        ...(!closed ? { unclosed: true } : {}),
        ...(hippoBig ? { hippoBig: true } : {}),
        ...(hippoFarm ? { hippoFarm } : {}),
        ...(terminal && (info.context || info.multi)
          ? { terminal: { ...info.context, ...(info.multi ? { multi: true } : {}) } } : {}),
        ...(info.headerStyle !== undefined ? { headerStyle: info.headerStyle } : {}),
        ...(info.fold !== undefined ? { fold: info.fold } : {}),
        ...(info.previewLines !== undefined ? { previewLines: info.previewLines } : {}),
        ...(info.ansiRaw ? { ansiRaw: true } : {}),
        text: node.getChildren('CodeText').map((part) => {
          let end = base + part.to;
          if (source[end - 1] === '\r' && source[end] === '\n') end--;
          return source.slice(base + part.from, end);
        }).join('').replaceAll('\r\n', '\n'),
      });
      let next = node.nextSibling;
      while (next?.name === 'QuoteMark') next = next.nextSibling;
      if (closed && next?.name === 'FencedCode' &&
          lineAt(starts, base + next.from) === endLine + 1) {
        adjacent.add(starts[startLine]!);
      }
      return false;
    },
  });
  for (let index = 0; index + 1 < blocks.length; index++) {
    const command = blocks[index]!;
    const output = blocks[index + 1]!;
    if (isHippoBlock(command) || isHippoBlock(output) || command.exclude || output.exclude ||
        command.commandFrom !== undefined || explicitCommands.has(output.from) ||
        !isCommandLanguage(command.language) || !settings.outputLanguages.includes(output.language || 'plaintext') ||
        !adjacent.has(command.from) || !isLanguageEnabled(output.language, settings)) continue;
    command.terminal ??= {};
    command.terminal.output = output;
    output.commandFrom = command.from;
  }
  for (const [index, command] of blocks.entries()) {
    const terminal = command.terminal;
    if (!terminal || !explicitCommands.has(command.from)) continue;
    if (terminal.session === undefined) {
      const header = sessionHeaders.get(command.from);
      if (header) {
        terminal.session = 'single';
        terminal.sessionFrom = command.from;
        terminal.sessionHeader = header;
      }
    }
    const next = blocks[index + (terminal.output ? 2 : 1)];
    if (!next?.terminal || !explicitCommands.has(next.from) ||
        !adjacent.has(terminal.output?.from ?? command.from)) continue;
    terminal.session = terminal.session === 'last' ? 'middle' : 'first';
    terminal.sessionFrom ??= command.from;
    next.terminal.session = 'last';
    next.terminal.sessionFrom = terminal.sessionFrom;
  }
  const diagnostics = blocks.flatMap((block) =>
    isCodeBlockEnabled(block, settings)
      ? (pendingDiagnostics.get(block.startLine) ?? []).map((message) => ({ line: block.startLine, message }))
      : []);
  return { blocks, diagnostics };
}

export function reportDiagnostics(diagnostics: Diagnostic[], path: string): void {
  for (const diagnostic of diagnostics) {
    console.warn(`[Motto Code Block] ${path}:${diagnostic.line + 1}: ${diagnostic.message}`);
  }
}
