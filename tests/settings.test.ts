import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, isLanguageEnabled, OUTPUT_TOGGLE_ICONS, parseSettings } from '../src/settings';
import { terminalContinuationMatcher } from '../src/terminal-continuation';

afterEach(() => { vi.restoreAllMocks(); });

describe('saved settings', () => {
  it('defaults the session menu to compact and validates the saved display', () => {
    expect(parseSettings({}).sessionMenuDisplay).toBe('compact');
    expect(parseSettings({ sessionMenuDisplay: 'above' }).sessionMenuDisplay).toBe('above');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ sessionMenuDisplay: 'header' }).sessionMenuDisplay).toBe('above');
    expect(warn).not.toHaveBeenCalled();
    expect(parseSettings({ sessionMenuDisplay: 'inline' }).sessionMenuDisplay).toBe('compact');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionMenuDisplay"'));
  });

  it('preserves a saved session label, including an empty one', () => {
    expect(parseSettings({ sessionLabel: 'Operations' }).sessionLabel).toBe('Operations');
    expect(parseSettings({ sessionLabel: '' }).sessionLabel).toBe('');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ sessionLabel: false }).sessionLabel).toBe('Session');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionLabel"'));
  });

  it('loads session output icons independently and falls back only for invalid theme values', () => {
    const outputToggleStyles = { light: { icon: 'book' }, dark: { icon: 'monitor' } };
    expect(parseSettings({ outputToggleStyles }).sessionOutputToggleIcons).toEqual({ light: 'expand', dark: 'expand' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = parseSettings({ outputToggleStyles, sessionOutputToggleIcons: { light: 'missing', dark: 'none' } });
    expect(settings.sessionOutputToggleIcons).toEqual({ light: 'expand', dark: 'none' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionOutputToggleIcons.light"'));
  });

  it('migrates shared session header styles to both modes and ignores removed fields', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sessionHeader } = parseSettings({
      sessionHeader: { layout: 'compact', context: 'prompt', titleBold: false, highlight: false,
        moveMetadata: false, backgroundColor: '#112233', iconSize: 'large', titleFontSize: 0, iconColor: 'inherit' },
    });
    const style = {
      ...DEFAULT_SETTINGS.sessionHeader.light, titleBold: false, highlight: false,
      background: 'custom', backgroundColor: '#112233',
    };
    expect(sessionHeader).toEqual({ context: 'prompt', moveMetadata: false, light: style, dark: style });
    expect(sessionHeader).not.toHaveProperty('iconSize');
    expect(sessionHeader).not.toHaveProperty('layout');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.titleFontSize"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.iconColor"'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.iconSize"'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.layout"'));
  });

  it('keeps the previous theme default and preserves a custom color independently of the selected preset', () => {
    expect(parseSettings({ sessionHeader: { backgroundColor: '' } }).sessionHeader.light).toMatchObject({
      background: 'panel', backgroundColor: '#eeeeee',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sessionHeader } = parseSettings({ sessionHeader: {
      light: { background: 'code-accent', backgroundColor: '#367a8a' },
      dark: { background: 'unsupported', backgroundColor: '#112233' },
    } });
    expect(sessionHeader.light).toMatchObject({ background: 'code-accent', backgroundColor: '#367a8a' });
    expect(sessionHeader.dark).toMatchObject({ background: 'panel', backgroundColor: '#112233' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.dark.background"'));
  });

  it('defaults to automatic text contrast and validates the saved mode and monotone color separately', () => {
    const { sessionHeader } = parseSettings({ sessionHeader: { dark: { textColorMode: 'monotone', textColor: '#b469ea' } } });
    expect(sessionHeader.light.textColorMode).toBe('automatic');
    expect(sessionHeader.dark).toMatchObject({ textColorMode: 'monotone', textColor: '#b469ea' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ sessionHeader: { dark: { textColorMode: true, textColor: 'blue' } } }).sessionHeader.dark)
      .toMatchObject({ textColorMode: 'automatic', textColor: DEFAULT_SETTINGS.sessionHeader.dark.textColor });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.dark.textColorMode"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionHeader.dark.textColor"'));
  });

  it('normalizes session menu colors and keeps the default for invalid fields', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { sessionMenuColors } = parseSettings({
      sessionMenuColors: {
        light: { background: ' #A2C8 ', stroke: ' Pink ' },
        dark: { background: '#12345', stroke: 'INFO' },
      },
    });
    expect(sessionMenuColors).toEqual({
      light: { background: '#a2c8', stroke: 'pink' },
      dark: { background: '', stroke: 'info' },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"sessionMenuColors.dark.background"'));
  });

  it('migrates ordered prompt patterns and preserves each enabled state on reload', () => {
    const settings = parseSettings({ terminalPromptPatterns: '^first\\$\r\n\r\n^second\\$' });
    expect(settings.terminalPromptPatterns.slice(0, 2).map(({ source, enabled }) => [source, enabled])).toEqual([
      ['^first\\$', true], ['^second\\$', true],
    ]);
    expect(settings.terminalPromptPatterns.slice(2)).toEqual(parseSettings(null).terminalPromptPatterns);
    settings.terminalPromptPatterns[1]!.enabled = false;
    settings.terminalPromptPatterns.find(({ id }) => id === 'zsh-macos')!.enabled = false;
    expect(parseSettings(JSON.parse(JSON.stringify(settings))).terminalPromptPatterns).toEqual(settings.terminalPromptPatterns);
    expect(parseSettings(null).terminalPromptPatterns.find(({ id }) => id === 'zsh-macos')?.enabled).toBe(true);
  });

  it('adds newly shipped prompt presets to existing settings without changing saved rules', () => {
    const saved = DEFAULT_SETTINGS.terminalPromptPatterns.filter(({ id }) => id !== 'fish-default');
    const custom = { id: 'custom-1', source: '^local%$', enabled: true };
    const disabled = saved.map((pattern) => ({ ...pattern, enabled: false }));
    const { terminalPromptPatterns } = parseSettings({ terminalPromptPatterns: [custom, ...disabled] });
    expect(terminalPromptPatterns).toEqual([
      custom, ...disabled, expect.objectContaining({ id: 'fish-default', enabled: true }),
    ]);
  });

  it.each([true, false])('updates the saved Zsh continuation preset without changing its enabled state (%s)', (enabled) => {
    const custom = { id: 'custom-1', source: '^more> ', enabled: true };
    const { terminalContinuationPatterns } = parseSettings({
      terminalContinuationPatterns: [custom, {
        id: 'zsh-state', enabled,
        source: String.raw`^(?:if|then|elif|else|for|while|until|select|case|repeat|function|foreach|pipe)(?: +(?:if|then|elif|else|for|while|until|select|case|repeat|function|foreach|pipe))*>(?:[ \t]|$)`,
      }],
    });
    const match = terminalContinuationMatcher(terminalContinuationPatterns);
    expect(match('heredoc> EOL', 'sh', '')).toBe(enabled ? 'heredoc> '.length : 0);
    expect(match('more> EOL', 'sh', '')).toBe('more> '.length);
  });

  it('normalizes and preserves command languages independently of other lists', () => {
    const defaults = parseSettings({});
    expect(defaults.commandLanguages).toEqual(['sh', 'bash', 'zsh', 'csh', 'fish', 'powershell']);
    const settings = parseSettings({ commandLanguages: [' SH, DASH ', 'dash\nPwSh'] });
    expect(settings.commandLanguages).toEqual(['sh', 'dash', 'pwsh']);
    expect(settings.languageIncludeList).toEqual(defaults.languageIncludeList);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    expect(parseSettings({ commandLanguages: [] }).commandLanguages).toEqual([]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ commandLanguages: ['dash', 1] }).commandLanguages).toEqual(defaults.commandLanguages);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"commandLanguages"'));
  });

  it('normalizes saved output languages and preserves an empty list', () => {
    const defaults = parseSettings({});
    expect(defaults.outputLanguages).toEqual(['ansi', 'plaintext']);
    const settings = parseSettings({ outputLanguages: [' ANSI,Text ', 'JSON\nxml', 'json'] });
    expect(settings.outputLanguages).toEqual(['ansi', 'text', 'json', 'xml']);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    expect(parseSettings({ outputLanguages: [] }).outputLanguages).toEqual([]);
    defaults.outputLanguages.length = 0;
    expect(parseSettings(null).outputLanguages).toEqual(['ansi', 'plaintext']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const outputLanguages of ['ansi,json', null, ['json', 1]]) {
      expect(parseSettings({ outputLanguages }).outputLanguages).toEqual(['ansi', 'plaintext']);
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"outputLanguages"'));
  });

  it('defaults command spacing to Middle, round-trips every level and reports invalid values', () => {
    expect(parseSettings({}).commandSpacing).toBe('middle');
    for (const commandSpacing of ['small', 'middle', 'large']) {
      const settings = parseSettings({ commandSpacing });
      expect(settings.commandSpacing).toBe(commandSpacing);
      expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const commandSpacing of ['wide', 4, null]) {
      expect(parseSettings({ commandSpacing }).commandSpacing).toBe('middle');
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"commandSpacing"'));
  });

  it('preserves independent inline prompt colors and migrates a shared choice to both themes', () => {
    expect(parseSettings({}).colorInlinePrompts).toEqual({ light: true, dark: true });
    for (const enabled of [false, true]) {
      expect(parseSettings({ colorInlinePrompts: enabled }).colorInlinePrompts).toEqual({ light: enabled, dark: enabled });
    }
    const settings = parseSettings({ colorInlinePrompts: { light: true, dark: false } });
    expect(parseSettings(JSON.parse(JSON.stringify(settings))).colorInlinePrompts).toEqual({ light: true, dark: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ colorInlinePrompts: { light: 'false', dark: false } }).colorInlinePrompts)
      .toEqual({ light: true, dark: false });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"colorInlinePrompts.light"'));
  });

  it('keeps Hippo speech opt-in, round-trips the choice and reports invalid values', () => {
    expect(parseSettings({}).tapMyHippo).toBe(false);
    for (const tapMyHippo of [true, false]) {
      const settings = parseSettings({ tapMyHippo });
      expect(settings.tapMyHippo).toBe(tapMyHippo);
      expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ tapMyHippo: 'true' }).tapMyHippo).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"tapMyHippo"'));
  });

  it('normalizes and round-trips language lists with exclusion precedence and exact alias matching', () => {
    const settings = parseSettings({
      languageIncludeList: [' JS ', 'javascript', 'PY', 'js', ' plaintext '],
      languageExcludeList: [' js ', 'PLAINTEXT', 'js'],
    });
    expect(settings.languageIncludeList).toEqual(['js', 'javascript', 'py', 'plaintext']);
    expect(settings.languageExcludeList).toEqual(['js', 'plaintext']);
    expect(isLanguageEnabled('JS', settings)).toBe(false);
    expect(isLanguageEnabled('JavaScript', settings)).toBe(true);
    expect(isLanguageEnabled('py', settings)).toBe(true);
    expect(isLanguageEnabled('python', settings)).toBe(false);
    expect(isLanguageEnabled('', settings)).toBe(false);
    settings.languageExcludeList = [];
    expect(isLanguageEnabled('', settings)).toBe(true);
    settings.languageIncludeList = [];
    expect(isLanguageEnabled('javascript', settings)).toBe(false);
    expect(isLanguageEnabled('', settings)).toBe(false);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it.each([
    { include: [' JS ', 'PY', 'js'], exclude: [' PY '], expectedInclude: ['js', 'py'], expectedExclude: ['py'] },
    { include: [], exclude: [], expectedInclude: [], expectedExclude: [] },
  ])('migrates legacy language lists without retaining their old saved keys (%#)', ({
    include, exclude, expectedInclude, expectedExclude,
  }) => {
    const settings = parseSettings({ languageWhitelist: include, languageBlacklist: exclude });
    expect(settings.languageIncludeList).toEqual(expectedInclude);
    expect(settings.languageExcludeList).toEqual(expectedExclude);
    const saved = JSON.parse(JSON.stringify(settings));
    expect(saved).not.toHaveProperty('languageWhitelist');
    expect(saved).not.toHaveProperty('languageBlacklist');
    expect(parseSettings(saved)).toEqual(settings);
  });

  it.each([
    ['languageIncludeList', 'languageWhitelist'],
    ['languageExcludeList', 'languageBlacklist'],
  ] as const)('prefers %s over its legacy key, including empty and invalid values', (key, legacyKey) => {
    for (const value of [[], ['js']]) {
      expect(parseSettings({ [legacyKey]: ['py'], [key]: value })[key]).toEqual(value);
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ [legacyKey]: ['py'], [key]: null })[key]).toEqual(DEFAULT_SETTINGS[key]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${key}"`));
  });

  it('enables ordinary CC language names and supported command languages by default, not plugin renderers', () => {
    const settings = parseSettings({ showIcon: false });
    for (const language of ['js', 'javascript', 'py', 'python', 'cpp', 'sh', 'bash', 'zsh', 'csh', 'fish', 'ansi', '']) {
      expect(isLanguageEnabled(language, settings), language).toBe(true);
    }
    for (const language of ['mermaid', 'dataview', 'dataviewjs', 'ad-note', 'unknown-plugin']) {
      expect(isLanguageEnabled(language, settings), language).toBe(false);
    }
    settings.languageIncludeList.length = 0;
    settings.languageExcludeList.length = 0;
    expect(isLanguageEnabled('python', parseSettings(null))).toBe(true);
    expect(isLanguageEnabled('mermaid', parseSettings(null))).toBe(false);
  });

  it.each([
    ['languageIncludeList', 'languageExcludeList'],
    ['languageWhitelist', 'languageBlacklist'],
  ] as const)('reports invalid saved %s and %s lists and preserves their defaults', (includeKey, excludeKey) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const value of ['js,py', null, ['js', 1]]) {
      expect(parseSettings({ [includeKey]: value, [excludeKey]: value })).toEqual(DEFAULT_SETTINGS);
    }
    for (const key of [includeKey, excludeKey]) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${key}"`));
    }
  });

  it('keeps header copying off for existing settings and round-trips an explicit choice', () => {
    expect(parseSettings({ showLanguage: false }).showHeaderCopyButton).toBe(false);
    for (const showHeaderCopyButton of [true, false]) {
      const settings = parseSettings({ showHeaderCopyButton });
      expect(settings.showHeaderCopyButton).toBe(showHeaderCopyButton);
      expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    }
  });

  it('preserves the existing output shades unless an independent theme override is saved', () => {
    expect(parseSettings({ showIcon: false }).outputBackgrounds).toMatchObject({
      light: { background: 'darker', amount: 2 }, dark: { background: 'darker', amount: 5 },
    });
    const outputBackgrounds = {
      light: { background: 'cooler', amount: 0, lightness: -30, color: '#abcdef' },
      dark: { background: 'warmer', amount: 30, lightness: 30, color: '#234567' },
    };
    const settings = parseSettings({ outputBackgrounds });
    expect(settings.outputBackgrounds).toEqual(outputBackgrounds);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    expect(parseSettings({ outputBackgrounds: { light: { background: 'warmer', amount: 12 } } }).outputBackgrounds.light)
      .toMatchObject({ background: 'warmer', amount: 12, lightness: 0 });
  });

  it('reports invalid output background values without discarding valid settings', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [amount, lightness] of [[-1, -31], [31, 31], [1.5, 1.5], ['20', '20']]) {
      const { outputBackgrounds } = parseSettings({
        outputBackgrounds: {
          light: { background: 'missing', amount, lightness, color: '#fff; color:red' },
          dark: { background: 'lighter', amount: 10 },
        },
      });
      expect(outputBackgrounds.light).toEqual(DEFAULT_SETTINGS.outputBackgrounds.light);
      expect(outputBackgrounds.dark).toMatchObject({ background: 'lighter', amount: 10 });
    }
    for (const field of ['background', 'amount', 'lightness', 'color']) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`outputBackgrounds.light.${field}`));
    }
  });

  it('round-trips every output icon and independent light/dark colors without sharing defaults', () => {
    for (const icon of OUTPUT_TOGGLE_ICONS) {
      const settings = parseSettings({
        outputToggleStyles: {
          light: { icon, reverseIcons: true, overrideColor: true, color: '#12ab34' },
          dark: { icon: 'book', overrideColor: false, color: '#abcdef' },
        },
      });
      expect(settings.outputToggleStyles.light).toEqual({ icon, reverseIcons: true, overrideColor: true, color: '#12ab34' });
      expect(settings.outputToggleStyles.dark).toEqual({
        icon: 'book', reverseIcons: false, overrideColor: false, color: '#abcdef',
      });
      expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    }
    const fresh = parseSettings({ showIcon: false });
    expect(fresh.outputToggleStyles).toEqual(DEFAULT_SETTINGS.outputToggleStyles);
    fresh.outputToggleStyles.light.icon = 'monitor';
    expect(fresh.outputToggleStyles.dark.icon).toBe('eye');
    expect(DEFAULT_SETTINGS.outputToggleStyles.light.icon).toBe('eye');
  });

  it('reports invalid output styles while preserving valid fields and the other theme', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = parseSettings({
      outputToggleStyles: {
        light: { icon: 'missing', reverseIcons: 'true', overrideColor: 'false', color: '#fff; color:red' },
        dark: { icon: 'monitor', overrideColor: true, color: '#abcdef' },
      },
    });
    expect(settings.outputToggleStyles.light).toEqual(DEFAULT_SETTINGS.outputToggleStyles.light);
    expect(settings.outputToggleStyles.dark).toEqual({
      icon: 'monitor', reverseIcons: false, overrideColor: true, color: '#abcdef',
    });
    for (const field of ['icon', 'reverseIcons', 'overrideColor', 'color']) {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`outputToggleStyles.light.${field}`));
    }
    expect(parseSettings({ outputToggleStyles: [] })).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"outputToggleStyles"'));
    expect(parseSettings({ outputToggleStyles: { dark: null } })).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"outputToggleStyles.dark"'));
  });

  it('persists command opt-out and reports invalid values', () => {
    const settings = parseSettings({ commandBlocks: false });
    expect(settings.commandBlocks).toBe(false);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ commandBlocks: 'false' }).commandBlocks).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"commandBlocks"'));
  });

  it('keeps defaults for new settings while preserving saved feature choices', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ showIcon: false })).toEqual({ ...DEFAULT_SETTINGS, showIcon: false });
    expect(parseSettings({ showHeader: false }).lineNumbers).toBe('default');
  });

  it('migrates the previous line-number toggle while preferring the new setting', () => {
    expect(parseSettings({ showLineNumbers: true }).lineNumbers).toBe('default');
    expect(parseSettings({ showLineNumbers: false }).lineNumbers).toBe('none');
    expect(parseSettings({ showLineNumbers: false, lineNumbers: 'always' }).lineNumbers).toBe('always');
  });

  it('migrates the old header toggle to Default or None while preferring the new mode', () => {
    expect(parseSettings({ showHeader: true }).headerDisplay).toBe('default');
    expect(parseSettings({ showHeader: false }).headerDisplay).toBe('none');
    expect(parseSettings({ showHeader: false, headerDisplay: 'always' }).headerDisplay).toBe('always');
  });

  it.each(['default', 'always', 'none'])('round-trips the %s header display mode', (headerDisplay) => {
    const settings = parseSettings({ headerDisplay });
    expect(settings.headerDisplay).toBe(headerDisplay);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it.each(['default', 'always', 'none'])('round-trips the %s line-number mode', (lineNumbers) => {
    const settings = parseSettings({ lineNumbers });
    expect(settings.lineNumbers).toBe(lineNumbers);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it.each(['folded', 'expanded', 'partial'])('round-trips the %s default fold state', (defaultFoldState) => {
    const settings = parseSettings({ defaultFoldState, partialFoldLines: 3 });
    expect(settings.defaultFoldState).toBe(defaultFoldState);
    expect(settings.partialFoldLines).toBe(3);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
  });

  it.each([0, -1, 1.5, Infinity, '5'])('reports invalid partial preview lengths: %j', (partialFoldLines) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ partialFoldLines })).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"partialFoldLines"'));
  });

  it('reports invalid saved values instead of treating strings as booleans', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({
      showIcon: 'false', showLanguage: false, showHeaderCopyButton: 'true',
      headerDisplay: 'invalid', lineNumbers: 'false', defaultFoldState: true,
    })).toEqual({
      ...DEFAULT_SETTINGS, showLanguage: false,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"showIcon"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"showHeaderCopyButton"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"headerDisplay"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"lineNumbers"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"defaultFoldState"'));
    expect(parseSettings({ showLineNumbers: 'false' })).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"showLineNumbers"'));
    expect(parseSettings({ showHeader: 'false' })).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"showHeader"'));
    expect(parseSettings([])).toEqual(DEFAULT_SETTINGS);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Invalid saved settings'));
  });

  it('round-trips independent light and dark header styles', () => {
    const saved = {
      showIcon: false,
      headerStyles: {
        light: {
          background: 'darker', iconSize: 'large', titleBold: true, titleItalic: true,
          titleFontSize: 20, overrideTitleColor: true, titleColor: '#123abc', languageLabel: 'emphasized',
        },
        dark: { background: 'custom', backgroundColor: '#283747', iconSize: 'small', titleFontSize: 12 },
      },
    };
    const settings = parseSettings(saved);
    expect(settings.headerStyles.light).toMatchObject(saved.headerStyles.light);
    expect(settings.headerStyles.dark).toMatchObject(saved.headerStyles.dark);
    expect(settings.showIcon).toBe(false);
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings);
    const fresh = parseSettings(null);
    fresh.headerStyles.light.titleBold = true;
    expect(fresh.headerStyles.dark.titleBold).toBe(false);
    expect(DEFAULT_SETTINGS.headerStyles.light.titleBold).toBe(false);
  });

  it('reports invalid appearance fields while preserving valid fields and the other mode', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settings = parseSettings({
      headerStyles: {
        light: {
          background: 'invalid', backgroundColor: 'url(https://example.com/image)',
          iconSize: 'huge', titleBold: 'true', titleItalic: true, titleFontSize: 0,
          titleColor: '#fff; color:red', languageLabel: 'other',
        },
        dark: { titleFontSize: 18 },
      },
    });
    expect(settings.headerStyles.light).toEqual({ ...DEFAULT_SETTINGS.headerStyles.light, titleItalic: true });
    expect(settings.headerStyles.dark.titleFontSize).toBe(18);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('headerStyles.light.backgroundColor'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('headerStyles.light.titleFontSize'));
    expect(parseSettings({ headerStyles: [] })).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ headerStyles: { dark: null } })).toEqual(DEFAULT_SETTINGS);
  });

  it.each([-1, 1.5, Infinity, '18'])('rejects invalid title sizes: %s', (titleFontSize) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(parseSettings({ headerStyles: { dark: { titleFontSize } } }).headerStyles.dark.titleFontSize)
      .toBe(DEFAULT_SETTINGS.headerStyles.dark.titleFontSize);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('headerStyles.dark.titleFontSize'));
  });
});
