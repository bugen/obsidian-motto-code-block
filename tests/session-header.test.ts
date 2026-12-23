import { describe, expect, it } from 'vitest';
import { parseCodeBlocks } from '../src/codeblock';
import { adjustSessionTextColor } from '../src/session-header';

const command = '```sh cmd\npwd\n```';
const pairedOutput = '```plaintext\n/project\n```';
const session = `${command}\n${pairedOutput}\n\`\`\`bash command\ngit status\n\`\`\``;

describe('session header callouts', () => {
  it('associates a callout with the first command and separates description, metadata, and typed annotations', () => {
    const source = [
      '> [!InFo] Working tree', '> Inspect the **repository**.', '>',
      '> - User: alex', '> - Host: localhost', '> - Directory: `/project`',
      '> - Timestamp: 2026-12-22 13:10:46', '> - Tag: #shell, git', '> - Branch: feature:rename',
      '> - Caution: Check archived changes', '> - Critical: Keep local changes', session,
    ].join('\r\n').replace(/(?<!\r)\n/g, '\r\n');
    const { blocks } = parseCodeBlocks(source);
    expect(blocks[0]?.terminal?.sessionHeader).toEqual({
      startLine: 0, callout: 'info', title: 'Working tree', description: 'Inspect the **repository**.',
      user: 'alex', host: 'localhost', directory: '/project', timestamp: '2026-12-22 13:10:46',
      tags: ['shell', 'git'], parameters: [{ key: 'Branch', value: 'feature:rename' }],
      annotations: [
        { label: 'Caution', type: 'warning', text: 'Check archived changes' },
        { label: 'Critical', type: 'danger', text: 'Keep local changes' },
      ],
    });
    expect(blocks.slice(1).every((block) => !block.terminal?.sessionHeader)).toBe(true);
  });

  it('reads annotations after prose even without an intervening quoted blank line', () => {
    const source = `> [!Note] Working tree\n> Inspect the repository.\n> - Note: This is a demo.\n>\n> - Warning: Keep changes.\n${session}`;
    expect(parseCodeBlocks(source).blocks[0]?.terminal?.sessionHeader).toMatchObject({
      callout: 'note', description: 'Inspect the repository.',
      annotations: [
        { type: 'note', text: 'This is a demo.' },
        { type: 'warning', text: 'Keep changes.' },
      ],
    });
  });

  it('preserves description lists that are not marked as fields', () => {
    const source = `> [!Info] Working tree\n> Inspect:\n> - Branch: main\n${session}`;
    expect(parseCodeBlocks(source).blocks[0]?.terminal?.sessionHeader).toMatchObject({
      description: 'Inspect:\n- Branch: main', parameters: [],
    });
  });

  it.each([false, true])('groups one explicitly marked command under a header (paired output=%s)', (withOutput) => {
    const source = `> [!Note] Working tree\n${command}${withOutput ? `\n${pairedOutput}` : ''}`;
    const { blocks } = parseCodeBlocks(source);
    const first = blocks[0]!;
    expect(first.terminal).toMatchObject({
      session: 'single', sessionFrom: first.from, sessionHeader: { title: 'Working tree' },
    });
    expect(first.terminal?.output).toBe(blocks[1]);
  });

  it('leaves separated or unsupported callouts and mock syntax inside a fence alone', () => {
    for (const source of [
      `> [!Info] Title\n\n${session}`,
      `> [!Note] Title\n \t\n${session}`,
      `> [!Info] Title\n\n## Intervening heading\n\n${session}`,
      `> [!Warning] Title\n${session}`,
      `> [!terminal-session] Title\n${session}`,
      `\`\`\`\`markdown\n> [!Info] Example\n${session}\n\`\`\`\`\n\n${session}`,
    ]) expect(parseCodeBlocks(source).blocks.some((block) => block.terminal?.sessionHeader)).toBe(false);
  });

  it.each([
    command,
    `> [!Info] Separated\n\n${command}`,
    '> [!Info] Implicit\n```sh\npwd\n```\n' + pairedOutput,
  ])('does not make a single block into a session without an adjacent header and explicit marker: %j', (source) => {
    const { blocks } = parseCodeBlocks(source);
    expect(blocks[0]?.terminal?.sessionFrom).toBeUndefined();
    expect(blocks[0]?.terminal?.sessionHeader).toBeUndefined();
  });

  it('does not replace a theme color that already has enough contrast', () => {
    expect(adjustSessionTextColor([255, 255, 255], [34, 34, 34])).toBeUndefined();
    expect(adjustSessionTextColor([0, 0, 0], [180, 218, 255])).toBeUndefined();
  });
});

describe('session header text contrast', () => {
  const luminance = (color: readonly number[]) => {
    const [r, g, b] = color.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (background: readonly number[], text: readonly number[]) => {
    const [surface, ink] = [luminance(background), luminance(text)];
    return (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05);
  };

  it.each([
    { background: [73, 135, 162] as const },
    { background: [76, 148, 184] as const },
  ])('darkens blue and orange to at least 5:1 on $background without collapsing both to black', ({ background }) => {
    const blue = adjustSessionTextColor(background, [125, 181, 255])!;
    const orange = adjustSessionTextColor(background, [255, 188, 109])!;
    expect(blue[2]).toBeGreaterThan(blue[1]);
    expect(blue[1]).toBeGreaterThan(blue[0]);
    expect(orange[0]).toBeGreaterThan(orange[1]);
    expect(orange[1]).toBeGreaterThan(orange[2]);
    for (const text of [blue, orange]) expect(contrast(background, text)).toBeGreaterThanOrEqual(5);
  });

  it('also adjusts colors that pass 4.5:1 but miss the new target', () => {
    const background = [255, 255, 255] as const;
    const themeColor = [115, 115, 115] as const;
    const text = adjustSessionTextColor(background, themeColor)!;
    expect(contrast(background, text)).toBeGreaterThanOrEqual(5);
  });

  it('still improves contrast without forcing pure black when 5:1 is unattainable', () => {
    const background = [121, 121, 121] as const;
    const blue = adjustSessionTextColor(background, [125, 181, 255])!;
    expect(blue[2]).toBeGreaterThan(blue[1]);
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(contrast(background, blue)).toBeGreaterThanOrEqual(4.7);
  });

  it('lightens saturated blue within the displayable gamut on a dark background', () => {
    const background = [0, 0, 0] as const;
    const blue = adjustSessionTextColor(background, [0, 0, 255])!;
    expect(blue[2]).toBeGreaterThan(blue[1]);
    expect(blue[2]).toBeGreaterThan(blue[0]);
    expect(blue.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)).toBe(true);
    expect(contrast(background, blue)).toBeGreaterThanOrEqual(5);
  });

  it('keeps a neutral color neutral and chooses the nearer direction when dark and light both work', () => {
    const background = [117, 117, 117] as const;
    const gray = adjustSessionTextColor(background, [190, 190, 190])!;
    expect(gray[0]).toBeGreaterThan(190);
    expect(gray).toEqual([gray[0], gray[0], gray[0]]);
    expect(contrast(background, gray)).toBeGreaterThanOrEqual(4.5);
  });
});
