# review-tool

Prepares a code change for review. It asks Claude to sort the change into the separate things
to review: each change in behaviour, with the preconditions, postconditions and invariants
that it alters and the tests that check them, and each internal change. The result is a JSON
file that a review interface can show beside the diff.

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

1. **Find what changed.** The tool splits the diff into parts, each a run of changed lines, and
   uses tree-sitter to tell which function or class each part is in.
2. **Ask Claude.** Claude Code runs in a temporary checkout of the change, with its normal
   login. It can only read files there. Hooks, MCP servers and `CLAUDE.md` files in the
   checkout are not loaded, since the change may be a stranger's.

   Claude puts each part in the change it belongs to, or in more than one. Conditions are
   those of the public interface, in its terms, and only those that the change alters. Private
   code has none: names with a leading underscore in Python, private and protected members,
   unnamed namespaces and `static` functions in C++, and anything without a `pub` in Rust.
3. **Check the answer.** Claude has to copy each line it relies on. The tool looks those
   lines up, so line numbers are real, and a test that is not in the code is marked
   `unconfirmed`. This shows that a test exists, not that Claude judged it correctly. Parts
   that Claude left out are listed as `unexplained`.

`review.json` also lists the changed files that are not code. Changes to tests are used to
judge coverage, but are not listed as something to review.

### Prepare pull requests ahead of time

These commands need the [GitHub CLI](https://cli.github.com), signed in.

```sh
review-tool prepare https://github.com/owner/name/pull/12   # save a review of a pull request
review-tool pending                      # list the pull requests that wait for your review
review-tool pending --prepare            # also prepare those that are not ready
review-tool open owner/name#12           # open a prepared review in VS Code
```

`prepare` also takes a pull request's number inside its repository, or a base and a head. A
pull request is analysed again only when it has new commits. `list` and `delete` manage what
is saved, which is in `~/.local/share/review-tool`. Your branches and files are not changed.

The tool needs a local clone of each repository. Say where yours are in
`~/.config/review-tool/config.toml`:

```toml
clones = ["~/Documents"]   # clones, or folders that have clones directly in them
```

For an agent or a scheduled job, add `--json` to `pending`, `prepare` or `list`. In `pending`,
`status` is `ready`, `outdated` (there are new commits since) or `not prepared`, and `error`
says why one could not be prepared. The job has to run on the computer with the clones, as you,
since it uses your GitHub and Claude Code logins.

### Ask a question

To ask about one change in a review, pass its id and the repository:

```sh
echo "Why is this needed?" | review-tool ask review.json c1 -C path/to/repo
```

The VS Code extension in [`extension/`](extension/README.md) shows a review beside its diff.

## Limits

- The whole change goes to Claude in one request, so that it can be sorted. A very large one
  may not fit.
- Two changes made on neighbouring lines are one part. It is then listed under both.
- C++ is parsed before the preprocessor runs. When macros or `#if` get in the way, the tool
  reads only the longest branch of each `#if`. A
  function that exists only in another branch is not named.
- Libraries do put public classes in a `detail` namespace, so what is in one is also left to
  Claude.
- When a C++ function is defined outside its class, the tool does not know whether it is
  private, and leaves that to Claude.

## Example

`examples/cachetools-ec33a65.json` describes [a change to cachetools][change]. The answer in
it was written by hand to try out steps 1 and 3. It is not the output of a real run.

[change]: https://github.com/tkem/cachetools/commit/ec33a65abac52f1e04a3946274b3ccbfcd819f0b

## Tests

```sh
pip install -e '.[dev]'
pytest
```
