import { describe, expect, it } from 'vitest';
import { isCodeBlockEnabled, parseCodeBlocks, parseInfo } from '../src/codeblock';
import { commandCopyText, splitCommands } from '../src/commands';
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings';

describe('Hippo blocks', () => {
  it.each([
    ['', { count: 10, height: 240, speed: 3 }],
    ['hippo_num=18 farm_height:360px hippo_speed=4', { count: 18, height: 360, speed: 4 }],
    ['hippo_num=50 farm_height=1000 hippo_speed=9', { count: 30, height: 800, speed: 5 }],
    ['hippo_num=0 farm_height=-1px hippo_speed=0', { count: 1, height: 120, speed: 1 }],
    ['hippo_num=slow farm_height=2em hippo_speed=2.5', { count: 10, height: 240, speed: 3 }],
    ['hippo_num=8 farm_height=280px hippo_speed:"', { count: 8, height: 280, speed: 3 }],
    ['n=18 h=360px s=4', { count: 10, height: 240, speed: 3 }],
  ])('normalizes farm options %j without diagnostics', (options, expected) => {
    const { blocks, diagnostics } = parseCodeBlocks(`\`\`\`hippo farm ${options}\n\`\`\``);
    expect(blocks[0]?.hippoFarm).toEqual({
      ...expected, size: 46, hippoColor: 'random', farmColor: 'default', speechBubbleColor: 'same',
    });
    expect(diagnostics).toEqual([]);
  });

  it('parses the named Farm options', () => {
    const info = 'hippo farm hippo_num=50 hippo_size=72px hippo_speed=1 ' +
      'hippo_color=red farm_height:360px farm_color=BLUE tap_my_hippo=false speech_bubble_color=rgb(248, 255, 0)';
    expect(parseInfo(info)).toMatchObject({
      hippoFarm: {
        count: 30, size: 72, speed: 1, hippoColor: '#cc4449', height: 360,
        farmColor: 'var(--color-blue, #356ea6)', tapMyHippo: false, speechBubbleColor: '#f8ff00',
      },
      diagnostics: [],
    });
  });

  it('falls back for invalid values without skipping following Farm options', () => {
    expect(parseInfo('hippo farm hippo_num= hippo_size=999 farm_color=rgb(999, 5, 5) ' +
      'hippo_color="rgb(16 32 48)" tap_my_hippo=yes speech_bubble_color=invalid')).toMatchObject({
      hippoFarm: { count: 10, size: 96, hippoColor: '#102030', farmColor: 'default', speechBubbleColor: 'same' },
      diagnostics: [],
    });
    expect(parseInfo('hippo farm tap_my_hippo=yes').hippoFarm?.tapMyHippo).toBeUndefined();
  });

  it('still accepts an explicitly random speech bubble color', () => {
    expect(parseInfo('hippo farm speech_bubble_color=random').hippoFarm?.speechBubbleColor).toBe('random');
  });

  it('keeps the big Hippo fence independent of terminal pairing and honors exclusions', () => {
    const source = '```sh cmd\npwd\n```\n```hippo big cmd\nFallback\n```\n```plaintext\n/output\n```';
    const settings = {
      ...DEFAULT_SETTINGS,
      commandLanguages: ['sh', 'hippo'], outputLanguages: ['hippo', 'plaintext'], languageIncludeList: ['hippo', 'plaintext'],
    };
    const [shell, hippo] = parseCodeBlocks(source, settings).blocks;
    expect(shell?.terminal?.output).toBeUndefined();
    expect(hippo).toMatchObject({ hippoBig: true, text: 'Fallback' });
    expect(hippo?.terminal).toBeUndefined();
    expect(isCodeBlockEnabled(hippo!, { ...settings, languageIncludeList: [] })).toBe(true);
    expect(isCodeBlockEnabled(hippo!, { ...settings, languageExcludeList: ['hippo'] })).toBe(false);
    const excluded = parseCodeBlocks(source.replace('hippo big cmd', 'hippo big exclude'), settings).blocks[1]!;
    expect(isCodeBlockEnabled(excluded, settings)).toBe(false);
  });
});

