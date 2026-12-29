import io
import json
import subprocess

import pytest

from review_tool import analysis as analysis_module
from review_tool import claude, cli
from review_tool.analysis import Analysis, find_line
from review_tool.cli import main
from review_tool.git import GitError, Repo
from review_tool.report import render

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
        "owner": "half", "on_violation": "Raises ValueError.", "path": "half.py", "side": "new", "line": "if n < 0:",
        "tests": [{"path": "test_half.py", "name": "test_negative", "lines": ["with raises(ValueError):"]}],
        **changes,
    }
    # Most of these tests need only one case.
    tests = condition.pop("tests")
    condition.setdefault("cases", [{"text": "ValueError is raised", "weak": "", "tests": tests}])
    return {"changes": [{
        "title": "Negative numbers are refused", "summary": "Halves n.", "conditions": [condition],
        "untested": "", "parts": [{"id": "p1", "note": "Checks n."}], "hard_parts": [],
    }]}


def check(repo, **changes):
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: answer(**changes))
    return review["changes"][0]["conditions"][0]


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


def test_coverage_is_counted_from_the_cases(repo):
    good = {"path": "test_half.py", "name": "test_negative", "lines": ["with raises(ValueError):"]}
    case = lambda text, tests=(), weak="": {"text": text, "weak": weak, "tests": list(tests)}
    covered = lambda *cases: check(repo, cases=list(cases))
    assert covered(case("a", [good]), case("b", [good]))["coverage"] == "full"
    found = covered(case("a", [good]), case("b."), case("c", [good], "any error passes"))
    assert found["coverage"] == "partial"
    assert [c["checked"] for c in found["cases"]] == ["full", "none", "partial"]
    assert found["missing"] == "Not tested: b. Weakly tested: c (any error passes)."
    assert len(found["tests"]) == 1  # one test for two cases is one test
    assert covered(case("a", [good], "any error passes"))["coverage"] == "partial"
    assert covered(case("a"), case("b", weak="x"))["coverage"] == "none"
    assert covered()["coverage"] == "none"
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda p: answer(cases=[case("a", [good]), case("b")]))
    assert "[x] a\n" in render(review) and "[ ] b\n" in render(review)


def test_a_definition_wins_over_a_mention(repo):
    path = repo.path / "test_half.py"
    path.write_text("# see test_negative\n" + TEST)
    repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
             "commit", "-qam", "three")
    review = Analysis(repo, "HEAD^^", "HEAD").run(lambda prompt: answer())
    assert review["changes"][0]["conditions"][0]["tests"][0]["line"] == 5


def test_a_line_outside_the_function_is_not_located(repo):
    assert check(repo, line="import os")["line"] is None


def test_code_that_is_in_no_change_is_reported(repo):
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: {"changes": []})
    assert review["unexplained"] == ["p1", "p2", "p3", "p4"]
    assert review["parts"][0] == {"id": "p1", "path": "half.py", "kind": "code", "symbol": "half",
                                  "old": None, "new": [2, 3], "what": ""}
    assert [(p["path"], p["kind"], p["symbol"]) for p in review["parts"][1:]] == [
        ("notes.txt", "other", ""), ("test_half.py", "test", "test_half"),
        ("test_half.py", "test", "test_negative")]
    assert review["not_analysed"] == []
    assert "put in no change:\n    half.py:2-3  half" in render(review)
    assert Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: answer())["unexplained"] == ["p2", "p3", "p4"]


def test_changes_in_behaviour_come_first(repo):
    both = answer()["changes"]
    both.insert(0, {**both[0], "title": "Tidying", "conditions": [], "parts": [{"id": "p9", "note": ""}]})
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: {"changes": both})
    assert [(c["id"], c["title"]) for c in review["changes"]] == [
        ("c1", "Negative numbers are refused"), ("c2", "Tidying")]
    assert review["changes"][1]["parts"] == []  # there is no p9


