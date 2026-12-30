# Review Tool for VS Code

Shows a code change beside the conditions it alters and the tests that check them.

- **Changes** lists what there is to review, one entry for each separate change. Changes in
  behaviour come first, then internal ones, which leave everything that callers rely on as it
  was. Under each one is the code it is in. Tick it when you have reviewed it. The list has
  every changed line and file, documentation and tests included. What Claude put in no change
  is at the end.
- **The diff** marks the lines of the selected change and fades those of the others. Its right
  side has the real files, so Go to Definition and other language features work there.
- **Conditions** has the invariants, preconditions, postconditions and guarantees (of topics and
  streams) that the change alters.
  Select one to see its line and its test. A possible bug is shown on the condition that it breaks,
  with what triggers it. You can draft a note from it.
  **When does this not hold?** asks Claude to look for cases that break one condition. It finds bugs
  that the review missed, but also lists unlikely ones, so check them. You can also ask Claude about the change.
- **Notes** are drafts on lines of the diff. Send them to Claude when you are done, and it
  works through them in a terminal in your repository, with its usual permission prompts.

## Install

You need `review-tool` (see the [main README](../README.md)), Claude Code, signed in, and
Node.js 20 or later to build the extension.

```sh
uv tool install --editable .   # the review-tool command, or: pip install -e .
cd extension
npm install
npm run package
code --install-extension review-tool-0.8.0.vsix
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
   have them all ready.
3. The review opens in a new window. It may start in Restricted Mode, where the review
   works but most language features do not. To use those, and to send notes, select
   **Manage** in the banner and trust the window.

Each review has its own checkout of the change, so your branch and files stay as they are.
Go to Definition works without a full build for Python once its dependencies are installed,
and for C++ once there is a `compile_commands.json`. For Rust, rust-analyzer runs build
scripts and procedural macros.

**Review Tool: Delete a Saved Review...** removes a review and its checkout.
