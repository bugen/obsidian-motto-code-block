import { expect, it } from 'vitest';
import { parseCodeBlocks } from '../src/codeblock';
import { DEFAULT_SETTINGS } from '../src/settings';
import { compilePromptPatterns } from '../src/terminal-prompt';
import { changeSessionRange, formatTerminalSession, makeSessionPromptFinder, noteSessionReplacement,
  sessionError, sessionForNote, sessionForPaste } from '../src/terminal-session';
import { formatTerminalTranscript, parseTerminalTranscript } from '../src/terminal-transcript';

it('detects a prompt on split, conversion, and moved starts but keeps manual cuts when only the end moves', () => {
  const parsed = parseTerminalTranscript('$ pwd\nresult\nlab% one\nlab% two\nordinary\n$ next', undefined, [], true);
  if ('error' in parsed) throw new Error(parsed.error);
  const session = sessionForPaste(parsed.entries, false);
  const findPrompt = makeSessionPromptFinder(session, compilePromptPatterns(['^lab%']).patterns);
  changeSessionRange(session, 1, { split: 2 }, findPrompt);
  expect(session.ranges[2]).toMatchObject({ start: 2, kind: 'command', promptLength: 5 });
  changeSessionRange(session, 1, 'grow', findPrompt);
  expect(session.ranges[2]).toMatchObject({ start: 3, kind: 'command', promptLength: 5 });
  changeSessionRange(session, 1, 'grow', findPrompt);
  expect(session.ranges[2]).toMatchObject({ start: 4, kind: 'command', promptLength: 0 });
  changeSessionRange(session, 2, 'toggle', findPrompt);
  expect(sessionError(session)).toContain('only one output range');
  changeSessionRange(session, 1, 'toggle', findPrompt);
  expect(session.ranges[1]).toMatchObject({ start: 1, kind: 'command', promptLength: 0 });
  changeSessionRange(session, 1, { split: 2 }, findPrompt);
  changeSessionRange(session, 2, 'toggle', findPrompt);
  expect(session.ranges[2]).toMatchObject({ start: 2, kind: 'command', promptLength: 5 });
  session.ranges[2]!.promptLength = 4;
  changeSessionRange(session, 2, 'shrink', findPrompt);
  expect(session.ranges[2]!.promptLength).toBe(4);
});

it.each(['\n', '\r\n'])('preserves untouched fences and separates a newly exposed neighboring output (%j)', (newline) => {
  const rawOutput = '\x1b[32mfirst\x1b[0m';
  const untouched = `~~~~bash cmd multi title:"unchanged" prompt:demo$ prompt-display:inline\npwd\n~~~~\n` +
    `~~~ansi encoding:raw fold\n${rawOutput}\n~~~`;
  const remaining = '```sh cmd --multi title:Last\nls\n```\n```plaintext\nlisted\n```';
  const note = `Before\n\n${untouched}\n${remaining}\n\`\`\`ansi\nunrelated\n\`\`\`\n\nAfter`.replaceAll('\n', newline);
  const { blocks } = parseCodeBlocks(note);
  const editable = sessionForNote(note, blocks.filter(({ terminal }) => terminal?.sessionFrom !== undefined))!;
  expect(editable.session.lines.slice(0, 3)).toEqual(['demo$ pwd', rawOutput, 'ls']);
  changeSessionRange(editable.session, 3, 'delete', () => 0);
  const draft = formatTerminalSession(editable.session);
  expect(draft).toBe(`${untouched}\n\`\`\`sh cmd title:Last\nls\nlisted\n\`\`\``);
  const { from, to } = editable;
  const replacement = noteSessionReplacement(note, from, to, draft, DEFAULT_SETTINGS);
  const updated = note.slice(0, from) + replacement + note.slice(to);
  expect(updated).toBe(`Before\n\n${draft}\n\n\`\`\`ansi\nunrelated\n\`\`\`\n\nAfter`.replaceAll('\n', newline));
  const updatedBlocks = parseCodeBlocks(updated).blocks;
  expect(updatedBlocks[updatedBlocks.length - 1]?.commandFrom).toBeUndefined();
});

it('rejects nested fences and preserves an invalid manual cut in preview text', () => {
  const note = '> ```sh cmd\n> pwd\n> ```\n> ```sh cmd\n> ls\n> ```';
  expect(sessionForNote(note, parseCodeBlocks(note).blocks)).toBeUndefined();
  const parsed = parseTerminalTranscript('custom!$  pwd', undefined, [], true);
  if ('error' in parsed) throw new Error(parsed.error);
  const session = sessionForPaste(parsed.entries, true);
  expect(session.lines).toEqual(['custom!$  pwd']);
  expect(session.ranges[0]?.promptLength).toBe(9);
  session.ranges[0]!.promptLength = 5;
  expect(sessionError(session)).toContain('prompt on line 1');
  expect(formatTerminalSession(session)).toBe('```sh cmd\ncustom!$  pwd\n```');
});

it('round-trips the original prompt separator and leading command whitespace when a command becomes output', () => {
  const parsed = parseTerminalTranscript('$ pwd\n$\t  ls\n$ id\nresult');
  if ('error' in parsed) throw new Error(parsed.error);
  const note = formatTerminalTranscript(parsed.entries, false);
  expect(note).toContain('prompt:"$\t" prompt-display:hide\n  ls');
  const { session } = sessionForNote(note, parseCodeBlocks(note).blocks.filter(({ terminal }) => terminal))!;
  expect(session.lines[1]).toBe('$\t  ls');
  changeSessionRange(session, 1, 'toggle', () => 0);
  expect(sessionError(session)).toBeUndefined();
  expect(formatTerminalSession(session)).toContain('```plaintext\n$\t  ls\n```');
});

it.each(['pmt:"old$ "', '-p "old$ "', '--prompt="old$ "'])('keeps explicit fields when %s is replaced by a corrected boundary', (prompt) => {
  const note = `\`\`\`sh cmd ${prompt} --host=explicit -d /work\nnew$ pwd\n\`\`\``;
  const { session } = sessionForNote(note, parseCodeBlocks(note).blocks)!;
  expect(session.lines[0]).toBe('old$ new$ pwd');
  session.ranges[0]!.promptLength = 'old$ new$ '.length;
  const markdown = formatTerminalSession(session);
  expect(markdown).toBe('```sh cmd --host=explicit -d /work prompt:"old$ new$ "\npwd\n```');
});
