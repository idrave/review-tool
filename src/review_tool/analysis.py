"""Put an analysis together, and check what Claude cites against the code."""

import re
from collections.abc import Callable
from dataclasses import asdict

from .claude import build_prompt
from .git import FileChange, GitError, Repo
from .interfaces import compare, elements, is_interface, symbols_of
from .symbols import (Symbol, SymbolChange, changed_symbols, is_generated, is_test_path, language_of,
                      symbols)

HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", re.M)


# A changed file that is not code or a test goes to Claude unless it changes more lines than this.
# Lock files and generated files are long, and say little.
MOST_LINES = 400


def _lines(text: str) -> list[str]:
    # As git and editors count them. splitlines() also breaks at form feeds and the like.
    return text.removesuffix("\n").split("\n")


def _same(a: str, b: str) -> bool:
    return " ".join(a.split()) == " ".join(b.split())


# The start of a function or a test macro, such as TEST(...) or TEST_CASE(...).
DEFINITION = re.compile(r"\s*((\w[\w()]*\s+)*(def|fn)\s|TEST\w*\s*\()")


def _end_of_test(text: str, start: int) -> int:
    """The line before the next test or function that is not inside the one at `start`."""
    lines = _lines(text)
    indent = lambda line: len(line) - len(line.lstrip())
    for number, line in enumerate(lines[start:], start + 1):
        if DEFINITION.match(line) and indent(line) <= indent(lines[start - 1]):
            return number - 1
    return len(lines)


def _coverage(cases: list[dict]) -> str:
    """How well a condition is tested, counted from its cases and not judged by Claude."""
    checked = {c["checked"] for c in cases} or {"none"}
    if checked <= {"full"}:
        return "full"
    if checked & {"full", "partial"}:
        return "partial"
    return "unconfirmed" if "unconfirmed" in checked else "none"


def _missing(cases: list[dict]) -> str:
    says = lambda text: text.strip().rstrip(".")
    none = "; ".join(says(c["text"]) for c in cases if c["checked"] in {"none", "unconfirmed"})
    weak = [f"Weakly tested: {says(c['text'])} ({says(c['weak'])})." for c in cases if c["checked"] == "partial"]
    return " ".join(([f"Not tested: {none}."] if none else []) + weak)


def _merged(tests: list[dict]) -> list[dict]:
    """The tests of all cases, each once, with the lines from all of them."""
    merged: dict[tuple[str, str], dict] = {}
    for test in tests:
        known = merged.setdefault((test["path"], test["name"]), {**test, "lines": []})
        known["lines"] += [l for l in test["lines"] if l not in known["lines"]]
        known["found"] = known["found"] or test["found"]
    return list(merged.values())


def _last_name(name: str) -> str:
    return re.split(r"::|\.", name.removesuffix("()"))[-1]


def _is_named(name: str, given: str) -> bool:
    """Whether a name is the one given, which in C++ may lack its namespace."""
    given = given.removesuffix("()")
    return name == given or name.endswith(f"::{given}")


def find_line(text: str, line: str, start: int = 1, end: int | None = None) -> int | None:
    """The number of the first line equal to `line`, spacing aside, from start to end."""
    if not line.strip():
        return None
    for number, candidate in enumerate(_lines(text)[start - 1 : end], start):
        if _same(candidate, line):
            return number
    return None


def _in_order(given: list[dict], known: dict[str, dict]) -> list[dict]:
    """The parts of a change in reading order, each once and with a sound `after`."""
    parts: dict[str, dict] = {}
    for part in given:
        if part["id"] in known:
            parts.setdefault(part["id"], {"id": part["id"], "note": part["note"],
                                          "after": part.get("after", ""), "link": part.get("link", "")})
    for part in parts.values():
        seen, at = {part["id"]}, part["after"]
        while at in parts and at not in seen:
            seen.add(at)
            at = parts[at]["after"]
        # It has to lead back to a part to start from, and not in a circle.
        if part["after"] not in parts or at in seen:
            part["after"] = part["link"] = ""
    return list(parts.values())