def test_new_code_is_split_at_its_functions(repo):
    (repo.path / "new.py").write_text("import os\n\ndef a():\n    pass\n\ndef b():\n    pass\n")
    (repo.path / "half.py").unlink()
    repo.run("add", "-A")
    repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
             "commit", "-qm", "more")
    parts = Analysis(repo, "HEAD^", "HEAD").parts
    assert [(p["path"], p["symbol"], p["old"], p["new"]) for p in parts] == [
        ("half.py", "half", [1, 4], None), ("new.py", "", None, [1, 2]),
        ("new.py", "a", None, [3, 5]), ("new.py", "b", None, [6, 7])]


def test_prompt_has_the_symbol_the_change_and_its_tests(repo):
    prompts = []
    Analysis(repo, "HEAD^", "HEAD").run(lambda p: prompts.append(p) or answer())
    assert '"id": "p1"' in prompts[0]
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
    fake_claude(monkeypatch, {"structured_output": {"changes": []}}, seen)
    assert claude.ask("hi", tmp_path)["changes"] == []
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
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: answer())
    file = tmp_path / "review.json"
    file.write_text(json.dumps(review))
    asked = []
    monkeypatch.setattr(cli, "ask_text", lambda prompt, tree, model: asked.append(
        prompt + (tree / "half.py").read_text()) or "Because.")
    repo.run("checkout", "-q", "HEAD^")  # the user may be on another version
    monkeypatch.setattr("sys.stdin", io.StringIO("Why this?"))
    assert cli.main(["ask", str(file), "c1", "-C", str(repo.path)]) == 0
    assert asked[0].endswith(NEW)
    assert capsys.readouterr().out == "Because.\n"
    assert "Why this?" in asked[0] and "@@" in asked[0] and "n is not negative." in asked[0]
    assert cli.main(["ask", str(file), "c99", "-C", str(repo.path)]) == 1


def test_internal_code_gets_no_conditions(repo):
    analysis = Analysis(repo, "HEAD^", "HEAD")
    analysis.known.update({"half": True, "a::b::open": False, "a::b::shut": True})
    change = analysis.run(lambda prompt: answer())["changes"][0]
    assert change["summary"] and change["conditions"] == []
    assert analysis._is_internal("b::shut") and not analysis._is_internal("b::open")
    assert not analysis._is_internal("not_in_the_diff")


def test_a_repeated_line_is_found_in_the_function_it_is_about(repo):
    path = repo.path / "half.py"
    path.write_text(NEW + "\ndef a(n):\n    return n\n\ndef b(n):\n    return n\n")
    repo.run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false",
             "commit", "-qam", "more")
    line = lambda owner: Analysis(repo, "HEAD^^", "HEAD").run(
        lambda prompt: answer(owner=owner, line="return n"))["changes"][0]["conditions"][0]["line"]
    assert (line("a"), line("b()"), line("Alias::b"), line("elsewhere")) == (7, 10, 10, None)


def test_the_first_condition_follows_from_nothing(repo):
    reply = answer(follows=True, kind="postcondition")
    reply["changes"][0]["conditions"] *= 2
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: reply)
    assert [c["follows"] for c in review["changes"][0]["conditions"]] == [False, True]
    reply["changes"][0]["conditions"] = answer(follows=True)["changes"][0]["conditions"] * 2
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: reply)
    assert not review["changes"][0]["conditions"][1]["follows"]  # it is a precondition


def test_a_possible_bug_stays_with_the_condition_that_it_breaks(repo):
    reply = answer()
    change = reply["changes"][0]
    change["conditions"].insert(0, {**change["conditions"][0], "owner": "hidden"})
    problem = {"condition": 2, "path": "half.py", "line": "if n < 0:", "trigger": "n is NaN.", "effect": "No error."}
    change["problems"] = [problem, {**problem, "condition": 1}, {**problem, "condition": 0, "line": "nowhere"}]
    analysis = Analysis(repo, "HEAD^", "HEAD")
    analysis.known["hidden"] = True  # so its condition is left out, and the other moves up
    review = analysis.run(lambda prompt: reply)
    assert [(p["condition"], p["line"]) for p in review["changes"][0]["problems"]] == [(0, 2), (None, 2), (None, None)]
    text = render(review)
    assert text.count("POSSIBLE BUG: No error.") == 3 and "half.py:2: n is NaN." in text