describe('command blocks', () => {
  it.each(['text', 'json', 'xml'])('pairs %s only when configured and both adjacent blocks are eligible', (language) => {
    const source = `\`\`\`sh\ncat result\n\`\`\`\n\`\`\`${language}\nresult\n\`\`\``;
    expect(parseCodeBlocks(source).blocks[0]?.terminal).toBeUndefined();
    const settings = parseSettings({ outputLanguages: ['ansi', language.toUpperCase()] });
    const parse = (text: string, configuration = settings) => parseCodeBlocks(text, configuration);
    const { blocks } = parse(source);
    expect(blocks[0]?.terminal?.output).toBe(blocks[1]);
    expect(blocks[1]?.commandFrom).toBe(blocks[0]?.from);
    for (const text of [
      source.replace('```\n```', '```\n\n```'),
      source.replace('```sh', '```sh exclude'),
      source.replace(`\`\`\`${language}`, `\`\`\`${language} exclude`),
      source.replace('```sh', '```js cmd'),
    ]) expect(parse(text).blocks[1]?.commandFrom).toBeUndefined();
    for (const configuration of [
      { ...settings, outputLanguages: [] },
      { ...settings, languageExcludeList: [language] },
      { ...settings, languageIncludeList: ['sh'] },
    ]) expect(parse(source, configuration).blocks[0]?.terminal).toBeUndefined();
  });

  it('matches output language aliases independently', () => {
    const source = '```sh\npwd\n```\n```txt\n/work\n```';
    expect(parseCodeBlocks(source).blocks[0]?.terminal).toBeUndefined();
    expect(parseCodeBlocks(source, { ...DEFAULT_SETTINGS, outputLanguages: ['text'] }).blocks[0]?.terminal).toBeUndefined();
    expect(parseCodeBlocks(source, { ...DEFAULT_SETTINGS, outputLanguages: ['txt'] }).blocks[0]?.terminal?.output).toBeDefined();
  });

  it.each(['plaintext', ''])('pairs %j output by default but respects a saved ANSI-only list', (language) => {
    const source = `\`\`\`sh\npwd\n\`\`\`\n\`\`\`${language}\n/work\n\`\`\``;
    const { blocks } = parseCodeBlocks(source);
    expect(blocks[0]?.terminal?.output).toBe(blocks[1]);
    expect(parseCodeBlocks(source, parseSettings({ outputLanguages: ['ansi'] })).blocks[0]?.terminal).toBeUndefined();
  });

  it('does not let a shell claimed as output also consume a subsequent output block', () => {
    const source = '```sh\nfirst\n```\n```bash\nsecond\n```\n```json\n{}\n```';
    const { blocks } = parseCodeBlocks(source, { ...DEFAULT_SETTINGS, outputLanguages: ['bash', 'json'] });
    expect(blocks[0]?.terminal?.output).toBe(blocks[1]);
    expect(blocks[1]?.terminal?.output).toBeUndefined();
    expect(blocks[2]?.commandFrom).toBeUndefined();
  });

  it.each(['sh', 'bash', 'zsh', 'csh', 'fish', 'powershell'])('recognizes explicit command flags for %s without metadata or output', (language) => {
    for (const flag of ['cmd', 'COMMAND']) {
      const { blocks, diagnostics } = parseCodeBlocks(`\`\`\`${language} ${flag}\npwd\n\`\`\``);
      expect(blocks[0]?.terminal).toEqual({});
      expect(blocks[0]?.text).toBe('pwd');
      expect(diagnostics).toEqual([]);
    }
  });

  it.each(['js', 'python', 'ansi', 'shell', 'cmd', 'command'])('does not activate commands for unsupported %s', (language) => {
    for (const flag of ['cmd', 'command']) {
      expect(parseCodeBlocks(`\`\`\`${language} ${flag}\nrun()\n\`\`\``).blocks[0]?.terminal).toBeUndefined();
    }
  });

  it('activates configured fence names only under the existing command conditions', () => {
    const settings = parseSettings({ commandLanguages: [' DASH '], languageIncludeList: [] });
    for (const [info, terminal] of [
      ['DASH cmd', {}], ['dash command', {}], ['dash user:root', { user: 'root' }],
      ['dash', undefined], ['dash title:Example', undefined], ['dash-alias cmd', undefined],
      ['dash cmd exclude', undefined], ['bash cmd', undefined],
    ] as const) {
      expect(parseCodeBlocks(`\`\`\`${info}\npwd\n\`\`\``, settings).blocks[0]?.terminal).toEqual(terminal);
    }
    const command = '```dash cmd\npwd\n```';
    for (const configuration of [
      DEFAULT_SETTINGS,
      { ...settings, commandBlocks: false },
      { ...settings, commandLanguages: [] },
      { ...settings, languageExcludeList: ['dash'] },
    ]) expect(parseCodeBlocks(command, configuration).blocks[0]?.terminal).toBeUndefined();
  });

  it('pairs a configured command without requiring it in the general include list', () => {
    const source = '```dash expand:0\npwd\n```\n```ansi\n/work\n```';
    const settings = parseSettings({ commandLanguages: ['dash'], languageIncludeList: ['ansi'] });
    const { blocks, diagnostics } = parseCodeBlocks(source, settings);
    expect(blocks[0]?.terminal?.output).toBe(blocks[1]);
    expect(blocks[1]?.commandFrom).toBe(blocks[0]?.from);
    expect(diagnostics).toHaveLength(1);
    for (const configuration of [
      { ...settings, languageIncludeList: [] },
      { ...settings, languageExcludeList: ['dash'] },
      { ...settings, languageExcludeList: ['ansi'] },
    ]) {
      const { blocks, diagnostics } = parseCodeBlocks(source, configuration);
      expect(blocks[0]?.terminal).toBeUndefined();
      expect(blocks[1]?.commandFrom).toBeUndefined();
      expect(diagnostics).toEqual([]);
    }
  });

  it.each(['cmd', 'command'])('keeps a leading %s as the language rather than a flag', (language) => {
    const block = parseCodeBlocks(`\`\`\`${language}\npwd\n\`\`\``).blocks[0]!;
    expect(block.language).toBe(language);
    expect(block.terminal).toBeUndefined();
  });

  it('only recognizes standalone flags, not parameter values or parts of other names', () => {
    const info = parseInfo('sh title:"cmd command exclude" custom:cmd custom:exclude cmd-extra command-extra exclude-extra');
    expect(info.context).toBeUndefined();
    expect(info.exclude).toBeUndefined();
    expect(info.diagnostics).toEqual([]);
    const valued = parseInfo('sh cmd:true command=false exclude:false');
    expect(valued.context).toBeUndefined();
    expect(valued.exclude).toBeUndefined();
    expect(valued.diagnostics).toEqual([
      'The "cmd" option does not take a value.',
      'The "command" option does not take a value.',
      'The "exclude" option does not take a value.',
    ]);
  });

  it.each([
    'sh cmd -u alice -h server -d "/work tree" -p "root@host:~# " -s inline -m',
    'sh command --user=alice --host=server --cwd="/work tree" --prompt="root@host:~# " --prompt-display=inline --multi',
  ])('supports Command Block CLI options: %s', (info) => {
    const { blocks, diagnostics } = parseCodeBlocks(`\`\`\`${info} title:Example\npwd\nls\n\`\`\``);
    expect(diagnostics).toEqual([]);
    expect(blocks[0]).toMatchObject({
      language: 'sh', title: 'Example',
      terminal: { user: 'alice', host: 'server', cwd: '/work tree', promptText: 'root@host:~# ', promptDisplay: 'inline', multi: true },
    });
  });

  it.each([
    'sh --user=alice -m',
    'sh -u alice --multi cmd',
    'sh title:"cmd" -u alice --multi',
    'sh command:false -u alice --multi',
    'js cmd -u alice --multi',
  ])('does not apply CLI aliases without a preceding command marker in a command language: %s', (info) => {
    const parsed = parseInfo(info);
    expect(parsed.context?.user).toBeUndefined();
    expect(parsed.multi).toBeUndefined();
  });

  it('mixes legacy and CLI values in source order without swallowing flags when a value is missing', () => {
    const settings = { ...DEFAULT_SETTINGS, commandLanguages: ['dash'] };
    const { blocks, diagnostics } = parseCodeBlocks(
      '```dash cmd user:old -u alice -p --host= -s hide --multi\npwd\n```', settings,
    );
    expect(blocks[0]?.terminal).toEqual({ user: 'alice', promptDisplay: 'hide', multi: true });
    expect(diagnostics.map(({ message }) => message)).toEqual([
      'The "-p" option requires a value.',
      'The "--host" option requires a value.',
    ]);
  });

  it('groups only consecutive explicit command blocks at the same Markdown level', () => {
    const command = (text: string) => `\`\`\`bash cmd\n${text}\n\`\`\``;
    const output = '```ansi\nfirst\n\nlast\n```';
    const quote = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n');
    const source = [
      command('one'), output, command('two'), command('three'), '',
      command('isolated'), quote(command('quote-one')), quote(command('quote-two')), command('outside'),
      '```bash cmd exclude\nexcluded\n```', command('after-excluded'),
      '```bash\nimplicit\n```', output,
    ].join('\r\n');
    const { blocks } = parseCodeBlocks(source);
    expect(blocks.filter((block) => block.terminal).map((block) => [block.text, block.terminal?.session])).toEqual([
      ['one', 'first'], ['two', 'middle'], ['three', 'last'], ['isolated', undefined],
      ['quote-one', 'first'], ['quote-two', 'last'], ['outside', undefined], ['after-excluded', undefined],
      ['implicit', undefined],
    ]);
    expect(blocks[0]?.terminal?.output?.text).toBe('first\n\nlast');
  });

  it('preserves explicit commands when a language is also configured as output', () => {
    const { blocks } = parseCodeBlocks('```bash cmd\none\n```\n```bash cmd\ntwo\n```',
      { ...DEFAULT_SETTINGS, outputLanguages: ['bash'] });
    expect(blocks.map((block) => [block.terminal?.session, block.commandFrom])).toEqual([
      ['first', undefined], ['last', undefined],
    ]);
  });

  it.each(['inline', 'hide'])('keeps prompt-display:%s out of the automatic header unless another header option is present', (mode) => {
    const options = `bash cmd prompt:"root@server:~/work tree#" prompt-display:${mode}`;
    expect(parseInfo(options)).toMatchObject({
      hasParameters: false, context: { user: 'root', host: 'server', cwd: '~/work tree', promptDisplay: mode },
      diagnostics: [],
    });
    expect(parseInfo(`${options} title:Example`).hasParameters).toBe(true);
    expect(parseInfo('bash prompt:"root@server:~#" prompt-display:tooltip')).toMatchObject({
      hasParameters: true, context: { user: 'root', host: 'server', cwd: '~' },
      diagnostics: ['Invalid "prompt-display" value. Use "inline" or "hide".'],
    });
  });

  it.each(['exclude cmd', 'command EXCLUDE'])('prioritizes %s over metadata and diagnostics', (flags) => {
    const result = parseCodeBlocks(`\`\`\`bash ${flags} user:root expand:0\npwd\n\`\`\``);
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]?.terminal).toBeUndefined();
    expect(result.blocks[0]?.exclude).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(parseInfo('exclude')).toMatchObject({ language: '', exclude: true });
  });

  it.each(['sh', 'ansi'])('does not pair a flag-excluded %s fence with its adjacent block', (excluded) => {
    const result = parseCodeBlocks(
      `\`\`\`sh cmd user:root${excluded === 'sh' ? ' exclude' : ''}\npwd\n\`\`\`\n` +
      `\`\`\`ansi expand:0${excluded === 'ansi' ? ' exclude' : ''}\n/srv\n\`\`\``,
    );
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]?.terminal).toEqual(excluded === 'sh' ? undefined : { user: 'root' });
    expect(result.blocks[1]?.commandFrom).toBeUndefined();
    expect(result.diagnostics).toHaveLength(excluded === 'ansi' ? 0 : 1);
  });

  it.each(['sh', 'ansi'])('does not pair excluded %s fences or diagnose their parameters', (excluded) => {
    const settings = parseSettings({ languageExcludeList: [excluded] });
    const source = '```sh title:Command\npwd\n```\n```ansi expand:0\nout\n```';
    const result = parseCodeBlocks(source, settings);
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0]?.terminal).toBeUndefined();
    expect(result.blocks[1]?.commandFrom).toBeUndefined();
    expect(result.diagnostics).toHaveLength(excluded === 'ansi' ? 0 : 1);
    const metadata = parseCodeBlocks(source.replace('title:Command', 'user:root'), settings);
    expect(metadata.blocks[0]?.terminal).toEqual(excluded === 'sh' ? undefined : { user: 'root' });
  });

  it('does not pair across excluded fences while retaining them for native block matching', () => {
    const source = '```sh\npwd\n```\n```dataview\nTABLE\n```\n```ansi\nout\n```';
    const result = parseCodeBlocks(source);
    expect(result.blocks.map((block) => block.language)).toEqual(['sh', 'dataview', 'ansi']);
    expect(result.blocks[0]?.terminal).toBeUndefined();
    expect(result.blocks[2]?.commandFrom).toBeUndefined();
  });

  it('normalizes quoted metadata and directory aliases without activating ordinary blocks', () => {
    const info = parseInfo('bash USER="root" host:server cwd:/old directory:"/work tree" dir:/last');
    expect(info.context).toEqual({ user: 'root', host: 'server', cwd: '/last' });
    expect(parseCodeBlocks('```bash title:Only\npwd\n```').blocks[0]?.terminal).toBeUndefined();
    expect(parseCodeBlocks('```js user:root\nrun()\n```').blocks[0]?.terminal).toBeUndefined();
    expect(parseCodeBlocks('```sh pwd:"/work tree"\npwd\n```').blocks[0]?.terminal).toEqual({ cwd: '/work tree' });
    expect(parseCodeBlocks('```sh user:""\npwd\n```').blocks[0]?.terminal).toEqual({ user: '' });
    expect(parseCodeBlocks('```js prompt:"root@server:/work#"\nrun()\n```').blocks[0]?.terminal).toBeUndefined();
  });

  it.each([
    ['sh pmt=sato@localhost:/home/sato$', { user: 'sato', host: 'localhost', cwd: '/home/sato', promptText: 'sato@localhost:/home/sato$' }],
    ["bash PROMPT:'root@server:/work tree#  '", { user: 'root', host: 'server', cwd: '/work tree', promptText: 'root@server:/work tree#  ' }],
    ['zsh pmt:lab%', { host: 'lab', promptText: 'lab%' }],
    ['sh prompt:"$"', { promptText: '$' }],
  ])('parses %s as a literal prompt and extracts preset fields', (info, context) => {
    expect(parseInfo(info)).toMatchObject({ context, diagnostics: [] });
    expect(parseCodeBlocks(`\`\`\`${info}\npwd\n\`\`\``).blocks[0]?.terminal).toMatchObject(context);
  });

  it.each([
    ['user:admin', { user: 'admin' }],
    ['host:other', { host: 'other' }],
    ['cwd:/other', { cwd: '/other' }],
    ['directory:""', { cwd: '' }],
    ['dir:/other', { cwd: '/other' }],
    ['wd:/other', { cwd: '/other' }],
    ['pwd:/other', { cwd: '/other' }],
  ])('preserves the prompt and overrides only %s, regardless of order', (option, context) => {
    const prompt = 'pmt:root@server:/srv/app#';
    for (const options of [`${prompt} ${option}`, `${option} ${prompt}`]) {
      expect(parseInfo(`sh ${options}`)).toMatchObject({
        context: { user: 'root', host: 'server', cwd: '/srv/app', promptText: 'root@server:/srv/app#', ...context },
        diagnostics: [],
      });
    }
  });

  it.each(['', 'user@@host', 'host:/work'])('reports malformed prompt %j without activating a command', (prompt) => {
    const info = `sh title:Command prompt:"${prompt}"`;
    const result = parseCodeBlocks(`Intro\n\n\`\`\`${info}\npwd\n\`\`\``);
    expect(parseInfo(info).context).toBeUndefined();
    expect(result.blocks[0]?.terminal).toBeUndefined();
    expect(result.blocks[0]?.title).toBe('Command');
    expect(result.diagnostics).toEqual([{
      line: 2, message: 'Invalid "prompt" option. End the prompt with "$", "#", ">", or "%".',
    }]);
  });

  it.each(['sh', 'bash', 'zsh', 'csh', 'fish', 'powershell'])('pairs adjacent %s and ANSI blocks with a shared output', (language) => {
    const { blocks } = parseCodeBlocks(`\`\`\`${language}\npwd\nuname -s\n\`\`\`\n\`\`\`ansi expand\nLinux\n\`\`\``);
    expect(blocks[0]?.terminal?.output).toBe(blocks[1]);
    expect(blocks[1]?.commandFrom).toBe(blocks[0]?.from);
    expect(blocks[0]?.text).toBe('pwd\nuname -s');
    expect(blocks[1]?.fold).toBe(false);
  });

  it.each([
    ['```sh\npwd\n```\n\n```ansi\nout\n```', false],
    ['```sh\npwd\n```\ntext\n```ansi\nout\n```', false],
    ['> ```sh\n> pwd\n> ```\n> ```ansi\n> out\n> ```', true],
    ['> ```sh\n> pwd\n> ```\n```ansi\nout\n```', false],
    ['- ```sh\n  pwd\n  ```\n- ```ansi\n  out\n  ```', false],
    ['- item\n\n  ```sh\n  pwd\n  ```\n  ```ansi\n  out\n  ```', true],
  ])('pairs only immediate siblings in the same Markdown container: %j', (source, paired) => {
    const { blocks } = parseCodeBlocks(source);
    expect(blocks[0]?.terminal?.output !== undefined).toBe(paired);
  });

  it.each([
    ['first\nsecond', ['first', 'second']],
    ['npm run build \\\n  --mode production\npwd', ['npm run build \\\n  --mode production', 'pwd']],
    ['echo two \\\\\nnext', ['echo two \\\\', 'next']],
    ['printf \\', ['printf \\']],
    ['\nfirst\n\nsecond\n\n', ['first', 'second']],
    [' \n\n', []],
  ])('splits commands and preserves continuations in %j', (text, expected) => {
    expect(splitCommands(text, 'bash', true).map(({ from, to }) => text.slice(from, to))).toEqual(expected);
  });

  it.each([
    ['sh', '', 'if true\n>   echo ok\n>output.log echo done\n> fi', 'if true\n  echo ok\n>output.log echo done\nfi'],
    ['sh', '', 'for i in a\nfor> do\nfor pipe>   cat\nfor> done', 'for i in a\ndo\n  cat\ndone'],
    ['sh', ' pmt:"host ~>"', 'if true\n            echo ok\n        end', 'if true\n    echo ok\nend'],
    ['sh', '', 'echo \\\n  indented', 'echo \\\n  indented'],
    ['powershell', '', 'Write-Output `\n>>   hello', 'Write-Output `\n  hello'],
  ])('keeps multiline source intact and removes only continuation prefixes when copying (%s)', (language, info, raw, expected) => {
    const [block] = parseCodeBlocks(`\`\`\`${language} cmd${info}\n${raw}\n\`\`\``).blocks;
    expect(block!.text).toBe(raw);
    const commands = splitCommands(block!.text, language, block!.terminal?.multi);
    expect(commands).toHaveLength(1);
    expect(commandCopyText(block!, commands[0])).toBe(expected);
    const [multi] = parseCodeBlocks(`\`\`\`${language} cmd multi${info}\n${raw}\n\`\`\``).blocks;
    expect(multi?.terminal?.multi).toBe(true);
    expect(commandCopyText(multi!)).toBe(raw);
  });

  it.each([
    ['Get-ChildItem `\n  -Force\nGet-Location', ['Get-ChildItem `\n  -Force', 'Get-Location']],
    ['Write-Output ``\nGet-Location', ['Write-Output ``', 'Get-Location']],
    ['Get-ChildItem ` \nGet-Location', ['Get-ChildItem ` ', 'Get-Location']],
    ['Set-Location C:\\\nGet-Location', ['Set-Location C:\\', 'Get-Location']],
  ])('splits PowerShell commands in %j', (text, expected) => {
    expect(splitCommands(text, 'powershell', true).map(({ from, to }) => text.slice(from, to))).toEqual(expected);
  });
});

