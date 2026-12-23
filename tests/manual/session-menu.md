# Check session menu placement

1. In the **Session of Command Blocks** settings section, set **Session menu display** to **Compact**. Open a Session of Command Blocks in Reading view and Live Preview. With enough right margin, the two-line menu button should be in the margin. Narrow the pane and check that the session label, command count, and button move to a right-aligned row above the first block.
2. Switch **Session menu display** to **Header**. At desktop and mobile widths, check that the header stays above the first block, the count has no background, and the terminal icon uses the theme accent. Check that the open-all and close-all buttons are smaller than, and to the left of, the two-line button.
3. Use the shortcuts to open or close all paired outputs, and use the session menu to choose a prompt display. Verify that only the selected session changes, even when its first block is folded or its output is in a later section. The output shortcuts should be disabled for a session with no paired outputs.
4. Choose different **Session output toggle icon** values for Light and Dark, including Hippo. Verify that both shortcuts use the active theme's icon pair. Change **Output toggle icon** and **Reverse output toggle icons** and verify that only the icons on individual Command Blocks change.
5. In **Session menu background color** and **Session menu stroke color**, choose different theme colors or select **Custom color** to open the color picker. Switch the app theme and verify that only the two-line button changes. Hover over the button and open the menu: the button background should lighten slightly in both Light and Dark, including when set to **Default** and the theme background is not pure white. Check this with and without an authored session header.
6. Set **Session menu display** to **Above block** and check that the right-aligned row stays above the first block at both wide and narrow widths. Edit **Session label** and check that the new text appears in that row and in **Header**. Clearing the label should leave the count visible without the separator.
7. In Reading view and Live Preview, choose **Wrap all commands** and **Unwrap all commands** from **Terminal session actions**. Check that the selected session's command rows, including continuations and rows revealed by expanding a block, change without editing the note or affecting paired output. A prompt click should still change a single command row.

## Check an authored session header

In Live Preview, open **Terminal session actions** on a session without an authored header and choose **Add session header**. Check that the callout is inserted immediately above the first Command Block, the caret is ready to type the title, and only the user, host, and directory known for the first block are filled in. Enter a title and move the caret away to see the rendered header. Check that the action is no longer offered for that session and is not offered in Reading view or a read-only note.

Paste this into a note. Leave the callout, Command Blocks, and their paired output adjacent, with no blank lines between them.

````markdown
> [!Info] Inspect the working tree
> Check the current directory and the **repository state**.
>
> - User: demo
> - Host: localhost
> - Directory: `/project`
> - Timestamp: 2026-12-22 13:10:46
> - Tag: shell, git
> - Branch: main
> - Warning: Keep any uncommitted changes.
```sh cmd
pwd
```
```plaintext expand
/project
```
```sh cmd
git status --short
```
```plaintext
 M src/main.ts
```
````

In Reading view and Live Preview, the callout becomes the session header. Try `[!Note]` in place of `[!Info]`. In Live Preview, hover over the title or description and check that it stays rendered. Click or tap either area, or move the editing cursor into the header with the arrow keys, to reveal its Markdown. Move the editing cursor out of the callout to preview it again. Check that the command count, session menu, and output shortcuts still work without revealing the Markdown. Insert a blank line after the callout and check that it renders normally in both views. Remove the blank line before continuing.

Remove the second Command Block and its paired output. In both views, the remaining Command Block and the adjacent callout should still form a session. Check that the header shows `1 command`, folding hides the remaining command and its output, and output shortcuts still work. Remove the callout and check that the standalone Command Block no longer has session controls. Restore the original example before continuing.

Under **Session of Command Blocks**, check:

- The title appears below the command count and connection details. Check that the menu and output shortcuts stay at the top right and that long text wraps below them. With automatic metadata movement disabled, narrow the pane until the metadata wraps and check that its lines stay close together.
- **Move metadata to the menu in narrow panes**: narrow the pane until the header is 480px wide. The timestamp, connection details, tags, and custom parameters appear only in **Terminal session actions**. Check that the metadata uses the same text size as **Open all outputs** and that connection values and tags retain their styling. Expand the pane or disable the setting to show them in the header again.
- **User, host, and directory display**: switch between separate items with icons and terminal prompt style (`user@host:/path`). Check that the values use distinct theme colors, the tags have a subtle tint, and annotation icons align with the title's left edge. Clear a field and verify that no stray separators appear.
- Click the command count to fold or expand the session without changing output states. When folded, click the header's **Open all outputs** or **Close all outputs** shortcut; either should expand the session and set the requested output state. The same actions from **Terminal session actions** should leave the session folded. Check that no empty code-block frame remains in Live Preview and that the first command stays below the header in Reading view. Verify that keyboard users can toggle the count button.
- Change the icon color and title formatting. Check that the bottom of the fixed 18px icon lines up with the bottom of the first row and that the menu button matches the existing session menu.
- Under **Editing theme**, give Light and Dark different session header icon, background, and text colors, title formatting (bold, italic, and size), and **Show session border** values. Verify that changing the settings selector alone does not restyle the note; switching Obsidian's active theme updates existing headers and frames in both views without losing fold or output state. **User, host, and directory display** and the narrow-pane metadata setting should remain shared.
- Under **Session header background color**, try the three direct theme backgrounds and the two accent-tinted backgrounds (9% accent color). Switch between light and dark themes and check that all five follow the active theme. The picker should appear to the right of the dropdown only for **Custom color**. Switch to a preset and back and verify that the custom color is preserved.
- Under **Session header text color**, test **Fixed (theme colors)** and **Automatic contrast (default)** on a custom background that makes the theme text hard to read. Only Automatic contrast should adjust the colors. It targets 5:1, lowering the target to no less than 4.5:1 on mid-tone backgrounds when needed to preserve color. Check that a blue or orange detail stays blue or orange after becoming lighter or darker, and that text already meeting the target keeps its original color. Select **Monotone** and verify that the inline picker appears and that the title, description, count, metadata, and annotations use the chosen color in both views. Check that the terminal icon and session menu still use their own colors.
- In both Reading view and Live Preview, toggle **Show session border** and verify that the thin divider between the header and the first Command Block remains visible in both settings. With the border enabled, verify that it matches the header background and surrounds only the visible session, including after opening or closing the last output and folding or expanding the whole session.
- Select **None** for **Session output toggle icon**. The shortcuts disappear, but **Terminal session actions** still offers both output actions.