def test_a_bug_on_an_unchanged_line_is_found_in_the_function_that_changed(repo):
    path = repo.path / "half.py"
    path.write_text("def a(n):\n    if n:\n        return 1\n\ndef b(n):\n    if n:\n        return 2\n")
    commit = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qam", "x"]
    repo.run(*commit)
    path.write_text(path.read_text().replace("return 2", "return 3"))
    repo.run(*commit)
    reply = answer()
    problem = {"condition": 0, "path": "half.py", "line": "if n:", "trigger": "", "effect": ""}
    reply["changes"][0]["problems"] = [problem]
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda prompt: reply)
    assert review["changes"][0]["problems"][0]["line"] == 6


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
        lambda prompt: answer(line="if n > 9:"))["changes"][0]["conditions"][0]["line"]
    assert line("HEAD^^") == 7
    path.write_text(path.read_text() + "    if n > 9:\n        pass\n")
    commit()
    assert line("HEAD^^^") is None


def test_every_changed_line_and_file_is_in_a_part(repo):
    path, run = repo.path, repo.run
    commit = lambda: (run("add", "-A"), run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c",
                                            "commit.gpgsign=false", "commit", "-qm", "more"))
    (path / "logo.png").write_bytes(b"\0\1")
    (path / "run.sh").write_text("echo\n")
    (path / "move.txt").write_text("a long enough line to be found again\n" * 5)
    (path / "gone.toml").write_text("x = 1\n")
    (path / "page.md").write_text("one\n\ftwo\nthree\n")
    commit()
    (path / "logo.png").write_bytes(b"\0\2")
    (path / "run.sh").chmod(0o755)
    (path / "move.txt").rename(path / "moved.txt")
    (path / "gone.toml").unlink()
    (path / "page.md").write_text("one\n\ftwo\n3\n")
    (path / "empty.txt").write_text("")
    (path / "big.lock").write_text("x\n" * 500)
    (path / "half.py").write_text("LIMIT = 3\n" + NEW)
    commit()
    prompts = []
    analysis = Analysis(repo, "HEAD^", "HEAD")
    review = analysis.run(lambda p: prompts.append(p) or {"changes": []})
    assert {p["path"]: p["what"] or (p["old"], p["new"]) for p in review["parts"]} == {
        "logo.png": "binary, changed", "run.sh": "mode 100644 to 100755",
        "moved.txt": "renamed from move.txt", "gone.toml": ([1, 1], None),
        "page.md": ([3, 3], [3, 3]), "empty.txt": "empty file, added",
        "big.lock": (None, [1, 500]), "half.py": (None, [1, 1])}
    assert review["unexplained"] == [p["id"] for p in review["parts"]]
    assert review["not_analysed"] == ["big.lock"] and "big.lock" not in prompts[0]
    assert "logo.png  (binary, changed)" in render(review)
    # The parts add up to what git counts.
    counts = [l.split("\t") for l in run("diff", "--numstat", "HEAD^", "HEAD").decode().splitlines()]
    lines = lambda side: sum(p[side][1] - p[side][0] + 1 for p in review["parts"] if p[side])
    assert lines("new") == sum(int(c[0]) for c in counts if c[0] != "-")
    assert lines("old") == sum(int(c[1]) for c in counts if c[1] != "-")


def test_a_missing_line_stops_the_analysis(repo, monkeypatch):
    parts = Analysis._parts
    monkeypatch.setattr(Analysis, "_parts", lambda *a: [
        {**p, "new": p["new"] and [p["new"][0] + 1, p["new"][1]]} for p in parts(*a)])
    with pytest.raises(ValueError, match="notes.txt.*bug in review-tool"):
        Analysis(repo, "HEAD^", "HEAD")


