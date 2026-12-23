export const COLOR_MODES = ['light', 'dark'] as const;
export const HEADER_BACKGROUNDS = ['code', 'darker', 'lighter', 'custom'] as const;
export const OUTPUT_BACKGROUNDS = ['darker', 'lighter', 'warmer', 'cooler', 'custom'] as const;
export const MAX_OUTPUT_BACKGROUND_AMOUNT = 30;
export const MAX_OUTPUT_BACKGROUND_LIGHTNESS = 30;
export const ICON_SIZES = ['large', 'medium', 'small'] as const;
export const LANGUAGE_LABEL_STYLES = ['default', 'emphasized'] as const;
export const HEADER_DISPLAY_MODES = ['default', 'always', 'none'] as const;
export const LINE_NUMBER_MODES = ['default', 'always', 'none'] as const;
export const FOLD_STATES = ['expanded', 'folded', 'partial'] as const;
export const OUTPUT_TOGGLE_ICONS = ['eye', 'monitor', 'expand', 'book', 'chevron', 'hippo'] as const;
export const SESSION_OUTPUT_TOGGLE_ICONS = [...OUTPUT_TOGGLE_ICONS, 'none'] as const;
export const COMMAND_SPACING_MODES = ['small', 'middle', 'large'] as const;
export const SESSION_MENU_DISPLAYS = ['compact', 'above'] as const;
export const SESSION_MENU_COLOR_FIELDS = ['background', 'stroke'] as const;
export const SESSION_HEADER_CONTEXTS = ['icons', 'prompt'] as const;
export const SESSION_HEADER_BACKGROUNDS = ['panel', 'note', 'code', 'note-accent', 'code-accent', 'custom'] as const;
export const SESSION_HEADER_TEXT_COLOR_MODES = ['fixed', 'automatic', 'monotone'] as const;

const SESSION_MENU_COLOR_CSS = new Map([
  ['accent', 'var(--interactive-accent)'], ['info', 'var(--color-blue)'], ['error', 'var(--text-error)'],
  ['red', 'var(--color-red)'], ['orange', 'var(--color-orange)'], ['yellow', 'var(--color-yellow)'],
  ['green', 'var(--color-green)'], ['cyan', 'var(--color-cyan)'], ['blue', 'var(--color-blue)'],
  ['purple', 'var(--color-purple)'], ['pink', 'var(--color-pink)'],
]);
export const SESSION_MENU_COLOR_KEYWORDS = [...SESSION_MENU_COLOR_CSS.keys()];

export type ColorMode = typeof COLOR_MODES[number];
export type HeaderDisplayMode = typeof HEADER_DISPLAY_MODES[number];
export type LineNumberMode = typeof LINE_NUMBER_MODES[number];
export type FoldState = typeof FOLD_STATES[number];
export type OutputToggleIcon = typeof OUTPUT_TOGGLE_ICONS[number];
export type SessionOutputToggleIcon = typeof SESSION_OUTPUT_TOGGLE_ICONS[number];
export type CommandSpacing = typeof COMMAND_SPACING_MODES[number];
export type SessionMenuDisplay = typeof SESSION_MENU_DISPLAYS[number];
type SessionMenuColors = Record<typeof SESSION_MENU_COLOR_FIELDS[number], string>;

export interface OutputBackgroundSettings {
  background: typeof OUTPUT_BACKGROUNDS[number];
  amount: number;
  lightness: number;
  color: string;
}

export function isTintedOutputBackground(background: OutputBackgroundSettings['background']): boolean {
  return background === 'warmer' || background === 'cooler';
}

export interface OutputToggleStyleSettings {
  icon: OutputToggleIcon;
  reverseIcons: boolean;
  overrideColor: boolean;
  color: string;
}

export interface HeaderStyleSettings {
  background: typeof HEADER_BACKGROUNDS[number];
  backgroundColor: string;
  iconSize: typeof ICON_SIZES[number];
  titleBold: boolean;
  titleItalic: boolean;
  titleFontSize: number;
  overrideTitleColor: boolean;
  titleColor: string;
  languageLabel: typeof LANGUAGE_LABEL_STYLES[number];
}

