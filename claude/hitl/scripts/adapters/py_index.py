"""py-ast@3 adapter for hitl-index (stdlib only; run with python3 -I).

stdin:  {"files": [{"path": rel, "content": str}], "testGlobs"?: [...], "testFiles"?: [rel]}
stdout: {"results": [AdapterFileResult]}  (see design §E.3.1)

Kinds: class, suite, function, method, test, and (py-ast@3, hitl 0.29) const: a module-level `NAME = value` or
`NAME: T = value` whose NAME is UPPER_CASE (leading underscores and digits allowed), or any module-level name annotated
`Final` / `Final[...]`. Lower-case module variables (`logger = ...`, `app = FastAPI()`) are not indexed. A const's doc
(intent + tags) is the string literal right after the assignment (an attribute docstring), else the block of `#`
comment lines directly above it (no blank line between; `#:` accepted). Its signature is `NAME` or `NAME: T`, its body
the value expression. A name bound twice at module level, or also bound there by a def/class/import, is not indexed.
"""
import ast
import inspect
import io
import json
import re
import sys
import tokenize

STUB = re.compile(r"raise\s+NotImplementedError\s*\(\s*[rRbBuUfF]*(\"\"\"|'''|\"|')TODO\(impl\)")
# a `hitl: tidy` marker line (scripts/lib/tidymark.mjs) is never part of a constant's comment doc
TIDY_MARK = re.compile(r"#+\s*hitl:\s*tidy(?![a-z0-9])", re.I)
SKIP_DECO = re.compile(r"(^|\.)(skip\w*|xfail|expectedFailure)$")
CONST_NAME = re.compile(r"^_*[A-Z][A-Z0-9_]*$")


class Src:
    def __init__(self, text):
        self.text = text
        self.starts = [0]
        for i, ch in enumerate(text):
            if ch == "\n":
                self.starts.append(i + 1)
        self.comments = []  # (line, col, text)
        self.ops = []  # (line, col, string) for ':' tokens
        try:
            for tok in tokenize.generate_tokens(io.StringIO(text).readline):
                if tok.type == tokenize.COMMENT:
                    self.comments.append((tok.start[0], tok.start[1], tok.string))
                elif tok.type == tokenize.OP and tok.string in ":()[]{}":
                    self.ops.append((tok.start[0], tok.start[1], tok.string))
        except (tokenize.TokenError, IndentationError, SyntaxError):
            pass

    def off(self, line, col):
        # ast col offsets are UTF-8 byte offsets; convert to str index
        start = self.starts[line - 1]
        line_text = self.text[start:self.starts[line] if line < len(self.starts) else len(self.text)]
        return start + len(line_text.encode("utf-8")[:col].decode("utf-8", "ignore"))

    def tok_off(self, line, col):  # tokenize cols are str indexes
        return self.starts[line - 1] + col

    def header_colon(self, node):
        """(line, col) of the ':' that ends a def/class header."""
        first = node.body[0]
        lo = (node.lineno, node.col_offset)
        hi = (first.lineno, first.col_offset)
        depth, best = 0, None
        for line, col, s in self.ops:
            if (line, col) < lo:
                continue
            if (line, col) >= hi:
                break
            if s in "([{":
                depth += 1
            elif s in ")]}":
                depth -= 1
            elif s == ":" and depth == 0:
                best = (line, col)
        return best


def unparse(n):
    try:
        return ast.unparse(n)
    except Exception:
        return None


def ann_type(a):
    if a is None:
        return None
    if isinstance(a, ast.Constant) and isinstance(a.value, str):
        return a.value
    if isinstance(a, (ast.Name, ast.Attribute)):
        return unparse(a)
    return None


def is_doc_stmt(stmt):
    return isinstance(stmt, ast.Expr) and isinstance(getattr(stmt, "value", None), ast.Constant) and isinstance(stmt.value.value, str)


def is_final(ann):
    """`Final`, `Final[T]`, `typing.Final`, `t.Final[T]`."""
    t = ann.value if isinstance(ann, ast.Subscript) else ann
    return (isinstance(t, ast.Name) and t.id == "Final") or (isinstance(t, ast.Attribute) and t.attr == "Final")


