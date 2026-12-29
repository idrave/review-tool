"""Show an analysis as plain text."""

COVERAGE = {
    "full": "tested",
    "partial": "partly tested",
    "none": "NO TEST",
    "unconfirmed": "UNCONFIRMED: the cited test was not found",
}


def _place(part: dict) -> str:
    start, end = part["new"] or part["old"]
    lines = f"{start}-{end}" if end > start else str(start)
    return f"{part['path']}:{lines}{'' if part['new'] else ' (removed)'}  {'::'.join(part['symbol'].split('::')[-2:])}".rstrip()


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
    if review["unexplained"]:
        out += ["", "Changed code that Claude put in no change:"]
        out += [f"    {_place(parts[p])}" for p in review["unexplained"]]
    if review["not_analysed"]:
        out += ["", "Changed files that were not analysed: " + ", ".join(review["not_analysed"])]
    return "\n".join(out)
