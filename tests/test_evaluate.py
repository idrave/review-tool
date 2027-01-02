import json
import subprocess

import pytest

from review_tool import evaluate
from review_tool.claude import ClaudeError
from review_tool.evaluate import agreement, graph, judge, load_cases, measure, moved, report

BUG = {"id": "zero", "verdict": "real", "text": "Zero is refused."}
CASE = {"name": "half", "bugs": [BUG, {"id": "slow", "verdict": "false", "text": "It is slow."}]}


def condition(text, **changes):
    test = {"path": "t.py", "name": "test_half", "found": True}
    return {"kind": "postcondition", "level": "code", "change": "added", "owner": "half", "text": text, "before": "",
            "on_violation": "", "line": 1, "coverage": "full", "tests": [test], **changes}


def bug(text):
    return {"path": "half.py", "line": 1, "code": "x", "trigger": text, "effect": ""}


def answer(*conditions, bugs=(), parts=(("p1", "p2"),)):
    changes = [{"conditions": list(conditions) if n == 0 else [], "problems": [bug(b) for b in bugs] if n == 0 else [],
                "parts": [{"id": p} for p in ids]} for n, ids in enumerate(parts)]
    return {"parts": [{"id": f"p{n}", "path": "half.py", "old": None, "new": [n, n]} for n in (1, 2, 3)],
            "changes": changes, "unexplained": [], "usage": {"modelUsage": {"opus-9": {}}, "total_cost_usd": 0.5, "duration_ms": 2000}}


def same_meaning(prompt, *_):
    """A judge for which texts mean the same if they start with the same word."""
    items = [json.loads(l) for l in prompt.split("Conditions:\n")[-1].splitlines() if l.startswith("{")]
    groups: dict[str, list] = {}
    other: dict[str, list] = {}
    known = []
    for item in items:
        if item["id"][0] == "c":
            groups.setdefault(item["text"].split()[0], []).append(item["id"])
        elif "trigger" in item:
            word = item["trigger"].split()[0].lower()
            if word in {"zero", "slow"}:
                known.append({"id": item["id"], "known": [word]})
            else:
                other.setdefault(word, []).append(item["id"])
    return {"structured_output": {"conditions": list(groups.values()), "known_bugs": known, "other_bugs": list(other.values())}}


def graphs(tmp_path, *answers, ask=same_meaning):
    return [graph(a, n) for a, n in zip(answers, judge(CASE, list(answers), tmp_path, "m", ask))]


def test_other_words_and_another_order_are_no_difference(tmp_path):
    a = answer(condition("Halves n."), condition("Refuses text."), bugs=["zero fails"])
    b = answer(condition("Refuses strings."), condition("Halves it."), bugs=["zero is wrong"])
    assert set(agreement([tuple(graphs(tmp_path, a, b))]).values()) == {1.0}


@pytest.mark.parametrize("measure, other", [
    ("kind", answer(condition("Halves n.", kind="invariant"))),
    ("coverage", answer(condition("Halves n.", coverage="none"))),
    ("tests", answer(condition("Halves n.", tests=[{"path": "t.py", "name": "test_other", "found": True}]))),
    ("conditions", answer(condition("Doubles n."))),
    ("bugs", answer(condition("Halves n."), bugs=["zero fails"])),
])
def test_each_difference_shows_in_its_own_measure(tmp_path, measure, other):
    found = agreement([tuple(graphs(tmp_path, answer(condition("Halves n.")), other))])
    assert found[measure] == 0
    assert all(v in {1.0, None} for m, v in found.items() if m != measure)


def test_code_sorted_another_way_shows(tmp_path):
    a, b = graphs(tmp_path, answer(condition("Halves n."), parts=[["p1", "p2"], ["p3"]]),
                  answer(condition("Halves n."), parts=[["p1"], ["p2", "p3"]]))
    found = agreement([(a, b)])
    assert found["code"] == 0  # no two parts are together in both
    assert found["sort"] == 0.5  # p1 is behaviour and p3 internal in both, p2 is not the same
    assert found["condition code"] == 0.5


def test_a_condition_that_is_split_counts_once(tmp_path):
    a, b = graphs(tmp_path, answer(condition("Halves n.")), answer(condition("Halves even n."), condition("Halves odd n.")))
    assert agreement([(a, b)])["conditions"] == 1
    assert b["counts"]["conditions"] == 2


def test_the_judge_does_not_learn_where_a_text_is_from_and_is_asked_once(tmp_path):
    seen = []
    def ask(prompt, *rest):
        seen.append(prompt)
        return same_meaning(prompt)
    answers = [answer(condition("Halves n."), bugs=["zero fails"]), answer(condition("Halves it."))]
    first = judge(CASE, answers, tmp_path, "m", ask)
    assert judge(CASE, answers, tmp_path, "m", ask) == first and len(seen) == 1
    assert "coverage" not in seen[0] and "test_half" not in seen[0]
    judge(CASE, answers, tmp_path, "other", ask)
    assert len(seen) == 2


