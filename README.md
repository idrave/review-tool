# review-tool

Prepares a code change for review. It asks Claude to sort the change into the separate things
to review: each change in behaviour, with the preconditions, postconditions and invariants
that it alters and the tests that check them, and each internal change. The result is a JSON
file that a review interface can show beside the diff.

It works on Python, C++ and Rust, and on what processes offer each other: gRPC services and ROS
topics, services and actions. It does not build or run the code.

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
   uses tree-sitter to tell which function or class each part is in. A file with no changed
   lines to show, such as a binary or renamed one, is one part.
2. **Ask Claude.** Claude Code runs in a temporary checkout of the change, with its normal
   login. It can only read files there. Hooks, MCP servers and `CLAUDE.md` files in the
   checkout are not loaded, since the change may be a stranger's.

   Claude puts each part in the change it belongs to, or in more than one. Conditions are
   those of the public interface, in its terms, and only those that the change alters. Private
   code has none: names with a leading underscore in Python, private and protected members,
   unnamed namespaces and `static` functions in C++, and anything without a `pub` in Rust.
   For each condition it lists the cases that a test has to check, and the tests of each. The
   tool counts those to call a condition tested, partly tested or not tested, so that you can
   see what a label rests on.
   What Claude is told is in [`prompts`](src/review_tool/prompts), one file for each subject. The
   review has a `usage` entry with the tokens and the cost at list price.
3. **Check the answer.** Claude has to copy each line it relies on. The tool looks those
   lines up, so line numbers are real, and a test that is not in the code is marked
   `unconfirmed`. This shows that a test exists, not that Claude judged it correctly. Parts
   that Claude left out are listed as `unexplained`.

Every changed line and file is in some change or in `unexplained`, whatever its kind. Claude
puts tests, documentation and configuration with the change that they serve. A file that is
neither code nor a test is not sent if it changes more than 400 lines, as lock files often do.
Those are in `not_analysed` too. Before Claude is asked, the parts are compared with git's own
count of added and removed lines in each file, and the command stops with an error if any differ.

### Possible bugs

If Claude can follow the code to a wrong result, it lists that as a possible bug, with what
triggers it, what goes wrong and the condition that it breaks. The tool does not run the code, so
this is a claim to check. A condition can be fully tested and still have a possible bug, such as
one that depends on timing.

### What a process promises to others

A condition is at one of two levels. `code` is for the classes and functions that other code
calls. `process` is for what a running program offers to other programs, such as an RPC or a ROS
topic: status codes, defaults, what is done when the reply arrives, or what a late subscriber
gets. The code that handles a call is often private, so these conditions are kept even then.

- **Guarantees.** What a topic or event stream promises to its readers is called a guarantee, as no
  call returns there. What a call does for its client is a postcondition.
