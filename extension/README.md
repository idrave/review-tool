# Review Tool for VS Code

Shows a code change beside its conditions and the tests that check them.

- **Changed code** lists the changed functions and classes, public ones first, with how many
  conditions still need a test. Tick each one as you review it.
- **The diff** has the real files of the change on its right side, so Go to Definition and
  the other language features work there.
- **Conditions** has the preconditions, postconditions and invariants of the public
  interface. Select one to see its line and its test. You can also ask Claude about the code.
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
code --install-extension review-tool-0.1.1.vsix
```

If `review-tool` is in a virtual environment, set **Review Tool: Command** to its full path,
such as `/home/me/review-tool/.venv/bin/review-tool`.

## Use

1. Open the repository in VS Code and run **Review Tool: Review a Change...**.
2. Choose the branch or commit to review, and what to compare it with. Claude's analysis
   takes a minute or more.
3. The review opens in a new window. It may start in Restricted Mode, where the review
   works but most language features do not. To use those, and to send notes, select
   **Manage** in the banner and trust the window.

Each review has its own checkout of the change, so your branch and files stay as they are.
Go to Definition works without a full build for Python once its dependencies are installed,
and for C++ once there is a `compile_commands.json`. For Rust, rust-analyzer runs build
scripts and procedural macros.

**Review Tool: Delete a Saved Review...** removes a review and its checkout.
