import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path

from .analysis import Analysis
from .claude import ClaudeError, ask, ask_text, build_question
from . import github, reviews
from .git import GitError, Repo
from .report import render


def clone_folders(given: list[str] | None) -> list[Path]:
    """Where to look for clones: as given, or as set in the configuration file, or here."""
    if not given:
        config = Path(os.environ.get("REVIEW_TOOL_CONFIG") or Path.home() / ".config/review-tool/config.toml")
        if config.exists():
            given = tomllib.loads(config.read_text(encoding="utf-8")).get("clones")
            if given is not None and not isinstance(given, list):
                raise ValueError(f"clones in {config} has to be a list of folders")
    return [Path(folder).expanduser() for folder in given or ["."]]


def prepare_pr(pr: github.PullRequest, repo: Repo, model: str | None, again: bool = False) -> dict:
    """A saved review of a pull request as it is now, made only if there is none yet."""
    note = lambda text: print(text, file=sys.stderr, flush=True)
    current = [r for r in reviews.of_pull_request(pr.url) if r["head"] == pr.head_commit]
    if current and not again:
        note(f"{pr.repo}#{pr.number} is already prepared")
        return current[0]
    note(f"Fetching {pr.repo}#{pr.number}")
    github.fetch(pr, repo)
    return reviews.create(repo, pr.base_commit, pr.head_commit,
                          lambda prompt, tree: ask(prompt, tree, model), pr=pr, progress=note)


def pending(folders: list[Path], prepare: bool, model: str | None) -> list[dict]:
    """The pull requests that wait for the user's review, and whether each one is prepared."""
    found = []
    for pr in github.waiting_for_me():
        saved = reviews.of_pull_request(pr.url)
        review = next((r for r in saved if r["head"] == pr.head_commit), None)
        clone, error = github.find_clone(pr, folders), None
        if prepare and not review:
            if clone:
                try:
                    review = prepare_pr(pr, Repo(clone), model)
                except (GitError, github.GitHubError, ClaudeError, OSError, ValueError, KeyError) as problem:
                    error = str(problem) or repr(problem)  # the others can still be prepared
            else:
                error = "No clone of this repository was found"
        found.append({
            **pr.as_dict(),
            "status": "ready" if review else "outdated" if saved else "not prepared",
            "review": review and review["id"],
            "workspace": review and review["workspace"],
            "clone": clone and str(clone),
            "error": error,
        })
    return found


