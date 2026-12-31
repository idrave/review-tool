"""Pull requests, read with the GitHub CLI and the login it already has."""

import json
import re
import subprocess
from dataclasses import asdict, dataclass

from .git import GitError, Repo

FIELDS = """number title url isDraft updatedAt author { login } repository { nameWithOwner }
    baseRefName baseRefOid headRefName headRefOid"""
URL = re.compile(r"https?://([^/\s]+)/([^/\s]+)/([^/\s]+)/pull/(\d+)(?:[/?#].*)?$")
REMOTE = re.compile(r"^(?:\w+://)?(?:[^@/]+@)?([^/:]+)(?::\d+(?=/))?[/:](.+?)/([^/]+?)(?:\.git)?/?$")


class GitHubError(RuntimeError):
    pass


@dataclass(frozen=True)
class PullRequest:
    url: str
    number: int
    repo: str  # owner/name
    title: str
    author: str
    draft: bool
    updated: str
    base: str
    base_commit: str
    branch: str
    head_commit: str

    def as_dict(self) -> dict:
        return asdict(self)


def _gh(*args) -> dict:
    try:
        done = subprocess.run(["gh", *args], capture_output=True, timeout=60)
    except FileNotFoundError:
        raise GitHubError("The GitHub CLI is not installed: `gh` was not found") from None
    except subprocess.TimeoutExpired:
        raise GitHubError("GitHub did not answer within a minute") from None
    if done.returncode:
        raise GitHubError(done.stderr.decode(errors="replace").strip() or "`gh` failed")
    return json.loads(done.stdout)["data"]


def _pull_request(node: dict) -> PullRequest:
    return PullRequest(
        url=node["url"],
        number=node["number"],
        repo=node["repository"]["nameWithOwner"],
        title=node["title"],
        author=(node["author"] or {}).get("login", "ghost"),
        draft=node["isDraft"],
        updated=node["updatedAt"],
        base=node["baseRefName"],
        base_commit=node["baseRefOid"],
        branch=node["headRefName"],
        head_commit=node["headRefOid"],
    )


def waiting_for_me() -> list[PullRequest]:
    """The open pull requests that ask the signed-in user, or a team of theirs, for a review."""
    query = f"""query {{ search(first: 100, type: ISSUE,
        query: "is:pr is:open archived:false review-requested:@me sort:updated-desc")
        {{ nodes {{ ... on PullRequest {{ {FIELDS} }} }} }} }}"""
    nodes = _gh("api", "graphql", "-f", f"query={query}")["search"]["nodes"]
    return [_pull_request(n) for n in nodes if n]


def remotes(repo: Repo) -> dict[tuple[str, str], str]:
    """The remotes of a clone: which repository on which host each one is."""
    found: dict[tuple[str, str], str] = {}
    for name in repo.run("remote").decode().split():
        match = REMOTE.match(repo.run("remote", "get-url", name).decode().strip())
        if match:
            found.setdefault((match[1].lower(), f"{match[2]}/{match[3]}".lower()), name)
    return found


def split_url(url: str) -> tuple[str, str, int] | None:
    match = URL.match(url)
    return (match[1].lower(), f"{match[2]}/{match[3]}", int(match[4])) if match else None


def look_up(target: str, repo: Repo | None) -> PullRequest:
    """A pull request by its link, or by its number in a clone."""
    if place := split_url(target):
        host, name, number = place
    elif re.fullmatch(r"#?\d+", target) and repo:
        number = int(target.lstrip("#"))
        known = remotes(repo)
        by_name = {remote: place for place, remote in known.items()}
        # In a clone of a fork, pull requests are usually in the repository it comes from.
        source = by_name.get("upstream") or by_name.get("origin") or next(iter(known), None)
        if not source:
            raise GitHubError("This repository has no remote. Give the pull request's link.")
        host, name = source
    else:
        raise GitHubError(f"{target} is not the link or number of a pull request")
    owner, short = name.split("/", 1)
    query = f"""query($owner: String!, $name: String!, $number: Int!) {{
        repository(owner: $owner, name: $name) {{ pullRequest(number: $number) {{ {FIELDS} }} }} }}"""
    data = _gh("api", "graphql", "--hostname", host, "-f", f"query={query}",
               "-f", f"owner={owner}", "-f", f"name={short}", "-F", f"number={number}")
    return _pull_request(data["repository"]["pullRequest"])


def fetch(pr: PullRequest, repo: Repo) -> None:
    """Get a pull request's commits, without changing any branch or ref of the clone."""
    place = split_url(pr.url)
    assert place is not None  # the link is GitHub's own
    remote = remotes(repo).get((place[0], pr.repo.lower()))
    if not remote:
        raise GitHubError(f"{repo.path.resolve()} is not a clone of {pr.repo}. Give a clone of it with -C.")
    repo.run("fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--refmap=", remote,
             f"refs/pull/{pr.number}/head", f"refs/heads/{pr.base}")
    for commit in (pr.head_commit, pr.base_commit):
        try:
            repo.commit(commit)
        except GitError:
            raise GitHubError(f"{pr.repo}#{pr.number} changed while it was fetched. Try again.") from None
