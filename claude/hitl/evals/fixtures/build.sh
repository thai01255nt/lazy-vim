#!/usr/bin/env bash
# Build a throw-away project for one eval scenario.
# Usage: evals/fixtures/build.sh <kind> <dest>
#   kind: spec      ts-app code + spec-app .hitl (approved change feat-password-reset with design + tasks) + docs
#         plan      = spec (a new feature is planned on top)
#         design    = spec, minus design.md/tasks.md of feat-password-reset (proposal approved)
#         tasks     = spec, minus tasks.md (spec + design approved)
#         flow      = design (next step should be /hitl:design feat-password-reset)
#         plan-answered   = plan + a new change feat-deactivate-account whose plan brief round 1 is answered (0.14)
#         design-answered = design + a draft design.md (Context facts) and a design brief whose round 1 is accepted
#                   with Y on the accept-all line (0.14; replaces the old design --auto case)
#         tasks-quick-answered = plan + a draft quick file .hitl/tasks/quick-duplicate-email-message.md (key QDEM) and its
#                   tasks brief, round 1 answered: accept-all Y + Y under "Approve the task set?" (0.21); the round
#                   snapshot is written by `tasks gate QDEM --write`, so the next /hitl:tasks QDEM approves it
#         plan-answered-wrapped / design-answered-wrapped = plan-answered / design-answered after a save in an editor
#                   with prettier (0.28): a .prettierrc whose *.md override sets proseWrap always + printWidth 120 (as
#                   real projects do), a few answers made longer (briefs/wrapped.json, these variants only) so they
#                   span several `>` lines, then every .hitl/**/*.md through `prettier --prose-wrap always
#                   --print-width 120` ($PRETTIER, default mason's): answers, _Rec:_ lines and the header wrap
#         review   ts-app (v0.5 tasks file) driven to "QT-T1 implemented, tests green, skeleton+tests locked"
#         lua       lua-app (pure Lua + LuaLS annotations, busted) with approved change feat-burst-credit, BURST-T1 todo
#         churn     churn-app (node:test) with approved change feat-fee: FEE-T1 settle done (2 locked tests), FEE-T2 todo
#         churn-noted   = churn + open note N-1 "the fee is 2, not 1" (refs FEE-R1.S2; touches FEE-T1)
#         churn-recheck = churn-noted, amended (FEE-R1.S2 THEN 12) and applied → recheck N-2 waits for reopen
#         churn-waiting = churn + active change feat-report created `--before feat-fee`: feat-fee holds the order note
#                   N-1 (source: feat-report), so every task approval of feat-fee waits until feat-report is archived (0.12)
#         churn-impl = churn + FEE-T2 (Record a receipt, high risk) mid-implementation (0.26, an implement status
#                   report): skeleton approved and tests locked; callee buildReceipt and caller settleAndRecord are
#                   both stubs and every FEE-T2 test enters through settleAndRecord, so /hitl:implement FEE-T2 writes
#                   buildReceipt first and its tests still error at the settleAndRecord stub
#         data      data-app (Python, stdlib unittest) with approved change feat-order-status: ORD-T1 is data only (0.29:
#                   the enum OrderStatus and the constant FINAL_STATUSES in a new app/status.py, two ACs, risk low), todo
#         data-skel = data + the skeleton of ORD-T1 (the enum and the constant written complete and tagged, two skipped
#                   test stubs) approved by the human, so /hitl:test ORD-T1 fills tests that pass at the first lock
#         notest    = data + ORD-T2 (receipt line, 0.30): receipt_line calls the one-line helper format_order_id, whose
#                   ### Symbols row carries `notest: one-line wrapper`, and format_cents (a plain row), todo
#         notest-skel = data + ORD-T2 with plain rows and its skeleton (three stubs, one skipped test stub for AC1) approved
#                   by the human, so /hitl:test ORD-T2 runs with the user's request that format_order_id needs no test
#         args      = data + ORD-T2 (delivery fee, 0.31): the enum DeliverySpeed, the constants holder FeeRates and the
#                   function delivery_fee with four inputs, all in a new app/fees.py, todo
#         tidy      = Python, a change feat-delivery-fee with DLV-T1 done (delivery_fee: arguments only in prose; parcel_count:
#                   an Args: block and prose that repeats it; refund_share: 2 arguments, prose only), DLV-T2 open
#                   (gift_wrap_fee) and split_fee without tags or docstring (0.31, /hitl:tidy)
#         tidy-marked = tidy + uncommitted markers: three to do (one with a wording instruction, one that asks to rename a
#                   parameter) and one on the open gift_wrap_fee
#         churn-overlap = churn + two unlinked active changes on the same code (0.13.1, /hitl:overlap): feat-waive (premium
#                   customers settle without the fee: contradicts FEE-R1) and feat-report (the monthly report shows the fee
#                   of each settlement), both with a task on settle in src/settle.ts
# The plugin under test is never touched; the CLI used for set-up is this plugin's own hitl-index.
set -euo pipefail
H="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
FIX="$H/tests/fixtures"; HERE="$H/evals/fixtures"
kind="$1"; dest="$2"
CLI() { node "$H/scripts/hitl-index.mjs" "$@"; }
rm -rf "$dest"; mkdir -p "$dest"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
# HITL_FIXTURE_SET="k=v k2=v2": config keys set with `hitl-index init --set` before the fixture commit (a case's "set")
gitc() { for kv in ${HITL_FIXTURE_SET:-}; do (cd "$dest" && CLI init --set "$kv" --json >/dev/null); done; git -C "$dest" init -q; git -C "$dest" add -A; git -C "$dest" -c user.email=e@x -c user.name=eval commit -qm fixture; }
PRETTIER="${PRETTIER:-$HOME/.local/share/nvim/mason/bin/prettier}"
# *-wrapped kinds: lengthen the answers listed in briefs/wrapped.json (each old text must occur once), add the project's
# .prettierrc, then rewrap every .hitl/**/*.md as format-on-save does
wrap_md() {
  [ -x "$PRETTIER" ] || PRETTIER="$(command -v prettier)" || { echo "prettier not found (set \$PRETTIER)" >&2; exit 1; }
  node -e 'const fs = require("fs"), path = require("path"); const [root, spec] = process.argv.slice(1);
    for (const [f, subs] of Object.entries(JSON.parse(fs.readFileSync(spec, "utf8")))) {
      const p = path.join(root, f); if (!fs.existsSync(p)) continue; let t = fs.readFileSync(p, "utf8");
      for (const [a, b] of subs) { if (t.split(a).length !== 2) { console.error(`wrapped.json: ${f}: not exactly once: ${a}`); process.exit(1); } t = t.replace(a, () => b); }
      fs.writeFileSync(p, t); }' "$dest" "$HERE/briefs/wrapped.json"
  printf '%s\n' '{ "overrides": [{ "files": "*.md", "options": { "proseWrap": "always", "printWidth": 120 } }] }' > "$dest/.prettierrc"
  (cd "$dest" && find .hitl -name '*.md' -print0 | xargs -0 "$PRETTIER" --prose-wrap always --print-width 120 --parser markdown --write >/dev/null)
}

