# Review Tool for VS Code

Shows a code change beside the conditions it alters and the tests that check them.

- **Changes** lists what there is to review, one entry for each separate change. Changes in
  behaviour come first, then internal ones, which leave everything that callers rely on as it
  was. Under each one are its diffs, in the order in which one would read them: each is under the
  one that leads to it, with how, such as "calls" or "tested by". Tick them as you review them.
  The list has every changed line and file, documentation and tests included. What Claude put in no change
  is at the end.
- **The diff** marks the lines of the selected change and fades those of the others. Its right
  side has the real files, so Go to Definition and other language features work there.
  A line that is hard to follow is highlighted, with a question mark before it. Hover over the line or click it for
  an explanation, such as the idea behind it or what happens elsewhere.
- **Conditions** has the invariants, preconditions, postconditions and guarantees (of topics and
  streams) that the change alters.
  Each is one entry with icons: a tick, a half-filled circle or a cross for whether tests check it, and a
  bug for a possible bug that breaks it. Select one to see everything about it, with its line in
  the diff, its test, and its diff highlighted in the map. You can draft a note from it.
  **When does this not hold?** asks Claude to look for cases that break one condition. It finds bugs
  that the review missed, but also lists unlikely ones, so check them. You can also ask Claude about the change.
  Below them are the interface definitions and the same diffs in reading order, both folded. A selected
  condition shows only the diffs that it rests on.
- **Map** shows the diffs of the change as boxes, with an arrow from each to those that it leads to.
  It opens under the diff, from the Conditions panel or the top of the Changes list. Select a box to
  open its diff. When a condition is selected, the other diffs fade.
- **Notes** are drafts on lines of the diff. Send them to Claude when you are done, and it
  works through them in a terminal in your repository, with its usual permission prompts.

## Keyboard

These work everywhere in a review, also beside the Vim extension, which leaves them alone:

| Key | What it does |
| --- | --- |
| `Alt+J`, `Alt+K` | goes to the next or previous diff in reading order |
| `Alt+Shift+J`, `Alt+Shift+K` | goes to the next or previous condition or bug |
| `Alt+U` | collapses the open condition or bug, or opens it again |
| `Alt+N`, `Alt+P` | goes to the next or previous change |
| `Alt+I` | goes to the Conditions panel, and back to the diff |
| `Alt+M` | goes to the map, and back to the diff |
| `Alt+X` | marks the open diff as reviewed, or not |

To read the explanation of a highlighted line, put the cursor anywhere on it and press `Ctrl+K` `Ctrl+I`,
or `gh` in the normal mode of the Vim extension. `Esc` closes it.

In the Conditions panel and the map, plain keys work too. The diff follows, and the keyboard stays
where it is until `Enter` or `Esc` goes to the diff.

| Key | Conditions | Map |
| --- | --- | --- |
| `j`, `k` | next or previous condition or bug | down or up in the column |
| `h`, `l` | | back or forward along the arrows |
| `g`, `G` | | first or last diff |
| `x` | mark the open diff as reviewed | the same |
| `c` | collapse it, or open it again | |
| `b` | show the line of its next bug | |
| `t` | open its next test | |
| `n` | draft its note | |
| `d` | ask when it does not hold | |
| `i` | write a question, `Esc` to stop | |
| `Ctrl+D`, `Ctrl+U` | scroll down or up by half a page | the same |
| `+`, `-`, `0`, `a` | | zoom in, zoom out, fit, show all |

With the Vim extension, its window keys also work from the map (`Ctrl+W` then `k` for the diff, `h` for
the Changes list or `l` for the conditions) and from the Conditions panel (`Ctrl+W` then `h` for the diff).

To change a key, open **Keyboard Shortcuts** and search for "Review Tool". For keys of
your own in Vim's normal mode, add them to your settings:

```json
"vim.normalModeKeyBindingsNonRecursive": [
  { "before": ["]", "r"], "commands": ["reviewTool.nextCondition"] },
  { "before": ["[", "r"], "commands": ["reviewTool.previousCondition"] }
]
```

## Install

You need `review-tool` (see the [main README](../README.md)), Claude Code, signed in, and
Node.js 20 or later to build the extension.

```sh
uv tool install --python 3.14 --editable .   # the review-tool command, or: pip install -e .
cd extension
npm install
npm run package
code --install-extension review-tool-0.11.2.vsix
```

If `review-tool` is in a virtual environment, set **Review Tool: Command** to its full path,
such as `/home/me/review-tool/.venv/bin/review-tool`.

## Use

1. Run **Review Tool: Review a Pull Request...** and give its link, or its number if its
   repository is open. For a link to another repository, it asks where your clone is. This needs the [GitHub CLI](https://cli.github.com), signed in. For a
   change that is not a pull request, open its repository and run **Review Tool: Review a
   Change...**, then choose the branch or commit and what to compare it with.
2. Claude's analysis takes a minute or more. A pull request that was already prepared opens
   at once. [Prepare them ahead of time](../README.md#prepare-pull-requests-ahead-of-time) to
   have them all ready. Reviews from before version 0.9.0 have no reading order, so they show a
   plain list. `review-tool prepare --again` makes them anew.
3. The review opens in a new window. It may start in Restricted Mode, where the review
   works but most language features do not. To use those, and to send notes, select
   **Manage** in the banner and trust the window.

Each review has its own checkout of the change, so your branch and files stay as they are.
Go to Definition works without a full build for Python once its dependencies are installed,
and for C++ once there is a `compile_commands.json`. For Rust, rust-analyzer runs build
scripts and procedural macros.

**Review Tool: Delete a Saved Review...** removes a review and its checkout.
