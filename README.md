# Obsidian Motto Code Block

![Command Block with terminal output](./screenshots/command_block_figlet.png)

Motto Code Block enhances the look of code blocks in Obsidian and displays terminal transcripts in a compact layout with ANSI colors and collapsible output. Use [Terminal output paste](#terminal-output-paste) to paste copied terminal output as organized, editable Markdown.

## Key feature demos

> [!WARNING]
> **Experimental:** [Terminal output paste](#terminal-output-paste) will remain experimental, but it's worth trying if you work in a terminal.

[Watch the terminal output paste demo (MP4, 1 MB)](https://github.com/user-attachments/assets/3338527a-00be-4179-9aea-b5a7fe503f01)

## Features

- [Code block enhancements](#code-block-enhancements): Add headers, line numbers, and folding.
- [ANSI block](#ansi-block): Display terminal colors and styles.
- [Command Block](#command-block): Display commands and their collapsible output.
- [Session of Command Blocks](#session-of-command-blocks): Manage consecutive Command Blocks together.
- [(Experimental) Terminal output paste](#terminal-output-paste): Turn a copied transcript into editable Markdown.

References:

- [Code block parameter reference](#code-block-parameter-reference): Look up supported code block options.
- [Obsidian commands](#obsidian-commands): Find the plugin's command palette actions.

## Code block enhancements

### Header: title, icon, and language

````markdown
```python file:hello.py
print("Hello, Obsidian!")
```
````

![Example of a Python code block with a filename in its header](./screenshots/hello.png)

Headers show a language icon, a language label, and an optional title. Use `title:"My example"` for a custom title, `file:hello.py` for a filename, or `header-style:info` for an Obsidian callout color.

> [!NOTE]
> By default, a header appears automatically when you use an option such as `file`, `title`, or `fold`. You can change this behavior in the plugin settings.

### Line numbers

````markdown
```python file:hello.py
name = "Obsidian"
print(f"Hello, {name}!")
```
````

![Example of a Python code block with line numbers](./screenshots/hello_with_ln.png)

By default, ordinary code blocks with two or more lines show line numbers. No options are needed.

### Folding

````markdown
```json title:package.json expand:5
{
  "name": "obsidian-motto-code-block",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "...more lines": "..."
}
```
````

![Example of a partial preview with a Show all button](./screenshots/partial_preview_light.png)

Use `fold` to start folded, `expand` (or `unfold`) to start fully expanded, or `expand:N` (or `unfold:N`) to show the first `N` lines. Click the header to fold or expand the block, or **Show all** to reveal the rest.

## ANSI block

````markdown
```ansi title:"Text with ANSI color sequences"
\x1B[31mRed\x1B[0m \x1B[32mGreen\x1B[0m \x1B[34mBlue\x1B[0m \x1B[36mCyan\x1B[0m \x1B[35mMagenta\x1B[0m
```
````

![ANSI block displaying colored text](./screenshots/ansi.png)

`ansi` blocks render terminal colors and styles. In Markdown, use `\xHH` for a control character and `\\` for a literal backslash, or use `ansi encoding:raw` for text with actual escape characters. A standalone ANSI block does not need a Command Block.

> [!WARNING]
> Pasting into an `ansi` block automatically escapes control characters and backslashes unless the block is in raw mode. If the pasted text is already escaped, `\x1B` becomes `\\x1B`, so the ANSI sequence is displayed as text instead of being applied.

## Command Block

````markdown
```bash cmd title:"Current directory" user:bugen host:localhost cwd:/home/bugen/work
pwd
```
```plaintext expand
/home/bugen/work
```
````

![Example of a Command Block with its output open](./screenshots/pwd.png)

A Command Block displays shell commands and collapsible output in a terminal-style layout.

When **Command blocks** is enabled, a code block in a supported shell language (`bash`, `zsh`, `powershell`, `sh`, `csh`, or `fish` by default) becomes a Command Block if any of the following apply:

- An output block follows immediately, with no blank line. By default, `ansi`, `plaintext`, and unlabelled code blocks can serve as output.
- The shell code block sets prompt metadata such as `prompt` or `user`.
- The shell code block explicitly includes `cmd` or `command`.

Use `prompt` (short form `pmt`) to display a prompt exactly as written, such as `pmt:user@host:~/project$`. Without `prompt`, the plugin builds one from `user`, `host`, and `cwd`. See the [code block parameter reference](#code-block-parameter-reference) for all options.

> [!TIP]
> - Output blocks start closed by default. To show the output from the start, add `expand` to the output block.
> - Hover over the prompt symbol to reveal the full prompt when it is hidden or shortened.
> - Click the prompt symbol to toggle line wrapping for that command.

### Multiple commands in a command block

````markdown
```bash cmd -m -u bugen -h server -d /home/bugen title:"Create logical volumes"  expand
sudo pvcreate /dev/sda3
sudo vgcreate vg01 /dev/sda3
sudo lvcreate -L 100G -n myvol01 vg01
sudo lvcreate -L 300G -n myvol02 vg01
sudo lvs
```
```ansi
  LV      VG    Attr       LSize   Pool Origin Data%  Meta%  Move Log Cpy%Sync Convert
  myvol01 vg01  -wi-a----- 100.00g
  myvol02 vg01  -wi-ao---- 300.00g
```
````

![Command Block with multiple commands](./screenshots/command_block_lvs.png)

> [!TIP]
> The example uses [CLI-style options](#cli-style-options) after `cmd`: `-m` is shorthand for `multi`, and `-u`, `-h`, and `-d` set the prompt's user, host, and working directory. You can mix these with regular options such as `title` and `expand`.

Use `cmd -m` or `cmd multi` in the opening fence to write multiple commands in one block. Each line starts a new command unless the previous line ends with an unescaped backslash (or backtick in PowerShell). Each command gets its own copy button.

Only the last command (`sudo lvs` in this example) can be paired with an output block. To give commands separate outputs, use a [Session of Command Blocks](#session-of-command-blocks).

### Multiline commands

A Command Block treats its entire body as one command unless you add `multi`. Shell loops and heredocs need no special option.

````markdown
```sh cmd
for item in apple banana; do
  echo "$item"
done
```
````

[Terminal output paste](#terminal-output-paste) keeps each detected multiline command in one block. Recognized continuation prompts such as `> ` and `heredoc> ` stay in the Markdown source but are omitted when the command is displayed or copied.

## Session of Command Blocks

````markdown
```bash cmd
ls
```
```
foo.py
```
```bash cmd
mv -v foo.py bar.py
```
``` expand
renamed 'foo.py' -> 'bar.py'
```
```bash cmd
ls
```
```
bar.py
```
````

![Session of Command Blocks with collapsed output](./screenshots/session_closed.png)

Place consecutive Command Blocks and their paired output blocks with no blank lines between them to group them into a session. Each Command Block must be explicitly marked with `cmd` or `command`.

### Session menu

![Session of Command Blocks with its menu open](./screenshots/session_menu_opened.png)

Use the session menu to open or close all outputs, copy all commands, or switch the prompt display for the whole session.

> [!TIP]
> - In Live Preview, place the text cursor inside a Command Block to reveal its delete button on the left. The button deletes the block and its paired output.
> - Click or tap the prompt symbol to toggle command wrapping.

## Terminal output paste

> [!WARNING]
> **Experimental:** Terminal output paste will remain experimental. Automatic detection isn't always accurate, so you may need to correct the paste result. If you work in a terminal, it's worth trying as a quick way to bring commands and their output into your notes.

[Watch the demo](#key-feature-demos) to see how to paste a terminal transcript into Obsidian and toggle its output.

1. Copy the terminal transcript.
2. In Live Preview or Source mode, place the cursor outside existing code blocks.
3. In the command palette, choose **Paste Shell terminal output** or **Paste PowerShell terminal output**, and pick the **keep ANSI** or **strip ANSI** variant. To choose the shell type, start line, and ANSI handling in a preview, use **Paste terminal output (interactive)**.

### Correct the paste result

![Edit session boundaries](./screenshots/edit_session_boundaries.png)

With **Paste terminal output (interactive)**, select a start line and click **Continue to session editor**. The **Edit session boundaries** dialog opens on **Preview**. If the automatic split is wrong, switch to **Edit** to adjust where commands and output begin or where a prompt ends. Check the result in **Preview**, then click **Apply** to insert it.

To correct an already pasted session, choose **Edit session boundaries** from the [session menu](#session-menu) in Live Preview.

### Tune automatic prompt detection

> [!NOTE]
> Automatic detection currently supports only single-line prompts.

Use the **Terminal prompt patterns** setting to detect prompts during paste and extract fields for color coding. For example, to recognize `alice@devbox [~/my project]$`, add this pattern:

```regex
^(?<user>[\w.-]+)@(?<host>[\w.-]+) \[(?<cwd>[^\]\r\n]+)\]\$(?=[ \t]|$)
```

In the terminal line `alice@devbox [~/my project]$ pwd`, the named groups capture `alice` as `user`, `devbox` as `host`, and `~/my project` as `cwd`. The pattern matches through `$`, leaving the space and `pwd` outside the match.

Terminal output paste saves the original prompt, including its separator, in `prompt` without adding the extracted fields to Markdown. Explicit fields override extracted metadata without changing the displayed prompt.

### To keep terminal colors

> [!NOTE]
> Even without colors, terminal output paste turns transcripts into editable Command Blocks with collapsible output. Plain text can be a better fit for notes when you only need the commands and their output. If you want to preserve the original colors, use one of the methods below.

> [!NOTE]
> In most terminal apps, standard copy leaves out ANSI escape sequences. Only some terminals offer a way to copy text with those sequences intact.

#### Method 1: Use a terminal app that supports copying with ANSI

- **Windows Terminal:** Set `"withControlSequences": true` on the [Copy action](https://learn.microsoft.com/en-us/windows/terminal/customize-settings/actions#copy).
- **iTerm2:** Choose **Edit > Copy with Control Sequences**.
- **Ghostty:** [Bind a key](https://ghostty.org/docs/config/keybind) to `copy_to_clipboard:vt`.
- **WezTerm:** Use a [custom key binding](https://wezterm.org/config/lua/window/get_selection_escapes_for_pane.html) with `get_selection_escapes_for_pane`.
- **kitty:** Copy the visible screen (not a selection) by [binding a key to `launch`](https://sw.kovidgoyal.net/kitty/launch/) with `--type=clipboard --stdin-source=@screen --stdin-add-formatting`.
- **Contour:** Bind `CopySelection` with `format: VT`.

#### Method 2: Capture ANSI output with command-line tools

- **tmux:** Use [`capture-pane`](https://man.openbsd.org/tmux#capture-pane) instead of copy mode. For example, `tmux capture-pane -p -e -J -S 3 -E 12` prints only the fourth through thirteenth visible lines with ANSI styling. Use negative line numbers to reach scrollback.
- **GNU Screen:** Start with [`screen -L -Logfile transcript.log`](https://www.gnu.org/software/screen/manual/html_node/Invoking-Screen.html), run your commands, then exit and copy the log. Logging captures new output only, not scrollback.
- **`script`:** Record with [`script -q transcript.log`](https://keith.github.io/xcode-man-pages/script.1.html#q) on macOS or [`script transcript.log`](https://man7.org/linux/man-pages/man1/script.1.html) on Linux. Type `exit` to stop, then copy the log.

Copy the raw log directly to preserve ANSI styling.

- **macOS:** `pbcopy < transcript.log`
- **Linux (Wayland):** `wl-copy --type text/plain < transcript.log`
- **WSL (Windows clipboard):** `iconv -f UTF-8 -t UTF-16LE < transcript.log | clip.exe`

> [!TIP]
> For tmux, pipe the capture directly instead of reading from a file. For example: `tmux capture-pane -p -e -J -S 3 -E 12 | pbcopy`.

> [!TIP]
> If the first line of the copied transcript doesn't start with a terminal prompt, a dialog opens when you paste. Select the line with the first prompt to start pasting from there.

## Code block parameter reference

> [!NOTE]
> - Put options after the language name on the opening line of the code block.
> - Use either `key:value` or `key=value`.
> - Quote values that contain spaces.

### General code blocks

These options also apply to ANSI blocks and Command Blocks unless noted.

| Option | Effect |
| --- | --- |
| `title:"My example"` | Set the header title. |
| `file:hello.py` | Use a filename as the header title. Takes precedence over `title` when nonempty. |
| `header-style:info` | Use the color of an Obsidian callout type for the header. |
| `fold` | Start with the block body folded. |
| `expand` or `unfold` | Start with the block body fully expanded. |
| `expand:5` or `unfold:5` | Start with a preview of the first five lines. Use a positive whole number. |
| `exclude` | Disable Motto Code Block enhancements for this block, including command/output pairing. |

Folding the block body requires a header. For a paired output block, `fold` keeps the output closed, `expand` or `unfold` opens it in full, and `expand:N` or `unfold:N` opens it as a partial preview. Without a folding option, paired output starts closed.

### ANSI blocks only

| Option | Effect |
| --- | --- |
| `encoding:raw` | Treat the contents as raw terminal text without decoding `\xHH` or `\\` escapes. Actual control characters also trigger raw mode automatically. |

### Command Blocks only

Use these options with a language listed in **Command languages**.

| Option | Effect |
| --- | --- |
| `cmd` or `command` | Render the code block as a Command Block, even without prompt metadata or paired output. |
| `multi` | Split the Command Block into separate commands. Without it, the block is one command. |
| `prompt:"user@host:~/project$"` or `pmt:user@host:~/project$` | Use a literal prompt. Include the final `$`, `#`, `%`, or `>`, but omit the space before the command when typing it by hand. |
| `user:me`, `host:server`, `cwd:~/project` | Set metadata explicitly. Without `prompt`, these fields build the displayed prompt. `directory`, `dir`, `wd`, and `pwd` are aliases for `cwd`. |
| `prompt-display:inline` | Show the prompt alongside the command. |
| `prompt-display:hide` | Show only the prompt symbol. Hover over it to see the full prompt. |

Omit `prompt-display` to show prompt details in the header when the header is visible.

#### CLI-style options

After `cmd` or `command`, you can also use these CLI-style aliases. Use `--name=value` for long options and `-x value` for short options that take a value. You can mix them with the options above.

| Long form | Short form |
| --- | --- |
| `--user=alice` | `-u alice` |
| `--host=server` | `-h server` |
| `--cwd="~/my work"` | `-d "~/my work"` |
| `--prompt="alice@server:~$"` | `-p "alice@server:~$"` |
| `--prompt-display=inline` or `--prompt-display=hide` | `-s inline` or `-s hide` |
| `--multi` | `-m` |

## Obsidian commands

Search for **Motto Code Block** in the command palette.

### Folding and output

These commands change the active note's display in Reading view and Live Preview without editing its Markdown.

| Command | Effect |
| --- | --- |
| Fold all code blocks | Fold block bodies that have headers, including Command Block bodies. |
| Expand all code blocks | Fully expand block bodies that have headers. |
| Close all command outputs | Close all paired outputs. |
| Open all command outputs | Open all paired outputs in full and expand their Command Blocks. |
| Reset block folding and output visibility | Restore the initial states from the code block options and plugin settings. |

### Terminal output paste commands

These commands insert editable Markdown in Live Preview or Source mode.

| Command | Effect |
| --- | --- |
| Paste terminal output (interactive) | Preview the transcript and choose the shell type, start line, and whether to keep ANSI. |
| Paste Shell terminal output (keep ANSI) | Use shell prompt detection and preserve ANSI colors and styles. |
| Paste Shell terminal output (strip ANSI) | Use shell prompt detection and paste plain output. |
| Paste PowerShell terminal output (keep ANSI) | Use PowerShell prompt detection and preserve ANSI colors and styles. |
| Paste PowerShell terminal output (strip ANSI) | Use PowerShell prompt detection and paste plain output. |

## Settings

Customize headers, line numbers, folding, and command output in the plugin settings. Use **Editing theme** to configure options marked as separate for **Light** and **Dark**.

## Theme and plugin compatibility

Motto Code Block uses your active theme's colors and preserves Obsidian's syntax highlighting. Use **Language include list**, **Language exclude list**, and **Command languages** to control which code blocks the plugin enhances. Add `exclude` to the opening line of a code block to turn off Motto Code Block enhancements for just that block.

## Acknowledgements

- [Codeblock Customizer](https://github.com/mugiwara85/CodeblockCustomizer) and [Code Styler](https://github.com/mayurankv/Obsidian-Code-Styler) for implementation references.
- [vscode-icons](https://github.com/vscode-icons/vscode-icons), [Devicon](https://github.com/devicons/devicon), and [Font Awesome](https://fontawesome.com) for icons.
- [Anser](https://github.com/IonicaBizau/anser) and [ansi-regex](https://github.com/chalk/ansi-regex) for ANSI parsing.

See [THIRD_PARTY_NOTICES](./THIRD_PARTY_NOTICES) for license details.

![tap_my_hip-po](./screenshots/tap_my_hip-po.png)
