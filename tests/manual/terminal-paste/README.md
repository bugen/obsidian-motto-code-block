# Manual terminal output paste testing

Build the example image from the repository root:

```sh
docker build -t motto-terminal-paste tests/manual/terminal-paste
```

Start a fresh interactive session for each shell:

```sh
docker run --rm -it --hostname paste-test motto-terminal-paste
docker run --rm -it --hostname paste-test motto-terminal-paste fish
docker run --rm -it --hostname paste-test motto-terminal-paste bash
```

The default shell is zsh with Oh My Zsh's `robbyrussell` theme. Fish and Bash use their stock prompts. Exit the current shell before starting another. No host files are mounted.

To test inside tmux, start a container as above, then run `tmux` for zsh or `tmux new-session fish` for Fish.

Run these commands inside the container, then copy the prompts, commands, and output from your host terminal:

```sh
pwd
printf '\033[32mgreen\033[0m\n'
cd /tmp
pwd
```

In Obsidian, run **Paste Shell terminal output (strip ANSI)**. To try **Paste Shell terminal output (keep ANSI)**, [copy the transcript with ANSI sequences](../../../README.md#to-keep-terminal-colors).

Use Bash as a baseline for automatic detection. For a zsh prompt that matches the built-in pattern, run `PROMPT='%n@%m %~ %% '` before recording. For Fish, check that its stock `user@host ~/work >` prompt is recognized after changing directories and that Git and exit status decorations are not included in the extracted working directory. Fish prompts still generate `sh` fences.

For a custom prompt such as `[demo@host ~/work]$`, open the **Terminal output paste** settings section and add `^\[(?<user>[\w.-]+)@(?<host>[\w.-]+) (?<cwd>[^\]]+)\]\$(?=[ \t]|$)` under **Terminal prompt patterns**. Paste a transcript and check that Markdown contains `prompt:"[demo@host ~/work]$ "` without separate `user`, `host`, or `cwd` options. Use `prompt-display:inline` to check the field colors, then convert the command to output in the boundary editor and verify the original separator is restored.

In Fish, run `for x in (seq 5); sleep 1; echo $x; end`, press Ctrl+C after two lines of output, and then run `figlet Motto`. Some captures put `^C¶` and the next prompt on the same line. The interrupted command and its output (including `^C`) should be pasted separately from `figlet Motto` and its output.

For a continuation test, run `printf '%s\n' \` in Bash, then type `  hello` on the next line. Paste both lines and the output. The resulting `sh cmd` block should still contain the terminal's `> ` marker and the two typed spaces in Source mode. Reading view and the command copy button should omit the marker but keep the spaces, newline, and backslash. In Live Preview, place the cursor on the continuation line to see the saved marker.

For a Reading view highlighting check, use a `sh cmd` block containing `cat <<'EOL'` followed by `> aaa`, `> bbb`, and `> EOL` on separate lines. The body and terminator should be highlighted as a heredoc even with `expand:2`, which hides the terminator in the preview.

For the same heredoc pasted from zsh, the `heredoc> ` lines should stay together in one `sh cmd` block, and the lines printed by `cat` should be separate output. Display and copy should omit the `heredoc> ` prefixes.

For automatic detection without a trailing escape, run a multiline `for` loop in Bash, zsh, or Fish and paste the recorded transcript. The pasted block should have `cmd` without `multi` and preserve the original continuation prefixes (`> `, `for> `, or prompt-width Fish padding). An ordinary output line ends continuation detection until the next primary prompt. Check **Terminal continuation patterns** in settings to disable a preset or add a custom prefix; the same rules are used for paste, display, and copy. Use interactive paste to correct a boundary if the first output line is mistaken for a continuation.

## Edit session boundaries

1. Run **Paste terminal output (interactive)** and choose a start line. The session editor should open on **Preview**, and the note should remain unchanged.
2. Switch to **Edit** and try splitting an output range, toggling Command/Output, growing or shrinking a range, and deleting a range to merge it into the one above. Check that the prompt is detected when a command starts on a new line. Use the prompt boundary control to adjust it manually.
3. Switch to **Preview** to check the draft in Reading view. A leading Output range or two consecutive Output ranges can be previewed, but **Apply** should be disabled with an explanation.
4. Apply a valid draft with multiple commands. In Live Preview, open **Edit session boundaries** from the session menu. It should open on **Edit**. Check that edits affect only the session, and that **Cancel** leaves the note unchanged. Editing existing sessions requires closed, top-level fences. The boundary-editing action is not available in Reading view.
5. In Live Preview, place the cursor inside a command fence with more than one body line. All lines in that fence should become editable source together. Move the cursor outside the fence to restore the command preview.

## Generate sample output

The image includes Cowsay, FIGlet, TOIlet, lolcat, and Python 3, with sample files in `~/work`. Try these commands for multi-line, ANSI-colored, Unicode, and JSON output:

```sh
cd ~/work
cowsay 'Hello, terminal!'
figlet Motto
toilet -F metal Motto
figlet Motto | lolcat -f
python3 pattern.py
python3 -m json.tool sample.json
```

## Capture a tmux pane

Run [`tmux capture-pane`](https://man.openbsd.org/tmux#capture-pane) inside a tmux pane to capture its visible text or scrollback:

```sh
# Visible text only, without ANSI styling
tmux capture-pane -p

# Visible text and all available scrollback, with ANSI styling
tmux capture-pane -p -e -J -S - > /tmp/transcript.log

# Only the fourth through thirteenth visible rows, with ANSI styling
tmux capture-pane -p -e -J -S 3 -E 12
```

| Option | What it does |
| --- | --- |
| `-p` | Writes to standard output instead of a tmux paste buffer, so you can redirect to a file or pipe to a clipboard command. |
| `-e` | Includes ANSI escape sequences for colors and text attributes. Omit it for plain text. |
| `-J` | Joins rows split by terminal wrapping, without joining lines separated by an actual newline. |
| `-S start`, `-E end` | Select an inclusive row range. Row `0` is the first visible row; negative numbers reach into scrollback. `-S -` starts at the oldest available history. Without either option, only visible rows are captured. |
| `-t pane` | Selects a pane by ID, such as `%0`. Run `tmux list-panes -a -F '#{pane_id} #{session_name}:#{window_index}.#{pane_index}'` to find the ID. |

With the container still running, you can also capture directly from a second host terminal. This keeps the capture command itself out of the transcript. Replace `CONTAINER_ID` with the ID from `docker ps`, and `%0` with the target pane ID:

```sh
docker exec CONTAINER_ID tmux capture-pane -p -e -J -S - -t %0 > transcript.log
```

[Copy the host file to the clipboard](../../../README.md#method-2-capture-ansi-output-with-command-line-tools) and run **Paste Shell terminal output (keep ANSI)** in Obsidian.
