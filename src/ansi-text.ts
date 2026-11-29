import ansiRegex from 'ansi-regex';

const escapes = ansiRegex();

// eslint-disable-next-line no-control-regex -- Keep LF as a Markdown line break.
const controls = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/gu;
// eslint-disable-next-line no-control-regex -- Match ANSI SGR control characters.
const sgr = /^(?:\u001b\[|\u009b)[\d;]*m$/u;
// eslint-disable-next-line no-control-regex -- Readline changes bracketed paste mode around each command.
const bracketedPasteMode = /(?:\u001b\[|\u009b)\?2004[hl]\r*/gu;
// eslint-disable-next-line no-control-regex -- Readline's screen redraw homes the cursor and erases the display.
const screenRedraw = /(?:\u001b\[|\u009b)H(?:\u001b\[|\u009b)2J/gu;
const readlineTokens = new RegExp(
  String.raw`(?<erase>\x08(?:(?:\x1b\[|\x9b)0?K| \x08))|(?:${escapes.source})|(?<character>.)`, 'gsu',
);

export function ansiText(text: string): string {
  return text.replace(escapes, '');
}

export function isAnsiSgr(sequence: string): boolean {
  return sgr.test(sequence);
}

export function normalizeTerminalLine(raw: string): string {
  let line = raw.replace(bracketedPasteMode, '');
  let redrawEnd = 0;
  for (const match of line.matchAll(screenRedraw)) redrawEnd = match.index + match[0].length;
  if (redrawEnd > 0) {
    // The redraw clears text, but does not reset the active ANSI style.
    const style = line.slice(0, redrawEnd).match(escapes)?.filter(isAnsiSgr).join('') ?? '';
    line = style + line.slice(redrawEnd);
  }
  if (!line.includes('\b')) return line;
  const chunks: string[] = [];
  const positions: number[] = [];
  for (const token of line.matchAll(readlineTokens)) {
    if (token.groups?.erase) {
      const position = positions.pop();
      if (position !== undefined) chunks[position] = '';
    } else {
      // Erase the previous text character, not the ANSI sequences around it.
      if (token.groups?.character) positions.push(chunks.length);
      chunks.push(token[0]);
    }
  }
  return chunks.join('');
}

export function trailingAnsiSgr(text: string): string {
  const suffix: string[] = [];
  let end = 0;
  for (const match of text.matchAll(escapes)) {
    const sequence = match[0];
    if (text.slice(end, match.index).trim()) suffix.length = 0;
    if (isAnsiSgr(sequence)) suffix.push(sequence);
    end = match.index + sequence.length;
  }
  return text.slice(end).trim() ? '' : suffix.join('');
}

export function encodeAnsiSource(text: string): string {
  return text.replaceAll('\\', '\\\\').replace(controls, (char) =>
    `\\x${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

export function hasAnsiControls(text: string): boolean {
  return text.search(controls) !== -1;
}

export function decodeAnsiSource(text: string, raw?: true): string {
  if (raw || hasAnsiControls(text)) return text;
  return text.replace(/\\\\|\\x([0-9a-f]{2})/giu, (escape: string, hex?: string) => {
    if (hex === undefined) return '\\';
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return hasAnsiControls(char) ? char : escape;
  });
}