def run_prepare(args) -> dict:
    if len(args.change) > 2:
        raise ValueError("Give one pull request, or a base and a head")
    if len(args.change) == 2:
        repo, (base, head) = Repo(args.repo or "."), args.change
        branch = head if re.search(rf"^refs/(heads|remotes)/{re.escape(head)}$", repo.run(
            "for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes").decode(), re.M) else ""
        return reviews.create(repo, base, head, lambda prompt, tree: ask(prompt, tree, args.model),
                              branch=branch, progress=lambda text: print(text, file=sys.stderr, flush=True))
    target = args.change[0]
    linked = github.split_url(target)
    pr = github.look_up(target, None if linked else Repo(args.repo or "."))
    clone = args.repo or (github.find_clone(pr, [Path("."), *clone_folders(args.clones)]) if linked else ".")
    if not clone:
        raise ValueError(f"No clone of {pr.repo} was found. Give it with -C.")
    return prepare_pr(pr, Repo(clone), args.model, args.again)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="review-tool", description="Prepare a code change for review.")
    commands = parser.add_subparsers(dest="command", required=True)

    analyse = commands.add_parser("analyse", help="analyse a change and write review.json")
    analyse.add_argument("base", help="what the change is compared with, such as main")
    analyse.add_argument("head", nargs="?", default="HEAD", help="the change (default: HEAD)")
    analyse.add_argument("-C", "--repo", default=".", help="the repository (default: here)")
    analyse.add_argument("-o", "--output", default="review.json")
    analyse.add_argument("--model", help="the Claude model to use")
    analyse.add_argument("--exact-base", action="store_true",
                         help="compare with base itself, not with where head branched off")
    analyse.add_argument("--list", action="store_true",
                         help="only list what changed, without asking Claude")
    analyse.add_argument("--answer", type=Path, metavar="FILE",
                         help="use a saved answer in place of asking Claude")

    question = commands.add_parser("ask", help="ask about one change in a review; the question is read from stdin")
    question.add_argument("file", help="the review.json")
    question.add_argument("change", help="the id of the change in it, such as c1")
    question.add_argument("-C", "--repo", default=".", help="the repository (default: here)")
    question.add_argument("--model", help="the Claude model to use")

    prepare = commands.add_parser(
        "prepare", help="save a review, ready to open in VS Code",
        description="Analyse a change and save it as a review. Give a pull request, or two refs.")
    prepare.add_argument("change", nargs="+", metavar="PR | BASE HEAD",
                         help="a pull request's link, or its number in the repository; or the "
                              "base and the head of a change")
    prepare.add_argument("-C", "--repo", help="the repository (default: here, or for a link the clone it finds)")
    prepare.add_argument("--clones", action="append", metavar="FOLDER", help="where to look for clones")
    prepare.add_argument("--model", help="the Claude model to use")
    prepare.add_argument("--again", action="store_true", help="prepare it even if it already is")
    prepare.add_argument("--json", action="store_true", help="print the saved review as JSON")

    waiting = commands.add_parser("pending", help="list the pull requests that wait for your review")
    waiting.add_argument("--prepare", action="store_true", help="also prepare those that are not ready")
    waiting.add_argument("--clones", action="append", metavar="FOLDER",
                         help="a clone, or a folder with clones in it; can be given more than once")
    waiting.add_argument("--model", help="the Claude model to use")
    waiting.add_argument("--json", action="store_true", help="print them as JSON")

    listing = commands.add_parser("list", help="list the saved reviews")
    listing.add_argument("--json", action="store_true", help="print them as JSON")

    opening = commands.add_parser("open", help="open a saved review in VS Code")
    opening.add_argument("review", help="a pull request's link or number, or the id of a review")
    opening.add_argument("--editor", default="code", help="the VS Code command (default: code)")

    deleting = commands.add_parser("delete", help="delete a saved review, with its notes")
    deleting.add_argument("review", help="the id of the review, as `list` gives it")

    show = commands.add_parser("show", help="print a review.json as text")
    show.add_argument("file", nargs="?", default="review.json")
    args = parser.parse_args(argv)

    try:
        if args.command == "show":
            print(render(json.loads(Path(args.file).read_text(encoding="utf-8"))))
            return 0
        if args.command == "prepare":
            review = run_prepare(args)
            print(json.dumps(review, indent=2, ensure_ascii=False) if args.json
                  else f"{review['id']}  {review['title']}")
            return 0
        if args.command == "pending":
            found = pending(clone_folders(args.clones), args.prepare, args.model)
            if args.json:
                print(json.dumps(found, indent=2, ensure_ascii=False))
            else:
                for p in found:
                    print(f"{p['status']:12}  {p['repo']}#{p['number']}  {p['title']}  ({p['author']})")
                    print(f"{'':12}  {p['url']}")
                    if p["error"]:
                        print(f"{'':12}  {p['error']}")
                if not found:
                    print("No pull request waits for your review.")
            return 1 if any(p["error"] for p in found) else 0
        if args.command == "list":
            found = reviews.saved()
            if args.json:
                print(json.dumps(found, indent=2, ensure_ascii=False))
            for r in [] if args.json else found:
                where = f"{r['pr']['repo']}#{r['pr']['number']}" if r.get("pr") else Path(r["repo"]).name
                print(f"{r['id']}  {r['created'][:16]}  {where}  {r['title']}")
            return 0
        if args.command == "open":
            review = reviews.find(args.review)
            editor = shutil.which(args.editor)
            if not editor:
                raise ValueError(f"VS Code's `{args.editor}` command was not found")
            subprocess.run([editor, "--new-window", review["workspace"]], check=True)
            print(f"Opened {review['title']}")
            return 0
        if args.command == "delete":
            review = next((r for r in reviews.saved() if r["id"] == args.review), None)
            if not review:
                raise ValueError(f"There is no saved review {args.review}")
            reviews.delete(review)
            print(f"Deleted {review['title']}")
            return 0
        repo = Repo(args.repo)
        if args.command == "ask":
            review = json.loads(Path(args.file).read_text(encoding="utf-8"))
            change = next((c for c in review["changes"] if c["id"] == args.change), None)
            if not change:
                raise ValueError(f"{args.file} has no change {args.change}")
            ids = {p["id"] for p in change["parts"]}
            parts = [p for p in review["parts"] if p["id"] in ids]
            paths = {p["path"] for p in parts}
            paths |= {f["old_path"] for f in review["files"] if f["new_path"] in paths and f["old_path"]}
            diff = repo.diff(review["base"], review["head"], sorted(paths)) if paths else ""
            # The repository may have another version checked out than the one under review.
            prompt = build_question(change, [c["title"] for c in review["changes"]], parts, diff, sys.stdin.read())
            with repo.checkout(review["head"]) as tree:
                print(ask_text(prompt, tree, args.model))
            return 0
        analysis = Analysis(repo, args.base, args.head, merge_base=not args.exact_base)
        if args.list:
            for t in analysis.targets():
                print(f"{t['change']:8}  {t['kind']:8}  {t['path']}:{t['start']}  {t['name']}")
            return 0
        note = lambda text: print(text, file=sys.stderr)
        if args.answer:
            saved = json.loads(args.answer.read_text(encoding="utf-8"))
            review = analysis.run(lambda prompt: saved, note)
        elif not analysis.parts:
            review = analysis.run(lambda prompt: {"changes": []})
        else:
            with repo.checkout(analysis.head) as tree:
                review = analysis.run(lambda prompt: ask(prompt, tree, args.model), note)
        Path(args.output).write_text(json.dumps(review, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Wrote {args.output}", file=sys.stderr)
        return 0
    except (GitError, github.GitHubError, ClaudeError, OSError, ValueError,
            subprocess.CalledProcessError) as error:
        print(f"review-tool: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
