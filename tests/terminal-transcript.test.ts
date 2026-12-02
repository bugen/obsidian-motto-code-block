import { describe, expect, it } from 'vitest';
import { parseCodeBlocks } from '../src/codeblock';
import { commandCopyText } from '../src/commands';
import { parseSettings } from '../src/settings';
import {
  compilePromptPatterns, configuredPromptPatterns, createPromptDetector, DEFAULT_TERMINAL_PROMPT_PATTERNS, type PromptDetector,
} from '../src/terminal-prompt';
import { formatTerminalTranscript, parseTerminalTranscript } from '../src/terminal-transcript';

function entries(text: string, detect?: PromptDetector) {
  const result = parseTerminalTranscript(text, detect);
  if ('error' in result) throw new Error(result.error);
  return result.entries;
}

describe('terminal transcript parsing', () => {
  it('handles ANSI prompts, changing directories and environment tags, without splitting log lines', () => {
    const raw = '\x1b[32m/home/demo\x1b[0m';
    const parsed = entries([
      '\x1b[32mdemo@host:~$\x1b[0m pwd',
      raw, '', '  indented', 'INFO: demo@host:~$ not a command', 'total $ 100',
      'demo@host:~$ cd work',
      '(.venv) [dev] demo@host:~/work$ ls',
      'result',
      'demo@host:~/work$',
    ].join('\r\n') + '\r\n');
    expect(parsed.map(({ command, output }) => [command, output])).toEqual([
      ['pwd', [raw, '', '  indented', 'INFO: demo@host:~$ not a command', 'total $ 100']],
      ['cd work', []], ['ls', ['result']],
    ]);
    expect(parsed[2]?.prompt).toMatchObject({
      text: '(.venv) [dev] demo@host:~/work$', context: { user: 'demo', host: 'host', cwd: '~/work' },
    });
  });

  it('recognizes prompts after Readline mode resets without attaching them as output to cd', () => {
    const prompt = (cwd: string) => `\x1b[?2004h\x1b]0;demo@host: ${cwd}\x07\x1b[32mdemo@host\x1b[0m:${cwd}$`;
    const reset = '\x1b[?2004l\r';
    const files = '\x1b[34mfile.txt\x1b[0m';
    const parsed = entries([
      `${reset}${prompt('~')} cd work`,
      `${reset}${prompt('~/work')} ls`,
      `${reset}${files}`,
      `${prompt('~/work')} cd ..`,
      `${reset}${prompt('~')}${reset}\r`,
    ].join('\r\n'));
    expect(parsed.map(({ prompt, command, output }) => [prompt.context?.cwd, command, output])).toEqual([
      ['~', 'cd work', []], ['~/work', 'ls', [files]], ['~/work', 'cd ..', []],
    ]);
  });

  it.each([true, false])('omits blank-only output after clipboard newline normalization (keep ANSI=%s)', (keepAnsi) => {
    const reset = '\x1b[?2004l\r';
    const files = '\x1b[34mfile.txt\x1b[0m';
    const clipboard = [
      '$ cd work',
      `${reset}\x1b[?2004h$ ls`,
      `${reset}\r${files}`,
      '  ',
      '',
      '$ cd ..',
      `${reset}\x1b[0m`,
    ].join('\r\n').replace(/\r\n?/gu, '\n') + '\n';
    const markdown = formatTerminalTranscript(entries(clipboard), keepAnsi);
    const { blocks } = parseCodeBlocks(markdown);
    expect(blocks.filter((block) => block.terminal).map((block) => [
      block.text, block.terminal?.output?.text,
    ])).toEqual([
      ['cd work', undefined],
      ['ls', ['', '', keepAnsi ? String.raw`\x1B[34mfile.txt\x1B[0m` : 'file.txt', '  ', ''].join('\n')],
      ['cd ..', undefined],
    ]);
  });

  it('reconstructs the command echo after Readline deletes characters and keeps ANSI in the actual output', () => {
    const parsed = entries([
      '$ \x1b[31mcat\x1b[0m ' + '\b\x1b[K'.repeat(4) + 'batcxt\b \b\b\x1b[Kat example.txt',
      '\x1b[34mexample\x1b[0m',
      '$',
    ].join('\n'));
    expect(parsed[0]).toMatchObject({ command: 'batcat example.txt', output: ['\x1b[34mexample\x1b[0m'] });
  });

  it('accepts contiguous anchors with variable decoration, but does not learn from approximate matches', () => {
    const parsed = entries([
      '~/projects/repo [main] $ pwd',
      '~/projects/repo [testing] $ ls',
      'INFO: ~/projects/repo [testing] $ log data',
      '~/projects/repo [release] $ echo done',
    ].join('\n'));
    expect(parsed.map(({ command, output }) => [command, output])).toEqual([
      ['pwd', []], ['ls', ['INFO: ~/projects/repo [testing] $ log data']], ['echo done', []],
    ]);
  });

  it('handles angle-bracket tags in shell transcripts', () => {
    const parsed = entries([
      '<SITE> demo@host:~/work$ ./service.sh start',
      'starting ...',
      '',
      '<SITE> demo@host:~/work$ ./service.sh  check',
      'result',
      '<OTHER> demo@host:~/work/logs$ touch marker',
    ].join('\n'));
    expect(parsed.map(({ prompt, command, output }) => [prompt.language, command, output])).toEqual([
      ['sh', './service.sh start', ['starting ...', '']],
      ['sh', './service.sh  check', ['result']],
      ['sh', 'touch marker', []],
    ]);
    expect(parsed[2]?.prompt.context?.cwd).toBe('~/work/logs');
  });

  it('does not switch shell mode for a PowerShell-shaped prompt or split shell redirection in PowerShell mode', () => {
    expect(entries('PS C:\\work> Write-Output $ text')[0])
      .toMatchObject({ command: 'Write-Output $ text', prompt: { language: 'sh' } });
    expect(parseTerminalTranscript('demo@host:~$ echo > file', createPromptDetector([], 'powershell')))
      .toEqual({ error: 'missing-prompt' });
  });

  it('matches common Bash and Zsh prompts, preserving literal percent signs in Markdown', () => {
    const { patterns, invalid } = compilePromptPatterns(DEFAULT_TERMINAL_PROMPT_PATTERNS.map(({ source }) => source));
    expect(invalid).toEqual([]);
    const transcript = [
      'dev@gateway:~$ ssh node',
      'dev@node:~/src$ pwd',
      '(PROD) [dev@node ~/src]$ ls',
      'bash-5.2# whoami',
      'dev@laptop my folder % echo ready',
      '100% complete',
      'laptop% ls',
    ].join('\n');
    const parsed = entries(transcript, createPromptDetector(patterns));
    expect(parsed.map(({ prompt, command }) => [prompt.language, prompt.text, command])).toEqual([
      ['sh', 'dev@gateway:~$', 'ssh node'],
      ['sh', 'dev@node:~/src$', 'pwd'],
      ['sh', '(PROD) [dev@node ~/src]$', 'ls'],
      ['sh', 'bash-5.2#', 'whoami'],
      ['sh', 'dev@laptop my folder %', 'echo ready'],
      ['sh', 'laptop%', 'ls'],
    ]);
    expect(parsed[4]?.output).toEqual(['100% complete']);
    const { blocks, diagnostics } = parseCodeBlocks(formatTerminalTranscript(parsed, false));
    expect(diagnostics).toEqual([]);
    expect(blocks.filter(({ terminal }) => terminal?.promptText?.endsWith('% '))
      .map(({ language, terminal }) => [language, terminal?.promptText]))
      .toEqual([['sh', 'dev@laptop my folder % '], ['sh', 'laptop% ']]);
    const redirected = 'laptop% echo > file';
    expect(entries(redirected, createPromptDetector(patterns, 'shell'))[0]?.command).toBe('echo > file');
    expect(parseTerminalTranscript(redirected, createPromptDetector(patterns, 'powershell')))
      .toEqual({ error: 'missing-prompt' });
  });

  it('updates the Bash version preset on reload without treating the version as prompt metadata', () => {
    const settings = parseSettings({ terminalPromptPatterns: [
      { id: 'bash-version', source: String.raw`^bash-\d+(?:\.\d+)+[$#](?=[ \t]|$)`, enabled: true },
    ] });
    const { patterns } = configuredPromptPatterns(settings.terminalPromptPatterns);
    const line = '(dev) bash-5.2# whoami';
    expect(patterns[0]?.exec(line)?.groups?.version).toBe('5.2');
    const parsed = entries(`$ bash\n${line}`, createPromptDetector(patterns));
    expect(parsed[1]).toMatchObject({ command: 'whoami', prompt: { text: '(dev) bash-5.2#' } });
    expect(parsed[1]?.prompt.context).toBeUndefined();
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(parsed, false), settings);
    expect(blocks[1]?.terminal?.promptFields).toBeUndefined();
  });

  it('extracts Fish prompt fields across directory changes, excluding Git and exit status decorations', () => {
    const ordinary = 'tester@host ~ >';
    const decorated = 'tester@host ~/my work (main) [SIGINT|2]>';
    const root = '(chroot:test) root@node /tmp #';
    const { patterns } = configuredPromptPatterns(DEFAULT_TERMINAL_PROMPT_PATTERNS);
    const parsed = entries([
      `${ordinary} cd 'my work'`, `${decorated} pwd`, '/home/tester/my work', `${root} whoami`, 'root',
    ].join('\n'), createPromptDetector(patterns));
    const fields = [
      { user: 'tester', host: 'host', cwd: '~' },
      { user: 'tester', host: 'host', cwd: '~/my work' },
      { user: 'root', host: 'node', cwd: '/tmp' },
    ];
    expect(parsed.map(({ prompt, command }) => [prompt.text, prompt.marker, prompt.context, command])).toEqual([
      [ordinary, '>', fields[0], "cd 'my work'"],
      [decorated, '>', fields[1], 'pwd'],
      [root, '#', fields[2], 'whoami'],
    ]);
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(parsed, false));
    expect(blocks.filter(({ terminal }) => terminal).map(({ terminal }) =>
      [terminal?.user, terminal?.host, terminal?.cwd])).toEqual(fields.map(Object.values));
  });

  it.each([
    ['demo@host:~$ echo \\\n>   hello\nhello\ndemo@host:~$ pwd', 'echo \\\n>   hello', 'sh'],
    ['PS C:\\work> Write-Output `\n>>   hello\nhello\nPS C:\\work\\logs> pwd', 'Write-Output `\n>>   hello', 'powershell'],
  ])('round-trips marked continuation lines without changing their text', (text, command, language) => {
    const parsed = entries(text, createPromptDetector([], language === 'powershell' ? 'powershell' : 'shell'));
    expect(parsed[0]).toMatchObject({ command, output: ['hello'], prompt: { language } });
    expect(parsed[1]?.command).toBe('pwd');
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(parsed, false));
    expect(blocks[0]).toMatchObject({ text: command, terminal: { multiline: true } });
    expect(blocks[2]?.terminal?.multiline).toBeUndefined();
  });

  it.each([
    ['shell', '$', ['> then', '>   echo ok', '> fi'], 'then\n  echo ok\nfi'],
    ['shell', 'host%', ['if> then', 'if pipe>   echo ok', 'if> fi'], 'then\n  echo ok\nfi'],
    ['shell', 'tester@host ~>', ['                 echo ok', '               end'], '  echo ok\nend'],
    ['shell', '$', ['    echo ok', '  fi'], '  echo ok\nfi'],
    ['powershell', 'PS C:\\work>', ['>>   Write-Output ok', '>> }'], '  Write-Output ok\n}'],
  ] as const)('detects contiguous %s continuation lines after %s without a trailing escape', (mode, prompt, raw, clean) => {
    const patterns = compilePromptPatterns(DEFAULT_TERMINAL_PROMPT_PATTERNS.map(({ source }) => source)).patterns;
    const output = ['result', ...raw];
    const parsed = entries([`${prompt} start`, ...raw, ...output, `${prompt} next`].join('\n'), createPromptDetector(patterns, mode));
    const command = ['start', ...raw].join('\n');
    expect(parsed.map((entry) => [entry.command, entry.output])).toEqual([[command, output], ['next', []]]);
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(parsed, false));
    expect(blocks[0]).toMatchObject({ text: command, terminal: { multiline: true } });
    expect(commandCopyText(blocks[0]!)).toBe(`start\n${clean}`);
    expect(blocks[2]?.terminal?.multiline).toBeUndefined();
  });

  it('pastes a Zsh heredoc as one command followed by its output', () => {
    const prompt = 'tester@9f70b90ad860 ~ $';
    const command = "cat <<'EOL'\nheredoc> aaa\nheredoc> bbb\nheredoc> EOL";
    const output = ['aaa', 'bbb'];
    const patterns = compilePromptPatterns(DEFAULT_TERMINAL_PROMPT_PATTERNS.map(({ source }) => source)).patterns;
    const parsed = entries([`${prompt} ${command}`, ...output, `${prompt} pwd`].join('\n'), createPromptDetector(patterns, 'shell'));
    expect(parsed.map((entry) => [entry.command, entry.output])).toEqual([[command, output], ['pwd', []]]);
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(parsed, false));
    expect(blocks[0]).toMatchObject({ text: command, terminal: { multiline: true } });
    expect(commandCopyText(blocks[0]!)).toBe("cat <<'EOL'\naaa\nbbb\nEOL");
  });

  it('does not resume scanning continuations after blank output and still accepts an escaped unmarked line', () => {
    const parsed = entries('$ pwd\n\n> output\n$ printf \\\nword\nresult\n$ next');
    expect(parsed.map(({ command, output }) => [command, output])).toEqual([
      ['pwd', ['', '> output']], ['printf \\\nword', ['result']], ['next', []],
    ]);
  });

  it.each([['shell', '%'], ['powershell', '>']] as const)('uses the initial bare %s prompt as a reference', (mode, symbol) => {
    const parsed = entries(`${symbol} pwd\nresult\n${symbol}\tls`, createPromptDetector([], mode));
    expect(parsed.map(({ prompt, command, output }) => [prompt.text, prompt.separator, command, output])).toEqual([
      [symbol, ' ', 'pwd', ['result']], [symbol, '\t', 'ls', []],
    ]);
  });

  it('uses the matching custom pattern groups and round-trips the same fields in Markdown', () => {
    const source = String.raw`^lab/(?<cwd>[^|]+)\|(?<host>[\w-]+):(?<user>[\w-]+)%(?=[ \t]|$)`;
    const { patterns } = compilePromptPatterns([source]);
    const raw = 'lab/my work|lab:alice%';
    const parsed = entries(`${raw} pwd\n${raw} ls`, createPromptDetector(patterns));
    const fields = { user: 'alice', host: 'lab', cwd: 'my work' };
    expect(parsed.map(({ prompt }) => prompt.context)).toEqual([fields, fields]);
    const markdown = formatTerminalTranscript(parsed, false);
    expect(markdown).toContain(`prompt:"${raw} " prompt-display:hide`);
    expect(markdown).not.toMatch(/\b(?:user|host|cwd):/u);
    const settings = { terminalPromptPatterns: [{ id: 'custom-1', source, enabled: true }] };
    expect(parseCodeBlocks(markdown, parseSettings(settings)).blocks[0]?.terminal).toMatchObject(fields);
  });

  it('carries trailing SGR from a continuation, but not earlier command styles or cursor controls', () => {
    const { blocks } = parseCodeBlocks(formatTerminalTranscript(entries([
      '$ printf \\',
      '> \x1b[1mhello\x1b[22m end\x1b[2J\x9b31m',
      'result',
    ].join('\n')), true));
    expect(blocks.map(({ text }) => text)).toEqual([
      'printf \\\n> hello end',
      String.raw`\x9B31mresult`,
    ]);
  });

  it('skips canceled commands and their output without filtering output from other commands', () => {
    const result = parseTerminalTranscript([
      '$ ^C', '$ ls', 'file', '^C', '$ cd ^C   ', 'discarded with canceled input',
      '$ echo "text ^C"', 'text ^C', '$ cd \u0003', '$ printf \\' , '> more ^C', '$ pwd', '/work', '$',
    ].join('\n'), undefined, ['^C']);
    expect(result).toMatchObject({ entries: [
      { command: 'ls', output: ['file', '^C'] },
      { command: 'echo "text ^C"', output: ['text ^C'] },
      { command: 'pwd', output: ['/work'] },
    ] });
    expect(parseTerminalTranscript('$ ^C\n$ cd ^C\n$', undefined, ['^C']))
      .toEqual({ error: 'all-commands-ignored' });
  });

  it('keeps output from a fish command interrupted before an empty prompt with a status tag', () => {
    const prompt = 'tester@c087f32afc22 ~/work';
    const command = 'for x in (seq 5); sleep 1; echo $x; end';
    const result = parseTerminalTranscript([
      `${prompt}> ${command}`, '1', '2', `^C\u00b6${' '.repeat(152)}${prompt} [SIGINT]>`,
    ].join('\n'), undefined, ['^C']);
    expect(result).toMatchObject({ entries: [{ command, output: ['1', '2', '^C'] }] });
  });

  it('ends a fish continuation at an interrupt redraw without treating a lookalike as a prompt', () => {
    const prompt = 'tester@host ~/work>';
    const output = '^C\u00b6    another> not a prompt';
    const parsed = entries([
      `${prompt} echo \\`, `\u0003\u00b6    ${prompt} pwd`, '/work', output, prompt,
    ].join('\n'));
    expect(parsed.map(({ command, output }) => [command, output])).toEqual([
      ['echo \\', ['^C']], ['pwd', ['/work', output]],
    ]);
  });

  it.each([true, false])('pairs a prompt without a command with its own output (keep ANSI=%s)', (keepAnsi) => {
    const prompt = '(PROD) [demo@node ~]$';
    const finalOutput = '\x1b[32mlogout\x1b[0m';
    const parsed = entries([
      `${prompt} qstat`, 'job-ID  name', '    42  demo',
      `${prompt}  `, finalOutput,
    ].join('\r\n'));
    const { blocks, diagnostics } = parseCodeBlocks(formatTerminalTranscript(parsed, keepAnsi));
    expect(diagnostics).toEqual([]);
    expect(blocks.filter((block) => block.terminal).map((block) => [
      block.text, block.lineCount, block.terminal?.promptText, block.terminal?.output?.language, block.terminal?.output?.text,
    ])).toEqual([
      ['qstat', 1, `${prompt} `, keepAnsi ? 'ansi' : 'plaintext', 'job-ID  name\n    42  demo'],
      ['\n', 1, `${prompt} `, keepAnsi ? 'ansi' : 'plaintext', keepAnsi ? String.raw`\x1B[32mlogout\x1B[0m` : 'logout'],
    ]);
  });

  it('omits empty prompts with no output and leaves unprompted logout lines with the running command', () => {
    const parsed = entries('$ echo logout\nlogout\n$\n\n$ pwd\n/work\n$\n');
    expect(parsed.map(({ command, output }) => [command, output])).toEqual([
      ['echo logout', ['logout']], ['pwd', ['/work']],
    ]);
  });

  it('reports invalid input and supports custom or injected prompt detectors without Obsidian', () => {
    expect(parseTerminalTranscript('output\n$ pwd')).toEqual({ error: 'missing-prompt' });
    expect(parseTerminalTranscript('(.venv) demo@host:~$\n')).toEqual({ error: 'missing-command' });
    expect(parseTerminalTranscript('$\noutput\n$ pwd')).toEqual({ error: 'output-before-command' });
    const { patterns, invalid } = compilePromptPatterns(['dev:[A-Z,]+\\$', '', '(', 'remote!\\$']);
    expect(invalid).toEqual([3]);
    expect(entries('dev:ABC,D$ pwd\nremote!$ ls', createPromptDetector(patterns)).map((entry) => entry.command))
      .toEqual(['pwd', 'ls']);
    const detect: PromptDetector = (line) => line.startsWith('!')
      ? { prompt: { text: '!', separator: '', language: 'sh', marker: '$' }, command: line.slice(1) } : undefined;
    expect(entries('!pwd\n/foo\n!ls', detect).map((entry) => entry.command)).toEqual(['pwd', 'ls']);
  });

  it('keeps parsing strong matches after many ambiguous candidates without dropping output', () => {
    const nearMatch = `${'a'.repeat(160)} [other] $ log line`;
    const logs = Array.from({ length: 10_000 }, () => `INFO: ${nearMatch}`);
    const original = `${'a'.repeat(160)} [base] $`;
    const parsed = entries([`${original} pwd`, ...logs, nearMatch, `${original} ls`].join('\n'));
    expect(parsed.map((entry) => entry.command)).toEqual(['pwd', 'ls']);
    expect(parsed[0]?.output).toEqual([...logs, nearMatch]);
  });
});