def test_odd_files_do_not_fail_the_check(repo):
    path, run = repo.path, repo.run
    commit = lambda: (run("add", "-A"), run("-c", "user.name=t", "-c", "user.email=t@example.com", "-c",
                                            "commit.gpgsign=false", "commit", "-qm", "more"))
    for name in ("a*.txt", "ab.txt", "[i].py", "i.py", "tab\there.md", "ñ.md", "folder", "link", "to_file"):
        (path / name).write_text("x = 1\ny = 2\n")
    (path / "crlf.txt").write_bytes(b"a\r\nb\r\n")
    (path / "latin.txt").write_bytes(b"\xe9\nb\n")
    commit()
    for name in ("a*.txt", "ab.txt", "[i].py", "i.py", "tab\there.md", "ñ.md"):
        (path / name).write_text("x = 1\ny = 3")
    (path / "folder").unlink()
    (path / "folder").mkdir()
    (path / "folder" / "inside.py").write_text("z = 1\n")
    (path / "link").unlink()
    (path / "link").symlink_to("i.py")
    (path / "crlf.txt").write_bytes(b"a\nb\r\n")
    (path / "latin.txt").write_bytes(b"\xe9\nc\n")
    commit()
    review = Analysis(repo, "HEAD^", "HEAD").run(lambda p: {"changes": []})
    assert {p["path"] for p in review["parts"]} == {f["new_path"] or f["old_path"] for f in review["files"]}


SERVER = "def _stop(request):\n    return 1\n"


@pytest.fixture
def service(repo):
    """A second change, to a process: its definition, private handler, stubs and a test script."""
    (repo.path / "Stop.srv").write_text("---\n")
    (repo.path / "server.py").write_text(SERVER)
    commit = ("-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm")
    repo.run("add", "-A")
    repo.run(*commit, "server")
    (repo.path / "Stop.srv").write_text("---\nint32 code\n")
    (repo.path / "server.py").write_text(SERVER.replace("1", "2"))
    (repo.path / "stop_pb2.py").write_text("# Generated by the protocol buffer compiler.  DO NOT EDIT!\nX = 1\n")
    (repo.path / "e2e").mkdir()
    (repo.path / "e2e" / "stop.sh").write_text("start_server\ncall stop | grep 2\n")
    repo.run("add", "-A")
    repo.run(*commit, "stop")
    return repo


def of_service(service, level="component", through="start_server", **changes):
    given = {"level": "process", "owner": "service ~/stop", "clients": "They have to be rebuilt.",
             "path": "server.py", "line": "return 2",
             "tests": [{"path": "e2e/stop.sh", "name": "stop.sh", "lines": ["call stop | grep 2"],
                        "level": level, "through": {"path": "e2e/stop.sh", "line": through}}], **changes}
    seen = []
    review = Analysis(service, "HEAD^", "HEAD").run(lambda prompt: seen.append(prompt) or answer(**given))
    return review, review["changes"][0]["conditions"], seen[0]


def test_a_process_condition_is_kept_although_its_handler_is_private(service):
    review, [found], prompt = of_service(service)
    assert (found["owner"], found["line"], found["clients"]) == ("service ~/stop", 2, "They have to be rebuilt.")
    assert found["tests"][0]["found"] and found["tests"][0]["level"] == "component"
    assert "NO COMPONENT TEST" not in render(review)
    assert "Stop.Response.code" in prompt
    assert review["interfaces"][0]["elements"][0]["name"] == "Stop.Response.code"
    assert "added field Stop.Response.code: int32 code" in render(review)


def test_a_code_condition_of_private_code_is_still_dropped(service):
    given = answer(owner="_stop", level="code", path="server.py", line="return 2")
    review = Analysis(service, "HEAD^", "HEAD").run(lambda prompt: given)
    assert review["changes"][0]["conditions"] == []


def test_generated_code_is_listed_but_not_sent(service):
    review, _, prompt = of_service(service)
    assert review["not_analysed"] == ["stop_pb2.py"]
    assert "X = 1" not in prompt
    [part] = [p for p in review["parts"] if p["path"] == "stop_pb2.py"]
    assert part["kind"] == "generated" and part["id"] in review["unexplained"]
    assert "Generated code:\n    stop_pb2.py" in render(review)


