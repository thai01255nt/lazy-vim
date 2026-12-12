# 0.28 `hitl-index rehash` — sourced by tests/e2e.sh (interface I4).
# The spec-app change feat-password-reset stores a pre-0.27 base hash of the living LACC-R1 (line breaks count, taken
# while the statement was two sentences on two lines with `__init__` in it). A formatter then reflows the paragraph
# (`__init__` → `**init**`): merge reports a false BASE_CHANGED. `rehash --dry-run` lists it and writes nothing,
# `rehash` rewrites it to the 0.27 hash and writes the marker; merge is clean; a real edit after that is BASE_CHANGED
# again, and a second rehash keeps the old hash.
RH="$W/rehash-app"
RH_LIV=.hitl/specs/accounts/spec.md

sRH1() {
  mkdir -p "$RH" && cp -r "$FIX/spec-app/." "$RH/" && cd "$RH"
  local one="When a registered user enters their email and password, the system SHALL sign them in."
  # plain: as hitl wrote it; its 0.26 hash goes into .base.json
  node -e '
    const fs = require("fs"); const [f, one] = process.argv.slice(1);
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(one, one + "\nThe session cookie is set once in __init__ of the session store."));
  ' "$RH_LIV" "$one"
  node --input-type=module -e '
    import fs from "node:fs";
    const { parseLivingSpec, lineBlockHash } = await import(process.argv[1] + "/scripts/lib/specmd.mjs");
    const b = parseLivingSpec(fs.readFileSync(process.argv[2], "utf8"), process.argv[2]).blocks.find((x) => x.id === "LACC-R1");
    fs.writeFileSync(".hitl/changes/feat-password-reset/.base.json", JSON.stringify({ blocks: { "LACC-R1": lineBlockHash(b.livingText) }, schema: "hitl.spec-base/1" }, null, 2) + "\n");
  ' "$H" "$RH_LIV"
  CLI spec merge feat-password-reset --dry-run > "$W/rh1a.txt" 2>&1 || { cat "$W/rh1a.txt"; return 1; }
  # wrapped: the same paragraph reflowed by a formatter
  node -e '
    const fs = require("fs"); const [f, one] = process.argv.slice(1);
    const plain = one + "\nThe session cookie is set once in __init__ of the session store.";
    const wrapped = "When a registered user enters their email and password, the\nsystem SHALL sign them in. The session cookie is set once in\n**init** of the session store.";
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(plain, wrapped));
  ' "$RH_LIV" "$one"
  expect_exit 1 CLI spec merge feat-password-reset --dry-run > "$W/rh1b.txt" 2>&1 || { cat "$W/rh1b.txt"; return 1; }
  contains "$W/rh1b.txt" "BASE_CHANGED LACC-R1"
}
step RH1 "rehash: a pre-0.27 base hash of a living block a formatter reflowed reads as BASE_CHANGED (the false report)" sRH1

sRH2() {
  cd "$RH"
  cp .hitl/changes/feat-password-reset/.base.json "$W/rh-base.json"
  CLI rehash --dry-run > "$W/rh2a.txt"
  contains "$W/rh2a.txt" "→ .hitl/changes/feat-password-reset/.base.json LACC-R1 — 0.14.1–0.26 hash of the same text (sentence breaks + __x__): to rewrite"
  contains "$W/rh2a.txt" "_Rehash:_ 1 to rewrite"
  cmp -s .hitl/changes/feat-password-reset/.base.json "$W/rh-base.json" || { echo "dry run wrote .base.json"; return 1; }
  [ ! -e .hitl/index/rehash.json ] || { echo "marker written by a dry run with work left"; return 1; }
  CLI rehash > "$W/rh2b.txt"
  contains "$W/rh2b.txt" "_Rehash:_ 1 rewritten"
  [ -e .hitl/index/rehash.json ] || { echo "no marker after rehash"; return 1; }
  CLI spec merge feat-password-reset --dry-run > "$W/rh2c.txt" 2>&1 || { cat "$W/rh2c.txt"; return 1; }
  contains "$W/rh2c.txt" "would apply cleanly"
  CLI rehash --json > "$W/rh2d.json"
  afile "$W/rh2d.json" 'd.counts.rehashed === 0 && d.written.length === 0'
}
step RH2 "rehash: --dry-run lists and writes nothing; rehash rewrites it with a proof, writes the marker; merge is clean; a second run is a no-op" sRH2

sRH3() {
  cd "$RH"
  cp "$W/rh-base.json" .hitl/changes/feat-password-reset/.base.json
  sed -i 's/cookie is set once in/cookie is set twice in/' "$RH_LIV"
  CLI rehash --json > "$W/rh3a.json"
  afile "$W/rh3a.json" 'd.counts.rehashed === 0 && d.items.some((i) => i.ref === "LACC-R1" && i.status === "changed")'
  cmp -s .hitl/changes/feat-password-reset/.base.json "$W/rh-base.json" || { echo "a real edit was blessed"; return 1; }
  expect_exit 1 CLI spec merge feat-password-reset --dry-run > "$W/rh3b.txt" 2>&1 || { cat "$W/rh3b.txt"; return 1; }
  contains "$W/rh3b.txt" "BASE_CHANGED LACC-R1"
}
step RH3 "rehash never blesses a real edit: reflowed and changed, the old hash stays and merge still reports BASE_CHANGED" sRH3