case "$kind" in
  spec|plan|design|tasks|flow|plan-answered|design-answered|tasks-quick-answered|plan-answered-wrapped|design-answered-wrapped)
    cp -R "$FIX/ts-app/src" "$FIX/ts-app/tests" "$FIX/ts-app/package.json" "$dest/"
    cp "$FIX/ts-app/variants/src/services/userService.ts.green" "$dest/src/services/userService.ts"
    cp "$FIX/ts-app/variants/src/repo/userRepo.ts.manual" "$dest/src/repo/userRepo.ts"
    cp "$FIX/ts-app/variants/tests/userService.test.ts.red" "$dest/tests/userService.test.ts"
    cp -R "$FIX/spec-app/.hitl" "$dest/.hitl"
    rm -rf "$dest/.hitl/index"
    mkdir -p "$dest/.hitl/docs"; cp "$HERE"/docs/*.md "$dest/.hitl/docs/"
    # the ts-app sources carry task tags (QT-T1) of a quick task; strip them so the project is a plain codebase
    sed -i -E '/@task|@status|@impl|@prio|@dec |@calls|@concurrency/d' "$dest"/src/*/*.ts
    (cd "$dest" && CLI init --json >/dev/null && CLI index --all >/dev/null)
    C="$dest/.hitl/changes/feat-password-reset"
    case "$kind" in
      design|flow) rm -f "$C/design.md" "$C/tasks.md" ;;
      design-answered|design-answered-wrapped) rm -f "$C/design.md" "$C/tasks.md"; cp "$HERE"/briefs/feat-password-reset/* "$C/" ;;
      plan-answered|plan-answered-wrapped) cp -R "$HERE/briefs/feat-deactivate-account" "$dest/.hitl/changes/" ;;
      tasks) rm -f "$C/tasks.md" ;;
      tasks-quick-answered)
        K=$(cd "$dest" && CLI --json next-id --quick duplicate-email-message | sed -E 's/.*"key":"([A-Z]+)".*/\1/')
        [ "$K" = QDEM ] || { echo "quick key $K, want QDEM (scenarios.json names it)" >&2; exit 1; }
        mkdir -p "$dest/.hitl/tasks"
        for f in "$HERE"/briefs/quick/*.md; do sed "s/{KEY}/$K/g" "$f" > "$dest/.hitl/tasks/$(basename "$f")"; done
        (cd "$dest" && CLI tasks gate "$K" --write >/dev/null && CLI tasks --check >/dev/null) ;;
    esac
    case "$kind" in *-wrapped) wrap_md ;; esac
    gitc ;;
  review)
    cp -R "$FIX/ts-app/." "$dest/"; rm -rf "$dest/.hitl/index"
    mkdir -p "$dest/.hitl/docs"; cp "$HERE"/docs/*.md "$dest/.hitl/docs/"
    cd "$dest"
    CLI init --json >/dev/null; CLI index --all >/dev/null
    HITL_E2E=1 CLI approve QT-T1 --stage skeleton --by human --json >/dev/null
    cp variants/tests/userService.test.ts.red tests/userService.test.ts; CLI index >/dev/null
    CLI test --task QT-T1 --json >/dev/null
    HITL_E2E=1 CLI approve QT-T1 --stage tests --by human >/dev/null
    cp variants/src/services/userService.ts.green src/services/userService.ts
    cp variants/src/repo/userRepo.ts.manual src/repo/userRepo.ts
    CLI index >/dev/null; CLI test --task QT-T1 --json >/dev/null
    rm -rf variants
    gitc ;;
  churn|churn-noted|churn-recheck|churn-waiting|churn-overlap|churn-impl)
    cp -R "$HERE/churn-app/." "$dest/"
    mkdir -p "$dest/.hitl/docs"; cp "$HERE"/docs/*.md "$dest/.hitl/docs/"
    cd "$dest"
    CLI init --json >/dev/null; CLI index --all >/dev/null
    HITL_E2E=1 CLI approve FEE-T1 --stage skeleton --by human >/dev/null
    CLI test --task FEE-T1 --json >/dev/null
    HITL_E2E=1 CLI approve FEE-T1 --stage tests --by human >/dev/null
    sed -i -e 's|  // TODO(impl): 1. add the fee|  // 1. add the fee|' -e 's|  throw new Error("TODO(impl): settle");|  return amount + 1;|' src/settle.ts
    CLI index >/dev/null; CLI test --task FEE-T1 --json >/dev/null
    HITL_E2E=1 CLI approve FEE-T1 --stage done --by human --force >/dev/null
    CLI status --sync-tags >/dev/null
    if [ "$kind" = churn-waiting ]; then
      mkdir -p .hitl/changes/feat-report
      printf '%s\n' '<!-- audience: business -->' '# Monthly settlement report' \
        '> change: feat-report | key: REP | status: draft | created: 2026-11-05 | updated: 2026-11-05 | before: feat-fee' '' \
        '## Why' 'Finance needs the settlements of a month in one report before fees change.' '' \
        '## What changes' '- Finance can export the settlements of a month.' '' \
        '## Capabilities' '| capability | change | requirements |' '|---|---|---|' '| reporting | new | |' '' \
        '## Artifacts' '| artifact | decision | why |' '|---|---|---|' '| spec delta | included | always |' > .hitl/changes/feat-report/proposal.md
      CLI note add --change feat-fee --source feat-report --kind order --text "Monthly settlement report: feat-fee waits until it is archived." \
        --from "/hitl:plan feat-report --before feat-fee" >/dev/null
    elif [ "$kind" = churn-overlap ]; then
      ov_change() { # ov_change <id> <key> <title> <cap> <requirement> <given> <when> <then>
        mkdir -p ".hitl/changes/$1/specs/$4"
        printf '%s\n' '<!-- audience: business -->' "# $3" "> change: $1 | key: $2 | status: approved | created: 2026-11-05 | updated: 2026-11-05" '' \
          '## Why' "$3." '' '## What changes' "- $3." '' '## Capabilities' '| capability | change | requirements |' '|---|---|---|' \
          "| $4 | new | +$2-R1 |" '' '## Artifacts' '| artifact | decision | why |' '|---|---|---|' \
          '| spec delta | included | always |' '| design | skipped | small |' '| tasks | included | small |' > ".hitl/changes/$1/proposal.md"
        printf '%s\n' '<!-- audience: business -->' "# Delta: $4" "> capability: $4 | change: $1" '' '## Purpose' "$3." '' '## ADDED Requirements' \
          "### Requirement: $2-R1 $3" "$5" '' "#### Scenario: $2-R1.S1 $3" "- GIVEN $6" "- WHEN $7" "- THEN $8" > ".hitl/changes/$1/specs/$4/spec.md"
        printf '%s\n' "# $3 Tasks" "← Change: $1" '> status: approved' '' "## $2-T1 $3" \
          '- prio: P1 | risk: high (money) | impl: agent | blocked-by: none | status: todo' '' '### Acceptance criteria' \
          "- [ ] $2-T1.AC1 ($2-R1.S1) Given $6 When $7 Then $8" '' '### Test plan' '| ac | kind | oracle | seam | author |' \
          '|----|------|--------|------|--------|' '| AC1 | example | spec | settle | test-author |' '' '### Symbols' \
          "1. [ ] \`settle\` | modify | \`src/settle.ts\` | impl: agent | $3" > ".hitl/changes/$1/tasks.md"
      }
      ov_change feat-waive WAV "Premium customers settle free" billing \
        "When a premium customer's charge is settled, the system SHALL NOT add the settlement fee." \
        "a premium customer with an amount of 10" "it is settled" "the result is 10"
      ov_change feat-report REP "Monthly settlement report" reporting \
        "When a month ends, the system SHALL list every settlement of that month with the settlement fee it paid." \
        "a settlement of 10 in May" "the May report is made" "it shows a fee of 1"
    elif [ "$kind" = churn-impl ]; then
      cp -R "$HERE/churn-impl/." .
      printf '%s\n' '' '### Symbols' \
        '1. [ ] `buildReceipt` | new | `src/receipt.ts` | impl: agent | the receipt of one settlement' \
        '2. [ ] `settleAndRecord` | new | `src/receipt.ts` | impl: agent | settle and append the receipt' >> .hitl/changes/feat-fee/tasks.md
      CLI index --all >/dev/null
      HITL_E2E=1 CLI approve FEE-T2 --stage skeleton --by human >/dev/null
      CLI test --task FEE-T2 --json >/dev/null || true
      HITL_E2E=1 CLI approve FEE-T2 --stage tests --by human >/dev/null
      CLI status --sync-tags >/dev/null
    elif [ "$kind" != churn ]; then
      CLI note add --change feat-fee --kind spec --refs FEE-R1.S2 --text "The settlement fee is 2, not 1. Finance changed it on 2026-11-04." \
        --from "user, during /hitl:implement FEE-T2" >/dev/null
    fi
    if [ "$kind" = churn-recheck ]; then
      sed -i -e 's/settlement fee of 1/settlement fee of 2/' -e 's/- THEN the result is 11/- THEN the result is 12/' .hitl/changes/feat-fee/specs/billing/spec.md
      sed -i 's/Given 10 When settle Then 11/Given 10 When settle Then 12/' .hitl/changes/feat-fee/tasks.md
      CLI note apply --change feat-fee N-1 --impact FEE-R1.S2=behaviour --from "/hitl:plan feat-fee amend N-1" >/dev/null
    fi
    gitc ;;
  data|data-skel|notest|notest-skel|args)
    cp -R "$HERE/data-app/." "$dest/"
    cd "$dest"
    if [ "$kind" = notest ] || [ "$kind" = notest-skel ]; then
      # 0.30: ORD-T2 (receipt line) with a one-line helper format_order_id; `notest` marks its row (the user asked at the
      # tasks step), `notest-skel` has a plain row (the user asks at the test step)
      cell=""; [ "$kind" = notest ] && cell=' notest: one-line wrapper |'
      printf '%s\n' '' '## ORD-T2 Receipt line of an order' \
        '- prio: P2 | risk: low | impl: agent | blocked-by: none | status: todo' \
        '**Why**: the shop prints one line per order on the receipt' '' '### Acceptance criteria' \
        '- [ ] ORD-T2.AC1 Given order 7 with item prices of 250 and 100 cents When its receipt line is made Then it reads "ORD-0007: 3.50"' \
        '' '### Symbols' \
        '1. [ ] `receipt_line` | new | `app/receipt.py` | impl: agent | creates file; the receipt line of an order: its id and its total' \
        "2. [ ] \`format_order_id\` | new | \`app/receipt.py\` | impl: agent |$cell the order id as \"ORD-\" and 4 digits" \
        '3. [ ] `format_cents` | new | `app/receipt.py` | impl: agent | cents as a decimal amount with 2 digits' \
        '' '### Test plan' '| ac | test | kind | oracle | seam | author |' '|----|------|------|--------|------|--------|' \
        '| AC1 | new: the id or the total on the line is wrong | example | spec | receipt_line | test-author |' >> .hitl/changes/feat-order-status/tasks.md
    fi
    if [ "$kind" = args ]; then
      printf '%s\n' '' '## ORD-T2 Delivery fee of an order' \
        '- prio: P2 | risk: low | impl: agent | blocked-by: none | status: todo' \
        '**Why**: the shop charges delivery by weight and speed' '' '### Acceptance criteria' \
        '- [ ] ORD-T2.AC1 Given an order of 2000 cents that weighs 1500 grams, standard delivery and no discount When its delivery fee is made Then it is 400 cents: 300 cents per order plus 50 cents for each started kilogram' \
        '- [ ] ORD-T2.AC2 Given the same order with express delivery (next day instead of three to five days) When its delivery fee is made Then it is 900 cents: express adds 500 cents' \
        '- [ ] ORD-T2.AC3 Given an item total of 5000 cents or more and standard delivery When its delivery fee is made Then it is 0' \
        '- [ ] ORD-T2.AC4 Given a member discount of 10 percent When a delivery fee of 400 cents is made Then it is 360 cents; an order without a member has no discount' \
        '' '### Symbols' \
        '1. [ ] `DeliverySpeed` | new | `app/fees.py` | impl: agent | creates file; standard or express, stored as lower-case strings' \
        '2. [ ] `FeeRates` | new | `app/fees.py` | impl: agent | class of constants: fee per order, fee per started kilogram, express surcharge, item total from which standard delivery is free' \
        '3. [ ] `delivery_fee` | new | `app/fees.py` | impl: agent | the delivery fee in cents from the item total, the weight, the speed and the optional member discount' \
        '' '### Test plan' '| ac | test | kind | oracle | seam | author |' '|----|------|------|--------|------|--------|' \
        '| AC1 | new: a started kilogram is not charged | example | spec | delivery_fee | test-author |' \
        '| AC2 | new: express costs the same as standard | example | spec | delivery_fee | test-author |' \
        '| AC3 | new: an order at the free limit still pays | example | spec | delivery_fee | test-author |' \
        '| AC4 | new: the discount is not applied | example | spec | delivery_fee | test-author |' >> .hitl/changes/feat-order-status/tasks.md
    fi
    CLI init --json >/dev/null; CLI index --all >/dev/null
    if [ "$kind" = data-skel ]; then
      cp -R "$HERE/data-skel/." .
      CLI index --all >/dev/null
      HITL_E2E=1 CLI approve ORD-T1 --stage skeleton --by human >/dev/null
      CLI status --sync-tags >/dev/null
    elif [ "$kind" = notest-skel ]; then
      cp -R "$HERE/notest-skel/." .
      CLI index --all >/dev/null
      HITL_E2E=1 CLI approve ORD-T2 --stage skeleton --by human >/dev/null
      CLI status --sync-tags >/dev/null
    fi
    gitc ;;
  tidy|tidy-marked)
    cp -R "$HERE/tidy-app/." "$dest/"
    cd "$dest"
    CLI init --json >/dev/null; CLI index --all >/dev/null
    for s in skeleton done; do HITL_E2E=1 CLI approve DLV-T1 --stage $s --by human --force >/dev/null; done
    CLI index --all >/dev/null
    gitc
    if [ "$kind" = tidy-marked ]; then
      sed -i -e 's/^def delivery_fee/# hitl: tidy args concise: say what happens without a discount\n&/' \
        -e 's/^def parcel_count/# hitl: tidy concise: rename the parameter max_weight to limit, it reads better\n&/' \
        -e 's/^def refund_share/# hitl: tidy concise\n&/' -e 's/^def gift_wrap_fee/# hitl: tidy concise\n&/' app/delivery.py
    fi ;;
  lua)
    cp -R "$HERE/lua-app/." "$dest/"
    (cd "$dest" && CLI init --json >/dev/null && CLI index --all >/dev/null)
    gitc ;;
  *) echo "unknown kind: $kind" >&2; exit 2 ;;
esac
echo "$dest"
