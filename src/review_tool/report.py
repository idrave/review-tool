"""Show an analysis as plain text."""

COVERAGE = {
    "full": "tested",
    "partial": "partly tested",
    "none": "NO TEST",
    "unconfirmed": "UNCONFIRMED: the cited test was not found",
}


def render(review: dict) -> str:
    out = [f"{review['base'][:10]}..{review['head'][:10]}"]
    for symbol in review["symbols"]:
        out += ["", f"{symbol['name']}  ({'internal ' if symbol['internal'] else ''}{symbol['kind']}, {symbol['change']})",
                f"  {symbol['path']}:{symbol['start']}"]
        if symbol["old_signature"]:
            out += [f"  was: {symbol['old_signature']}", f"  now: {symbol['signature']}"]
        out.append(f"  {symbol['summary']}" if symbol["answered"] else "  Claude gave no answer for this one.")
        for c in symbol["conditions"]:
            where = f"line {c['line']}" if c["line"] else "UNCONFIRMED: the cited line was not found"
            out += ["", f"  {c['kind']}{' of ' + c['method'] if c.get('method') else ''}, {c['change']}: {c['text']}", f"    {where}, {COVERAGE[c['coverage']]}"]
            out += [f"    before: {c['before']}"] if c["before"] else []
            out += [f"    otherwise: {c['on_violation']}"] if c["on_violation"] else []
            for t in c["tests"]:
                lines = ", ".join(str(l["line"] or "?") for l in t["lines"])
                out.append(f"    test: {t['path']}:{t['line'] or '?'} {t['name']} (lines {lines})")
            out += [f"    missing: {c['missing']}"] if c["missing"] else []
        for part in symbol["hard_parts"]:
            out += ["", f"  line {part['line']}: {part['explanation']}"]
    if review["not_analysed"]:
        out += ["", "Changed but not analysed: " + ", ".join(review["not_analysed"])]
    return "\n".join(out)
