"""Show an analysis as plain text."""

COVERAGE = {
    "full": "tested",
    "partial": "partly tested",
    "none": "NO TEST",
    "unconfirmed": "UNCONFIRMED: the cited test was not found",
}


# What is in no change, by its kind.
REST = {
    "code": "Changed code that Claude put in no change",
    "test": "Other changes to tests",
    "generated": "Generated code",
    "other": "Other files",
}


TESTED_BY = {"unit": "unit test", "component": "component test", "integration": "integration test",
             "unconfirmed": "test, UNCONFIRMED that it goes through the interface"}


def only_unit_tested(condition: dict) -> bool:
    """Whether tests check what a process promises, but none of them does so as a client."""
    return (condition.get("level") == "process" and condition["change"] != "removed"
            and condition["coverage"] in {"full", "partial"}
            and not any(t["found"] and t["level"] in {"component", "integration"} for t in condition["tests"]))


MARK = {"full": "x", "partial": "~", "none": " ", "unconfirmed": "?"}


def _tests(tests: list[dict]) -> list[str]:
    out = []
    for t in tests:
        lines = ", ".join(str(l["line"] or "?") for l in t["lines"])
        out.append(f"    {TESTED_BY[t.get('level', 'unit')]}: {t['path']}:{t['line'] or '?'} {t['name']} (lines {lines})")
    return out


def _problem(problem: dict) -> list[str]:
    where = f"{problem['path']}:{problem['line']}" if problem["line"] else (
        f"{problem['path']}, UNCONFIRMED: the cited line was not found")
    return [f"    POSSIBLE BUG: {problem['effect']}", f"      {where}: {problem['trigger']}"]


def _place(part: dict) -> str:
    if not (part["new"] or part["old"]):
        return f"{part['path']}  ({part['what']})"
    start, end = part["new"] or part["old"]
    lines = f"{start}-{end}" if end > start else str(start)
    name = "::".join(part["symbol"].split("::")[-2:])
    return f"{part['path']}:{lines}{'' if part['new'] else ' (removed)'}  {name}".rstrip()


def render(review: dict) -> str:
    parts = {p["id"]: p for p in review["parts"]}
    out = [f"{review['base'][:10]}..{review['head'][:10]}"]
    for interface in review.get("interfaces", []):
        if interface["elements"] or interface["effect"]:
            out += ["", f"{interface['path']}:"]
        for e in interface["elements"]:
            text = " -> ".join(filter(None, [e["before"], e["after"]]))
            out += [f"    {e['change']} {e['kind']} {e['name']}{': ' if text else ''}{text}"] + ([f"      {e['risk']}"] if e["risk"] else [])
        out += [f"    {interface['effect']}"] if interface["effect"] else []
    for change in review["changes"]:
        sort = "behaviour" if change["conditions"] else "internal only"
        out += ["", f"{change['id']}. {change['title']} ({sort})", f"  {change['summary']}"]
        problems = change.get("problems", [])
        for p in problems:
            out += ["", *_problem(p)] if p["condition"] is None else []
        for n, c in enumerate(change["conditions"]):
            where = f"{c['path']}:{c['line']}" if c["line"] else "UNCONFIRMED: the cited line was not found"
            out += ["", f"  {'so, ' if c['follows'] else ''}{c['kind']} of {c['owner']}, {c['change']}: {c['text']}",
                    f"    {where}, {COVERAGE[c['coverage']]}"]
            out += [f"    before: {c['before']}"] if c["before"] else []
            out += [f"    otherwise: {c['on_violation']}"] if c["on_violation"] else []
            out += [f"    existing clients: {c['clients']}"] if c.get("clients") else []
            for p in problems:
                out += _problem(p) if p["condition"] == n else []
            for case in c.get("cases") or [{"tests": c["tests"]}]:
                if "text" in case:
                    weak = f" (would pass: {case['weak']})" if case["weak"] else ""
                    out.append(f"    [{MARK[case['checked']]}] {case['text']}{weak}")
                out += _tests(case["tests"])
            out += ["    NO COMPONENT TEST: only unit tests check this"] if only_unit_tested(c) else []
            out += [f"    missing: {c['missing']}"] if c["missing"] and not c.get("cases") else []
        if change["untested"]:
            out += ["", f"  NO TEST would catch: {change['untested']}"]
        out += ["", "  code:"]
        depth: dict[str, int] = {}
        for p in change["parts"]:
            # In reading order. What leads to a part is above it, one step to the left.
            depth[p["id"]] = depth.get(p.get("after", ""), -1) + 1
            indent = "    " + "  " * depth[p["id"]]
            link = f"{p['link']}: " if p.get("link") else ""
            out += [f"{indent}{link}{_place(parts[p['id']])}"] + ([f"{indent}  {p['note']}"] if p["note"] else [])
        for hard in change["hard_parts"]:
            out += ["", f"  {hard['path']}:{hard['line']}: {hard['explanation']}"]
    left = [parts[p] for p in review["unexplained"]]
    for kind, title in REST.items():
        if some := [p for p in left if p.get("kind", "code") == kind]:
            out += ["", f"{title}:"] + [f"    {_place(p)}" for p in some]
    if review["not_analysed"]:
        out += ["", "Claude was not shown: " + ", ".join(review["not_analysed"])]
    return "\n".join(out)
