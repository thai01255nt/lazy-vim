"""Facts about the docstrings of one Python file, as JSON, for evals/grade.mjs (0.31 checks args_*).

Read with ast and tokenize only, so the grade does not depend on the plugin's own parser.
Usage: python3 -I docstrings.py <file> <task-id>
"""
import ast
import io
import json
import re
import sys
import tokenize

text = open(sys.argv[1], encoding="utf-8").read()
task = re.compile(r"@task\b[^@\n]*\b%s\b" % re.escape(sys.argv[2]))
lines = text.split("\n")
comments = {t.start[0] for t in tokenize.generate_tokens(io.StringIO(text).readline) if t.type == tokenize.COMMENT}


def prose(node):
    doc = ast.get_docstring(node) or ""
    return "\n".join(ln for ln in doc.split("\n") if not ln.strip().startswith("@")).strip()


def entries(doc):
    """Names in the Args: block, or None without a block."""
    rows = doc.split("\n")
    if "Args:" not in rows:
        return None
    out = []
    for ln in rows[rows.index("Args:") + 1:]:
        if ln and not ln[0].isspace():
            break
        m = re.match(r"\s{1,4}(\*{0,2}\w+)\s*(?:\(.*?\))?:\s*(\S.*)?$", ln)
        if m:
            out.append(m[1])
    return out


def params(fn):
    a = fn.args
    names = [x.arg for x in a.posonlyargs + a.args]
    if names and names[0] in ("self", "cls"):
        names = names[1:]
    return names + (["*" + a.vararg.arg] if a.vararg else []) + [x.arg for x in a.kwonlyargs] + (["**" + a.kwarg.arg] if a.kwarg else [])


def members(cls):
    out = []
    for i, st in enumerate(cls.body):
        t = st.targets[0] if isinstance(st, ast.Assign) else st.target if isinstance(st, ast.AnnAssign) else None
        if not isinstance(t, ast.Name):
            continue
        nxt = cls.body[i + 1] if i + 1 < len(cls.body) else None
        literal = isinstance(nxt, ast.Expr) and isinstance(nxt.value, ast.Constant) and isinstance(nxt.value.value, str)
        above = st.lineno - 1 in comments and lines[st.lineno - 2].lstrip().startswith("#")
        out.append({"name": t.id, "described": literal or above or any(n in comments for n in range(st.lineno, st.end_lineno + 1))})
    return out


fns, classes = [], []
for node in ast.walk(ast.parse(text)):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and task.search(ast.get_docstring(node) or ""):
        fns.append({"name": node.name, "params": params(node), "args": entries(ast.get_docstring(node))})
    elif isinstance(node, ast.ClassDef) and task.search(ast.get_docstring(node) or ""):
        classes.append({"name": node.name, "prose": prose(node), "members": members(node)})
print(json.dumps({"functions": fns, "classes": classes}))
