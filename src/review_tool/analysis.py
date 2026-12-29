"""Put an analysis together, and check what Claude cites against the code."""

import re
from collections.abc import Callable
from dataclasses import asdict

from .claude import build_prompt
from .git import GitError, Repo
from .symbols import SymbolChange, changed_symbols, is_test_path, language_of

BATCH = 8  # symbols in one question


def _same(a: str, b: str) -> bool:
    return " ".join(a.split()) == " ".join(b.split())


# The start of a function or a test macro, such as TEST(...) or TEST_CASE(...).
DEFINITION = re.compile(r"\s*((\w[\w()]*\s+)*(def|fn)\s|TEST\w*\s*\()")


def _end_of_test(text: str, start: int) -> int:
    """The line before the next test or function that is not inside the one at `start`."""
    lines = text.splitlines()
    indent = lambda line: len(line) - len(line.lstrip())
    for number, line in enumerate(lines[start:], start + 1):
        if DEFINITION.match(line) and indent(line) <= indent(lines[start - 1]):
            return number - 1
    return len(lines)


def find_line(text: str, line: str, start: int = 1, end: int | None = None) -> int | None:
    """The number of the first line equal to `line`, spacing aside, from start to end."""
    if not line.strip():
        return None
    for number, candidate in enumerate(text.splitlines()[start - 1 : end], start):
        if _same(candidate, line):
            return number
    return None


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
        self.skipped: list[str] = []
        for file in self.files:
            path = file.new_path or file.old_path
            language = language_of(path)
            if is_test_path(path):
                continue
            if not language:
                self.skipped.append(path)
                continue
            old = repo.show(self.base, file.old_path) if file.old_path else None
            new = repo.show(self.head, file.new_path) if file.new_path else None
            found = changed_symbols(old, new, path, language)
            self.changes += found
            if not found:
                self.skipped.append(path)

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
        for number, change in enumerate(self.changes, 1):
            symbol = change.symbol
            targets.append(
                {
                    "id": f"s{number}",
                    "name": symbol.name,
                    "kind": symbol.kind,
                    "change": change.change,
                    "internal": change.internal,
                    "path": change.path,
                    "language": change.language,
                    "start": symbol.start,
                    "end": symbol.end,
                    "signature": symbol.signature,
                    "old_signature": change.old.signature if change.signature_changed else None,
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
        if text and test["name"].strip():
            name = rf"(?<!\w){re.escape(test['name'].strip())}(?!\w)"
            # The definition if there is one, before a comment that mentions the name.
            for pattern in (rf"\b(def|fn)\s+{name}|\bTEST\w*\s*\(.*{name}", name):
                matches = (n for n, l in enumerate(text.splitlines(), 1) if re.search(pattern, l))
                if at := next(matches, None):
                    break
        lines = []
        end = _end_of_test(text, at) if text and at else None
        for line in test["lines"]:
            number = find_line(text, line, at, end) if text and at else None
            lines.append({"text": line, "line": number})
        found = bool(at and lines and all(l["line"] for l in lines))
        return {"path": test["path"], "name": test["name"], "line": at, "lines": lines, "found": found}

    def _check(self, target: dict, answer: dict) -> dict:
        conditions = []
        # Only the public interface has conditions, whatever Claude answers.
        for given in [] if target["internal"] else answer["conditions"]:
            old = given["side"] == "old"
            path = self._old_path(target["path"]) if old else target["path"]
            text = self.text(given["side"], path)
            start, end = (target["old_start"], target["old_end"]) if old else (target["start"], target["end"])
            line = None
            if text is not None and start and not (target["change"] == "removed" and not old):
                line = find_line(text, given["line"], start, end)
                # A class may be bound by code outside its own lines, as a Rust impl is.
                if line is None and target["kind"] == "class":
                    line = find_line(text, given["line"])
                # A method may get a condition from code it inherits or calls in the file.
                # Accept that only when there is one such line, so it cannot be mistaken.
                elif line is None:
                    first = find_line(text, given["line"])
                    if first and find_line(text, given["line"], first + 1) is None:
                        line = first
            tests = [self._check_test(t) for t in given["tests"]]
            coverage = given["coverage"]
            if coverage != "none" and not any(t["found"] for t in tests):
                coverage = "unconfirmed"
            conditions.append(
                {
                    **{k: given[k] for k in ("kind", "change", "text", "before", "on_violation",
                                             "side", "missing")},
                    # The public method that a condition listed under a class belongs to.
                    "method": given.get("method", "") if target["kind"] == "class"
                    and given["kind"] != "invariant" else "",
                    "code": given["line"],
                    "line": line,
                    "tests": tests,
                    "coverage": coverage,
                }
            )
        hard = []
        for part in answer["hard_parts"]:
            text = self.text("new", target["path"]) or ""
            number = find_line(text, part["line"], target["start"], target["end"])
            if number and target["change"] != "removed":
                hard.append({"line": number, "code": part["line"], "explanation": part["explanation"]})
        return {"summary": answer["summary"], "conditions": conditions, "hard_parts": hard}

    def run(self, ask: Callable[[str], dict], progress: Callable[[str], None] = lambda _: None) -> dict:
        targets = self.targets()
        answers: dict[str, dict] = {}
        for at in range(0, len(targets), BATCH):
            batch = targets[at : at + BATCH]
            names = ", ".join(t["name"].rsplit("::")[-1] for t in batch)
            progress(f"Asking about {at + 1} to {at + len(batch)} of {len(targets)}: {names}")
            paths = {t["path"] for t in batch} | {self._old_path(t["path"]) for t in batch}
            tests = [p for f in self.files for p in (f.old_path, f.new_path) if p and is_test_path(p)]
            diff = self.repo.diff(self.base, self.head, sorted(paths | set(tests)))
            wanted = {t["id"] for t in batch}
            for answer in ask(build_prompt(batch, diff))["symbols"]:
                if answer["id"] in wanted:
                    answers[answer["id"]] = answer
        symbols = []
        for target in targets:
            answer = answers.get(target["id"])
            checked = self._check(target, answer) if answer else {
                "summary": "", "conditions": [], "hard_parts": []}
            symbols.append({**target, "answered": answer is not None, **checked})
        return {
            "version": 1,
            "base": self.base,
            "head": self.head,
            "files": [asdict(f) for f in self.files],
            "not_analysed": self.skipped,
            "symbols": symbols,
        }