it('round-trips adjacent command/output fences in both ANSI modes, including fence content', () => {
  const outputs = ['\x1b[31mred\x1b[0m', '```', 'after', ''];
  const parsed = entries([
    'demo@host:~/`folder`$ pwd',
    ...outputs,
    'demo@host:~$ cd work',
    'demo@host:~/work$ ls',
  ].join('\n'));
  for (const keepAnsi of [true, false]) {
    const markdown = formatTerminalTranscript(parsed, keepAnsi);
    const { blocks, diagnostics } = parseCodeBlocks(markdown);
    expect(diagnostics).toEqual([]);
    expect(blocks.map((block) => [block.language, block.text, block.terminal?.session])).toEqual([
      ['sh', 'pwd', 'first'],
      [keepAnsi ? 'ansi' : 'plaintext', [keepAnsi ? String.raw`\x1B[31mred\x1B[0m` : 'red', ...outputs.slice(1)].join('\n'), undefined],
      ['sh', 'cd work', 'middle'], ['sh', 'ls', 'last'],
    ]);
    expect(blocks[0]?.terminal?.cwd).toBe('~/`folder`');
  }
});

it.each([true, false])('keeps literal prompts on both sides of an SSH command (keep ANSI=%s)', (keepAnsi) => {
  const { patterns } = compilePromptPatterns([String.raw`^\([A-Z]+\)[ \t]+\[[A-Za-z0-9._-]+@[A-Za-z0-9._-]+[ \t]+[^\]\r\n]+\]\$`]);
  const local = '<SITE> demo@gateway:~$';
  const remote = '(PROD) [dev@node-01 ~]$';
  const next = '(PROD) [dev@node-01 ~/my "dir"]$';
  const parsed = entries([
    `${local} ssh node-01`, 'Last login: yesterday',
    `\x1b[32m${remote}\x1b[0m pwd`, '/home/dev',
    `${next} ls`, 'notes.txt',
  ].join('\n'), createPromptDetector(patterns, 'shell'));
  const markdown = formatTerminalTranscript(parsed, keepAnsi);
  expect(markdown).toContain(`prompt:"${remote} " prompt-display:hide`);
  const { blocks, diagnostics } = parseCodeBlocks(markdown);
  expect(diagnostics).toEqual([]);
  expect(blocks.filter((block) => block.terminal).map((block) => [
    block.text, block.terminal?.promptText, block.terminal?.output?.text,
  ])).toEqual([
    ['ssh node-01', `${local} `, 'Last login: yesterday'],
    ['pwd', `${remote} `, '/home/dev'],
    ['ls', `${next} `, 'notes.txt'],
  ]);
});
