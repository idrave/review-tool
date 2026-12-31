# review-tool

Prepares a code change for review. It finds the functions and classes that changed, then
asks Claude for their preconditions, postconditions and invariants, and for the tests that
check each one. The result is a JSON file that a review interface can show beside the diff.

It works on Python, C++ and Rust. It does not build or run the code.

## Use

You need Python 3.11 or later, git, and [Claude Code](https://code.claude.com/docs), signed in.

```sh
pip install -e .
review-tool analyse main my-branch -C path/to/repo   # writes review.json
review-tool show review.json                         # prints it as text
```

Add `--list` to see what changed without asking Claude.

## How it works

1. **Find what changed.** Tree-sitter parses both versions of each file, and functions and
   classes are matched by name. Moved code that is otherwise the same is not reported.
2. **Ask Claude.** Claude Code runs in a temporary checkout of the change, with its normal
   login. It can only read files there. Hooks, MCP servers and `CLAUDE.md` files in the
   checkout are not loaded, since the change may be a stranger's.
3. **Check the answer.** Claude has to copy each line it relies on. The tool looks those
   lines up, so line numbers are real, and a test that is not in the code is marked
   `unconfirmed`. This shows that a test exists, not that Claude judged it correctly.

`review.json` also lists the changed files, other than tests, in which it found nothing to
analyse.

## Limits

- Changes outside functions and classes, such as to constants and imports, are not reported
  if the same file also has a changed function or class.
- C++ is parsed before the preprocessor runs. When macros or `#if` get in the way, the tool
  reads only the longest branch of each `#if`. A
  function that exists only in another branch is missed.
- C++ functions that are declared but not defined in a file are not reported as functions.

## Example

`examples/cachetools-ec33a65.json` describes [a change to cachetools][change]. The answer in
it was written by hand to try out steps 1 and 3. It is not the output of a real run.

[change]: https://github.com/tkem/cachetools/commit/ec33a65abac52f1e04a3946274b3ccbfcd819f0b

## Tests

```sh
pip install -e '.[dev]'
pytest
```