describe('header options', () => {
  it.each([
    ['python title:"サンプル コード"', 'python', 'サンプル コード'],
    ["ts file:'src/my file.ts'", 'ts', 'src/my file.ts'],
    ['bash title="Install packages"', 'bash', 'Install packages'],
    ['js title:"Ignored" file:src/main.js', 'js', 'src/main.js'],
    ['JS file:src/main.js title:"Ignored"', 'js', 'src/main.js'],
    ['title:"No language"', '', 'No language'],
    ['json', 'json', ''],
    ['', '', ''],
    ['sh prompt:"user@host:/work title:ignored$" title:"Real title"', 'sh', 'Real title'],
    ['py title:"Say \\"Hello\\"" ignored', 'py', 'Say "Hello"'],
    ['text file:C:\\work\\notes.txt', 'text', 'C:\\work\\notes.txt'],
  ])('parses %s', (source, language, title) => {
    expect(parseInfo(source)).toMatchObject({ language, title, diagnostics: [] });
  });

  it.each([
    ['', false], ['js', false], ['  js \t ', false],
    ['bash cmd', false], ['sh command', false], ['sh CmD COMMAND cmd \t ', false],
    ['js cmd command', false], ['sh cmd title:""', true], ['sh title:"cmd command" cmd', true],
    ['sh cmd fold', true], ['sh custom command', false], ['sh cmd:true', false],
    ['js title:""', true], ['file:""', true], ['js fold', true],
    ['js expand', true], ['unfold:3', true], ['js header-style:note', true],
    ['sh user:root', true], ['sh HOST=server', true], ['sh prompt:"user@host$"', true],
    ['sh cwd:/work', true], ['sh directory:/work', true], ['sh dir:/work', true],
    ['sh wd:/work', true], ['sh pwd:/work', true],
    ['js arbitrary words', false], ['js custom:value', false], ['custom:value', false],
    ['js custom="title:Run user:root fold"', false], ['js title user host', false],
    ['js title-extra:Example header-style-extra:note', false],
    ['js arbitrary custom:value title:Run', true],
  ])('counts only supported header parameters in %j', (info, hasParameters) => {
    expect(parseInfo(info).hasParameters).toBe(hasParameters);
    expect(parseCodeBlocks(`\`\`\`${info}\nrun()\n\`\`\``).blocks[0]?.hasParameters).toBe(hasParameters);
  });

  it('reports an unfinished quoted option without inventing a title', () => {
    const result = parseInfo('js title:"unfinished');
    expect(result.title).toBe('');
    expect(result.hasParameters).toBe(true);
    expect(result.diagnostics).toEqual(['Unclosed quote in "title" option.']);
  });

  it.each([
    ['python fold', 'python', true],
    ['python expand', 'python', false],
    ['python unfold', 'python', false],
    ['FOLD title:"Example"', '', true],
    ['expand', '', false],
    ['unfold', '', false],
    ['js fold expand', 'js', false],
    ['js unfold fold', 'js', true],
  ])('parses the last standalone folding option in %s', (source, language, fold) => {
    expect(parseInfo(source)).toMatchObject({ language, fold, diagnostics: [] });
  });

  it('does not interpret option values as folding flags and reports valued folding options', () => {
    expect(parseInfo('js title:"fold expand unfold" prompt:fold').fold).toBeUndefined();
    const invalid = parseInfo('js fold:false');
    expect(invalid.fold).toBeUndefined();
    expect(invalid.diagnostics).toEqual(['The "fold" option does not take a value.']);
  });

  it.each([
    ['python expand:5', 'python', 5],
    ['expand:3 title:"Preview"', '', 3],
    ['JS UNFOLD="2"', 'js', 2],
    ['js fold expand:7', 'js', 7],
  ])('parses a partial preview in %s', (source, language, previewLines) => {
    expect(parseInfo(source)).toMatchObject({ language, fold: false, previewLines, diagnostics: [] });
  });

  it('lets later folding options replace partial previews without interpreting title values', () => {
    expect(parseInfo('js expand:2 fold')).toMatchObject({ fold: true, diagnostics: [] });
    expect(parseInfo('js expand:2 fold').previewLines).toBeUndefined();
    expect(parseInfo('js expand:2 unfold')).toMatchObject({ fold: false, diagnostics: [] });
    expect(parseInfo('js expand:2 unfold').previewLines).toBeUndefined();
    expect(parseInfo('js title:"expand:5"').previewLines).toBeUndefined();
    expect(parseCodeBlocks('```js expand:5\nrun()\n```').blocks[0]?.previewLines).toBe(5);
  });

  it.each(['0', '-1', '1.5', 'Infinity', '9007199254740992', ''])(
    'reports invalid partial preview counts: %j', (count) => {
      const info = parseInfo(`js expand:${count}`);
      expect(info.previewLines).toBeUndefined();
      expect(info.diagnostics).toEqual([expect.stringContaining('positive whole number')]);
    },
  );

  it.each([
    ['python header-style:warning file:main.py', 'python', 'main.py', 'warning'],
    ['JS HEADER-STYLE="ERROR" title:"Example"', 'js', 'Example', 'error'],
    ['header-style:custom-alert', '', '', 'custom-alert'],
  ])('parses a callout header style in %s', (source, language, title, headerStyle) => {
    expect(parseInfo(source)).toMatchObject({ language, title, headerStyle, diagnostics: [] });
  });

  it.each(['header-style:', 'header-style:"warning red"', 'header-style:"<warning>"'])(
    'reports an invalid style without discarding the title: %s', (option) => {
      const result = parseInfo(`js title:Example ${option}`);
      expect(result).toMatchObject({ language: 'js', title: 'Example' });
      expect(result.headerStyle).toBeUndefined();
      expect(result.diagnostics).toEqual([expect.stringContaining('Invalid "header-style" option')]);
    },
  );
});