export interface SessionHeaderStyleSettings {
  iconColor: string;
  background: typeof SESSION_HEADER_BACKGROUNDS[number];
  backgroundColor: string;
  textColorMode: typeof SESSION_HEADER_TEXT_COLOR_MODES[number];
  textColor: string;
  titleBold: boolean;
  titleItalic: boolean;
  titleFontSize: number;
  highlight: boolean;
}

export interface SessionHeaderSettings extends Record<ColorMode, SessionHeaderStyleSettings> {
  context: typeof SESSION_HEADER_CONTEXTS[number];
  moveMetadata: boolean;
}

export function sessionHeaderBackgroundCss({ background, backgroundColor }: SessionHeaderStyleSettings): string {
  switch (background) {
    case 'panel': return 'var(--background-secondary)';
    case 'note': return 'var(--background-primary)';
    case 'code': return 'var(--code-background)';
    case 'note-accent': return 'color-mix(in srgb, var(--background-primary), var(--interactive-accent) 9%)';
    case 'code-accent': return 'color-mix(in srgb, var(--code-background), var(--interactive-accent) 9%)';
    case 'custom': return backgroundColor;
  }
}

export interface MottoSettings {
  languageIncludeList: string[];
  languageExcludeList: string[];
  headerDisplay: HeaderDisplayMode;
  commandBlocks: boolean;
  commandLanguages: string[];
  outputLanguages: string[];
  terminalPromptPatterns: TerminalPromptPattern[];
  terminalContinuationPatterns: TerminalPromptPattern[];
  terminalIgnoredCommandSuffixes: string;
  colorInlinePrompts: Record<ColorMode, boolean>;
  commandSpacing: CommandSpacing;
  sessionMenuDisplay: SessionMenuDisplay;
  sessionLabel: string;
  sessionMenuColors: Record<ColorMode, SessionMenuColors>;
  sessionOutputToggleIcons: Record<ColorMode, SessionOutputToggleIcon>;
  sessionHeader: SessionHeaderSettings;
  tapMyHippo: boolean;
  showIcon: boolean;
  showLanguage: boolean;
  showHeaderCopyButton: boolean;
  lineNumbers: LineNumberMode;
  defaultFoldState: FoldState;
  partialFoldLines: number;
  headerStyles: Record<ColorMode, HeaderStyleSettings>;
  outputBackgrounds: Record<ColorMode, OutputBackgroundSettings>;
  outputToggleStyles: Record<ColorMode, OutputToggleStyleSettings>;
}

const DEFAULT_HEADER_STYLE: Readonly<HeaderStyleSettings> = {
  background: 'code',
  backgroundColor: '#eeeeee',
  iconSize: 'medium',
  titleBold: false,
  titleItalic: false,
  titleFontSize: 14,
  overrideTitleColor: false,
  titleColor: '#222222',
  languageLabel: 'default',
};

const DEFAULT_SESSION_HEADER_STYLE: Readonly<SessionHeaderStyleSettings> = {
  iconColor: '', background: 'panel', backgroundColor: '#eeeeee', textColorMode: 'automatic', textColor: '#222222',
  titleBold: true, titleItalic: false, titleFontSize: 15, highlight: true,
};