def module_bindings(tree):
    """name -> how many module-level statements bind it (def, class, import, assignment with a value)."""
    out = {}

    def bind(n):
        out[n] = out.get(n, 0) + 1

    def targets(t):
        if isinstance(t, ast.Name):
            bind(t.id)
        elif isinstance(t, (ast.Tuple, ast.List)):
            for e in t.elts:
                targets(e)
        elif isinstance(t, ast.Starred):
            targets(t.value)

    for st in tree.body:
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            bind(st.name)
        elif isinstance(st, (ast.Import, ast.ImportFrom)):
            for a in st.names:
                bind((a.asname or a.name).split(".")[0])
        elif isinstance(st, ast.Assign):
            for t in st.targets:
                targets(t)
        elif isinstance(st, ast.AugAssign) or (isinstance(st, ast.AnnAssign) and st.value is not None):
            targets(st.target)
    return out


def calls_in(nodes):
    out, seen = [], set()
    found = []
    for root in nodes:
        for n in ast.walk(root):
            if isinstance(n, ast.Call):
                f = n.func
                if isinstance(f, ast.Name):
                    found.append((f.lineno, f.col_offset, f.id, None))
                elif isinstance(f, ast.Attribute):
                    found.append((f.end_lineno, f.end_col_offset, f.attr, unparse(f.value)))
    for _, _, name, qual in sorted(found, key=lambda x: (x[0], x[1])):
        if (qual, name) not in seen:
            seen.add((qual, name))
            out.append({"name": name, "qualifier": qual})
    return out


def self_locals(cls):
    loc = {}
    for st in cls.body:
        if isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name):
            t = ann_type(st.annotation)
            if t:
                loc["self." + st.target.id] = t
    for st in cls.body:
        if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)) and st.name == "__init__":
            for n in ast.walk(st):
                if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Attribute) and isinstance(n.target.value, ast.Name) and n.target.value.id == "self":
                    t = ann_type(n.annotation)
                    if t:
                        loc["self." + n.target.attr] = t
                elif isinstance(n, ast.Assign) and isinstance(n.value, ast.Call) and isinstance(n.value.func, (ast.Name, ast.Attribute)):
                    for tg in n.targets:
                        if isinstance(tg, ast.Attribute) and isinstance(tg.value, ast.Name) and tg.value.id == "self":
                            loc["self." + tg.attr] = unparse(n.value.func)
    return loc


def deco_skip(node):
    for d in node.decorator_list:
        target = d.func if isinstance(d, ast.Call) else d
        name = unparse(target) or ""
        if SKIP_DECO.search(name):
            return True
    return False


