from review_tool.symbols import changed_symbols, is_test_path, symbols


def summary(old, new, language, path="x"):
    return [(c.change, c.symbol.kind, c.symbol.name)
            for c in changed_symbols(old.encode(), new.encode(), path, language)]


def test_python_method_change_also_reports_its_class():
    old = "class A:\n    def __init__(self):\n        self.x = 1\n\n    def f(self):\n        return 1\n"
    new = old.replace("self.x = 1", "self.x = 2")
    changes = changed_symbols(old.encode(), new.encode(), "a.py", "python")
    assert [c.symbol.name for c in changes] == ["A", "A.__init__"]
    assert changes[0].constructor_changed
    assert changes[0].changed_methods == ["A.__init__"]


def test_python_moved_function_is_not_a_change():
    a, b = "def a():\n    return 1\n", "def b():\n    return 2\n"
    assert summary(a + "\n" + b, b + "\n" + a, "python") == []


def test_python_decorator_is_part_of_the_function():
    assert summary("def f():\n    pass\n", "@cached\ndef f():\n    pass\n", "python") == [
        ("modified", "function", "f")
    ]


def test_added_and_removed():
    assert summary("def f():\n    pass\n", "def g():\n    pass\n", "python") == [
        ("removed", "function", "f"),
        ("added", "function", "g"),
    ]


def test_rust_methods_doc_comments_and_inline_tests():
    old = (
        "pub struct S { n: u8 }\nimpl S {\n    /// Makes one.\n    pub fn new() -> Self { S { n: 0 } }\n}\n"
        "#[cfg(test)]\nmod tests {\n    #[test]\n    fn works() { assert!(true); }\n}\n"
    )
    new = old.replace("Makes one.", "Makes one. Never panics.").replace("true", "1 == 1")
    changes = changed_symbols(old.encode(), new.encode(), "s.rs", "rust")
    assert [c.symbol.name for c in changes] == ["S", "S::new"]
    assert changes[1].symbol.is_constructor
    assert changes[1].symbol.start == 3


def test_cpp_overloads_are_told_apart():
    old = "struct S {\n  int f(int a) { return a; }\n  int f(char a) { return a; }\n};\n"
    new = old.replace("int f(char a) { return a; }", "int f(char a) { return a + 1; }")
    changes = changed_symbols(old.encode(), new.encode(), "s.h", "cpp")
    assert [(c.symbol.name, c.symbol.start) for c in changes] == [("S", 1), ("S::f", 3)]


def test_cpp_macros_and_conditionals_do_not_hide_the_class():
    source = b"""\
#ifndef GUARD_H
#error no
#else
class Table {
    Table() : n(0) {}
    MY_LIB_NOINLINE void grow() {
#    if MY_LIB_FAST
        if (n > 1) {
#    else
        if (n > 1 && n < 9) { // the longer branch
            // is kept
#    endif
            n *= 2;
        }
    }
    int n;
};
#endif
"""
    found = symbols(source, "cpp")
    assert [s.name for s in found] == ["Table", "Table::Table", "Table::grow"]
    assert found[1].is_constructor
    assert "MY_LIB_FAST" in found[2].text  # read from the source, not from the cleaned copy


def test_cpp_tests_are_named_by_their_own_name():
    source = b"TEST_F(Recorder, stops)\n{\n  a();\n}\nTEST(Player, pauses) { b(); }\nvoid TESTER(int a) {}\n"
    assert [s.name for s in symbols(source, "cpp")] == ["stops", "pauses", "TESTER"]


def test_test_paths():
    for path in ("tests/test_a.py", "test/unit/a.cpp", "src/a_test.cc", "test_a.py", "pkg/tests/x.rs"):
        assert is_test_path(path), path
    for path in ("src/contest.py", "src/latest/a.rs", "attest.cpp"):
        assert not is_test_path(path), path


def public(source, language):
    return [s.name for s in symbols(source.encode(), language) if not s.internal]


def test_python_internal_names():
    source = """\
class A:
    def __init__(self): pass
    def __private(self): pass
    def _helper(self): pass
    def get(self): pass
    class _Link:
        def insert(self): pass
def _module_helper(): pass
def f(): pass
"""
    assert public(source, "python") == ["A", "A.__init__", "A.get", "f"]


def test_cpp_access_sections_and_namespaces():
    source = """\
class A {
    int hidden() { return 1; }
public:
    A() {}
    static int make() { return 1; }
    template <class T> int get(T t) { return 1; }
private:
    template <class T> int put(T t) { return 1; }
    struct Node { int f() { return 1; } };
    friend bool operator==(A a, A b) { return true; }
};
struct S { int open() { return 1; } protected: int shut() { return 1; } };
namespace { int a() { return 1; } }
namespace detail { class T { int b() { return 1; } }; }
static int c() { return 1; }
static inline int d() { return 1; }
"""
    assert public(source, "cpp") == ["A", "A::A", "A::make", "A::get", "A::operator==", "S", "S::open", "detail::T", "d"]


def test_rust_visibility():
    source = """\
pub struct S;
struct Hidden;
impl S { pub fn new() -> S { S } fn grow(&self) {} pub(crate) fn near(&self) {} }
impl Clone for S { fn clone(&self) -> S { S } }
impl Hidden { pub fn f(&self) {} }
pub trait T { fn need(&self); }
fn free() {}
"""
    assert public(source, "rust") == ["S", "S::new", "S::near", "S::clone", "T", "T::need"]


def test_a_change_in_a_private_helper_class_reports_the_class_around_it():
    old = "class A:\n    class _Link:\n        def insert(self):\n            return 1\n\n    def f(self):\n        return 1\n"
    changes = changed_symbols(old.encode(), old.replace("1", "2", 1).encode(), "a.py", "python")
    assert [(c.symbol.name, c.internal) for c in changes] == [
        ("A", False), ("A._Link", True), ("A._Link.insert", True)]
    assert not changes[0].constructor_changed
