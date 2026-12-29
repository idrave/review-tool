import io
import json
import subprocess

import pytest

from review_tool import analysis as analysis_module
from review_tool import claude, cli
from review_tool.analysis import Analysis, find_line
from review_tool.cli import main
from review_tool.git import GitError, Repo

OLD = "def half(n):\n    return n // 2\n"
NEW = "def half(n):\n    if n < 0:\n        raise ValueError(n)\n    return n // 2\n"
TEST = "def test_half():\n    assert half(4) == 2\n\ndef test_negative():\n    with raises(ValueError):\n        half(-1)\n"


@pytest.fixture
def repo(tmp_path):
    def git(*args):
        subprocess.run(["git", "-C", tmp_path, "-c", "user.name=t", "-c", "user.email=t@example.com",
                        "-c", "commit.gpgsign=false", *args], check=True, capture_output=True)
    git("init", "-q")
    (tmp_path / "half.py").write_text(OLD)
    git("add", ".")
    git("commit", "-qm", "one")
    (tmp_path / "half.py").write_text(NEW)
    (tmp_path / "test_half.py").write_text(TEST)
    (tmp_path / "notes.txt").write_text("hello\n")
    git("add", ".")
    git("commit", "-qm", "two")
    return Repo(tmp_path)


def answer(**changes):
    condition = {
        "kind": "precondition", "change": "added", "text": "n is not negative.", "before": "",
        "on_violation": "Raises ValueError.", "side": "new", "line": "if n < 0:",
        "tests": [{"path": "test_half.py", "name": "test_negative", "lines": ["with raises(ValueError):"]}],
        "coverage": "full", "missing": "", **changes,
    }
    return {"symbols": [{"id": "s1", "summary": "Halves n.", "conditions": [condition], "hard_parts": []}]}


def check(repo, **changes):
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: answer(**changes))
    return review["symbols"][0]["conditions"][0]


def test_cited_lines_are_located(repo):
    found = check(repo)
    assert found["line"] == 2
    assert found["coverage"] == "full"
    assert found["tests"][0]["line"] == 4
    assert found["tests"][0]["lines"] == [{"text": "with raises(ValueError):", "line": 5}]


@pytest.mark.parametrize("test", [
    {"path": "test_half.py", "name": "test_invented", "lines": ["with raises(ValueError):"]},
    {"path": "test_half.py", "name": "test_negative", "lines": ["assert half(-1) is None"]},
    {"path": "test_half.py", "name": "test_negative", "lines": ["assert half(4) == 2"]},
    {"path": "test_half.py", "name": "test_neg", "lines": ["with raises(ValueError):"]},
    {"path": "test_half.py", "name": "test_negative", "lines": []},
    {"path": "../../etc/passwd", "name": "root", "lines": ["root"]},
])
def test_a_test_that_is_not_there_does_not_count(repo, test):
    found = check(repo, tests=[test])
    assert not found["tests"][0]["found"]
    assert found["coverage"] == "unconfirmed"


def test_a_definition_wins_over_a_mention(repo):
    path = repo.path / "test_half.py"
    path.write_text("# see test_negative\n" + TEST)
    repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
             "commit", "-qam", "three")
    review = Analysis(repo, "HEAD^^", "HEAD").run(lambda prompt: answer())
    assert review["symbols"][0]["conditions"][0]["tests"][0]["line"] == 5


def test_a_line_outside_the_function_is_not_located(repo):
    assert check(repo, line="import os")["line"] is None


def test_unanswered_symbols_and_other_files_are_reported(repo):
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: {"symbols": []})
    assert review["symbols"][0]["answered"] is False
    assert review["not_analysed"] == ["notes.txt"]


def test_prompt_has_the_symbol_the_change_and_its_tests(repo):
    prompts = []
    Analysis(repo, "HEAD^", "HEAD").run(lambda p: prompts.append(p) or answer())
    assert '"id": "s1"' in prompts[0]
    assert "+    if n < 0:" in prompts[0]
    assert "+def test_negative():" in prompts[0]


def test_checkout_is_removed_and_leaves_the_working_tree_alone(repo):
    with repo.checkout(repo.commit("HEAD^")) as tree:
        assert (tree / "half.py").read_text() == OLD
        assert (repo.path / "half.py").read_text() == NEW
    assert not tree.exists()
    assert repo.run("worktree", "list").decode().count("\n") == 1


def test_a_ref_is_never_read_as_an_option(repo):
    with pytest.raises(GitError):
        repo.commit("--help")


def test_find_line_ignores_spacing():
    assert find_line("a\n  b  c\n", "b c") == 2
    assert find_line("a\n", "  ") is None


def fake_claude(monkeypatch, reply, seen):
    def run(command, **options):
        seen.update(command=command, **options)
        return subprocess.CompletedProcess(command, 0, json.dumps(reply).encode(), b"")
    monkeypatch.setattr(claude.subprocess, "run", run)


