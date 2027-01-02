"""Saved reviews: an analysis with a checkout of the change, ready to open in VS Code.

Each one is a folder with review.json, meta.json, the checkout in tree/, and a workspace
file. The VS Code extension reads the same folders and keeps the notes there.
"""

import json
import os
import shutil
import tempfile
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path

from .analysis import Analysis
from .git import GitError, Repo
from .github import PullRequest, split_url

WORKSPACE = "review.code-workspace"


def root() -> Path:
    # The extension works this out in the same way, so keep the two in step.
    home = os.environ.get("REVIEW_TOOL_HOME") or Path.home() / ".local/share/review-tool"
    return Path(home) / "reviews"


def _load(folder: Path) -> dict | None:
    try:
        meta = json.loads((folder / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None  # still being prepared, or not a review
    return {"id": folder.name, "workspace": str(folder / WORKSPACE), **meta}


def saved() -> list[dict]:
    """All saved reviews, the newest first."""
    folders = root().iterdir() if root().is_dir() else []
    found = [r for f in folders if (r := _load(f))]
    return sorted(found, key=lambda r: r["created"], reverse=True)


def of_pull_request(url: str) -> list[dict]:
    place = split_url(url)
    return [r for r in saved() if r.get("pr") and split_url(r["pr"]["url"]) == place]


def find(target: str) -> dict:
    """A saved review by its id, or the newest one of a pull request."""
    name = target.lstrip("#")
    if split_url(target):
        found = of_pull_request(target)
    else:
        found = [r for r in saved() if r["id"] == target or (pr := r.get("pr")) and (
            str(pr["number"]) == name or f"{pr['repo']}#{pr['number']}".lower() == target.lower())]
    if not found:
        raise ValueError(f"There is no saved review of {target}. Prepare it first.")
    if len({(r["pr"] or {}).get("url", r["id"]) for r in found}) > 1:
        which = ", ".join(sorted({r["pr"]["url"] for r in found}))
        raise ValueError(f"{target} could be any of these. Give the link: {which}")
    return found[0]


def create(repo: Repo, base: str, head: str, ask: Callable[[str, Path], dict], *,
           pr: PullRequest | None = None, branch: str = "",
           progress: Callable[[str], None] = lambda _: None) -> dict:
    """Analyse a change and save it as a review."""
    analysis = Analysis(repo, base, head)
    top = Path(repo.run("rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip())
    home = top.parent if top.name == ".git" else top
    root().mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="r-", dir=root()))
    tree = folder / "tree"
    try:
        repo.run("worktree", "add", "--detach", "--quiet", str(tree), analysis.head)
        analysed = analysis.run(lambda prompt: ask(prompt, tree), progress)
        title = pr.title if pr else repo.run("log", "-1", "--format=%s", analysis.head).decode().strip()
        name = home.name.removesuffix(".git")
        write = lambda name, value: (folder / name).write_text(
            json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        write("review.json", analysed)
        # The settings are for this review's window only. The notes have a list of their own,
        # so VS Code's comments panel need not open for them.
        write(WORKSPACE, {
            "folders": [{"path": "tree", "name": f"{name} #{pr.number}" if pr else name}],
            "settings": {"comments.openView": "never"},
        })
        # Last, because a folder counts as a review once it has this.
        write("meta.json", {
            "repo": str(repo.path.resolve() if (repo.path / ".git").is_dir() else home),
            "title": title,
            "branch": pr.branch if pr else branch,
            "head": analysis.head,
            "created": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "pr": pr.as_dict() if pr else None,
        })
    except BaseException:  # also when it is interrupted
        _remove(repo, folder)
        raise
    review = _load(folder)
    assert review is not None  # it was just written
    return review


def _remove(repo: Repo, folder: Path) -> None:
    try:
        repo.run("worktree", "remove", "--force", str(folder / "tree"))
    except (GitError, OSError):
        pass
    shutil.rmtree(folder, ignore_errors=True)


def delete(review: dict) -> None:
    _remove(Repo(review["repo"]), root() / review["id"])
