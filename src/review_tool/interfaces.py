"""Compare the interface definitions that processes share: .proto files and ROS interfaces.

What it says about compatibility follows from the definitions alone, not from Claude.
"""

import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from .symbols import Symbol

ROS = {".msg": [""], ".srv": ["Request", "Response"], ".action": ["Goal", "Result", "Feedback"]}

# protobuf.dev/programming-guides/proto3, "Updating A Message Type"
SAME_WIRE = [
    {"int32", "uint32", "int64", "uint64", "bool", "enum"},
    {"sint32", "sint64"},
    {"string", "bytes"},
    {"fixed32", "sfixed32"},
    {"fixed64", "sfixed64"},
]
SCALARS = set().union(*SAME_WIRE) - {"enum"} | {"float", "double"}

NAMED_ONLY = {"message", "enum"}

MISREAD = "Old and new versions misread each other's messages."


@dataclass
class Element:
    kind: str  # package, service, rpc, message, field, enum, value or constant
    name: str  # such as Snapshots.Create or Stop.Response.return_code
    text: str
    start: int  # with the comments above it
    line: int
    end: int
    parent: str = ""
    type: str = ""  # of a field
    label: str = ""  # of a field: optional, repeated or required
    number: str = ""
    oneof: str = ""
    reserved: list[str | tuple[int, float]] = field(default_factory=list)  # of a message or enum: ranges and names


def is_interface(path: str) -> bool:
    return PurePosixPath(path).suffix in {".proto", *ROS}


def elements(text: str, path: str) -> list[Element]:
    suffix = PurePosixPath(path).suffix
    return _proto(text) if suffix == ".proto" else _ros(text, PurePosixPath(path).stem, ROS[suffix])


def symbols_of(found: list[Element]) -> list[Symbol]:
    """What can contain changed lines, so that each of them can be told by its place."""
    return [
        Symbol(name=e.name, kind=e.kind, signature=e.text, start=e.start, end=e.end, text=e.text, own_text=e.text)
        for e in found if e.kind in {"service", "rpc", "message", "enum"}
    ]


TOKEN = re.compile(
    r"""(?P<comment>//[^\n]*|/\*.*?\*/)|(?P<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')"""
    r"""|(?P<word>[\w.+-]+)|(?P<mark>[^\s\w])""",
    re.S,
)


def _proto(text: str) -> list[Element]:
    tokens: list[tuple[str, int, int]] = []  # text, line, and the line where its comments start
    line, position, comment = 1, 0, 0  # comment: where the comments above the next token start
    last = 0  # the line of the last thing seen
    for match in TOKEN.finditer(text):
        line += text.count("\n", position, match.start())
        position = match.start()
        ends = line + match[0].count("\n")
        if match["comment"]:
            if line == last and tokens and tokens[-1][1] == line:
                continue  # it ends a line of code, and belongs to that
            if not comment or line > last + 1:
                comment = line
        else:
            tokens.append((match[0], line, comment if comment and line <= last + 1 else line))
            comment = 0
        last = ends
    found: list[Element] = []
    at = 0

    def skip_braces():
        nonlocal at
        depth = 0
        while at < len(tokens):
            depth += {"{": 1, "}": -1}.get(tokens[at][0], 0)
            at += 1
            if not depth:
                return

    def block(scope: str, owner: Element | None, oneof: str):
        nonlocal at
        while at < len(tokens):
            if tokens[at][0] in "};":
                at += 1
                if tokens[at - 1][0] == "}":
                    return
                continue
            first, depth, words = at, 0, []
            while at < len(tokens):
                word = tokens[at][0]
                if not depth and word in {";", "{", "}"}:
                    break
                depth += (word in {"(", "[", "{"}) - (word in {")", "]", "}"})
                words.append(word)
                at += 1
            opened = at < len(tokens) and tokens[at][0] == "{"
            _, line, start = tokens[first]
            head = words[0] if words else ""
            name = f"{scope}{words[1]}" if len(words) > 1 else ""
            parent = owner.name if owner else ""
            if head in {"message", "enum", "service", "oneof", "extend"} and opened and len(words) == 2:
                at += 1
                if head == "oneof":
                    block(scope, owner, words[1])
                    continue
                item = Element(head, name, f"{head} {words[1]}", start, line, line, parent)
                if head != "extend":
                    found.append(item)
                block(f"{name}.", item, "")
                item.end = tokens[at - 1][1]
                continue
            if opened:
                skip_braces()  # the options of an rpc, or an option with a value in braces
            end = tokens[min(at, len(tokens) - 1)][1] if not opened else tokens[at - 1][1]
            if head == "package" and len(words) > 1:
                found.append(Element("package", "package", words[1], start, line, end))
            elif head == "rpc" and "returns" in words:
                body = " ".join(words[2:])
                body = re.sub(r"\s*([()])\s*", r"\1", body).replace(")returns(", ") returns (")
                found.append(Element("rpc", name, f"rpc {words[1]}{body}", start, line, end, parent))
            elif head == "reserved" and owner:
                owner.reserved += _reserved(words[1:])
            elif "=" in words and head not in {"option", "syntax", "edition"} and owner:
                equals = words.index("=")
                if equals < 1 or equals + 1 >= len(words):
                    continue
                options = "".join(words[equals + 2 :])
                before, own, number = words[: equals - 1], words[equals - 1], words[equals + 1]
                label = before.pop(0) if before and before[0] in {"optional", "repeated", "required"} else ""
                kind = "value" if owner.kind == "enum" else "field"
                shape = "".join(before).replace(",", ", ")
                shown = " ".join(filter(None, [label, shape, own, "=", number, options]))
                found.append(Element(kind, f"{scope}{own}", shown, start, line, end, parent,
                                     shape, label, number, oneof))

    block("", None, "")
    return found


