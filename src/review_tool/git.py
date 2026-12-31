"""The few git operations the analysis needs."""

import os
import subprocess
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path


class GitError(RuntimeError):
    pass


@dataclass(frozen=True)
class FileChange:
    status: str  # A, M, D or R
    old_path: str | None
    new_path: str | None

    @property
    def path(self) -> str:
        """Where the file is now, or where it was if it is gone."""
        path = self.new_path or self.old_path
        assert path is not None  # git names at least one
        return path


class Repo:
    def __init__(self, path):
        self.path = Path(path)

    def run(self, *args) -> bytes:
        # Hooks are off: checking out someone's change must not run anything.
        cmd = ["git", "-c", "core.hooksPath=/dev/null", "-C", str(self.path), *args]
        # Nor may git wait for a password: there may be nobody to type it.
        env = {**os.environ, "GIT_TERMINAL_PROMPT": "0"}
        done = subprocess.run(cmd, capture_output=True, stdin=subprocess.DEVNULL, env=env)
        if done.returncode:
            raise GitError(done.stderr.decode(errors="replace").strip())
        return done.stdout

    def commit(self, ref: str) -> str:
        spec = f"{ref}^{{commit}}"
        return self.run("rev-parse", "--verify", "--end-of-options", spec).decode().strip()

    def merge_base(self, a: str, b: str) -> str:
        return self.run("merge-base", a, b).decode().strip()

    def changes(self, base: str, head: str) -> list[FileChange]:
        out = self.run("diff", "--name-status", "-z", "-M", "--no-ext-diff", base, head)
        fields = iter(out.decode(errors="surrogateescape").split("\0"))
        changes = []
        for status in fields:
            if not status:
                break
            path = next(fields)
            if status[0] in "RC":
                changes.append(FileChange(status[0], path, next(fields)))
            else:
                changes.append(
                    FileChange(
                        status[0],
                        None if status[0] == "A" else path,
                        None if status[0] == "D" else path,
                    )
                )
        return changes

    def line_counts(self, base: str, head: str) -> dict[str, tuple[int, int]]:
        """How many lines git counts as added to and removed from each file. Binary ones have 0."""
        out = self.run("diff", "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv", base, head)
        fields = iter(out.decode(errors="surrogateescape").split("\0"))
        counts: dict[str, tuple[int, int]] = {}
        for field in fields:
            if not field:
                break
            added, removed, path = field.split("\t", 2)
            if not path:  # a renamed file has its old and new path in fields of their own
                next(fields)
                path = next(fields)
            before = counts.get(path, (0, 0))
            number = lambda text: 0 if text == "-" else int(text)
            counts[path] = (before[0] + number(added), before[1] + number(removed))
        return counts

    def show(self, commit: str, path: str) -> bytes:
        return self.run("cat-file", "blob", f"{commit}:{path}")

    def diff(self, base: str, head: str, paths: list[str], context: int = 3) -> str:
        # A path also matches what is in a folder of that name, which a change can put in the
        # place of a file. Leave that out unless it is asked for too.
        within = [p for p in paths if not any(q.startswith(f"{p}/") for q in paths)]
        specs = [f":(literal){p}" for p in paths] + [f":(exclude,literal){p}/" for p in within]
        out = self.run(
            "diff", "-M", f"-U{context}", "--no-color", "--no-ext-diff", "--no-textconv", base, head, "--", *specs
        )
        return out.decode(errors="replace")

    @contextmanager
    def checkout(self, commit: str):
        """A temporary checkout, so the user's own working tree stays as it is."""
        with tempfile.TemporaryDirectory(prefix="review-tool-") as tmp:
            tree = Path(tmp) / "head"
            self.run("worktree", "add", "--detach", "--quiet", str(tree), commit)
            try:
                yield tree
            finally:
                self.run("worktree", "remove", "--force", str(tree))
