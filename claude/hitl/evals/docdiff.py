"""What a run changed in one Python file, as JSON, for the tidy_* checks of evals/grade.mjs (0.31).

Read with ast and tokenize only, so the grade does not depend on the plugin's own comparison.
Usage: python3 -I docdiff.py <before> <after>
"""
import ast
import io
import json
import re
import sys
import tokenize

MARKER = re.compile(r"#\s*hitl:\s*tidy\b", re.I)
SKIP = (tokenize.NL, tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT, tokenize.ENCODING, tokenize.ENDMARKER)


def facts(path):
    text = open(path, encoding="utf-8").read()
    docs, at = {}, set()
    for node in ast.walk(ast.parse(text)):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.ClassDef)):
            doc = ast.get_docstring(node, clean=False)
            if doc is not None:
                at.add((node.body[0].lineno, node.body[0].col_offset))
            if not isinstance(node, ast.Module):
                docs[node.name] = doc
    code, comments, markers = [], [], 0
    for t in tokenize.generate_tokens(io.StringIO(text).readline):
        if t.type == tokenize.COMMENT:
            if MARKER.match(t.string):
                markers += 1
            else:
                comments.append(t.string)
        elif t.type not in SKIP and t.start not in at:
            code.append(t.string)
    return code, comments, markers, docs


def split(doc):
    """(prose, argument block, tag lines) of a docstring; the block as written."""
    prose, block, tags, inside = [], [], [], False
    for ln in (doc or "").split("\n"):
        if ln.strip().startswith("@"):
            tags.append(ln)
            inside = False
        elif ln.strip() == "Args:":
            inside = True
            block.append(ln)
        elif inside and (not ln.strip() or len(ln) - len(ln.lstrip()) > len(block[0]) - len(block[0].lstrip())):
            block.append(ln)
        else:
            inside = False
            prose.append(ln.strip())
    return {"prose": " ".join(p for p in prose if p), "block": "\n".join(block).rstrip(), "tags": tags}


a, b = facts(sys.argv[1]), facts(sys.argv[2])
print(json.dumps({"code": a[0] == b[0], "comments": a[1] == b[1], "markers": b[2],
                  "docs": {n: {"before": split(a[3][n]), "after": split(b[3].get(n))} for n in a[3]}}))
