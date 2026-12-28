"""Tests that got weaker between `odd lock` and now.

A green AC says the check passed, not why: the code may have got right or the test may have got
weaker. This compares every test file that existed at the lock (the baseline tree `odd lock` stores)
with what it is today. No attribution of files to ACs: any weakening while the feature is open counts.

Two families of signals, both heuristics and on purpose cheap: a person at a terminal can accept a hit.

Counts per file, over text: fewer tests, fewer assertion lines, more skip markers. Not diff lines, so
rewording an assertion or renaming a test is not one.

Assertions weakened in place, which keep the count. Only occurrences the baseline doesn't have:
- trivial assertion: one that can't fail. In Python, read with `ast`: `assertTrue(True)`, `assert 1`,
  `assertEqual(x, x)` (identical expressions without a call), `assertIsNotNone(<literal>)`. In other
  languages, and in Python that doesn't parse, a regex per line for literal tautologies
  (`expect(true).toBe(true)`, `XCTAssert(true)`, `assert!(true)`, `#expect(true)`).
- swallowed failure (Python): a `try` whose handler catches `AssertionError`, or catches everything
  around an assertion, and doesn't raise.
- assertion reduced to a truthiness check (Python): a comparison that left a test and a new
  `assertTrue(a)` / `assert a` / `assertIsNotNone(a)` on one of its operands in the same test.
- fewer expected exception (Python): fewer `assertRaises` / `pytest.raises` in the file.

Limits. A changed expected value (`assertEqual(f(), 5)` to `assertEqual(f(), 4)`) is not detected:
nothing here can tell a weakening from a fix. Neither is a tautology the patterns don't know
(`assertTrue(1 < 2)`, a helper that always passes, `assertEqual(f(), f())`, which may be a real
check). Outside Python only one-line literal tautologies are seen. Skip markers are a net count:
one removed and one added cancel out. And it can be wrong the other way: an `assertTrue(x)` added
next to a comparison that was rewritten is reported as a reduction.
"""
from __future__ import annotations

import ast
import re
import subprocess
import warnings
from collections import Counter
from pathlib import Path

TEST_DIR = re.compile(r"(^|/)(tests?|__tests__|specs?|[^/]*Tests)/")
# test_x.py, x_test.go, x_spec.rb, x.test.ts, x.spec.js, XTests.swift
TEST_NAME = re.compile(r"(^|/)(test_[^/]*|[^/]*_(test|spec)\.[^/.]+|[^/]*\.(test|spec)\.[^/.]+|[^/]*Tests?\.[^/.]+)$")

# One match per line. Python, Swift (XCTest and Testing), Go, JS/TS runners, JUnit, Rust, .NET.
TEST = re.compile(r"^\s*(async\s+)?def\s+test\w*\s*\(|\bfunc\s+[Tt]est\w*\s*\(|@Test\b"
                  r"|^\s*(it|test)(\.\w+)*\s*[(`]|#\[(\w+::)?test\]|\[(Fact|Theory|Test|TestMethod)\]")
ASSERTION = re.compile(r"assert|\bexpect\w*\s*\(|#expect|#require|XCTFail|XCTUnwrap|\.should\b"
                       r"|\bt\.(Error|Fatal|Fail)\w*\(|\braises\b|\bverify\(", re.IGNORECASE)
SKIP = re.compile(r"[.@]skip|\bskip\w*\s*\(|XCTSkip|xfail|\.only\b|^\s*x(it|describe|test)\s*\("
                  r"|^\s*f(it|describe)\s*\(|@Disabled|@Ignore\b|\.disabled\b|\.todo\b|#\[ignore\]|expectedFailure", re.IGNORECASE)


