import { compilePromptPatterns, type TerminalPromptPattern } from './terminal-prompt';

const zshState = '(?:if|then|elif|else|for|while|until|select|case|repeat|function|foreach|pipe|heredoc)';
export const DEFAULT_TERMINAL_CONTINUATION_PATTERNS: readonly Readonly<TerminalPromptPattern>[] = [
  { id: 'shell-marker', name: 'Shell: >', enabled: true, source: String.raw`^>[ \t]` },
  { id: 'zsh-state', name: 'Zsh: for>, if>, etc.', enabled: true,
    source: String.raw`^${zshState}(?: +${zshState})*>(?:[ \t]|$)` },
  { id: 'powershell-marker', name: 'PowerShell: >>', enabled: true, source: String.raw`^>>[ \t]` },
];

export type ContinuationMatcher = (line: string, language: string, padding: string) => number;

const matchers = new WeakMap<readonly TerminalPromptPattern[], ContinuationMatcher>();

export function terminalContinuationMatcher(
  settings: readonly TerminalPromptPattern[] = DEFAULT_TERMINAL_CONTINUATION_PATTERNS,
): ContinuationMatcher {
  const cached = matchers.get(settings);
  if (cached) return cached;
  const shell: RegExp[] = [];
  const powershell: RegExp[] = [];
  for (const [index, { id, source, enabled }] of settings.entries()) {
    if (!enabled) continue;
    const { patterns: [pattern], invalid } = compilePromptPatterns([source]);
    if (invalid.length) console.warn(`[Motto Code Block] Invalid terminal continuation pattern at position ${index + 1}; skipping it.`);
    if (!pattern) continue;
    if (id !== 'powershell-marker') shell.push(pattern);
    if (id !== 'shell-marker' && id !== 'zsh-state') powershell.push(pattern);
  }
  const match: ContinuationMatcher = (line, language, padding) => {
    for (const pattern of language === 'powershell' ? powershell : shell) {
      const length = pattern.exec(line)?.[0].length;
      if (length) return length;
    }
    return padding && line.startsWith(padding) && line.trim() ? padding.length : 0;
  };
  matchers.set(settings, match);
  return match;
}

export function continuationPadding(prompt: string): string {
  return prompt ? ' '.repeat(Array.from(prompt).length + 1) : '';
}
