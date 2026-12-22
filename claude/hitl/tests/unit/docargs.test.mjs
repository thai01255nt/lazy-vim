// 0.31 Google-style docstring blocks: parseDoc keeps them (and every stored hash), INTENT_ARGS in `hitl-index intents`,
// and what the skeleton lock sees when only the text beside a data member changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseDoc } from "../../scripts/lib/tags.mjs";
import { h, normalize } from "../../scripts/lib/hash.mjs";
import { argsBlock, argsFindings, pyParams } from "../../scripts/lib/docargs.mjs";
import { intents, sentences } from "../../scripts/lib/intents.mjs";
import { run as intentsCmd } from "../../scripts/cmd/intents.mjs";
import { computeDriftFrom } from "../../scripts/lib/drift.mjs";
import { emptyLock, planApproval } from "../../scripts/lib/lock.mjs";
import { emptyState } from "../../scripts/lib/state.mjs";
import { loadConfig } from "../../scripts/lib/config.mjs";
import { updateIndex, readIndex } from "../../scripts/lib/indexer.mjs";
import { readTasks } from "../../scripts/lib/tasksmd.mjs";
import py from "../../scripts/lib/adapters/py.mjs";
import { makeProject, write } from "./_project.mjs";

const skip = (await py.available()) ? false : "python3 not available";

const DOC = `Price one delivery, in cents.

Args:
    weight: grams;
        0 for a digital order.
    *codes: coupon codes.
    **extra: carrier options.

Returns:
    The price.

Raises:
    ValueError: the weight is negative.

@task QT-T1 @impl agent @status skeleton @prio 1
@calls round_money
@concurrency none`;

test("parseDoc: Args/Returns/Raises blocks stay in the intent with indentation and stars; the tags after them parse", () => {
  const { prose, tags, errors } = parseDoc(DOC);
  assert.equal(prose, DOC.split("\n\n@task")[0]);
  assert.deepEqual(errors, []);
  assert.deepEqual([tags.task, tags.impl, tags.prio, tags.calls, tags.concurrency], [["QT-T1"], "agent", 1, ["round_money"], "none"]);
  // a tag line right under an entry, and prose after a section, are not part of the section
  const p = parseDoc("Args:\n    a: one\n@calls f\n  tail\nNote:\n    kept flat");
  assert.equal(p.prose, "Args:\n    a: one\ntail\nNote:\nkept flat");
  assert.deepEqual(p.tags.calls, ["f"]);
});

test("the intent hash is taken over the same text as before 0.31: indentation, wrapping and the `*` of *args do not count", () => {
  const { hashProse } = parseDoc(DOC);
  // the 0.30 form: every line trimmed, one leading `*` dropped
  const old = DOC.split("\n\n@task")[0].split("\n").map((l) => l.replace(/^\s*\*(?!\/)\s?/, "").trim()).join("\n");
  assert.equal(hashProse, old);
  const hash = (d) => h(normalize(parseDoc(d).hashProse));
  assert.equal(hash(DOC), hash(DOC.replace(/^ {4}/gm, "  ")), "another indentation width");
  assert.equal(hash(DOC), hash(DOC.replace("grams;\n        0 for", "grams; 0\n        for")), "rewrapped");
  assert.notEqual(hash(DOC), hash(DOC.replace("0 for a digital", "None for a digital")), "a changed meaning is a changed intent");
});