@pytest.mark.parametrize("level, through, expected", [
    ("unit", "", "unit"), ("component", "invented()", "unconfirmed")])
def test_only_a_confirmed_call_as_a_client_counts_as_more_than_a_unit_test(service, level, through, expected):
    review, [found], _ = of_service(service, level, through)
    assert found["tests"][0]["level"] == expected
    assert "NO COMPONENT TEST" in render(review)


def test_parts_of_a_definition_are_named_by_what_they_are_in(service):
    parts = Analysis(service, "HEAD^", "HEAD").parts
    assert [(p["symbol"], p["kind"]) for p in parts if p["path"] == "Stop.srv"] == [("Stop.Response", "code")]


def test_a_topic_has_guarantees(repo):
    review = Analysis(repo, "HEAD^", "HEAD").run(
        lambda prompt: answer(kind="guarantee", owner="topic ~/state", level="process"))
    assert "guarantee of topic ~/state, added" in render(review)


@pytest.mark.parametrize("workflow", claude.WORKFLOWS)
def test_each_workflow_gives_the_same_review(repo, monkeypatch, tmp_path, workflow):
    whole = answer()["changes"][0]
    problem = {"condition": 1, "path": "half.py", "line": "if n < 0:", "trigger": "", "effect": "Bad."}
    prompts = []

    def run(prompt, tree, model, timeout, *options, keep):
        prompts.append(prompt)
        schema = json.loads(options[options.index("--json-schema") + 1])["properties"]
        if "--resume" in options:
            assert options[options.index("--resume") + 1] == "s1"
            schema = {"tests"} if "- cases:" in prompt else {"reading"}
        full = {**whole, "problems": [problem]}
        if "changes" in schema:  # the first step
            wanted = schema["changes"]["items"]["properties"]
            change = {k: v for k, v in full.items() if k in wanted}
            fields = wanted["conditions"]["items"]["properties"]
            change["conditions"] = [{k: v for k, v in c.items() if k in fields} for c in whole["conditions"]]
            reply = {"changes": [change]}
        else:
            reply = {}
            if "tests" in schema:
                reply["tests"] = [{"change": 1, "untested": "", "conditions": [
                    {"condition": 1, "cases": whole["conditions"][0]["cases"]}, {"condition": 9, "cases": []}]}]
            if "reading" in schema:
                reply["reading"] = [{"change": 1, "problems": [problem], "hard_parts": []}]
        return {"structured_output": reply, "num_turns": 2, "session_id": f"s{len(prompts)}"}

    analysis = Analysis(repo, "HEAD^", "HEAD")
    monkeypatch.setattr(claude, "_run", run)
    review = analysis.run(lambda prompt: claude.ask(prompt, tmp_path, workflow=workflow))
    change = review["changes"][0]
    assert change["conditions"][0]["coverage"] == "full" and change["problems"][0]["condition"] == 0
    assert [u["step"] for u in review["usage"]] == claude.WORKFLOWS[workflow] or len(review["usage"]) == 3
    if workflow != "continued":
        assert all("+    if n < 0:" in p for p in prompts)
        assert all('"condition": 1' in p for p in prompts[1:])


def test_a_condition_that_the_tests_step_skipped_is_not_called_untested(repo):
    found = check(repo, cases=None)
    assert found["coverage"] == "unconfirmed" and "did not say" in found["missing"]


def test_a_conversation_leaves_nothing_behind(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    mine, other = tmp_path / "projects" / "a", tmp_path / "projects" / "b"
    for folder, name in ((mine, "s1"), (other, "s1"), (other, "s2")):
        (folder / name / "tool-results").mkdir(parents=True)
        (folder / f"{name}.jsonl").write_text("x")
    claude._forget("s1")
    assert not mine.exists()
    assert sorted(p.name for p in other.iterdir()) == ["s2", "s2.jsonl"]