def _reserved(words: list[str]) -> list[str | tuple[int, float]]:
    given: list[str | tuple[int, float]] = []
    for part in " ".join(words).split(","):
        if match := re.fullmatch(r"\s*(-?\d+)(?:\s+to\s+(-?\d+|max))?\s*", part):
            low = int(match[1])
            high = float("inf") if match[2] == "max" else int(match[2] or low)
            given.append((low, high))
        else:
            given.append(part.strip().strip("\"'"))
    return given


ROS_FIELD = re.compile(r"\s*([\w/]+(?:<=\d+)?(?:\[[^\]]*\])?)\s+(\w+)\s*(=?)\s*(.*?)\s*$")


def _without_comment(line: str) -> str:
    quote = ""
    for at, char in enumerate(line):
        if quote:
            quote = "" if char == quote and line[at - 1] != "\\" else quote
        elif char in "\"'":
            quote = char
        elif char == "#":
            return line[:at]
    return line


def _ros(text: str, stem: str, sections: list[str]) -> list[Element]:
    lines = text.removesuffix("\n").split("\n")
    found, section, start = [], 0, 1
    named = lambda: ".".join(filter(None, [stem, sections[section]]))
    owner = Element("message", named(), named(), 1, 1, len(lines))
    found.append(owner)
    for number, line in enumerate(lines, 1):
        if line.strip() == "---" and section + 1 < len(sections):
            owner.end = number - 1
            section, start = section + 1, number + 1
            owner = Element("message", named(), named(), number, number, len(lines))
            found.append(owner)
        elif not line.strip():
            start = number + 1
        elif match := ROS_FIELD.match(_without_comment(line)):
            shape, name, equals, value = match.groups()
            shown = f"{shape} {name}" + (f"={value}" if equals else f" {value}" if value else "")
            found.append(Element("constant" if equals else "field", f"{owner.name}.{name}", shown,
                                 start, number, number, owner.name, shape))
            start = number + 1
    return found


def compare(old: str | None, new: str | None, path: str, old_path: str | None = None) -> dict:
    """What differs between two versions of an interface file, and what that does to its users."""
    before = elements(old, old_path or path) if old is not None else []
    after = elements(new, path) if new is not None else []
    proto = path.endswith(".proto")
    changes = _proto_changes(before, after) if proto else _plain_changes(before, after)
    return {
        "path": path,
        "kind": "grpc" if proto else "ros",
        "effect": "" if proto or old is None else _ros_effect(before, after),
        "elements": changes,
    }


def _row(old: Element | None, new: Element | None, risk: str = "") -> dict:
    item = new or old
    assert item is not None  # one of them is always given
    return {
        "kind": item.kind,
        "name": item.name,
        "change": "changed" if old and new else "added" if new else "removed",
        # That a message is there says no more than its name.
        "before": old.text if old and old.kind not in NAMED_ONLY else "",
        "after": new.text if new and new.kind not in NAMED_ONLY else "",
        "side": "new" if new else "old",
        "line": item.line,
        "risk": risk,
    }


def _plain_changes(before: list[Element], after: list[Element]) -> list[dict]:
    old, new = ({e.name: e for e in side} for side in (before, after))
    rows = [_row(old.get(n), e) for n, e in new.items() if n not in old or old[n].text != e.text]
    rows += [_row(e, None) for n, e in old.items() if n not in new]
    return _without_members(rows, old, new)