def parse_file(f, test_file):
    path, text = f["path"], f["content"]
    res = {"path": path, "lang": "py", "imports": [], "symbols": [], "warnings": [], "parseError": None}
    try:
        tree = ast.parse(text, filename=path)
    except SyntaxError as e:
        res["parseError"] = "SyntaxError: %s (line %s)" % (e.msg, e.lineno)
        return res
    src = Src(text)

    def nested_doc_ranges(cls):
        """[start, end) offsets of the docstrings of the symbols nested in cls (methods, nested classes, recursively)."""
        out = []
        for st in cls.body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                d = st.body[0] if st.body and is_doc_stmt(st.body[0]) else None
                if d is not None:
                    out.append((src.off(d.lineno, d.col_offset), src.off(d.end_lineno, d.end_col_offset)))
                if isinstance(st, ast.ClassDef):
                    out.extend(nested_doc_ranges(st))
        return out

    for st in tree.body:
        if isinstance(st, ast.Import):
            for a in st.names:
                res["imports"].append({"from": a.name, "names": [{"name": "*", "alias": a.asname, "typeOnly": False}]})
        elif isinstance(st, ast.ImportFrom):
            mod = "." * (st.level or 0) + (st.module or "")
            res["imports"].append({"from": mod, "names": [{"name": a.name, "alias": a.asname, "typeOnly": False} for a in st.names]})

    def emit(node, qual, kind, parent, exported, extra_locals=None, test=None):
        start_line = node.decorator_list[0].lineno if node.decorator_list else node.lineno
        start_col = node.decorator_list[0].col_offset - 1 if node.decorator_list else node.col_offset
        s0 = src.off(start_line, max(start_col, 0))
        colon = src.header_colon(node)
        if colon is None:
            return
        c_off = src.tok_off(*colon)
        end = src.off(node.end_lineno, node.end_col_offset)
        body = node.body
        doc_stmt = body[0] if body and is_doc_stmt(body[0]) else None
        body_start = src.off(doc_stmt.end_lineno, doc_stmt.end_col_offset) if doc_stmt else c_off + 1
        body_text = text[body_start:end]
        if kind in ("class", "suite"):
            # the docstrings of nested symbols (methods, nested classes) are their intent, not this class's body:
            # blank them (newlines kept) so a nested doc edit or tag strip leaves the class bodyHash alone, as
            # JSDoc / Lua doc comments are already dropped from an enclosing body by the comment stripper
            chars = None
            for a, b in nested_doc_ranges(node):
                a, b = max(a, body_start), min(b, end)
                if a >= b:
                    continue
                if chars is None:
                    chars = list(body_text)
                for i in range(a - body_start, b - body_start):
                    if chars[i] != "\n":
                        chars[i] = " "
            if chars is not None:
                body_text = "".join(chars)
        fn_like = kind in ("function", "method", "test")
        # py-ast@3 (hitl 0.29): a class whose body still has a `TODO(impl)` comment (also one after its last statement,
        # indented inside it, as in `# TODO(impl): define audit fields`) is unfinished data. Not hashed.
        todo_open = False
        if kind == "class":
            lines = text.split("\n")
            last = node.end_lineno
            n = node.end_lineno + 1
            while n <= len(lines):
                ln = lines[n - 1]
                st_ = ln.lstrip()
                if not st_:
                    n += 1
                    continue
                if st_.startswith("#") and len(ln) - len(st_) > node.col_offset:
                    last = n
                    n += 1
                    continue
                break
            todo_open = any(colon[0] <= line <= last and col > node.col_offset and re.match(r"#\s*TODO\(impl[\s):]", s)
                            for line, col, s in src.comments)
        comment_lines = []
        if fn_like:
            for line, col, s in src.comments:
                o = src.tok_off(line, col)
                if body_start <= o < end:
                    comment_lines.append({"line": line, "text": s[1:].strip()})
        locals_ = {}
        if extra_locals:
            locals_.update(extra_locals)
        if kind != "class" and kind != "suite":
            args = node.args
            for a in list(getattr(args, "posonlyargs", [])) + list(args.args) + list(args.kwonlyargs):
                t = ann_type(a.annotation)
                if t:
                    locals_[a.arg] = t
        stmts = [s for s in body if s is not doc_stmt]
        res["symbols"].append({
            "name": qual, "kind": kind, "parentName": parent, "exported": exported,
            "async": isinstance(node, ast.AsyncFunctionDef),
            "sigText": text[s0:c_off].strip(),
            "doc": ast.get_docstring(node, clean=True),
            "bodyText": body_text,
            "commentLines": comment_lines,
            **({"todoOpen": True} if todo_open else {}),
            "stub": bool(fn_like and STUB.search(body_text)),
            "locals": locals_ if fn_like else {},
            "calleesRaw": calls_in(stmts) if fn_like else [],
            "span": {"start": start_line, "end": node.end_lineno},
            "docSpan": {"start": doc_stmt.lineno, "end": doc_stmt.end_lineno} if doc_stmt else None,
            "bodySpan": {"start": colon[0], "end": node.end_lineno},
            "test": test,
        })

    def walk_class(cls, prefix, parent, exported, cls_skip=False):
        qual = prefix + cls.name
        is_suite = test_file and cls.name.startswith("Test")
        emit(cls, qual, "suite" if is_suite else "class", parent, exported,
             test={"titlePath": [cls.name], "mode": "skip" if deco_skip(cls) else "active"} if is_suite else None)
        loc = self_locals(cls)
        skip = cls_skip or deco_skip(cls)
        for st in cls.body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
                mexp = exported and not st.name.startswith("_")
                if is_suite and st.name.startswith("test"):
                    mode = "skip" if (skip or deco_skip(st)) else "active"
                    emit(st, qual + "." + st.name, "test", qual, False, test={"titlePath": [cls.name, st.name], "mode": mode})
                else:
                    emit(st, qual + "." + st.name, "method", qual, mexp, extra_locals=loc)
            elif isinstance(st, ast.ClassDef):
                walk_class(st, qual + ".", qual, exported and not st.name.startswith("_"), skip)

    # py-ast@3: module constants (kind const), see the module docstring
    bound = module_bindings(tree)
    full_comments = {}  # line -> text of a comment that is alone on its line
    for line, col, s in src.comments:
        if not text[src.starts[line - 1]:src.tok_off(line, col)].strip():
            full_comments[line] = s

    def const_doc(st, nxt):
        """(doc, docSpan, last line of the symbol): the attribute docstring after it, else the comment block above."""
        if nxt is not None and is_doc_stmt(nxt):
            return inspect.cleandoc(nxt.value.value), {"start": nxt.lineno, "end": nxt.end_lineno}, nxt.end_lineno
        lines = []
        n = st.lineno - 1
        while n >= 1 and n in full_comments and not full_comments[n].startswith("#!"):
            if not TIDY_MARK.match(full_comments[n]):
                lines.append(n)
            n -= 1
        if not lines:
            return None, None, st.end_lineno
        lines.reverse()
        doc = "\n".join(re.sub(r"^#:?[ \t]?", "", full_comments[k]) for k in lines)
        return doc, {"start": lines[0], "end": lines[-1]}, st.end_lineno

    def emit_const(st, nxt):
        if isinstance(st, ast.Assign):
            if len(st.targets) != 1 or not isinstance(st.targets[0], ast.Name):
                return
            target, ann = st.targets[0], None
        elif isinstance(st, ast.AnnAssign):
            if not isinstance(st.target, ast.Name) or st.value is None:
                return
            target, ann = st.target, st.annotation
        else:
            return
        name = target.id
        if not (CONST_NAME.match(name) or (ann is not None and is_final(ann))) or bound.get(name, 0) != 1:
            return
        head = ann if ann is not None else target
        s0 = src.off(st.lineno, st.col_offset)
        h1 = src.off(head.end_lineno, head.end_col_offset)
        end = src.off(st.end_lineno, st.end_col_offset)
        eq = text.find("=", h1)
        if eq < 0 or eq >= end:
            return
        doc, doc_span, last = const_doc(st, nxt)
        res["symbols"].append({
            "name": name, "kind": "const", "parentName": None, "exported": not name.startswith("_"), "async": False,
            "sigText": text[s0:h1].strip(), "doc": doc, "bodyText": text[eq + 1:end],
            "commentLines": [], "stub": False, "locals": {}, "calleesRaw": [],
            "span": {"start": st.lineno, "end": last}, "docSpan": doc_span,
            "bodySpan": {"start": text.count("\n", 0, eq) + 1, "end": st.end_lineno}, "test": None,
        })

    for i, st in enumerate(tree.body):
        if isinstance(st, (ast.Assign, ast.AnnAssign)):
            emit_const(st, tree.body[i + 1] if i + 1 < len(tree.body) else None)
        elif isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if test_file and st.name.startswith("test"):
                emit(st, st.name, "test", None, False, test={"titlePath": [st.name], "mode": "skip" if deco_skip(st) else "active"})
            else:
                emit(st, st.name, "function", None, not st.name.startswith("_"))
        elif isinstance(st, ast.ClassDef):
            walk_class(st, "", None, not st.name.startswith("_"))
    return res


def main():
    data = json.load(sys.stdin)
    test_files = set(data.get("testFiles") or [])
    out = []
    for f in data.get("files", []):
        try:
            out.append(parse_file(f, f["path"] in test_files))
        except Exception as e:  # never crash the batch
            out.append({"path": f["path"], "lang": "py", "imports": [], "symbols": [], "warnings": [], "parseError": "py-ast: %s" % e})
    json.dump({"results": out}, sys.stdout)


if __name__ == "__main__":
    main()
