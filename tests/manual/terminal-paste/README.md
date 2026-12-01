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

Use the stock prompts to test what happens when prompt detection doesn't recognize a theme. For a zsh prompt that matches the built-in pattern, run `PROMPT='%n@%m %~ %% '` before recording. Use Bash as a baseline for automatic detection. Fish is included to test its transcript format; the paste feature does not currently identify `fish` as an output language.

In Fish, run `for x in (seq 5); sleep 1; echo $x; end`, press Ctrl+C after two lines of output, and then run `figlet Motto`. Some captures put `^C¶` and the next prompt on the same line. The interrupted command and its output (including `^C`) should be pasted separately from `figlet Motto` and its output.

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
