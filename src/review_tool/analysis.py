"""Put an analysis together, and check what Claude cites against the code."""

import re
from collections.abc import Callable
from dataclasses import asdict

from .claude import build_prompt
from .git import GitError, Repo
from .symbols import Symbol, SymbolChange, changed_symbols, is_test_path, language_of, symbols

HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", re.M)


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
        self.known: dict[str, bool] = {}  # every function and class, and if it is internal
        self.ranges: dict[tuple[str, str], list[Symbol]] = {}  # by side and path
        self.parts: list[dict] = []  # the changed lines, in pieces that can be told apart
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
            self.changes += changed_symbols(old, new, path, language)
            before = symbols(old, language) if old is not None else []
            after = symbols(new, language) if new is not None else []
            self.ranges["old", file.old_path] = before
            self.ranges["new", file.new_path] = after
            for symbol in before + after:
                self.known[symbol.name] = self.known.get(symbol.name, True) and symbol.internal
            self.parts += self._parts(file, before, after)
        for number, part in enumerate(self.parts, 1):
            part["id"] = f"p{number}"

    def _parts(self, file, before: list[Symbol], after: list[Symbol]) -> list[dict]:
        """The changed lines of a file, with no unchanged ones between them."""
        paths = sorted({p for p in (file.old_path, file.new_path) if p})
        lines = {side: (self.text(side, p) or "").splitlines() if p else []
                 for side, p in (("old", file.old_path), ("new", file.new_path))}
        parts = []
        for match in HUNK.finditer(self.repo.diff(self.base, self.head, paths, context=0)):
            old_start, old_count, start, count = (int(g) if g else 1 for g in match.groups())
            known, first, size = (after, start, count) if count else (before, old_start, old_count)
            # New or deleted code can hold many functions. Each is a part of its own.
            cuts = [first]
            if not count or not old_count:
                cuts += sorted({s.start for s in known if first < s.start < first + size})
            for a, b in zip(cuts, [*cuts[1:], first + size]):
                # Blank lines at the ends say nothing about which function this is.
                full = [n for n in range(a, b) if lines["new" if count else "old"][n - 1].strip()]
                top, bottom = (full[0], full[-1]) if full else (a, b - 1)
                around = [s for s in known if s.start <= top and bottom <= s.end]
                around = around or [s for s in known if s.start <= top <= s.end]
                inside = min(around, key=lambda s: s.end - s.start, default=None)
                parts.append({
                    "id": "",
                    "path": file.new_path or file.old_path,
                    "symbol": inside.name if inside else "",
                    "old": (None if not old_count else [old_start, old_start + old_count - 1]
                            if count else [a, b - 1]),
                    "new": [a, b - 1] if count else None,
                })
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

    def _is_internal(self, owner: str) -> bool:
        found = [internal for name, internal in self.known.items() if _is_named(name, owner)]
        return bool(found) and all(found)

    def _check(self, answer: dict) -> dict:
        by_id = {p["id"]: p for p in self.parts}
        given_parts = [p for p in answer["parts"] if p["id"] in by_id]
        parts = [by_id[p["id"]] for p in given_parts]
        conditions = []
        for given in answer["conditions"]:
            # Only the public interface has conditions, whatever Claude answers.
            if self._is_internal(given["owner"]):
                continue
            tests = [self._check_test(t) for t in given["tests"]]
            coverage = given["coverage"]
            if coverage != "none" and not any(t["found"] for t in tests):
                coverage = "unconfirmed"
            conditions.append(
                {
                    **{k: given[k] for k in ("kind", "owner", "change", "text", "before",
                                             "on_violation", "path", "side", "missing")},
                    "code": given["line"],
                    "line": self._locate(given["path"], given["side"], given["line"], parts,
                                          given["owner"]),
                    "follows": given.get("follows", False) and bool(conditions)
                    and given["kind"] != "precondition",
                    "tests": tests,
                    "coverage": coverage,
                }
            )
        hard = []
        for given in answer["hard_parts"]:
            if number := self._locate(given["path"], "new", given["line"], parts):
                hard.append({"path": given["path"], "line": number, "code": given["line"],
                             "explanation": given["explanation"]})
        return {
            "title": answer["title"],
            "summary": answer["summary"],
            "conditions": conditions,
            "untested": answer["untested"],
            "parts": given_parts,
            "hard_parts": hard,
        }

    def run(self, ask: Callable[[str], dict], progress: Callable[[str], None] = lambda _: None) -> dict:
        targets = self.targets()
        changes = []
        if self.parts:
            progress(f"Asking about {len(self.parts)} changed parts in "
                     f"{len({p['path'] for p in self.parts})} files")
            paths = {p for f in self.files for p in (f.old_path, f.new_path)
                     if p and (is_test_path(p) or p not in self.skipped)}
            diff = self.repo.diff(self.base, self.head, sorted(paths))
            changes = [self._check(c) for c in ask(build_prompt(self.parts, targets, diff))["changes"]]
        # Changes in behaviour first, whatever order they came in.
        changes.sort(key=lambda c: not c["conditions"])
        explained = {p["id"] for c in changes for p in c["parts"]}
        return {
            "version": 2,
            "base": self.base,
            "head": self.head,
            "files": [asdict(f) for f in self.files],
            "not_analysed": self.skipped,
            "symbols": targets,
            "parts": self.parts,
            "changes": [{"id": f"c{n}", **c} for n, c in enumerate(changes, 1)],
            "unexplained": [p["id"] for p in self.parts if p["id"] not in explained],
        }