# In place: literal tautologies on one line, for what `ast` can't read.
_LIT = r"""(?:[Tt]rue|[Ff]alse|nil|null|None|\d+(?:\.\d+)?|"[^"]*"|'[^']*')"""
TRIVIAL = re.compile(
    rf"\bexpect\(\s*(?P<a>{_LIT})\s*\)\s*\.(?:to\.(?:be\.)?)?(?:toBe|toEqual|toStrictEqual|equals?|eql)\(\s*(?P=a)\s*\)"
    r"|\bexpect\(\s*true\s*\)\s*\.toBeTruthy\(|\bexpect\(\s*false\s*\)\s*\.toBeFalsy\("
    r"|(?:\bXCTAssert(?:True)?|\bassert(?:True|_true|_|\.ok|\.True)?|\brequire\.True|\bassert!|#expect|#require)"
    r"\s*\(\s*(?:t\s*,\s*)?(?:Bool\(\s*true\s*\)|[Tt]rue)\s*[,)]"
    r"|(?:\bXCTAssertFalse|\bassert(?:False|_false|\.False)|\brequire\.False)\s*\(\s*(?:t\s*,\s*)?[Ff]alse\s*[,)]"
    rf"|(?:\bXCTAssertEqual|\bassertEquals?|\bassert_eq!|\bassert_equal|\bassert\.(?:strict|deep|deepStrict)?[Ee]quals?"
    rf"|\brequire\.Equal)\s*\(\s*(?:t\s*,\s*)?(?P<b>{_LIT})\s*,\s*(?P=b)\s*[,)]"
    r"|^assert\s+(?:True|1)\s*(?:,|$)")
COMMENT = re.compile(r"(^|\s)(//|#\s).*$")

# In place, Python: the names `ast` looks for.
TRUTHY = {"assertTrue", "assert_", "assertIsNotNone"}
ONE_OPERAND = TRUTHY | {"assertFalse", "assertIsNone"}
SAME = {"assertEqual", "assertEquals", "assertIs", "assertAlmostEqual", "assertCountEqual", "assertListEqual",
        "assertDictEqual", "assertSetEqual", "assertTupleEqual", "assertSequenceEqual", "assertMultiLineEqual",
        "assertLessEqual", "assertGreaterEqual", "assert_equal"}
RAISES = {"assertRaises", "assertRaisesRegex", "assertWarns", "assertWarnsRegex", "raises", "warns"}
CATCH_ALL = {"Exception", "BaseException"}


def is_test_path(path: str) -> bool:
    return bool(TEST_DIR.search(path) or TEST_NAME.search(path))


def count(pattern: re.Pattern, text: str) -> int:
    return sum(1 for line in text.splitlines() if pattern.search(line))