class Analysis:
    def __init__(self, repo: Repo, base: str, head: str, merge_base: bool = True):
        self.repo = repo
        self.head = repo.commit(head)
        self.base = repo.commit(base)
        if merge_base:
            self.base = repo.merge_base(self.base, self.head)
        self.files = repo.changes(self.base, self.head)
        self._texts: dict[tuple[str, str], str | None] = {}
        self.changes: list[SymbolChange] = []
        self.known: dict[str, bool] = {}  # every function and class, and if it is internal
        self.ranges: dict[tuple[str, str], list[Symbol]] = {}  # by side and path
        self.parts: list[dict] = []  # the changed lines, in pieces that can be told apart
        self.skipped: list[str] = []
        self.interfaces: list[dict] = []  # what changed in .proto files and ROS interfaces
        for file in self.files:
            path = file.path
            language = language_of(path)
            if is_generated(self._source("new" if file.new_path else "old", path)):
                self.skipped.append(path)
                self.parts += self._parts(file, "generated", [], [])
                continue
            if is_interface(path):
                # A file that was something else before says nothing about the interface then.
                was = self.text("old", file.old_path) if file.old_path and is_interface(file.old_path) else None
                now = self.text("new", file.new_path) if file.new_path else None
                before = symbols_of(elements(was, file.old_path)) if file.old_path and was is not None else []
                after = symbols_of(elements(now, file.new_path)) if file.new_path and now is not None else []
                # An interface that only tests use promises nothing to anyone else.
                kind = "test" if is_test_path(path) else "code"
                self.parts += self._parts(file, kind, before, after)
                self._keep_ranges(file, before, after)
                if kind == "code":
                    self.interfaces.append(compare(was, now, path, file.old_path))
                continue
            kind = "test" if is_test_path(path) else "code" if language else "other"
            if not language:
                parts = self._parts(file, kind, [], [])
                size = sum(b - a + 1 for p in parts for a, b in filter(None, (p["old"], p["new"])))
                if kind == "other" and size > MOST_LINES:
                    self.skipped.append(path)
                self.parts += parts
                continue
            old = repo.show(self.base, file.old_path) if file.old_path else None
            new = repo.show(self.head, file.new_path) if file.new_path else None
            before = symbols(old, language) if old is not None else []
            after = symbols(new, language) if new is not None else []
            self.parts += self._parts(file, kind, before, after)
            if kind == "test":
                continue
            self.changes += changed_symbols(old, new, path, language)
            self._keep_ranges(file, before, after)
            for symbol in before + after:
                self.known[symbol.name] = self.known.get(symbol.name, True) and symbol.internal
        for number, part in enumerate(self.parts, 1):
            part["id"] = f"p{number}"
        self._check_all_covered()

    def _keep_ranges(self, file: FileChange, before: list[Symbol], after: list[Symbol]) -> None:
        if file.old_path:
            self.ranges["old", file.old_path] = before
        if file.new_path:
            self.ranges["new", file.new_path] = after

    def _source(self, side: str, path: str | None) -> bytes | None:
        """What is in a file, or None if it is not there or is not a plain file."""
        try:
            return self.repo.show(self.head if side == "new" else self.base, path) if path else None
        except GitError:  # such as a submodule
            return None

    def _check_all_covered(self) -> None:
        """Compare the parts with git's own count, so that no change can go missing unnoticed."""
        counted = self.repo.line_counts(self.base, self.head)
        wrong = []
        for path in sorted({f.path for f in self.files} | set(counted)):
            parts = [p for p in self.parts if p["path"] == path]
            # The numbers of the lines, so that a line in two parts does not make up for a missing one.
            lines = lambda side: len({n for p in parts if p[side]  # noqa: B023 - only called in this round
                                      for n in range(p[side][0], p[side][1] + 1)})
            if not parts or (lines("new"), lines("old")) != counted.get(path, (0, 0)):
                wrong.append(path)
        if wrong:
            raise ValueError("The review would not cover every changed line of "
                             f"{', '.join(wrong)}. This is a bug in review-tool.")

    def _parts(self, file: FileChange, kind: str, before: list[Symbol], after: list[Symbol]) -> list[dict]:
        """The changed lines of a file, with no unchanged ones between them.

        A file always has at least one part, so that no change can be overlooked. If git shows
        no lines for it, `what` says how it changed.
        """
        path = file.path
        paths = sorted({p for p in (file.old_path, file.new_path) if p})
        lines = {side: _lines(self.text(side, p) or "") if p else []
                 for side, p in (("old", file.old_path), ("new", file.new_path))}
        parts = []
        diff = self.repo.diff(self.base, self.head, paths, context=0)
        for match in HUNK.finditer(diff):
            old_start, old_count, start, count = (int(g) if g else 1 for g in match.groups())
            known, first, size = (after, start, count) if count else (before, old_start, old_count)
            # New or deleted code can hold many functions. Each is a part of its own.
            cuts = [first]
            if not count or not old_count:
                cuts += sorted({s.start for s in known if first < s.start < first + size})
            for a, b in zip(cuts, [*cuts[1:], first + size]):
                # Blank lines at the ends say nothing about which function this is.
                here = lines["new" if count else "old"]
                full = [n for n in range(a, b) if n <= len(here) and here[n - 1].strip()]
                top, bottom = (full[0], full[-1]) if full else (a, b - 1)
                around = [s for s in known if s.start <= top and bottom <= s.end]
                around = around or [s for s in known if s.start <= top <= s.end]
                inside = min(around, key=lambda s: s.end - s.start, default=None)
                parts.append({
                    "id": "",
                    "path": path,
                    "kind": kind,
                    "symbol": inside.name if inside else "",
                    "old": (None if not old_count else [old_start, old_start + old_count - 1]
                            if count else [a, b - 1]),
                    "new": [a, b - 1] if count else None,
                    "what": "",
                })
        if not parts:
            how = {"A": "added", "D": "removed", "R": "renamed", "C": "copied"}.get(file.status, "changed")
            what = f"{how} from {file.old_path}" if file.status in "RC" else how
            if re.search(r"^(Binary files .* differ|GIT binary patch)$", diff, re.M):
                what = f"binary, {what}"
            elif file.status in "AD":
                what = f"empty file, {what}"
            elif modes := re.search(r"^old mode (\d+)\nnew mode (\d+)$", diff, re.M):
                what = f"{'' if how == 'changed' else what + ', '}mode {modes[1]} to {modes[2]}"
            parts.append({"id": "", "path": path, "kind": kind, "symbol": "", "old": None,
                          "new": None, "what": what})
        return parts

    def text(self, side: str, path: str) -> str | None:
        # Read from git, not from disk, so a cited path cannot leave the repository.
        key = (side, path)
        if key not in self._texts:
            commit = self.head if side == "new" else self.base
            try:
                self._texts[key] = self.repo.show(commit, path).decode(errors="replace")
            except (GitError, ValueError):
                self._texts[key] = None
        return self._texts[key]

    def targets(self) -> list[dict]:
        targets = []
        for change in self.changes:
            symbol = change.symbol
            targets.append(
                {
                    "name": symbol.name,
                    "kind": symbol.kind,
                    "change": change.change,
                    "internal": change.internal,
                    "path": change.path,
                    "language": change.language,
                    "start": symbol.start,
                    "end": symbol.end,
                    "signature": symbol.signature,
                    "old_signature": change.old.signature if change.old and change.signature_changed else None,
                    "old_start": change.old.start if change.old else None,
                    "old_end": change.old.end if change.old else None,
                    "changed_methods": change.changed_methods,
                    "constructor_changed": change.constructor_changed,
                }
            )
        return targets

    def _old_path(self, path: str) -> str:
        return next((f.old_path for f in self.files if path == f.new_path and f.old_path), path)

    def _check_test(self, test: dict) -> dict:
        text = self.text("new", test["path"])
        at = None
        if text and test["name"].strip() == test["path"].rsplit("/", 1)[-1]:
            at = 1  # a script, which is one test
        elif text and test["name"].strip():
            name = rf"(?<!\w){re.escape(test['name'].strip())}(?!\w)"
            # The definition if there is one, before a comment that mentions the name.
            for pattern in (rf"\b(def|fn)\s+{name}|\bTEST\w*\s*\(.*{name}", name):
                matches = (n for n, l in enumerate(_lines(text), 1) if re.search(pattern, l))
                if at := next(matches, None):
                    break
        lines = []
        end = _end_of_test(text, at) if text and at else None
        for line in test["lines"]:
            number = find_line(text, line, at, end) if text and at else None
            lines.append({"text": line, "line": number})
        found = bool(at and lines and all(l["line"] for l in lines))
        # What makes it more than a unit test has to be there too. It may be in a helper elsewhere.
        level, through = test.get("level", "unit"), test.get("through") or {"path": "", "line": ""}
        if level != "unit" and not find_line(self.text("new", through["path"]) or "", through["line"]):
            level = "unconfirmed"
        return {"path": test["path"], "name": test["name"], "line": at, "lines": lines, "found": found,
                "level": level, "through": through["line"].strip() if level != "unit" else ""}

    def _check_case(self, case: dict) -> dict:
        tests = [self._check_test(t) for t in case["tests"]]
        found = [t for t in tests if t["found"]]
        checked = "none" if not tests else "unconfirmed" if not found else "partial" if case["weak"] else "full"
        return {"text": case["text"], "weak": case["weak"] if found else "", "checked": checked, "tests": tests}

    def _locate(self, path: str, side: str, line: str, parts: list[dict], owner="") -> int | None:
        """Where a cited line is: in the change's parts, in its owner, or the only one in the file."""
        path_then = self._old_path(path) if side == "old" else path
        text = self.text(side, path_then)
        if text is None:
            return None
        for part in parts:
            if part["path"] == path and part[side]:
                if number := find_line(text, line, *part[side]):
                    return number
        # A class can be known by an alias, so fall back on the name of the method alone.
        known = self.ranges.get((side, path_then), []) if owner else []
        named = [s for s in known if _is_named(s.name, owner)] or [
            s for s in known if _last_name(s.name) == _last_name(owner)]
        for symbol in named:
            if number := find_line(text, line, symbol.start, symbol.end):
                return number
        first = find_line(text, line)
        return first if first and find_line(text, line, first + 1) is None else None

    def _locate_near(self, path: str, line: str, parts: list[dict]) -> int | None:
        """Where a cited line is, which may be an unchanged one in a function that the change is in."""
        if number := self._locate(path, "new", line, parts):
            return number
        text = self.text("new", path)
        for name in dict.fromkeys(p["symbol"] for p in parts if p["path"] == path and p["symbol"]):
            for symbol in self.ranges.get(("new", path), []):
                if symbol.name != name or text is None:
                    continue
                first = find_line(text, line, symbol.start, symbol.end)
                if first and find_line(text, line, first + 1, symbol.end) is None:
                    return first
        return None

    def _is_internal(self, owner: str) -> bool:
        found = [internal for name, internal in self.known.items() if _is_named(name, owner)]
        return bool(found) and all(found)

    def _check(self, answer: dict) -> dict:
        by_id = {p["id"]: p for p in self.parts}
        given_parts = _in_order(answer["parts"], by_id)
        parts = [by_id[p["id"]] for p in given_parts]
        own = {p["id"] for p in parts}
        conditions: list[dict] = []
        places = {}  # of the conditions that are kept, by the number that Claude knows them by
        for number, given in enumerate(answer["conditions"], 1):
            # Only the public interface has conditions, whatever Claude answers.
            # What a process offers has no such mark: the code that handles a call is often private.
            level = given.get("level", "code")
            if level == "code" and self._is_internal(given["owner"]):
                continue
            places[number] = len(conditions)
            cases = [self._check_case(c) for c in given["cases"]]
            tests = _merged([t for c in cases for t in c["tests"]])
            conditions.append(
                {
                    **{k: given[k] for k in ("kind", "owner", "change", "text", "before",
                                             "on_violation", "path", "side")},
                    "level": level,
                    "clients": given.get("clients", "") if level == "process" else "",
                    "parts": [p for p in given.get("parts", []) if p in own],
                    "code": given["line"],
                    "line": self._locate(given["path"], given["side"], given["line"], parts,
                                          given["owner"]),
                    "follows": given.get("follows", False) and bool(conditions)
                    and given["kind"] != "precondition",
                    "cases": cases,
                    "tests": tests,
                    "coverage": _coverage(cases),
                    "missing": _missing(cases),
                }
            )
        # A bug is worth showing even if the line that Claude gave for it is not there.
        problems = [{"condition": places.get(given["condition"]), "path": given["path"],
                     "line": self._locate_near(given["path"], given["line"], parts),
                     "code": given["line"], "trigger": given["trigger"], "effect": given["effect"]}
                    for given in answer.get("problems", [])]
        hard = []
        for given in answer["hard_parts"]:
            if at := self._locate(given["path"], "new", given["line"], parts):
                hard.append({"path": given["path"], "line": at, "code": given["line"],
                             "explanation": given["explanation"]})
        return {
            "title": answer["title"],
            "summary": answer["summary"],
            "conditions": conditions,
            "untested": answer["untested"],
            "parts": given_parts,
            "problems": problems,
            "hard_parts": hard,
        }

    def run(self, ask: Callable[[str], dict], progress: Callable[[str], None] = lambda _: None) -> dict:
        targets = self.targets()
        changes, usage = [], None
        shown = [p for p in self.parts if p["path"] not in self.skipped]
        if shown:
            files = [f for f in self.files if f.path not in self.skipped]
            progress(f"Asking about {len(shown)} changed parts in {len(files)} files")
            paths = {p for f in files for p in (f.old_path, f.new_path) if p}
            diff = self.repo.diff(self.base, self.head, sorted(paths))
            answer = ask(build_prompt(shown, targets, diff, self.interfaces))
            changes = [self._check(c) for c in answer["changes"]]
            usage = answer.get("usage")
        # Changes in behaviour first, whatever order they came in.
        changes.sort(key=lambda c: not c["conditions"])
        explained = {p["id"] for c in changes for p in c["parts"]}
        return {
            "version": 5,
            "base": self.base,
            "head": self.head,
            "files": [asdict(f) for f in self.files],
            "not_analysed": self.skipped,
            "symbols": targets,
            "interfaces": self.interfaces,
            "parts": self.parts,
            "changes": [{"id": f"c{n}", **c} for n, c in enumerate(changes, 1)],
            "unexplained": [p["id"] for p in self.parts if p["id"] not in explained],
            "usage": usage,
        }
