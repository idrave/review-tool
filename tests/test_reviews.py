import json
import subprocess
from pathlib import Path

import pytest

from review_tool import cli, github, reviews
from review_tool.git import Repo


def git(path, *args):
    done = subprocess.run(["git", "-C", path, "-c", "user.name=t", "-c", "user.email=t@example.com",
                           "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)
    return done.stdout.decode().strip()


@pytest.fixture
def setup(tmp_path, monkeypatch):
    """A repository with a pull request, a clone of it that lacks the request, and a fake GitHub."""
    server = tmp_path / "server"
    server.mkdir()
    git(server, "init", "-q", "-b", "main")
    (server / "a.py").write_text("def a():\n    return 1\n")
    git(server, "add", ".")
    git(server, "commit", "-qm", "one")
    clones = tmp_path / "clones"
    clones.mkdir()
    git(tmp_path, "clone", "-q", str(server), str(clones / "app"))
    git(clones / "app", "config", f"url.{server}.insteadOf", "https://github.com/acme/app")
    git(clones / "app", "remote", "set-url", "origin", "https://github.com/acme/app")
    git(server, "checkout", "-q", "-b", "fix")

    def push(text):
        (server / "a.py").write_text(text)
        git(server, "commit", "-qam", "change")
        git(server, "update-ref", "refs/pull/7/head", "HEAD")

    push("def a():\n    return 2\n")
    monkeypatch.setenv("REVIEW_TOOL_HOME", str(tmp_path / "home"))
    # insteadOf also changes what `remote get-url` prints, so give the real address.
    monkeypatch.setattr(github, "remotes", lambda repo: {("github.com", "acme/app"): "origin"}
                        if repo.path.resolve() == (clones / "app").resolve() else {})

    def node():
        return {
            "number": 7, "title": "Return two", "url": "https://github.com/acme/app/pull/7",
            "isDraft": False, "updatedAt": "2026-01-01T00:00:00Z", "author": {"login": "sam"},
            "repository": {"nameWithOwner": "acme/app"}, "baseRefName": "main",
            "baseRefOid": git(server, "rev-parse", "main"), "headRefName": "fix",
            "headRefOid": git(server, "rev-parse", "refs/pull/7/head"),
        }

    calls = []

    def gh(*args):
        calls.append(args)
        if "search(" in " ".join(args):
            return {"search": {"nodes": [node()]}}
        return {"repository": {"pullRequest": node()}}

    monkeypatch.setattr(github, "_gh", gh)
    asked = []
    monkeypatch.setattr(cli, "ask", lambda prompt, tree, model: asked.append(
        (tree / "a.py").read_text()) or {"changes": []})
    return {"clones": clones, "app": clones / "app", "push": push, "asked": asked, "calls": calls}


def test_prepare_a_pull_request_by_number(setup, capsys):
    app = setup["app"]
    before = git(app, "for-each-ref")
    assert cli.main(["prepare", "7", "-C", str(app), "--json"]) == 0
    review = json.loads(capsys.readouterr().out)
    assert setup["asked"] == ["def a():\n    return 2\n"]
    assert (review["title"], review["branch"], review["pr"]["number"]) == ("Return two", "fix", 7)
    assert review["repo"] == str(app)
    folder = Path(review["workspace"]).parent
    assert (folder / "tree/a.py").read_text() == "def a():\n    return 2\n"
    assert json.loads((folder / "review.json").read_text())["unexplained"] == ["p1"]
    assert git(app, "for-each-ref") == before and git(app, "status", "--short") == ""


def test_the_same_version_is_prepared_once(setup, capsys):
    link = "https://github.com/acme/app/pull/7/files"
    run = lambda *more: cli.main(["prepare", link, "-C", str(setup["app"]), *more])
    assert run() == run() == 0
    assert len(setup["asked"]) == 1
    assert cli.main(["prepare", link, "-C", "/nowhere"]) == 0  # no clone is needed for it now
    run("--again")
    setup["push"]("def a():\n    return 3\n")
    run()
    assert len(setup["asked"]) == 3
    assert reviews.find(link)["head"] == reviews.saved()[0]["head"] == reviews.find("7")["head"]


def test_pending(setup, capsys):
    def run():
        assert cli.main(["pending", "--json"]) == 0
        return json.loads(capsys.readouterr().out)[0]
    found = run()
    assert (found["status"], found["repo"], found["workspace"]) == ("not prepared", "acme/app", None)
    cli.main(["prepare", found["url"], "-C", str(setup["app"])])
    capsys.readouterr()
    found = run()
    assert found["status"] == "ready" and Path(found["workspace"]).exists()
    setup["push"]("def a():\n    return 3\n")
    assert run()["status"] == "outdated"


def test_a_failure_leaves_nothing_behind(setup, monkeypatch, capsys):
    def fail(prompt, tree, model):
        raise cli.ClaudeError("Not signed in")
    monkeypatch.setattr(cli, "ask", fail)
    link = "https://github.com/acme/app/pull/7"
    assert cli.main(["prepare", link, "-C", str(setup["app"])]) == 1
    assert "Not signed in" in capsys.readouterr().err
    assert reviews.saved() == [] and list(reviews.root().iterdir()) == []
    assert len(git(setup["app"], "worktree", "list").splitlines()) == 1
    git(setup["clones"], "init", "-q", "other")
    assert cli.main(["prepare", link, "-C", str(setup["clones"] / "other")]) == 1
    assert "is not a clone of acme/app" in capsys.readouterr().err


def test_open_and_delete(setup, monkeypatch, tmp_path, capsys):
    cli.main(["prepare", "7", "-C", str(setup["app"])])
    review = reviews.saved()[0]
    editor = tmp_path / "editor"
    editor.write_text(f'#!/bin/sh\necho "$@" > {tmp_path}/opened\n')
    editor.chmod(0o755)
    assert cli.main(["open", "acme/app#7", "--editor", str(editor)]) == 0
    assert (tmp_path / "opened").read_text() == f"--new-window {review['workspace']}\n"
    assert cli.main(["open", "8", "--editor", str(editor)]) == 1
    assert cli.main(["delete", "7"]) == 1  # only by id, as a number can mean several
    assert cli.main(["delete", review["id"]]) == 0
    assert reviews.saved() == [] and len(git(setup["app"], "worktree", "list").splitlines()) == 1


def test_prepare_two_refs(setup):
    app = setup["app"]
    git(app, "checkout", "-q", "-b", "mine")
    (app / "a.py").write_text("def a():\n    return 5\n")
    git(app, "commit", "-qam", "five")
    assert cli.main(["prepare", "main", "mine", "-C", str(app)]) == 0
    assert (reviews.saved()[0]["branch"], reviews.saved()[0]["pr"]) == ("mine", None)
    assert cli.main(["prepare", "HEAD^", "HEAD", "-C", str(app)]) == 0
    assert reviews.saved()[0]["branch"] == ""


@pytest.mark.parametrize("url", [
    "https://github.com/acme/app", "https://github.com/acme/app.git", "git@github.com:acme/app.git",
    "ssh://git@github.com/acme/app", "ssh://git@github.com:22/acme/app.git", "https://me@github.com/acme/app/",
])
def test_remote_addresses(tmp_path, url):
    git(tmp_path, "init", "-q")
    git(tmp_path, "remote", "add", "origin", url)
    assert github.remotes(Repo(tmp_path)) == {("github.com", "acme/app"): "origin"}
