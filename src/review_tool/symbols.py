"""Find the functions and classes that differ between two versions of a file."""

import re
from dataclasses import dataclass, field
from functools import cache
from pathlib import PurePosixPath

import tree_sitter_cpp
import tree_sitter_python
import tree_sitter_rust
from tree_sitter import Language, Node, Parser

SUFFIXES = {
    ".py": "python",
    ".pyi": "python",
    ".rs": "rust",
    **dict.fromkeys(
        (".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".hxx", ".ipp"), "cpp"
    ),
}
FUNCTIONS = {
    "python": {"function_definition"},
    "cpp": {"function_definition"},
    "rust": {"function_item", "function_signature_item"},
}
CLASSES = {
    "python": {"class_definition"},
    "cpp": {"class_specifier", "struct_specifier", "union_specifier"},
    "rust": {"struct_item", "enum_item", "union_item", "trait_item"},
}
# These name what is inside them, but are not reviewed themselves.
SCOPES = {
    "python": set(),
    "cpp": {"namespace_definition"},
    "rust": {"impl_item", "mod_item"},
}
LEADING = {"comment", "line_comment", "block_comment", "attribute_item"}
TEST_PATH = re.compile(r"(^|/)(tests?|testing)/|(^|/)(test_[^/]*|conftest)\.py$|_tests?\.\w+$")


@dataclass
class Symbol:
    name: str  # qualified, such as TTLCache.__setitem__
    kind: str  # function or class
    signature: str
    start: int  # first line, counted from 1, with its comments and decorators
    end: int
    text: str
    own_text: str  # for a class, its text without its methods
    parent: str = ""
    is_constructor: bool = False
    is_test: bool = False
    internal: bool = False  # not part of the interface that other code uses


@dataclass
class SymbolChange:
    change: str  # added, removed or modified
    path: str
    language: str
    old: Symbol | None
    new: Symbol | None
    # For a class: which of its methods changed, and whether a constructor did.
    changed_methods: list[str] = field(default_factory=list)
    constructor_changed: bool = False

    @property
    def symbol(self) -> Symbol:
        return self.new or self.old

    @property
    def internal(self) -> bool:
        # Code that was public before the change, or is now, matters to its callers.
        return all(s.internal for s in (self.old, self.new) if s)

    @property
    def signature_changed(self) -> bool:
        return bool(self.old and self.new and self.old.signature != self.new.signature)


@cache
def _parser(language: str) -> Parser:
    module = {
        "python": tree_sitter_python,
        "cpp": tree_sitter_cpp,
        "rust": tree_sitter_rust,
    }[language]
    return Parser(Language(module.language()))


_DIRECTIVE = re.compile(rb"[ \t]*#[ \t]*(\w*)")
# A macro with nothing between it and the next name or brace: an attribute, in effect.
_BARE_MACRO = re.compile(
    rb"(?<![\w.>:#])(?<!namespace )(?<!struct )(?<!class )(?<!enum )[A-Z][A-Z0-9]*_[A-Z0-9_]+(?=\s+[\w{\[~])"
)


def _blank(match) -> bytes:
    return re.sub(rb"[^\n]", b" ", match if isinstance(match, bytes) else match[0])


def _longest_branches(source: bytes) -> bytes:
    """Blank preprocessor lines, and all but the longest branch of each #if.

    Every byte keeps its position, so what is found can be read from the source.
    """
    lines = source.splitlines(keepends=True)
    hidden = [False] * len(lines)
    stack: list[list[int]] = []  # for each open #if, the lines of its directives
    continued = was_continued = False
    for number, line in enumerate(lines):
        directive = None if continued else _DIRECTIVE.match(line)
        continued = bool(directive or continued) and line.rstrip().endswith(b"\\")
        hidden[number] = hidden[number] or bool(directive) or was_continued
        was_continued = continued
        if not directive:
            continue
        word = directive[1]
        if word.startswith(b"if"):
            stack.append([number])
        elif word.startswith(b"el") and stack:
            stack[-1].append(number)
        elif word == b"endif" and stack:
            marks = [*stack.pop(), number]
            branches = list(zip(marks, marks[1:]))
            longest = max(branches, key=lambda pair: pair[1] - pair[0])
            for start, end in branches:
                if (start, end) != longest:
                    hidden[start:end] = [True] * (end - start)
    return b"".join(_blank(line) if hide else line for line, hide in zip(lines, hidden))


def _errors(node: Node) -> int:
    if node.is_error or node.is_missing:
        return 1
    return sum(map(_errors, node.children)) if node.has_error else 0


def _parse(source: bytes, language: str) -> Node:
    root = _parser(language).parse(source).root_node
    if language != "cpp" or not root.has_error:
        return root
    # The parser sees C++ before the preprocessor has run, so macros and #if can
    # confuse it. Try again without them. Positions stay the same.
    plain = _longest_branches(source)
    tries = [root] + [
        _parser(language).parse(text).root_node
        for text in (plain, _BARE_MACRO.sub(_blank, plain))
    ]
    return min(tries, key=_errors)


def language_of(path: str) -> str | None:
    return SUFFIXES.get(PurePosixPath(path).suffix.lower())


def is_test_path(path: str) -> bool:
    return bool(TEST_PATH.search(path))


def _squash(text: str) -> str:
    return " ".join(text.split())


def _text(node: Node | None) -> str:
    return node.text.decode(errors="replace") if node else ""


def _function_name(node: Node, language: str) -> str:
    if language != "cpp":
        return _text(node.child_by_field_name("name"))
    # In C++ the name is nested in the declarator: pointers, references, then the function.
    declarator = node.child_by_field_name("declarator")
    while declarator and declarator.type != "function_declarator":
        declarator = declarator.child_by_field_name("declarator") or next(
            (c for c in declarator.named_children if c.type.endswith("declarator")), None
        )
    if declarator:
        return _squash(_text(declarator.child_by_field_name("declarator")))
    return _squash(_text(node.child_by_field_name("declarator")))


def _scope_name(node: Node) -> str:
    if node.type == "impl_item":
        name = _text(node.child_by_field_name("type"))
        return _squash(re.sub(r"<.*", "", name, flags=re.S))
    return _squash(_text(node.child_by_field_name("name")))


def _is_internal(node: Node, name: str, language: str, in_trait: bool) -> bool:
    """Whether a definition is marked as private where it stands.

    C++ access sections are followed in `symbols`, as they are not part of the definition.
    """
    if language == "python":
        return name.startswith("_") and not (name.startswith("__") and name.endswith("__"))
    if language == "rust":
        # What a trait asks for has no `pub` of its own. Any `pub`, such as pub(crate), counts.
        return not in_trait and not any(c.type == "visibility_modifier" for c in node.children)
    if node.type == "namespace_definition":
        # Not `detail`: libraries do put public classes there, and name them with an alias.
        return not name
    words = {_text(c) for c in node.children if c.type == "storage_class_specifier"}
    return "static" in words and "inline" not in words and not in_trait


def _outer(node: Node) -> tuple[Node, Node]:
    """The first and last node of a definition with its decorators, template and comments."""
    whole = node
    while whole.parent and whole.parent.type in {"decorated_definition", "template_declaration"}:
        whole = whole.parent
    first = whole
    while (prev := first.prev_sibling) and prev.type in LEADING:
        # A comment that ends a line of code belongs to that code. Rust's doc
        # comments take in their line break, so they end on the next line.
        gap = first.start_point.row - prev.end_point.row
        before = prev.prev_sibling
        if gap > 1 or (before and before.end_point.row == prev.start_point.row
                       and before.type not in LEADING):
            break
        first = prev
    return first, whole


def symbols(source: bytes, language: str) -> list[Symbol]:
    found: list[Symbol] = []
    separator = "." if language == "python" else "::"

    def visit(node: Node, scope: list[str], parent: str, in_test: bool, hidden=False,
              private=False, member=False):
        """Record what is under node; returns the byte ranges of its functions.

        `hidden` is for what is inside internal code, `private` for the C++ access section,
        and `member` for C++ classes and Rust traits, where `static` or no `pub` is normal.
        """
        ranges = []
        for child in node.named_children:
            kind = child.type
            if kind == "access_specifier":
                private = _text(child).strip(" :") != "public"
                continue
            is_class = kind in CLASSES[language] and (
                child.child_by_field_name("body") or language == "rust"
            )
            if kind in FUNCTIONS[language]:
                name = _function_name(child, language)
                if not name:
                    continue
                first, last = _outer(child)
                body = child.child_by_field_name("body")
                end = body.start_byte if body else child.end_byte
                start = child.start_byte
                if child.parent.type == "template_declaration":
                    start = child.parent.start_byte
                text = source[first.start_byte : last.end_byte].decode(errors="replace")
                short = parent.rsplit(separator, 1)[-1]
                returns = _squash(_text(child.child_by_field_name("return_type")))
                found.append(
                    Symbol(
                        name=separator.join([*scope, name]),
                        kind="function",
                        signature=_squash(source[start:end].decode(errors="replace")).rstrip(" :"),
                        start=first.start_point.row + 1,
                        end=last.end_point.row + (last.end_point.column > 0),
                        text=text,
                        own_text=text,
                        parent=parent,
                        is_constructor=bool(parent)
                        and (
                            name in {"__init__", "__new__", "__post_init__"}
                            if language == "python"
                            else name == short
                            if language == "cpp"
                            else bool(re.search(rf"\b(Self|{re.escape(short)})\b", returns))
                            and "self" not in _text(child.child_by_field_name("parameters"))
                        ),
                        is_test=in_test or "#[test]" in text.split("fn ")[0],
                        internal=hidden or private or _is_internal(child, name, language, member),
                    )
                )
                ranges.append((first.start_byte, last.end_byte))
            elif is_class or kind in SCOPES[language]:
                name = _scope_name(child)
                inner = [*scope, name] if name else scope
                qualified = separator.join(inner)
                owner = qualified if is_class or kind == "impl_item" else ""
                test = in_test or (kind == "mod_item" and name in {"test", "tests"})
                first, last = _outer(child)
                at = len(found)
                body = child.child_by_field_name("body")
                internal = hidden or private
                if is_class or kind == "namespace_definition":
                    internal = internal or _is_internal(child, name, language, is_class and language == "cpp")
                methods = visit(
                    body, inner, owner, test, internal, private=kind == "class_specifier",
                    member=(is_class and language == "cpp") or kind == "trait_item"
                    or bool(kind == "impl_item" and child.child_by_field_name("trait")),
                ) if body else []
                if is_class:
                    own, position = b"", first.start_byte
                    for a, b in methods:
                        own += source[position:a]
                        position = b
                    own += source[position : last.end_byte]
                    end = body.start_byte if body else child.end_byte
                    found.insert(
                        at,
                        Symbol(
                            name=qualified,
                            kind="class",
                            signature=_squash(
                                source[child.start_byte : end].decode(errors="replace")
                            ).rstrip(" :"),
                            start=first.start_point.row + 1,
                            end=last.end_point.row + (last.end_point.column > 0),
                            text=source[first.start_byte : last.end_byte].decode(errors="replace"),
                            own_text=own.decode(errors="replace"),
                            is_test=test,
                            internal=internal,
                        ),
                    )
                ranges.append((first.start_byte, last.end_byte))
            else:
                # A friend defined in a class is public whatever section it is in.
                inside = private and kind != "friend_declaration"
                ranges += visit(child, scope, parent, in_test, hidden, inside, member)
        return ranges

    visit(_parse(source, language), [], "", False)
    if language == "rust":  # an impl block does not say whether its type is private
        private_types = {s.name for s in found if s.kind == "class" and s.internal}
        for symbol in found:
            symbol.internal = symbol.internal or symbol.parent in private_types
    return found


def _pair(old: list[Symbol], new: list[Symbol]):
    """Match symbols by name. Overloads match by text, then by signature, then in order."""
    left = list(old)
    pairs: list[tuple[Symbol | None, Symbol]] = []
    waiting = list(new)
    for same in (
        lambda a, b: a.text == b.text,
        lambda a, b: a.signature == b.signature,
        lambda a, b: True,
    ):
        rest = []
        for symbol in waiting:
            match = next(
                (o for o in left
                 if o.name == symbol.name and o.kind == symbol.kind and same(o, symbol)),
                None,
            )
            if match:
                left.remove(match)
                pairs.append((match, symbol))
            else:
                rest.append(symbol)
        waiting = rest
    pairs += [(None, symbol) for symbol in waiting]
    pairs.sort(key=lambda pair: pair[1].start)
    return pairs, left


def changed_symbols(
    old: bytes | None, new: bytes | None, path: str, language: str
) -> list[SymbolChange]:
    before = symbols(old, language) if old is not None else []
    after = symbols(new, language) if new is not None else []
    pairs, removed = _pair(before, after)
    functions, classes = [], []
    for o, n in pairs:
        change = "modified" if o else "added"
        if n.kind == "class":
            classes.append(SymbolChange(change, path, language, o, n))
        elif not o or o.text != n.text:
            functions.append(SymbolChange(change, path, language, o, n))
    for o in removed:
        target = classes if o.kind == "class" else functions
        target.append(SymbolChange("removed", path, language, o, None))
    kept = []
    for item in classes:
        name = item.symbol.name
        # A change inside a private helper class counts as one to the class around it.
        members = [f for f in functions if f.symbol.parent == name or f.internal
                   and f.symbol.parent.startswith((f"{name}.", f"{name}::"))]
        item.changed_methods = sorted({f.symbol.name for f in members})
        item.constructor_changed = any(f.symbol.is_constructor and f.symbol.parent == name for f in members)
        own = not item.old or not item.new or _squash(item.old.own_text) != _squash(item.new.own_text)
        # Rust can define a struct twice, under different cfg. Its methods count once.
        repeat = any(k.symbol.name == item.symbol.name for k in kept)
        if own or (members and not repeat):
            kept.append(item)
    result = [c for c in kept + functions if not c.symbol.is_test]
    return sorted(result, key=lambda c: (c.symbol.start, c.change != "removed", c.symbol.kind != "class"))
