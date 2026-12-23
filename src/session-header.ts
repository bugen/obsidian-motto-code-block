import type { TerminalContext } from './codeblock';

const annotationAliases = [
  ['note', 'note'], ['abstract', 'abstract'], ['summary', 'abstract'], ['tldr', 'abstract'],
  ['info', 'info'], ['todo', 'todo'], ['tip', 'tip'], ['hint', 'tip'], ['important', 'tip'],
  ['success', 'success'], ['check', 'success'], ['done', 'success'],
  ['question', 'question'], ['help', 'question'], ['faq', 'question'],
  ['warning', 'warning'], ['caution', 'warning'], ['attention', 'warning'],
  ['failure', 'failure'], ['fail', 'failure'], ['missing', 'failure'],
  ['danger', 'danger'], ['error', 'danger'], ['critical', 'danger'],
  ['bug', 'bug'], ['example', 'example'], ['quote', 'quote'], ['cite', 'quote'],
] as const;

type AnnotationType = typeof annotationAliases[number][1];
const annotationTypes: ReadonlyMap<string, AnnotationType> = new Map(annotationAliases);

export interface SessionHeader {
  startLine: number;
  callout: 'info' | 'note';
  title: string;
  description: string;
  user?: string;
  host?: string;
  directory?: string;
  timestamp?: string;
  tags: string[];
  parameters: { key: string; value: string }[];
  annotations: { label: string; type: AnnotationType; text: string }[];
}

export function sessionHeaderTemplate({ user, host, cwd }: TerminalContext): [title: string, ...body: string[]] {
  const body = ['>'];
  for (const [label, raw] of [['User', user], ['Host', host], ['Directory', cwd]] as const) {
    const value = raw?.trim();
    if (value) body.push(`> - ${label}: ${label === 'Directory' && !value.includes('`') ? `\`${value}\`` : value}`);
  }
  return ['> [!Note] ', ...body];
}

export function parseSessionHeader(source: string, startLine: number, quoteDepth: number): SessionHeader | undefined {
  const [first, ...body] = source.replace(/\r\n?/g, '\n').split('\n');
  const marker = /^>[ \t]?\[!(info|note)\][ \t]*(.*)$/i.exec(first ?? '');
  if (!marker) return;
  const prefix = new RegExp(`^(?:[ \\t]*>[ \\t]?){${quoteDepth}}`);
  const lines = body.map((line) => line.replace(prefix, ''));
  const header: SessionHeader = {
    startLine, callout: marker[1]!.toLowerCase() === 'info' ? 'info' : 'note',
    title: marker[2]!.trim(), description: '', tags: [], parameters: [], annotations: [],
  };
  while (lines[lines.length - 1]?.trim() === '') lines.pop();
  const field = /^ {0,3}[-*+][ \t]+([^:\n]+):[ \t]*(.*)$/;
  let firstField = lines.length;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (field.test(line)) firstField = index;
    else if (line.trim()) break;
  }
  const fieldKey = (name: string) => name.trim().toLowerCase();
  // An unseparated trailing list needs a recognized field to distinguish it from the description.
  if (firstField > 0 && lines[firstField - 1]!.trim() && !lines.slice(firstField).some((line) => {
    const key = fieldKey(field.exec(line)?.[1] ?? '');
    return ['user', 'host', 'directory', 'timestamp', 'tag'].includes(key) || annotationTypes.has(key);
  })) firstField = lines.length;
  header.description = lines.slice(0, firstField).join('\n').trim();
  for (const line of lines.slice(firstField)) {
    const match = field.exec(line);
    if (!match) continue;
    const [, name, rawValue] = match;
    const label = name!.trim();
    const key = fieldKey(label);
    const value = rawValue!.trim();
    if (!label || !value) continue;
    const type = annotationTypes.get(key);
    if (type) header.annotations.push({ label, type, text: value });
    else if (key === 'user' || key === 'host' || key === 'directory' || key === 'timestamp') {
      header[key] = /^`[^`]+`$/.test(value) ? value.slice(1, -1) : value;
    } else if (key === 'tag') {
      header.tags.push(...value.split(',').map((tag) => tag.trim().replace(/^#/, '')).filter(Boolean));
    } else header.parameters.push({ key: label, value });
  }
  return header;
}

type RGB = readonly [number, number, number];
type Oklab = readonly [lightness: number, a: number, b: number];

function linearChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: RGB): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function toOklab([red, green, blue]: RGB): Oklab {
  const r = linearChannel(red), g = linearChannel(green), b = linearChannel(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function toLinearRgb(lightness: number, a: number, b: number): RGB {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function colorAtLightness(lightness: number, a: number, b: number): RGB {
  const inGamut = (rgb: RGB) => rgb.every((channel) => channel >= 0 && channel <= 1);
  let rgb = toLinearRgb(lightness, a, b);
  if (!inGamut(rgb)) {
    // Scale both axes equally to keep the hue and reduce only chroma.
    let low = 0, high = 1;
    rgb = toLinearRgb(lightness, 0, 0);
    for (let i = 0; i < 14; i++) {
      const scale = (low + high) / 2;
      const candidate = toLinearRgb(lightness, a * scale, b * scale);
      if (inGamut(candidate)) {
        low = scale;
        rgb = candidate;
      } else high = scale;
    }
  }
  const encode = (channel: number) => Math.round(255 * (
    channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055
  ));
  return [encode(rgb[0]), encode(rgb[1]), encode(rgb[2])];
}

export function adjustSessionTextColor(background: RGB, foreground?: RGB): RGB | undefined {
  const surface = luminance(background);
  const contrast = (ink: number) => (Math.max(ink, surface) + 0.05) / (Math.min(ink, surface) + 0.05);
  const blackContrast = contrast(0), whiteContrast = contrast(1);
  if (!foreground) return blackContrast >= whiteContrast ? [0, 0, 0] : [255, 255, 255];
  // Near the achievable limit, leave room for color rather than forcing black or white.
  const target = Math.min(5, Math.max(4.5, Math.max(blackContrast, whiteContrast) - 0.1));
  if (contrast(luminance(foreground)) >= target) return;

  const [lightness, a, b] = toOklab(foreground);
  const search = (endpoint: 0 | 1): RGB | undefined => {
    if (contrast(endpoint) < target) return;
    const channel = 255 * endpoint;
    let best: RGB = [channel, channel, channel];
    let low = 0, high = 1;
    for (let i = 0; i < 14; i++) {
      const amount = (low + high) / 2;
      const candidate = colorAtLightness(lightness + amount * (endpoint - lightness), a, b);
      // Check the rounded RGB that will actually be rendered.
      if (contrast(luminance(candidate)) >= target) {
        high = amount;
        best = candidate;
      } else low = amount;
    }
    return best;
  };
  const darker = search(0), lighter = search(1);
  if (!darker || !lighter) return darker ?? lighter;
  const distance = (rgb: RGB) => {
    const [l, x, y] = toOklab(rgb);
    return (l - lightness) ** 2 + (x - a) ** 2 + (y - b) ** 2;
  };
  return distance(darker) <= distance(lighter) ? darker : lighter;
}