def test_claude_can_only_read(monkeypatch, tmp_path):
    seen = {}
    fake_claude(monkeypatch, {"structured_output": {"symbols": []}}, seen)
    assert claude.ask("hi", tmp_path) == {"symbols": []}
    command = seen["command"]
    assert command[command.index("--tools") + 1] == "Read,Grep,Glob"
    assert {"--restricted", "--safe-mode", "--strict-mcp-config"} <= set(command)
    assert seen["cwd"] == tmp_path


@pytest.mark.parametrize("reply", [{"is_error": True, "result": "Not signed in"}, {"result": "Not signed in"}])
def test_claude_errors_are_passed_on(monkeypatch, tmp_path, reply):
    fake_claude(monkeypatch, reply, {})
    with pytest.raises(claude.ClaudeError, match="Not signed in"):
        claude.ask("hi", tmp_path)


def test_command_line(repo, tmp_path, capsys):
    saved, out = tmp_path / "answer.json", tmp_path / "review.json"
    saved.write_text(json.dumps(answer()))
    assert main(["analyse", "HEAD^", "-C", str(repo.path), "--answer", str(saved), "-o", str(out)]) == 0
    assert main(["show", str(out)]) == 0
    assert "test: test_half.py:4 test_negative (lines 5)" in capsys.readouterr().out
    assert main(["analyse", "nowhere", "-C", str(repo.path)]) == 1


def test_ask_sends_the_symbol_its_diff_and_the_question(repo, tmp_path, monkeypatch, capsys):
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: {"symbols": []})
    file = tmp_path / "review.json"
    file.write_text(json.dumps(review))
    asked = []
    monkeypatch.setattr(cli, "ask_text", lambda prompt, tree, model: asked.append(
        prompt + (tree / "half.py").read_text()) or "Because.")
    repo.run("checkout", "-q", "HEAD^")  # the user may be on another version
    monkeypatch.setattr("sys.stdin", io.StringIO("Why this?"))
    assert cli.main(["ask", str(file), "s1", "-C", str(repo.path)]) == 0
    assert asked[0].endswith(NEW)
    assert capsys.readouterr().out == "Because.\n"
    assert "Why this?" in asked[0] and "@@" in asked[0] and review["symbols"][0]["name"] in asked[0]
    assert cli.main(["ask", str(file), "s99", "-C", str(repo.path)]) == 1


def test_internal_code_gets_no_conditions(repo):
    analysis = Analysis(repo, "HEAD^", "HEAD")
    analysis.changes[0].old.internal = analysis.changes[0].new.internal = True
    symbol = analysis.run(lambda prompt: answer())["symbols"][0]
    assert symbol["internal"] and symbol["summary"] and symbol["conditions"] == []


def test_lines_of_the_next_test_do_not_count(repo):
    test = {"path": "test_half.py", "name": "test_half", "lines": ["with raises(ValueError):"]}
    found = check(repo, tests=[test])["tests"][0]
    assert found["line"] == 1 and not found["found"]


@pytest.mark.parametrize("text, end", [
    ("  def test_a(self):\n    def inner(): pass\n    x\n  async def test_b(self): y\n", 3),
    ("fn a() {\n  x\n}\npub(crate) fn b() {}\n", 3),
    ("TEST_CASE(\"a\") {\n  x\n}\nTEST_CASE(\"b\") {}\n", 3),
    ("def test_a():\n  x\n", 2),
])
def test_where_a_test_ends(text, end):
    assert analysis_module._end_of_test(text, 1) == end


def test_a_line_elsewhere_in_the_file_counts_only_if_it_is_unique(repo):
    path = repo.path / "half.py"
    commit = lambda: repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c",
                              "commit.gpgsign=false", "commit", "-qam", "more")
    path.write_text(NEW + "\ndef other(n):\n    if n > 9:\n        pass\n")
    commit()
    line = lambda base: Analysis(repo, base, "HEAD").run(
        lambda prompt: answer(line="if n > 9:"))["symbols"][0]["conditions"][0]["line"]
    assert line("HEAD^^") == 7
    path.write_text(path.read_text() + "    if n > 9:\n        pass\n")
    commit()
    assert line("HEAD^^^") is None


def test_a_condition_under_a_class_can_belong_to_a_method(repo):
    path = repo.path / "half.py"
    path.write_text("class A:\n    def f(self):\n        return 1\n")
    repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
             "commit", "-qam", "a class")
    def method(symbol, kind):
        reply = answer(kind=kind, method="g")
        reply["symbols"][0]["id"] = symbol
        found = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: reply)["symbols"]
        return next(s for s in found if s["answered"])["conditions"][0]["method"]
    ids = {t["name"]: t["id"] for t in Analysis(repo, "HEAD^", "HEAD").targets()}
    assert method(ids["A"], "postcondition") == "g"
    assert method(ids["A"], "invariant") == ""
    assert method(ids["A.f"], "postcondition") == ""
