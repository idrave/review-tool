import argparse
import json
import sys
from pathlib import Path

from .analysis import Analysis
from .claude import ClaudeError, ask, ask_text, build_question
from .git import GitError, Repo
from .report import render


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

    question = commands.add_parser("ask", help="ask about one part of a review; the question is read from stdin")
    question.add_argument("file", help="the review.json")
    question.add_argument("symbol", help="the id of the function or class in it, such as s1")
    question.add_argument("-C", "--repo", default=".", help="the repository (default: here)")
    question.add_argument("--model", help="the Claude model to use")

    show = commands.add_parser("show", help="print a review.json as text")
    show.add_argument("file", nargs="?", default="review.json")
    args = parser.parse_args(argv)

    try:
        if args.command == "show":
            print(render(json.loads(Path(args.file).read_text(encoding="utf-8"))))
            return 0
        repo = Repo(args.repo)
        if args.command == "ask":
            review = json.loads(Path(args.file).read_text(encoding="utf-8"))
            symbol = next((s for s in review["symbols"] if s["id"] == args.symbol), None)
            if not symbol:
                raise ValueError(f"{args.file} has no symbol {args.symbol}")
            file = next((f for f in review["files"] if symbol["path"] in (f["new_path"], f["old_path"])), {})
            paths = sorted({symbol["path"], *filter(None, (file.get("old_path"), file.get("new_path")))})
            diff = repo.diff(review["base"], review["head"], paths)
            # The repository may have another version checked out than the one under review.
            prompt = build_question(symbol, diff, sys.stdin.read())
            with repo.checkout(review["head"]) as tree:
                print(ask_text(prompt, tree, args.model))
            return 0
        analysis = Analysis(repo, args.base, args.head, merge_base=not args.exact_base)
        if args.list:
            for t in analysis.targets():
                print(f"{t['id']}  {t['change']:8}  {t['kind']:8}  {t['path']}:{t['start']}  {t['name']}")
            return 0
        note = lambda text: print(text, file=sys.stderr)
        if args.answer:
            saved = json.loads(args.answer.read_text(encoding="utf-8"))
            review = analysis.run(lambda prompt: saved, note)
        elif not analysis.changes:
            review = analysis.run(lambda prompt: {"symbols": []})
        else:
            with repo.checkout(analysis.head) as tree:
                review = analysis.run(lambda prompt: ask(prompt, tree, args.model), note)
        Path(args.output).write_text(json.dumps(review, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"Wrote {args.output}", file=sys.stderr)
        return 0
    except (GitError, ClaudeError, OSError, ValueError) as error:
        print(f"review-tool: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