export const DEFAULT_SETTINGS: Readonly<MottoSettings> = {
  languageIncludeList: normalizeLanguageList([
    ...Object.entries(languages).flatMap(([id, definition]) => [id, ...definition.aliases]),
    ...DEFAULT_COMMAND_LANGUAGES, 'ansi',
  ].join('\n')).sort(),
  languageExcludeList: ['mermaid'],
  headerDisplay: 'default',
  commandBlocks: true,
  commandLanguages: [...DEFAULT_COMMAND_LANGUAGES],
  outputLanguages: ['ansi', 'plaintext'],
  terminalPromptPatterns: DEFAULT_TERMINAL_PROMPT_PATTERNS.map((pattern) => ({ ...pattern })),
  terminalContinuationPatterns: DEFAULT_TERMINAL_CONTINUATION_PATTERNS.map((pattern) => ({ ...pattern })),
  terminalIgnoredCommandSuffixes: '^C',
  colorInlinePrompts: { light: true, dark: true },
  commandSpacing: 'middle',
  sessionMenuDisplay: 'compact',
  sessionLabel: 'Session',
  sessionMenuColors: { light: { background: '', stroke: '' }, dark: { background: '', stroke: '' } },
  sessionOutputToggleIcons: { light: 'expand', dark: 'expand' },
  sessionHeader: {
    light: { ...DEFAULT_SESSION_HEADER_STYLE }, dark: { ...DEFAULT_SESSION_HEADER_STYLE },
    context: 'icons', moveMetadata: true,
  },
  tapMyHippo: false,
  showIcon: true,
  showLanguage: true,
  showHeaderCopyButton: false,
  lineNumbers: 'default',
  defaultFoldState: 'expanded',
  partialFoldLines: 5,
  headerStyles: {
    light: { ...DEFAULT_HEADER_STYLE },
    dark: { ...DEFAULT_HEADER_STYLE, backgroundColor: '#303030', titleColor: '#eeeeee' },
  },
  outputBackgrounds: {
    light: { background: 'darker', amount: 2, lightness: 0, color: '#eeeeee' },
    dark: { background: 'darker', amount: 5, lightness: 0, color: '#202020' },
  },
  outputToggleStyles: {
    light: { icon: 'eye', reverseIcons: false, overrideColor: false, color: '#222222' },
    dark: { icon: 'eye', reverseIcons: false, overrideColor: false, color: '#eeeeee' },
  },
};

export function normalizeLanguageList(value: string): string[] {
  return [...new Set(value.toLowerCase().split(/[,\s]+/).filter(Boolean))];
}

export function isLanguageEnabled(
  language: string,
  settings: Pick<MottoSettings, 'languageIncludeList' | 'languageExcludeList'>,
): boolean {
  const name = language.trim().toLowerCase() || 'plaintext';
  return settings.languageIncludeList.includes(name) && !settings.languageExcludeList.includes(name);
}

export function isChoice<T extends string>(value: unknown, choices: readonly T[]): value is T {
  return choices.some((choice) => choice === value);
}

export function shouldShowHeader(mode: HeaderDisplayMode, hasParameters: boolean): boolean {
  return mode === 'always' || (mode === 'default' && hasParameters);
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function normalizeSessionMenuColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const color = value.trim().toLowerCase();
  if (color === '' || SESSION_MENU_COLOR_CSS.has(color) || /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.test(color)) return color;
  return undefined;
}

export function sessionMenuColorCss(color: string): string {
  return SESSION_MENU_COLOR_CSS.get(color) ?? color;
}

function parseTerminalPatterns(
  value: unknown, defaults: TerminalPromptPattern[], key: 'terminalPromptPatterns' | 'terminalContinuationPatterns',
): TerminalPromptPattern[] {
  if (key === 'terminalPromptPatterns' && typeof value === 'string') {
    const migrated = value.split(/\r?\n/).filter((source) => source.trim()).map((source, index) => ({
      id: `custom-${index + 1}`, source, enabled: true,
    }));
    return [...migrated, ...defaults];
  }
  if (!Array.isArray(value)) {
    console.warn(`[Motto Code Block] Invalid setting "${key}"; using defaults.`);
    return defaults;
  }
  const patterns: TerminalPromptPattern[] = [];
  const seen = new Set<string>();
  for (const [index, pattern] of value.entries()) {
    if (!isRecord(pattern) || typeof pattern.id !== 'string' || !pattern.id || seen.has(pattern.id) ||
        typeof pattern.source !== 'string' || typeof pattern.enabled !== 'boolean') {
      console.warn(`[Motto Code Block] Invalid "${key}" pattern at position ${index + 1}; skipping it.`);
      continue;
    }
    const preset = defaults.find(({ id }) => id === pattern.id);
    const source = preset?.source ?? pattern.source;
    patterns.push({ id: pattern.id, source, enabled: pattern.enabled, ...(preset?.name ? { name: preset.name } : {}) });
    seen.add(pattern.id);
  }
  if (key === 'terminalPromptPatterns') {
    patterns.push(...defaults.filter(({ id }) => !seen.has(id)));
  }
  return patterns;
}