- **Definitions.** The tool compares `.proto`, `.msg`, `.srv` and `.action` files itself, and
  says what a change does to programs that are not updated. This follows [protobuf's rules][proto]
  and does not depend on Claude. For ROS, any change to the fields means a rebuild of every node.
- **Tests.** Each test is `unit` if it calls the code directly, handlers included, `component`
  if it goes through a real client, publisher or subscriber, and `integration` if it runs several
  processes. Claude has to copy the line that shows this, and the tool looks it up. A process
  condition that only unit tests check is reported as such.
- **Components.** ROS nodes and programs that each have code of their own for the same behaviour
  are separate changes, even if they share a definition. That definition is then in each.
- **Generated code.** Files that say near the top that a tool wrote them are listed, but Claude
  does not read them.

[proto]: https://protobuf.dev/programming-guides/proto3/#updating

### Prepare pull requests ahead of time

These commands need the [GitHub CLI](https://cli.github.com), signed in.

```sh
review-tool pending                      # list the pull requests that wait for your review
review-tool prepare https://github.com/owner/name/pull/12 -C path/to/clone
review-tool open owner/name#12           # open a prepared review in VS Code
```

`prepare` also takes a pull request's number inside its repository, or a base and a head. A
pull request is analysed again only when it has new commits. `list` and `delete` manage what
is saved, which is in `~/.local/share/review-tool`. Your branches and files are not changed.

An agent can do this for you, on the computer where you review and as you, since it uses your
GitHub and Claude Code logins:

1. Run `review-tool pending --json`. For each pull request, `status` is `ready`, `outdated`
   (there are new commits since) or `not prepared`.
2. For each one that is not `ready`, run `review-tool prepare URL -C CLONE`. The agent has to
   know where your clone is, or make one. A new clone needs the full history, not
   `--depth 1`, and has to stay, as the review uses it.
3. Tell you what is waiting, and run `review-tool open URL` for the one you pick.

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
- A message that moves to another `.proto` file is listed as removed from one and added to the
  other. Types that a definition takes from other files are compared by name only.
- Topic names, QoS settings and status codes are not in the definitions, so finding a change to
  them is up to Claude.
- Libraries do put public classes in a `detail` namespace, so what is in one is also left to
  Claude.
- When a C++ function is defined outside its class, the tool does not know whether it is
  private, and leaves that to Claude.

## Example

`examples/cachetools-ec33a65.json` describes [a change to cachetools][change]. The answer in
it was written by hand to try out steps 1 and 3. It is not the output of a real run.

[change]: https://github.com/tkem/cachetools/commit/ec33a65abac52f1e04a3946274b3ccbfcd819f0b

## Check a change of prompt or model

`evals/cases` has fixed changes from open source projects, with the bugs that are known in each. To
see whether a new prompt, model or approach makes reviews worse, analyse them several times before
and after, and compare:

```sh
review-tool eval run out/new                             # 3 runs of each case, with your Claude plan
review-tool eval run out/other --model claude-sonnet-5-6 --case click-fish --case tonic-tls
review-tool eval report out/new --against evals/baseline # prints Markdown, writes out/new/report.json
```

`run` skips what is already in the folder, so you can continue after a usage limit, or raise `--runs`.
The report has:

- **Known bugs:** in what share of the runs each one was found.
- **Agreement:** what two runs share, of all that either has, from 0 to 100%. It compares what an
  answer says and not its words: which code is in the same change, which conditions there are, their
  kind, tests, label and code, and which bugs. With `--against`, "across" compares old runs with new
  ones. If that is about as high as two old runs agree, the new version answers as the old one did.
- **What moved:** conditions and bugs whose share of the runs changed by half or more.
- **Per run:** cost, time, and cited lines and tests that are not in the code.

Claude is asked once per case which conditions and bugs of the runs mean the same. It gets them
shuffled, and is not told which run each is from. That judge is always the same model, whichever one is
tested, and its answer is kept in the folder, so a second report costs nothing. Everything else is
counted.

How far to trust it:

- Three runs show large differences only. Running the same version again on three cases moved the known
  bugs by 9 points and one bug from one run in three to all of them. A weaker model lost 30 points.
- The judge is steady, but sometimes keeps a condition apart that another run splits in two. That
  makes the agreement on conditions look lower than it is, most of all in cases with few conditions.
- A bug that a run states only as a condition, and not as a possible bug, counts as missed.

### Add a case

Put a file in `evals/cases`. Use full commit ids, and as `base` the commit that `head` branched off.
Only these two commits are fetched, so that a later fix cannot be seen.

```toml
about = "Python, a cache with a race"
source = "pull request 12"
repo = "https://github.com/owner/name"
base = "<commit>"
head = "<commit>"

[[bugs]]                  # none is fine too
id = "short-name"
verdict = "real"          # or "false" or "doubtful": known, but not counted as found or missed
text = "What goes wrong and when, exactly enough to tell it from similar bugs."
fixed_in = "<commit>"     # optional
```

A report lists the bugs that runs name and no case knows. Check those against the code, and add them
with their verdict. Never use a case as an example in the prompt: it would then find what it was told.

To make a new baseline, copy the runs that you accept to `evals/baseline`.

## Tests

```sh
pip install -e '.[dev]'
ruff check
pytest -n auto
cd extension && npm ci && npm test
```

[These run](.github/workflows/checks.yml) on every pull request, with the oldest and newest Python
that the tool is meant for. They don't ask Claude anything, so a change of prompt or model still needs
the comparison above.