test("pyParams: positional-only, keyword-only, stars, defaults, nested brackets, strings, lambdas, decorators, type parameters", () => {
  const p = (sig, name = "f") => pyParams(sig, name);
  assert.deepEqual(p("def f(a, b, /, c, *, d, e=1) -> int"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(p("async def f(self, a: dict[str, tuple[int, int]], *args: int, **kwargs: Any) -> None", "C.f"), ["a", "*args", "**kwargs"]);
  assert.deepEqual(p("def f(cls, cb: Callable[[int, str], bool] = lambda x, y: (x, y), sep: str = \",)\", z={'a': 1, 'b': [2, 3]})", "C.f"), ["cb", "sep", "z"]);
  assert.deepEqual(p("@app.route('/def f(x)', methods=['GET', 'POST']) @cached(ttl=1) def f[T: (int, str)](value: T, lambda_: int)"), ["value", "lambda_"]);
  assert.deepEqual(p("def f(a, \\ b=None)"), ["a", "b"], "a backslash line break");
  assert.deepEqual(p("def f()"), []);
  assert.deepEqual(p("def f(self)", "C.f~2"), []);
  assert.deepEqual(p("def f(giá: int, số_lượng: int)"), ["giá", "số_lượng"]);
  assert.equal(p("class C(Base)", "C"), null);
});

test("argsBlock: types in brackets, stars, escaped stars, continuation lines, the end of the block", () => {
  const b = argsBlock(["Sum.", "", "    Args:", "        a (dict[str, int]): one", "        \\*args: two", "        **kw (Callable[[int], str], optional):", "            three", "        mode: one of",
    "            fast: skips checks", "", "        last: four", "    Returns:", "        x: not a parameter"]);
  assert.deepEqual(b, [{ name: "a", text: "one" }, { name: "args", text: "two" }, { name: "kw", text: "three" }, { name: "mode", text: "one of" }, { name: "last", text: "four" }]);
  assert.equal(argsBlock(["No block, args: none"]), null);
  assert.deepEqual(argsBlock(["Args:", "  a: one", "  @task QT-T1", "  b: two"]), [{ name: "a", text: "one" }]);
});

const finds = (sig, doc, extra = {}) => {
  const lines = ["def f():", ...`    """${doc}"""`.split("\n")];
  return argsFindings({ file: "a.py", kind: "function", name: "f", signature: sig, docSpan: { start: 2, end: lines.length }, ...extra }, lines).map((x) => [x.kind, x.params]);
};

test("INTENT_ARGS: no block with 3+ parameters, an omitted, an empty and an unknown entry; complete or short functions pass", () => {
  assert.deepEqual(finds("def f(a, b, *, c)", "Do it."), [["no-block", ["a", "b", "c"]]]);
  assert.deepEqual(finds("def f(a, b)", "Do it."), [], "2 parameters need no block");
  assert.deepEqual(finds("def f(self, a, b)", "Do it.", { kind: "method", name: "C.f" }), [], "self does not count");
  assert.deepEqual(finds("def f(a, b, *args, **kw)", "Do it.\n\n    Args:\n        a: one\n        b:\n        args: rest\n        nope: gone\n    "), [["missing", ["b", "**kw"]], ["unknown", ["nope"]]]);
  assert.deepEqual(finds("def f(a, b)", "Do it.\n\n    Args:\n        a: one"), [["missing", ["b"]]], "a block lists every parameter, also with fewer than 3");
  assert.deepEqual(finds("def f(a, *b, c=1, **d)", "Do it.\n\n    Args:\n        a: one\n        *b: two\n        c: three\n        **d: four"), []);
  assert.deepEqual(finds("def f(a, b, c)", "Do it.", { file: "a.ts" }), [], "Python only");
  assert.deepEqual(finds("def f(a, b, c)", "Do it.", { kind: "test" }), [], "tests are not checked");
  assert.deepEqual(argsFindings({ file: "a.py", kind: "function", name: "f", signature: "def f(a, b, c)", docSpan: null }, ["def f(a, b, c): ..."]).map((x) => x.kind), ["no-block"]);
});

test("sentences: Google-style sections are not prose (no RESTATES between two functions that share a parameter)", () => {
  const intent = "Price one delivery.\n\nArgs:\n    weight: grams of the packed order.\n\nReturns:\n    The price.\n\nAn unknown code is ignored.";
  assert.deepEqual(sentences(intent), ["Price one delivery.", "An unknown code is ignored."]);
  assert.deepEqual(sentences(intent.replace(/^ +/gm, "")), ["Price one delivery.", "An unknown code is ignored."], "an index written before 0.31");
});

const SRC = "app/fees.py";
const FEES = `from enum import Enum


class Speed(Enum):
    """How fast an order travels.

    @task QT-T1 @impl agent @status skeleton @prio 1
    """
    # three to five days
    STANDARD = "standard"
    EXPRESS = "express"
    """Next day."""


def fee(weight: int, speed: Speed, coupon: str | None) -> int:
    """Price one delivery.

    @task QT-T1 @impl agent @status skeleton @prio 2
    @concurrency none
    """
    # TODO(impl): 1. price by weight
    raise NotImplementedError("TODO(impl): fee")


def untagged(a, b, c, d):
    """Not a hitl symbol."""
`;
const TASKS = `# Fees Tasks
← Change: feat-f
> status: approved

## QT-T1 Fees
- prio: P1 | risk: low | impl: agent | blocked-by: none | status: todo

### Acceptance criteria
- [ ] QT-T1.AC1 Given an order When priced Then it has a fee

### Symbols
1. [ ] \`Speed\` | new | \`${SRC}\` | impl: agent | speeds
2. [ ] \`fee\` | new | \`${SRC}\` | impl: agent | fee

### Test plan
| ac | test | kind | oracle | seam | author |
|----|------|------|--------|------|--------|
| AC1 | none: trivial | — | — | — | — |
`;

async function project() {
  const root = makeProject({ [SRC]: FEES, ".hitl/changes/feat-f/tasks.md": TASKS });
  const config = await loadConfig(root);
  await updateIndex(root, null, { config });
  const index = await readIndex(root), tasks = await readTasks(root);
  const plan = planApproval({ taskId: "QT-T1", by: "human", force: true, stage: "skeleton", index, lock: emptyLock(), state: emptyState(), config, task: tasks.find((t) => t.id === "QT-T1"), tasks });
  assert.equal(plan.ok, true, plan.reasons.join("; "));
  const drift = async (text) => {
    write(root, SRC, text);
    await updateIndex(root, [SRC], { config });
    return (await computeDriftFrom(root, await readIndex(root), { config, lock: plan.lock, state: emptyState(), tasks })).items
      .filter((i) => i.symbol?.startsWith(SRC) && ["DATA_CHANGED", "INTENT_CHANGED", "SIG_CHANGED"].includes(i.code)).map((i) => [i.code, i.symbol.split("#")[1]]);
  };
  return { root, config, drift };
}

test("intents reports INTENT_ARGS as a warning (exit 0) for the hitl-tagged function only", { skip }, async () => {
  const { root, config } = await project();
  const r = await intents(root, { target: "feat-f", config });
  assert.deepEqual(r.symbols.map((s) => [s.name, s.args.map((a) => a.kind)]), [["fee", ["no-block"]]]);
  assert.equal(r.summary.args, 1);
  const out = []; const log = console.log; console.log = (...a) => out.push(a.join(" "));
  try { assert.equal(await intentsCmd(["feat-f"], { root, config }), 0); } finally { console.log = log; }
  assert.match(out.join("\n"), /⚠️ INTENT_ARGS 3 parameters, no Args: block/);
});

test("a locked data class: a changed member comment is no drift, a changed string literal under a member is DATA_CHANGED", { skip }, async () => {
  const { drift } = await project();
  assert.deepEqual(await drift(FEES), []);
  assert.deepEqual(await drift(FEES.replace("# three to five days", "# up to a week")), [], "comments are not hashed");
  assert.deepEqual(await drift(FEES.replace('"""Next day."""', '"""Within a day."""')), [["DATA_CHANGED", "Speed"]]);
  assert.deepEqual(await drift(FEES.replace('    """Next day."""\n', "")), [["DATA_CHANGED", "Speed"]]);
  const args = FEES.replace("Price one delivery.\n", "Price one delivery.\n\n    Args:\n        weight: grams.\n        speed: as ordered.\n        coupon: None without one.\n");
  assert.deepEqual(await drift(args), [["INTENT_CHANGED", "fee"]], "adding the block is an intent change, nothing else");
  assert.deepEqual(await drift(args.replace(/^ {8}(weight|speed|coupon)/gm, "      $1")), [["INTENT_CHANGED", "fee"]]);
});

test("prompts: the docstring rules live in tag-grammar.md; skeleton, templates and tidy point there; tidy never moves member meanings", () => {
  const read = (f) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  const g = read("shared/tag-grammar.md");
  for (const rule of ["- **Arguments** (0.31)", "- **Class docstrings** (0.31)", "- **Nothing that goes stale** (0.31)"]) assert.equal(g.split(rule).length, 2, rule);
  for (const f of ["skills/skeleton/SKILL.md", "shared/templates/skeleton-py.md", "shared/templates/skeleton-ts.md"]) assert.match(read(f), /tag-grammar\.md` §2\s+"Arguments"/, f);
  assert.match(read("skills/tidy/SKILL.md"), /INTENT_ARGS/);
  const tidier = read("agents/tidier.md");
  assert.match(tidier, /tag-grammar\.md §2 "Arguments"/);
  assert.match(tidier, /never move them into the class body/);
  // the template's own examples keep the rule
  const code = [...read("shared/templates/skeleton-py.md").matchAll(/```py\n([^]*?)```/g)].map((m) => m[1]).find((c) => c.includes("def quote_shipping"));
  const lines = code.split("\n"); const end = lines.findIndex((l, i) => i > 1 && l.trim() === '"""');
  assert.deepEqual(argsFindings({ file: "t.py", kind: "function", name: "quote_shipping", signature: lines[0], docSpan: { start: 2, end: end + 1 } }, lines), []);
});