function parseOutputBackground(data: unknown, mode: ColorMode): OutputBackgroundSettings {
  const style = { ...DEFAULT_SETTINGS.outputBackgrounds[mode] };
  if (!isRecord(data)) {
    console.warn(`[Motto Code Block] Invalid setting "outputBackgrounds.${mode}"; using defaults.`);
    return style;
  }
  for (const key of ['background', 'amount', 'lightness', 'color'] as const) {
    if (!(key in data)) continue;
    const value = data[key];
    switch (key) {
      case 'background':
        if (isChoice(value, OUTPUT_BACKGROUNDS)) { style[key] = value; continue; }
        break;
      case 'amount':
      case 'lightness': {
        const min = key === 'amount' ? 0 : -MAX_OUTPUT_BACKGROUND_LIGHTNESS;
        const max = key === 'amount' ? MAX_OUTPUT_BACKGROUND_AMOUNT : MAX_OUTPUT_BACKGROUND_LIGHTNESS;
        if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) {
          style[key] = value;
          continue;
        }
        break;
      }
      case 'color':
        if (isHexColor(value)) { style[key] = value; continue; }
        break;
    }
    console.warn(`[Motto Code Block] Invalid setting "outputBackgrounds.${mode}.${key}"; using its default.`);
  }
  return style;
}

function parseOutputToggleStyle(data: unknown, mode: ColorMode): OutputToggleStyleSettings {
  const style = { ...DEFAULT_SETTINGS.outputToggleStyles[mode] };
  if (!isRecord(data)) {
    console.warn(`[Motto Code Block] Invalid setting "outputToggleStyles.${mode}"; using defaults.`);
    return style;
  }
  for (const key of Object.keys(style) as (keyof OutputToggleStyleSettings)[]) {
    if (!(key in data)) continue;
    const value = data[key];
    switch (key) {
      case 'icon':
        if (isChoice(value, OUTPUT_TOGGLE_ICONS)) { style[key] = value; continue; }
        break;
      case 'reverseIcons':
      case 'overrideColor':
        if (typeof value === 'boolean') { style[key] = value; continue; }
        break;
      case 'color':
        if (isHexColor(value)) { style[key] = value; continue; }
        break;
    }
    console.warn(`[Motto Code Block] Invalid setting "outputToggleStyles.${mode}.${key}"; using its default.`);
  }
  return style;
}

function parseHeaderStyle(data: unknown, mode: ColorMode): HeaderStyleSettings {
  const style = { ...DEFAULT_SETTINGS.headerStyles[mode] };
  if (!isRecord(data)) {
    console.warn(`[Motto Code Block] Invalid setting "headerStyles.${mode}"; using defaults.`);
    return style;
  }
  for (const key of Object.keys(style) as (keyof HeaderStyleSettings)[]) {
    if (!(key in data)) continue;
    const value = data[key];
    switch (key) {
      case 'background':
        if (isChoice(value, HEADER_BACKGROUNDS)) { style[key] = value; continue; }
        break;
      case 'iconSize':
        if (isChoice(value, ICON_SIZES)) { style[key] = value; continue; }
        break;
      case 'languageLabel':
        if (isChoice(value, LANGUAGE_LABEL_STYLES)) { style[key] = value; continue; }
        break;
      case 'titleBold':
      case 'titleItalic':
      case 'overrideTitleColor':
        if (typeof value === 'boolean') { style[key] = value; continue; }
        break;
      case 'titleFontSize':
        if (isPositiveInteger(value)) { style[key] = value; continue; }
        break;
      case 'backgroundColor':
      case 'titleColor':
        if (isHexColor(value)) { style[key] = value; continue; }
        break;
    }
    console.warn(`[Motto Code Block] Invalid setting "headerStyles.${mode}.${key}"; using its default.`);
  }
  return style;
}

function parseSessionMenuColors(data: unknown, mode: ColorMode): SessionMenuColors {
  const colors = { ...DEFAULT_SETTINGS.sessionMenuColors[mode] };
  if (!isRecord(data)) {
    console.warn(`[Motto Code Block] Invalid setting "sessionMenuColors.${mode}"; using defaults.`);
    return colors;
  }
  for (const field of SESSION_MENU_COLOR_FIELDS) {
    if (!(field in data)) continue;
    const color = normalizeSessionMenuColor(data[field]);
    if (color !== undefined) colors[field] = color;
    else console.warn(`[Motto Code Block] Invalid setting "sessionMenuColors.${mode}.${field}"; using its default.`);
  }
  return colors;
}

