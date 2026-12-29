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
    "other": "Other files",
}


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
    for change in review["changes"]:
        sort = "behaviour" if change["conditions"] else "internal only"
        out += ["", f"{change['id']}. {change['title']} ({sort})", f"  {change['summary']}"]
        for c in change["conditions"]:
            where = f"{c['path']}:{c['line']}" if c["line"] else "UNCONFIRMED: the cited line was not found"
            out += ["", f"  {'so, ' if c['follows'] else ''}{c['kind']} of {c['owner']}, {c['change']}: {c['text']}",
                    f"    {where}, {COVERAGE[c['coverage']]}"]
            out += [f"    before: {c['before']}"] if c["before"] else []
            out += [f"    otherwise: {c['on_violation']}"] if c["on_violation"] else []
            for t in c["tests"]:
                lines = ", ".join(str(l["line"] or "?") for l in t["lines"])
                out.append(f"    test: {t['path']}:{t['line'] or '?'} {t['name']} (lines {lines})")
            out += [f"    missing: {c['missing']}"] if c["missing"] else []
        if change["untested"]:
            out += ["", f"  NO TEST would catch: {change['untested']}"]
        out += ["", "  code:"]
        for p in change["parts"]:
            out += [f"    {_place(parts[p['id']])}"] + ([f"      {p['note']}"] if p["note"] else [])
        for hard in change["hard_parts"]:
            out += ["", f"  {hard['path']}:{hard['line']}: {hard['explanation']}"]
    left = [parts[p] for p in review["unexplained"]]
    for kind, title in REST.items():
        if some := [p for p in left if p.get("kind", "code") == kind]:
            out += ["", f"{title}:"] + [f"    {_place(p)}" for p in some]
    if review["not_analysed"]:
        out += ["", "Claude was not shown: " + ", ".join(review["not_analysed"])]
    return "\n".join(out)