def plural(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def signals(path: str, before: str, after: str | None) -> list[str]:
    """How the file got weaker from `before` to `after` (`None`: it is gone). Empty if it didn't."""
    if after is None:
        return ["deleted"]
    out = []
    tests, assertions = count(TEST, before), count(ASSERTION, before)
    lost = tests - count(TEST, after)
    if lost > 0:
        out.append(plural(lost, "fewer test"))
    lost = assertions - count(ASSERTION, after)
    if lost > 0:
        out.append(plural(lost, "fewer assertion"))
    added = count(SKIP, after) - count(SKIP, before)
    if added > 0:
        out.append(plural(added, "more skip marker"))
    out += in_place(path, before, after)
    if not tests and not assertions and TEST_NAME.search(path):
        # Nothing the patterns recognize: the size is the only thing left to look at.
        lost = len([l for l in before.splitlines() if l.strip()]) - len([l for l in after.splitlines() if l.strip()])
        if lost > 0:
            out.append(plural(lost, "fewer line"))
    return out


def in_place(path: str, before: str, after: str) -> list[str]:
    """Assertions of `after` that got weaker where they stand: the counts don't see them."""
    if path.endswith(".py"):
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                return python_signals(_Facts(ast.parse(before)), _Facts(ast.parse(after)))
        except Exception:  # Doesn't parse (or is too deep to walk): read as lines, like any other language.
            pass
    new = sum((trivial_lines(after) - trivial_lines(before)).values())
    return [plural(new, "trivial assertion")] if new else []


def trivial_lines(text: str) -> Counter:
    lines = (COMMENT.sub("", line).strip() for line in text.splitlines())
    return Counter(line for line in lines if TRIVIAL.search(line))


def python_signals(before: "_Facts", after: "_Facts") -> list[str]:
    out = []
    for noun, old, new in (("trivial assertion", before.trivial, after.trivial),
                           ("swallowed failure", before.swallowed, after.swallowed)):
        lines = fresh(old, new)
        if lines:
            out.append(located(noun, lines))
    lines = []
    for scope, new in after.assertions.items():
        old = before.assertions.get(scope)
        if old:
            lines += reduced(old, new)
    if lines:
        out.append(located("assertion reduced to a truthiness check", sorted(lines)))
    lost = before.raises - after.raises
    if lost > 0:
        out.append(plural(lost, "fewer expected exception"))
    return out


def located(noun: str, lines: list[int]) -> str:
    return f"{plural(len(lines), noun)} ({'line' if len(lines) == 1 else 'lines'} {', '.join(map(str, lines))})"


def fresh(before: list[tuple], after: list[tuple]) -> list[int]:
    """Lines of the `(scope, key, line)` of `after` that `before` doesn't account for.

    An occurrence is first paired with one in the same function, then with one anywhere: a test that
    was renamed or moved carries its own.
    """
    scoped = Counter((scope, key) for scope, key, _ in before)
    loose = Counter(key for _, key, _ in before)
    rest = []
    for scope, key, line in after:
        if scoped[scope, key] > 0:
            scoped[scope, key] -= 1
            loose[key] -= 1
        else:
            rest.append((key, line))
    out = []
    for key, line in rest:
        if loose[key] > 0:
            loose[key] -= 1
        else:
            out.append(line)
    return sorted(out)


def reduced(before: list[tuple], after: list[tuple]) -> list[int]:
    """Lines of the truthiness checks new in a function on an operand of a comparison that left it.

    Each item is `(key, operands, parts, truthy, line)`.
    """
    old, new = Counter(item[0] for item in before), Counter(item[0] for item in after)
    gone = []
    for key, operands, parts, _, _ in before:
        if new[key] > 0:
            new[key] -= 1
        elif len(operands) > 1:
            gone.append(parts)
    out = []
    for key, operands, _, truthy, line in after:
        if old[key] > 0:
            old[key] -= 1
            continue
        if not truthy:
            continue
        for parts in gone:
            if operands[0] in parts:
                gone.remove(parts)
                out.append(line)
                break
    return out


def _name(node: ast.AST) -> str:
    if isinstance(node, ast.Call):
        node = node.func
    return node.attr if isinstance(node, ast.Attribute) else node.id if isinstance(node, ast.Name) else ""


def _calls(node: ast.AST) -> bool:
    return any(isinstance(n, ast.Call) for n in ast.walk(node))


def _same(a: ast.AST, b: ast.AST) -> bool:
    """Identical expressions. With a call in them they may differ at run time: `assertEqual(f(), f())`."""
    return ast.dump(a) == ast.dump(b) and not _calls(a)


def _always_true(node: ast.AST) -> bool:
    if isinstance(node, ast.Constant):
        return bool(node.value)
    if isinstance(node, ast.Tuple):
        return bool(node.elts)  # assert (x, "message")
    return (isinstance(node, ast.Compare) and len(node.ops) == 1
            and isinstance(node.ops[0], (ast.Eq, ast.Is, ast.LtE, ast.GtE)) and _same(node.left, node.comparators[0]))


def _literal(node: ast.AST) -> bool:
    return (isinstance(node, (ast.List, ast.Tuple, ast.Dict, ast.Set, ast.JoinedStr))
            or isinstance(node, ast.Constant) and node.value is not None)


def _trivial_call(name: str, args: list) -> bool:
    if not args:
        return False
    first = args[0]
    if name in ("assertTrue", "assert_"):
        return _always_true(first)
    if name == "assertFalse":
        return isinstance(first, ast.Constant) and not first.value
    if name == "assertIsNotNone":
        return _literal(first)
    if name == "assertIsNone":
        return isinstance(first, ast.Constant) and first.value is None
    return name in SAME and len(args) > 1 and _same(first, args[1])


def _operands(node: ast.AST) -> list:
    return [node.left, *node.comparators] if isinstance(node, ast.Compare) else [node]


def _asserts(nodes: list) -> bool:
    return any(isinstance(n, ast.Assert) or isinstance(n, ast.Call) and _name(n).startswith("assert")
               for node in nodes for n in ast.walk(node))


def _swallows(node: ast.AST) -> bool:
    for handler in node.handlers:
        caught = handler.type.elts if isinstance(handler.type, ast.Tuple) else [handler.type]
        names = {"" if c is None else _name(c) for c in caught}
        if not ("AssertionError" in names or names & (CATCH_ALL | {""}) and _asserts(node.body)):
            continue
        inside = [n for stmt in handler.body for n in ast.walk(stmt)]
        if not any(isinstance(n, ast.Raise) or isinstance(n, ast.Call) and _name(n) == "fail" for n in inside):
            return True
    return False


class _Facts:
    """What a Python test file asserts, as far as the in-place signals need."""

    def __init__(self, tree: ast.AST):
        self.trivial: list[tuple] = []     # (scope, key, line)
        self.swallowed: list[tuple] = []   # (scope, key, line)
        self.assertions: dict = {}         # scope -> [(key, operands, parts, truthy, line)]
        self.raises = 0
        self.visit(tree, "")

    def visit(self, node: ast.AST, scope: str) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            scope = f"{scope}.{node.name}"
        elif isinstance(node, ast.Assert):
            self.assertion(node, scope, "assert", _operands(node.test), _always_true(node.test),
                           not isinstance(node.test, ast.Compare))
        elif isinstance(node, ast.Call):
            name = _name(node)
            if name in RAISES:
                self.raises += 1
            elif name.startswith("assert"):
                operands = _operands(node.args[0]) if name in ONE_OPERAND and node.args else list(node.args)
                self.assertion(node, scope, name, operands, _trivial_call(name, node.args),
                               name in TRUTHY and len(operands) == 1)
        elif isinstance(node, (ast.Try, getattr(ast, "TryStar", ast.Try))) and _swallows(node):
            self.swallowed.append((scope, ast.dump(ast.Module(body=node.handlers, type_ignores=[])), node.lineno))
        for child in ast.iter_child_nodes(node):
            self.visit(child, scope)

    def assertion(self, node: ast.AST, scope: str, name: str, operands: list, trivial: bool, truthy: bool) -> None:
        key = ast.dump(node)
        if trivial:
            self.trivial.append((scope, key, node.lineno))
            return
        dumps = [ast.dump(o) for o in operands]
        parts = {ast.dump(n) for o in operands for n in ast.walk(o) if isinstance(n, ast.expr)}
        self.assertions.setdefault(scope, []).append((key, dumps, parts, truthy and bool(dumps), node.lineno))


def weakened(root: Path, baseline: str, current: str) -> list[tuple[str, list[str]]]:
    """Test files of the `baseline` git tree that are weaker in the `current` one, with their signals.

    Empty when the comparison can't be made (no git, or the baseline tree is gone): the check never
    breaks a close on its own failure.
    """
    def git(*args: str) -> str | None:
        proc = subprocess.run(["git", *args], cwd=root, capture_output=True)
        return proc.stdout.decode(errors="replace") if proc.returncode == 0 else None

    diff = git("diff", "--name-status", "-M", "-z", baseline, current)
    if not diff:
        return []
    out = []
    fields = diff.split("\0")
    i = 0
    while i < len(fields) and fields[i]:
        status = fields[i][0]
        old = new = fields[i + 1]
        i += 2
        if status in "RC":
            new = fields[i]
            i += 1
        if status not in "MDR" or not is_test_path(old):
            continue
        before = git("cat-file", "blob", f"{baseline}:{old}")
        if before is None:
            continue
        after = None if status == "D" else git("cat-file", "blob", f"{current}:{new}")
        found = signals(old, before, after)
        if found:
            out.append((new, found))
    return out