def _without_members(rows: list[dict], old: dict, new: dict) -> list[dict]:
    """Leave out what is in something that is itself new or gone, except the calls of a service."""
    whole = {(r["name"], r["change"]) for r in rows if r["kind"] in {"message", "enum"} and r["change"] != "changed"}

    def inside(row):
        element = (new if row["side"] == "new" else old).get(row["name"])
        while element and element.parent:
            if (element.parent, row["change"]) in whole:
                return True
            element = (new if row["side"] == "new" else old).get(element.parent)
        return False

    kept = [r for r in rows if r["kind"] != "service" and not inside(r)]
    return sorted(kept, key=lambda r: r["kind"] != "rpc")  # calls first, as clients start there


def _ros_effect(before: list[Element], after: list[Element]) -> str:
    if not after:
        return "Nodes that use this type no longer build."
    # Constants and default values are not part of what is sent.
    sent = lambda side: [(e.name, e.type) for e in side if e.kind == "field"]
    if sent(before) == sent(after):
        return ""
    return ("The type itself changes, so every node that uses it has to be rebuilt. "
            "Nodes with the old and the new definition cannot be relied on to talk to each other.")


def _wire(element: Element, enums: set[str]) -> str:
    if element.type in SCALARS or element.type.startswith("map<"):
        return element.type
    return "enum" if element.type in enums else f"message {element.type}"


def _field_risk(old: Element, new: Element, enums: set[str], oneofs: set[tuple[str, str]]) -> str:
    if old.number != new.number:
        return MISREAD
    a, b = _wire(old, enums), _wire(new, enums)
    if a != b and not any({a, b} <= group for group in SAME_WIRE):
        if a.startswith("message ") and b.startswith("message "):
            return "Safe only if both types have the same fields with the same numbers."
        return MISREAD
    if (old.label == "repeated") != (new.label == "repeated"):
        return ("An old client that gets several values keeps only the last."
                if a in {"string", "bytes"} or a.startswith("message ") else MISREAD)
    if "required" in {old.label, new.label} and old.label != new.label:
        return "A side that still requires this field rejects messages without it."
    if new.oneof != old.oneof and (new.parent, new.oneof) in oneofs:
        return "Moving a field into a oneof that already exists can lose the other values in it."
    if old.name != new.name:
        return "The same on the wire. Code and JSON that use the old name break."
    if a != b:
        return ("Old and new versions can read each other, but only if the bytes are valid UTF-8."
                if "bytes" in {a, b} else "Old and new versions can read each other, but may cut a value that does not fit.")
    return ""


def _removed_risk(item: Element, owner: Element | None) -> str:
    if item.kind == "rpc":
        return "Clients that still call it get UNIMPLEMENTED."
    if item.kind in {"field", "value"} and owner:
        number = int(item.number, 0) if re.fullmatch(r"-?(0[xX][\da-fA-F]+|\d+)", item.number) else None
        kept = any(isinstance(r, tuple) and number is not None and r[0] <= number <= r[1] for r in owner.reserved)
        if not kept:
            return f"Number {item.number} is not reserved, so a later {item.kind} could reuse it and be misread."
    return ""


def _proto_changes(before: list[Element], after: list[Element]) -> list[dict]:
    old, new = ({e.name: e for e in side} for side in (before, after))
    enums = {n for e in before + after if e.kind == "enum" for n in (e.name, e.name.split(".")[-1])}
    oneofs = {(e.parent, e.oneof) for e in before if e.oneof}
    numbered: dict[tuple[str, str], Element] = {}
    for e in before:
        if e.kind in {"field", "value"}:
            numbered.setdefault((e.parent, e.number), e)
    rows, matched = [], set()
    for name, item in new.items():
        was = old.get(name)
        if not was and item.kind in {"field", "value"}:
            # A field is its number. With another name it is the same field, renamed.
            same = numbered.get((item.parent, item.number))
            was = same if same and same.name not in new else None
        if was:
            matched.add(was.name)
        if was and was.text == item.text and was.oneof == item.oneof:
            continue
        risk = ""
        if was and item.kind == "field":
            risk = _field_risk(was, item, enums, oneofs)
        elif was and item.kind == "value":
            risk = (MISREAD if was.number != item.number else
                    "The same on the wire. Code and JSON that use the old name break." if was.name != item.name else "")
        elif was and item.kind == "rpc":
            risk = "Clients built from the old definition may not be able to call it."
        elif was and item.kind == "package" and any(e.kind == "service" for e in after):
            risk = "The full name of every call changes, so old clients get UNIMPLEMENTED."
        elif not was and item.kind == "field" and item.label == "required":
            risk = "The new version rejects messages from old clients, which lack this field."
        elif not was and item.kind in {"field", "value"} and (clash := numbered.get((item.parent, item.number))):
            if new[clash.name].number != item.number:  # that one was given another number
                risk = MISREAD
        rows.append(_row(was, item, risk))
    for name, item in old.items():
        if name not in matched and name not in new:
            rows.append(_row(item, None, _removed_risk(item, new.get(item.parent))))
    return _without_members(rows, old, new)
