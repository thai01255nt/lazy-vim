import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeProject, write } from "./_project.mjs";
import { updateIndex, readIndex, resolveRef, findRoot, parseSources } from "../../scripts/lib/api.mjs";
import { resolveImport } from "../../scripts/lib/graph.mjs";

test("index builds callees/callers, covers and is deterministic", async () => {
  const root = makeProject();
  assert.equal(await findRoot(join(root, "src/repo")), root);
  const res = await updateIndex(root, null, { full: true });
  assert.equal(res.schema, "hitl.indexResult/1");
  assert.ok(res.added.includes("src/services/userService.ts#UserService.createUser"));
  const idx = await readIndex(root);
  const cu = idx.symbols["src/services/userService.ts#UserService.createUser"];
  assert.deepEqual(cu.callers, ["src/http/authController.ts#register"]);
  assert.deepEqual(idx.symbols["src/http/authController.ts#register"].callees, [cu.id]);
  assert.equal(idx.files["src/services/userService.ts"].imports[0].resolved, "src/repo/userRepo.ts");
  const t = idx.symbols["tests/userService.test.ts#UserService.createUser > QT-T1.AC1 rejects duplicate email"];
  assert.deepEqual(t.test.coversResolved, [cu.id]);
  assert.equal(idx.adapters.ts, "ts-lite@1");
  const first = readFileSync(join(root, ".hitl/index/index.json"), "utf8");
  assert.ok(!first.includes(root), "no absolute paths");
  await updateIndex(root, null, { full: true });
  assert.equal(readFileSync(join(root, ".hitl/index/index.json"), "utf8"), first);
});

test("incremental update: changed-only and explicit files, modified flags", async () => {
  const root = makeProject();
  await updateIndex(root, null, { full: true });
  const none = await updateIndex(root, null, { changedOnly: true });
  assert.deepEqual(none.changedFiles, []);
  write(root, "src/http/authController.ts", (await import("./_project.mjs")).CTRL.replace("email: string)", "email: string, x: number)"));
  const r = await updateIndex(root, ["src/http/authController.ts"]);
  assert.deepEqual(r.modified, [{ id: "src/http/authController.ts#register", sig: true, intent: false, body: false }]);
  write(root, "src/extra.ts", "export function extra() { return 1; }\n");
  const r2 = await updateIndex(root, null, { changedOnly: true });
  assert.deepEqual(r2.added, ["src/extra.ts#extra"]);
});

test("resolveRef: exact, short, suffix, ambiguous, preferring same file", async () => {
  const root = makeProject({ "src/other.ts": "export class UserRepo { save(u: any) { return u; } }\n" });
  await updateIndex(root, null, { full: true });
  const idx = await readIndex(root);
  assert.deepEqual(resolveRef(idx, "UserService.createUser"), { id: "src/services/userService.ts#UserService.createUser" });
  assert.deepEqual(resolveRef(idx, "createUser"), { id: "src/services/userService.ts#UserService.createUser" });
  assert.deepEqual(resolveRef(idx, "src/http/authController.ts#register"), { id: "src/http/authController.ts#register" });
  assert.ok(resolveRef(idx, "UserRepo.save").ambiguous);
  assert.deepEqual(resolveRef(idx, "UserRepo.save", "src/services/userService.ts"), { id: "src/repo/userRepo.ts#UserRepo.save" });
  assert.equal(resolveRef(idx, "Nope.nothing"), null);
});

test("parseSources works without writing; python import resolution", async () => {
  const root = makeProject();
  const [f] = await parseSources(root, [{ path: "src/a.ts", content: "export const f = () => g();\nfunction g() {}\n" }]);
  assert.deepEqual(f.symbols.map((s) => s.name), ["f", "g"]);
  const has = (p) => ["pkg/__init__.py", "pkg/money.py", "orders.py"].includes(p);
  assert.equal(resolveImport("pkg/a.py", ".money", "py", has), "pkg/money.py");
  assert.equal(resolveImport("x.py", "pkg", "py", has), "pkg/__init__.py");
  assert.equal(resolveImport("tests/t.py", "orders", "py", has), "orders.py");
  assert.equal(resolveImport("src/a.ts", "./b.js", "ts", (p) => p === "src/b.ts"), "src/b.ts");
});

test("0.32.1: object.__setattr__ is the built-in, not the only project method of that name (before and after its deletion)", async () => {
  const root = makeProject();
  write(root, "app/box.py", "class SecretBox:\n    def __setattr__(self, name, value):\n        self.__dict__[name] = value\n");
  write(root, "app/util.py", 'def hide(cls):\n    def set_hidden(self, name, value):\n        object.__setattr__(self, name, value)\n    cls.__setattr__ = set_hidden\n\n\ndef real(box):\n    box.__setattr__("a", 1)\n');
  await updateIndex(root, null, { full: true });
  const M = "app/box.py#SecretBox.__setattr__";
  let idx = await readIndex(root);
  assert.deepEqual(idx.symbols[M].callers, ["app/util.py#real"]);
  assert.deepEqual(idx.symbols["app/util.py#hide"].callees, []);
  assert.deepEqual(idx.symbols["app/util.py#hide"].unresolvedCalls, ["object.__setattr__"]);
  write(root, "app/box.py", "class SecretBox:\n    pass\n");
  const drift = (await updateIndex(root, ["app/box.py"])).drift;
  const hit = drift.items.find((i) => i.code === "DELETED_REFERENCED" && i.symbol === M);
  assert.deepEqual(hit?.affected, ["app/util.py#real"], "only the real call");
});

test("0.32.2: @covers and @calls name the body of an overloaded function by its ~n suffix", async () => {
  const root = makeProject();
  write(root, "app/store.py", "from typing import overload\n\n\nclass Store:\n    @overload\n    def put(self, a: int) -> int: ...\n    @overload\n    def put(self, a: str) -> str: ...\n    def put(self, a):\n        return a\n\n\ndef use(s):\n    \"\"\"@calls Store.put~3\"\"\"\n    return s\n");
  write(root, "tests/test_store.py", 'from app.store import Store\n\n\ndef test_put():\n    """@covers Store.put~3, Store.put~x"""\n    assert Store().put(1) == 1\n\n\ndef test_gone():\n    """@covers Store.put~9"""\n    assert Store().put(1) == 1\n');
  await updateIndex(root, null, { full: true });
  const S = (await readIndex(root)).symbols;
  const t = S["tests/test_store.py#test_put"];
  assert.deepEqual(t.test.coversResolved, ["app/store.py#Store.put~3"]);
  assert.deepEqual(t.tags.extra, { covers: ["Store.put~x"] }, "only a number is a suffix");
  assert.deepEqual(S["tests/test_store.py#test_gone"].test.coversResolved, []);
  assert.deepEqual(S["app/store.py#use"].tags.calls, ["Store.put~3"]);
});