function parseSessionHeaderStyle(data: unknown, path: string): SessionHeaderStyleSettings {
  const style = { ...DEFAULT_SESSION_HEADER_STYLE };
  if (!isRecord(data)) {
    console.warn(`[Motto Code Block] Invalid setting "${path}"; using defaults.`);
    return style;
  }
  for (const key of Object.keys(style) as (keyof SessionHeaderStyleSettings)[]) {
    if (!(key in data)) continue;
    const value = data[key];
    switch (key) {
      case 'iconColor':
        if (value === '' || isHexColor(value)) { style[key] = value; continue; }
        break;
      case 'background':
        if (isChoice(value, SESSION_HEADER_BACKGROUNDS)) { style[key] = value; continue; }
        break;
      case 'backgroundColor':
        if (isHexColor(value)) { style[key] = value; continue; }
        if (value === '') continue;
        break;
      case 'textColorMode':
        if (isChoice(value, SESSION_HEADER_TEXT_COLOR_MODES)) { style[key] = value; continue; }
        break;
      case 'textColor':
        if (isHexColor(value)) { style[key] = value; continue; }
        break;
      case 'titleBold':
      case 'titleItalic':
      case 'highlight':
        if (typeof value === 'boolean') { style[key] = value; continue; }
        break;
      case 'titleFontSize':
        if (isPositiveInteger(value)) { style[key] = value; continue; }
        break;
    }
    console.warn(`[Motto Code Block] Invalid setting "${path}.${key}"; using its default.`);
  }
  if (!('background' in data) && isHexColor(data.backgroundColor)) style.background = 'custom';
  return style;
}