def test_a_careless_judge_loses_nothing(tmp_path):
    def ask(prompt, *_):
        return {"structured_output": {"conditions": [["c0", "c9", "x"], ["c0"]], "other_bugs": [],
                                      "known_bugs": [{"id": "r0", "known": ["invented"]}]}}
    (one, two) = judge(CASE, [answer(condition("A.")), answer(condition("B."), bugs=["zero"])], tmp_path, "m", ask)
    assert len({*one["conditions"].values(), *two["conditions"].values()}) == 2
    assert two["bugs"][0, 0] == ["r:r0"]


def test_one_report_can_describe_two_known_bugs(tmp_path):
    ask = lambda *_: {"structured_output": {"conditions": [], "other_bugs": [], "known_bugs": [{"id": "r0", "known": ["zero", "slow"]}]}}
    assert graphs(tmp_path, answer(bugs=["both"]), ask=ask)[0]["bugs"] == {"zero", "slow"}


def test_a_regression_is_reported(tmp_path):
    good = answer(condition("Halves n."), bugs=["zero fails"])
    bad = answer(condition("Doubles n."), bugs=["slow code", "new fault"])
    every = graphs(tmp_path, bad, bad, good, good)
    result = measure(CASE, every[:2], every[2:])
    assert result["known"] == {"zero": {"new": 0, "base": 1}}
    assert result["agreement"]["base"]["conditions"] == 1 and result["agreement"]["across"]["conditions"] == 0
    found = "\n".join(moved(result))
    for text in ("LOST known bug, 100% -> 0% of runs: Zero is refused.", "LOST condition", "gained condition",
                 "gained false or doubtful bug", "gained unknown bug"):
        assert text in found
    text = report([result], {"half": 1})
    assert found.splitlines()[0] in text and "**Runs without an answer:** half: 1" in text


def test_one_run_of_three_is_no_regression(tmp_path):
    good, bad = answer(condition("Halves n."), bugs=["zero fails"]), answer(condition("Halves n."))
    every = graphs(tmp_path, good, good, bad, good, good, good)
    assert moved(measure(CASE, every[:3], every[3:])) == []


def test_a_single_run_can_be_reported(tmp_path):
    result = measure(CASE, graphs(tmp_path, answer(condition("Halves n."))), [])
    assert result["agreement"]["new"]["conditions"] is None
    text = report([result], {})
    assert "| half | 1 | zero | 0% |" in text and "- Now: opus-9, prompt" in text


@pytest.fixture
def case(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    def git(*args):
        return subprocess.run(["git", "-C", source, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c",
                               "commit.gpgsign=false", *args], check=True, capture_output=True, text=True).stdout.strip()
    git("init", "-q")
    git("config", "uploadpack.allowAnySHA1InWant", "true")
    commits = []
    for text in ("return n / 2", "return n // 2", "return n >> 1"):
        (source / "half.py").write_text(f"def half(n):\n    {text}\n")
        git("add", ".")
        git("commit", "-qm", "x")
        commits.append(git("rev-parse", "HEAD"))
    return {"name": "half", "bugs": [], "repo": source.as_uri(), "base": commits[0], "head": commits[1], "later": commits[2]}


CHANGE = {"changes": [{"title": "t", "summary": "", "conditions": [], "untested": "", "parts": [{"id": "p1", "note": ""}],
                       "problems": [], "hard_parts": []}]}


def test_runs_are_kept_and_continued(tmp_path, case):
    out, clones, asked = tmp_path / "out", tmp_path / "clones", []
    def ask(prompt, tree, model):
        asked.append((tree / "half.py").read_text())
        if len(asked) == 2:
            raise ClaudeError("limit reached")
        return CHANGE
    run = lambda count, model=None: evaluate.run([case], out, count, model, 1, clones, ask, lambda _: None)
    assert run(2) == 1
    assert evaluate.load_runs(out, "half")[1] == 1
    assert run(2) == 0 and len(asked) == 3
    answers, failed = evaluate.load_runs(out, "half")
    assert len(answers) == 2 and failed == 0
    assert answers[0]["run"]["model"] == "default" and "symbols" not in answers[0]
    assert "n // 2" in asked[0]
    assert subprocess.run(["git", "-C", clones / "half", "cat-file", "-e", case["later"]], capture_output=True).returncode
    with pytest.raises(ValueError, match="another version"):
        run(3, "opus")
    results, _ = evaluate.evaluate([case], out, None, ask=pytest.fail)  # with nothing to match, nobody is asked
    assert results[0]["agreement"]["new"]["code"] == 1


def test_runs_at_the_same_time_do_not_disturb_each_other(tmp_path, case):
    assert evaluate.run([case], tmp_path / "out", 12, None, 6, tmp_path / "clones", lambda *_: CHANGE, lambda _: None) == 0
    assert len(evaluate.load_runs(tmp_path / "out", "half")[0]) == 12


def test_the_cases_that_come_with_the_tool_are_complete():
    cases = load_cases([])
    assert len({c["name"] for c in cases}) == len(cases) >= 11
    for c in cases:
        assert c["repo"].startswith("https://") and len(c["base"]) == len(c["head"]) == 40
    with pytest.raises(ValueError, match="There is no case nothing"):
        load_cases(["nothing"])