describe('Markdown code blocks', () => {
  it('propagates explicit folding choices without inventing a choice for unmarked blocks', () => {
    const source = ['fold', 'expand', 'unfold', ''].map((option) => `\`\`\`js ${option}\nrun()\n\`\`\``).join('\n\n');
    expect(parseCodeBlocks(source).blocks.map((block) => block.fold)).toEqual([true, false, false, undefined]);
  });

  it.each([
    ['```js\n```', 0],
    ['```js\n\n```', 1],
    ['```js\nfirst()\n\nlast()\n\n```', 4],
    ['```js\nfirst()\n', 2],
    ['```js', 0],
    ['> ```js\r\n> first()\r\n> \r\n> ```', 2],
  ])('counts body lines without counting fences in %j', (source, lineCount) => {
    expect(parseCodeBlocks(source).blocks[0]?.lineCount).toBe(lineCount);
  });

  it('propagates header styles and reports invalid values at the fence line', () => {
    const source = '```py header-style:NOTE\nprint(1)\n```\n\n```js header-style:"bad style"\nrun()\n```';
    const { blocks, diagnostics } = parseCodeBlocks(source);
    expect(blocks[0]).toMatchObject({ headerStyle: 'note', text: 'print(1)' });
    expect(blocks[1]!.headerStyle).toBeUndefined();
    expect(diagnostics).toEqual([{ line: 4, message: expect.stringContaining('Invalid "header-style" option') }]);
  });

  it('keeps fenced examples and indented code from becoming extra headers', () => {
    const source = [
      '    indented code', '', '````markdown title:"Example"',
      '```js title:"Not a block"', 'alert(1)', '```', '````',
      '', '~~~py file:main.py', 'print(1)', '~~~',
    ].join('\n');
    const { blocks, diagnostics } = parseCodeBlocks(source);
    expect(diagnostics).toEqual([]);
    expect(blocks.map(({ language, title, startLine, endLine }) => ({ language, title, startLine, endLine }))).toEqual([
      { language: 'markdown', title: 'Example', startLine: 2, endLine: 6 },
      { language: 'py', title: 'main.py', startLine: 8, endLine: 10 },
    ]);
  });

  it.each(['\n', '\r\n'])('extracts code from quotes and lists with %j newlines', (newline) => {
    const source = [
      '> [!note]', '> ```js title:"Quote"', '> first()', '> second()', '> ```',
      '', '- Example', '', '  ```sh title:"List"', '  echo one', '  echo two', '  ```',
    ].join(newline);
    const { blocks } = parseCodeBlocks(source);
    expect(blocks.map(({ title, text, from }) => ({ title, text, from }))).toEqual([
      { title: 'Quote', text: 'first()\nsecond()', from: source.indexOf('> ```') },
      { title: 'List', text: 'echo one\necho two', from: source.indexOf('  ```') },
    ]);
  });

  it('ignores YAML frontmatter and preserves source line positions with CRLF', () => {
    const source = '\uFEFF---\r\nexample: |\r\n  ```js\r\n---\r\n```py title:"Real"\r\nprint(1)\r\n```\r\n';
    const { blocks } = parseCodeBlocks(source);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ language: 'py', title: 'Real', startLine: 4, endLine: 6, text: 'print(1)' });
    expect(source.slice(blocks[0]!.from, blocks[0]!.from + 5)).toBe('```py');
  });

  it('supports an unfinished fence while editing and reports its option error on the correct line', () => {
    const result = parseCodeBlocks('Intro\n\n```ts title:"unfinished\nconst x = 1;');
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]).toMatchObject({ startLine: 2, title: '', text: 'const x = 1;' });
    expect(result.diagnostics).toEqual([{ line: 2, message: 'Unclosed quote in "title" option.' }]);
  });
});