export function parseSettings(data: unknown): MottoSettings {
  const settings: MottoSettings = {
    ...DEFAULT_SETTINGS,
    languageIncludeList: [...DEFAULT_SETTINGS.languageIncludeList],
    languageExcludeList: [...DEFAULT_SETTINGS.languageExcludeList],
    commandLanguages: [...DEFAULT_SETTINGS.commandLanguages],
    outputLanguages: [...DEFAULT_SETTINGS.outputLanguages],
    terminalPromptPatterns: DEFAULT_SETTINGS.terminalPromptPatterns.map((pattern) => ({ ...pattern })),
    terminalContinuationPatterns: DEFAULT_SETTINGS.terminalContinuationPatterns.map((pattern) => ({ ...pattern })),
    colorInlinePrompts: { ...DEFAULT_SETTINGS.colorInlinePrompts },
    sessionMenuColors: {
      light: { ...DEFAULT_SETTINGS.sessionMenuColors.light },
      dark: { ...DEFAULT_SETTINGS.sessionMenuColors.dark },
    },
    sessionOutputToggleIcons: { ...DEFAULT_SETTINGS.sessionOutputToggleIcons },
    sessionHeader: {
      ...DEFAULT_SETTINGS.sessionHeader,
      light: { ...DEFAULT_SESSION_HEADER_STYLE },
      dark: { ...DEFAULT_SESSION_HEADER_STYLE },
    },
    headerStyles: {
      light: { ...DEFAULT_SETTINGS.headerStyles.light },
      dark: { ...DEFAULT_SETTINGS.headerStyles.dark },
    },
    outputBackgrounds: {
      light: { ...DEFAULT_SETTINGS.outputBackgrounds.light },
      dark: { ...DEFAULT_SETTINGS.outputBackgrounds.dark },
    },
    outputToggleStyles: {
      light: { ...DEFAULT_SETTINGS.outputToggleStyles.light },
      dark: { ...DEFAULT_SETTINGS.outputToggleStyles.dark },
    },
  };
  if (data === null || data === undefined) return settings;
  if (!isRecord(data)) {
    console.warn('[Motto Code Block] Invalid saved settings; using defaults.');
    return settings;
  }
  for (const [key, legacyKey] of [
    ['languageIncludeList', 'languageWhitelist'],
    ['languageExcludeList', 'languageBlacklist'],
    ['commandLanguages', 'commandLanguages'],
    ['outputLanguages', 'outputLanguages'],
  ] as const) {
    const savedKey: string = key in data ? key : legacyKey;
    if (!(savedKey in data)) continue;
    const value: unknown = data[savedKey];
    if (Array.isArray(value) && value.every((entry): entry is string => typeof entry === 'string')) {
      settings[key] = normalizeLanguageList(value.join('\n'));
    } else console.warn(`[Motto Code Block] Invalid setting "${savedKey}"; using its default.`);
  }
  for (const key of ['commandBlocks', 'tapMyHippo', 'showIcon', 'showLanguage', 'showHeaderCopyButton'] as const) {
    if (!(key in data)) continue;
    const value: unknown = Reflect.get(data, key);
    if (typeof value === 'boolean') settings[key] = value;
    else console.warn(`[Motto Code Block] Invalid setting "${key}"; using its default.`);
  }
  for (const key of ['terminalPromptPatterns', 'terminalContinuationPatterns'] as const) {
    if (key in data) settings[key] = parseTerminalPatterns(data[key], settings[key], key);
  }
  if ('terminalIgnoredCommandSuffixes' in data) {
    if (typeof data.terminalIgnoredCommandSuffixes === 'string') {
      settings.terminalIgnoredCommandSuffixes = data.terminalIgnoredCommandSuffixes;
    } else console.warn('[Motto Code Block] Invalid setting "terminalIgnoredCommandSuffixes"; using its default.');
  }
  if ('colorInlinePrompts' in data) {
    const colors = data.colorInlinePrompts;
    if (typeof colors === 'boolean') {
      settings.colorInlinePrompts = { light: colors, dark: colors };
    } else if (isRecord(colors)) {
      for (const mode of COLOR_MODES) {
        if (!(mode in colors)) continue;
        const value = colors[mode];
        if (typeof value === 'boolean') settings.colorInlinePrompts[mode] = value;
        else console.warn(`[Motto Code Block] Invalid setting "colorInlinePrompts.${mode}"; using its default.`);
      }
    } else console.warn('[Motto Code Block] Invalid setting "colorInlinePrompts"; using its default.');
  }
  if ('commandSpacing' in data) {
    if (isChoice(data.commandSpacing, COMMAND_SPACING_MODES)) settings.commandSpacing = data.commandSpacing;
    else console.warn('[Motto Code Block] Invalid setting "commandSpacing"; using its default.');
  }
  if ('sessionMenuDisplay' in data) {
    if (data.sessionMenuDisplay === 'header') settings.sessionMenuDisplay = 'above';
    else if (isChoice(data.sessionMenuDisplay, SESSION_MENU_DISPLAYS)) settings.sessionMenuDisplay = data.sessionMenuDisplay;
    else console.warn('[Motto Code Block] Invalid setting "sessionMenuDisplay"; using its default.');
  }
  if ('sessionLabel' in data) {
    if (typeof data.sessionLabel === 'string') settings.sessionLabel = data.sessionLabel;
    else console.warn('[Motto Code Block] Invalid setting "sessionLabel"; using its default.');
  }
  if ('sessionMenuColors' in data) {
    if (isRecord(data.sessionMenuColors)) {
      for (const mode of COLOR_MODES) {
        if (mode in data.sessionMenuColors) settings.sessionMenuColors[mode] = parseSessionMenuColors(data.sessionMenuColors[mode], mode);
      }
    } else console.warn('[Motto Code Block] Invalid setting "sessionMenuColors"; using defaults.');
  }
  if ('sessionOutputToggleIcons' in data) {
    const icons = data.sessionOutputToggleIcons;
    if (isRecord(icons)) {
      for (const mode of COLOR_MODES) {
        if (!(mode in icons)) continue;
        const icon = icons[mode];
        if (isChoice(icon, SESSION_OUTPUT_TOGGLE_ICONS)) settings.sessionOutputToggleIcons[mode] = icon;
        else console.warn(`[Motto Code Block] Invalid setting "sessionOutputToggleIcons.${mode}"; using its default.`);
      }
    } else console.warn('[Motto Code Block] Invalid setting "sessionOutputToggleIcons"; using defaults.');
  }
  if ('sessionHeader' in data) {
    const saved = data.sessionHeader;
    if (isRecord(saved)) {
      const header = settings.sessionHeader;
      if ('light' in saved || 'dark' in saved) {
        for (const mode of COLOR_MODES) {
          if (mode in saved) header[mode] = parseSessionHeaderStyle(saved[mode], `sessionHeader.${mode}`);
        }
      } else {
        const legacy = parseSessionHeaderStyle(saved, 'sessionHeader');
        header.light = legacy;
        header.dark = { ...legacy };
      }
      if ('context' in saved) {
        if (isChoice(saved.context, SESSION_HEADER_CONTEXTS)) header.context = saved.context;
        else console.warn('[Motto Code Block] Invalid setting "sessionHeader.context"; using its default.');
      }
      if ('moveMetadata' in saved) {
        if (typeof saved.moveMetadata === 'boolean') header.moveMetadata = saved.moveMetadata;
        else console.warn('[Motto Code Block] Invalid setting "sessionHeader.moveMetadata"; using its default.');
      }
    } else console.warn('[Motto Code Block] Invalid setting "sessionHeader"; using defaults.');
  }
  if ('headerDisplay' in data) {
    if (isChoice(data.headerDisplay, HEADER_DISPLAY_MODES)) settings.headerDisplay = data.headerDisplay;
    else console.warn('[Motto Code Block] Invalid setting "headerDisplay"; using its default.');
  } else if ('showHeader' in data) {
    if (typeof data.showHeader === 'boolean') settings.headerDisplay = data.showHeader ? 'default' : 'none';
    else console.warn('[Motto Code Block] Invalid setting "showHeader"; using its default.');
  }
  if ('lineNumbers' in data) {
    if (isChoice(data.lineNumbers, LINE_NUMBER_MODES)) settings.lineNumbers = data.lineNumbers;
    else console.warn('[Motto Code Block] Invalid setting "lineNumbers"; using its default.');
  } else if ('showLineNumbers' in data) {
    if (typeof data.showLineNumbers === 'boolean') settings.lineNumbers = data.showLineNumbers ? 'default' : 'none';
    else console.warn('[Motto Code Block] Invalid setting "showLineNumbers"; using its default.');
  }
  if ('defaultFoldState' in data) {
    if (isChoice(data.defaultFoldState, FOLD_STATES)) settings.defaultFoldState = data.defaultFoldState;
    else console.warn('[Motto Code Block] Invalid setting "defaultFoldState"; using its default.');
  }
  if ('partialFoldLines' in data) {
    if (isPositiveInteger(data.partialFoldLines)) settings.partialFoldLines = data.partialFoldLines;
    else console.warn('[Motto Code Block] Invalid setting "partialFoldLines"; using its default.');
  }
  if ('headerStyles' in data) {
    if (!isRecord(data.headerStyles)) {
      console.warn('[Motto Code Block] Invalid setting "headerStyles"; using defaults.');
    } else {
      for (const mode of COLOR_MODES) {
        if (mode in data.headerStyles) settings.headerStyles[mode] = parseHeaderStyle(data.headerStyles[mode], mode);
      }
    }
  }
  if ('outputBackgrounds' in data) {
    if (!isRecord(data.outputBackgrounds)) {
      console.warn('[Motto Code Block] Invalid setting "outputBackgrounds"; using defaults.');
    } else {
      for (const mode of COLOR_MODES) {
        if (mode in data.outputBackgrounds) {
          settings.outputBackgrounds[mode] = parseOutputBackground(data.outputBackgrounds[mode], mode);
        }
      }
    }
  }
  if ('outputToggleStyles' in data) {
    if (!isRecord(data.outputToggleStyles)) {
      console.warn('[Motto Code Block] Invalid setting "outputToggleStyles"; using defaults.');
    } else {
      for (const mode of COLOR_MODES) {
        if (mode in data.outputToggleStyles) {
          settings.outputToggleStyles[mode] = parseOutputToggleStyle(data.outputToggleStyles[mode], mode);
        }
      }
    }
  }
  return settings;
}
import { DEFAULT_COMMAND_LANGUAGES } from './commands';
import { languages } from './languages';
import { DEFAULT_TERMINAL_PROMPT_PATTERNS, type TerminalPromptPattern } from './terminal-prompt';
import { DEFAULT_TERMINAL_CONTINUATION_PATTERNS } from './terminal-continuation';

