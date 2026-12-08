# 0.25 test support — sourced by tests/e2e.sh (interface I4). Own copy of the py-app fixture (QT-T2, low risk): a test
# data builder `make_order` in tests/support.py is `@impl test-author`. The skeleton locks its contract; the test pass
# writes its body and the tests lock locks it; implement never lists it; the hooks keep the implementer (and, once
# locked, everyone but the test-author) out of it.
SPA="$W/support-app"

sp_pre() { # sp_pre <agent|""> <file> <old> <new> <out>: PreToolUse Edit as that role
  local in
  in=$(P="$PWD" A="$1" F="$2" O="$3" N="$4" js '(() => { const o = {session_id:"e2e-sp",cwd:process.env.P,hook_event_name:"PreToolUse",tool_name:"Edit",tool_input:{file_path:process.env.P+"/"+process.env.F,old_string:process.env.O,new_string:process.env.N}}; if (process.env.A) { o.agent_type = process.env.A; o.agent_id = "a1"; } return o; })()')
  hook pre-tool "$in" "$5"
}

sSP1() {
  cp -R "$FIX/py-app" "$SPA"
  rm -rf "$SPA/.hitl/index"
  cd "$SPA"
  git init -q
  cat > tests/support.py <<'PY'
from decimal import Decimal

from orders import Order


def make_order(total: str) -> Order:
    """Build an order with the given total that has no discount yet.

    @task QT-T2 @impl test-author @status skeleton @prio 3
    @concurrency none
    """
    # TODO(impl): 1. build an Order from Decimal(total)
    raise NotImplementedError("TODO(impl): make_order")
PY
  cat > tests/test_orders.py <<'PY'
import unittest
from decimal import Decimal

from orders import apply_discount, round_money
from tests.support import make_order


class TestOrders(unittest.TestCase):
    def test_rejects_a_discount_over_100_percent(self):
        """@covers apply_discount @ac QT-T2.AC1 @kind example @origin test-author"""
        with self.assertRaises(ValueError):
            apply_discount(make_order("10.00"), Decimal("150"))

    def test_rounds_half_up(self):
        """@covers round_money @ac QT-T2.AC2 @kind example @origin test-author"""
        self.assertEqual(round_money(Decimal("1.005")), Decimal("1.01"))


if __name__ == "__main__":
    unittest.main()
PY
  sed -i 's/^2\. \[ \] `apply_discount` .*$/&\n3. [ ] `make_order` | new | `tests\/support.py` | impl: test-author | builds an order for the tests/' .hitl/tasks/feat-discount.md
  contains .hitl/tasks/feat-discount.md 'impl: test-author | builds an order'
  CLI init --quiet
  CLI index --all --quiet
  CLI tasks --check > /dev/null
  afile "$IDX" 'd.symbols["tests/support.py#make_order"].kind === "function" && d.symbols["tests/support.py#make_order"].tags.impl === "test-author"'
  CLI approve QT-T2 --stage skeleton --by auto --json > "$W/sp1a.json"
  afile "$W/sp1a.json" 'd.ok === true'
  afile "$LOCK" 'd.symbols["tests/support.py#make_order"].impl === "test-author" && !d.symbols["tests/support.py#make_order"].support'
  CLI status QT-T2 --json > "$W/sp1b.json"
  afile "$W/sp1b.json" '(() => { const t = d.tasks["QT-T2"]; return t.status === "approved" && t.next === "/hitl:test QT-T2" && has(t.testSupport, "tests/support.py#make_order")
    && t.symbolStatus["tests/support.py#make_order"].status === "skeleton" && !has(t.workOrder, "tests/support.py#make_order") && has(t.workOrder, "orders.py#round_money"); })()'
  CLI context QT-T2 --contract --json > "$W/sp1c.json"
  afile "$W/sp1c.json" 'd.markdown.includes("## Test support (written with the tests)") && d.markdown.includes("- make_order — tests/support.py") && d.markdown.includes("impl: test-author (test support")'
  # the implementer never edits test support
  sp_pre hitl:implementer tests/support.py 'raise NotImplementedError("TODO(impl): make_order")' 'return Order(Decimal(total))' "$W/sp1d.out"
  is_deny "$W/sp1d.out"
}
step SP1 "test support: skeleton locks a @impl test-author builder; status lists it apart (not in the work order); contract pack asks the test-author for it" sSP1

sSP2() {
  cd "$SPA"
  CLI test --task QT-T2 --json > /dev/null
  expect_exit 1 CLI approve QT-T2 --stage tests --by auto --json > "$W/sp2a.json"
  contains "$W/sp2a.json" "make_order: test support (@impl test-author) still has the TODO(impl) sentinel: the test-author writes it in /hitl:test QT-T2 before the tests lock"
  # the test pass writes it (the hook lets the test-author edit it)
  sp_pre hitl:test-author tests/support.py 'raise NotImplementedError("TODO(impl): make_order")' 'return Order(Decimal(total))' "$W/sp2b.out"
  empty_out "$W/sp2b.out"
  sed -i 's/    # TODO(impl): 1. build an Order from Decimal(total)/    # 1. build an Order from Decimal(total)/; s/    raise NotImplementedError("TODO(impl): make_order")/    return Order(Decimal(total))/' tests/support.py
  CLI index --quiet
  CLI test --task QT-T2 --json > "$W/sp2c.json"
  afile "$W/sp2c.json" 'd.runs.length === 2 && d.runs.every((r) => r.outcome === "error" && /TODO\(impl\): (apply_discount|round_money)/.test(r.message))'
  CLI approve QT-T2 --stage tests --by auto --json > "$W/sp2d.json"
  afile "$W/sp2d.json" 'd.ok === true && has(d.support, "tests/support.py#make_order") && d.red.every((r) => r.result === "reached-stub")'
  afile "$LOCK" 'd.symbols["tests/support.py#make_order"].support.task === "QT-T2" && !!d.symbols["tests/support.py#make_order"].support.bodyHash'
  CLI status QT-T2 --json > "$W/sp2e.json"
  afile "$W/sp2e.json" '(() => { const t = d.tasks["QT-T2"]; return t.status === "red" && t.next === "/hitl:implement QT-T2" && t.symbolStatus["tests/support.py#make_order"].status === "done"
    && !has(t.workOrder, "tests/support.py#make_order") && t.workOrder.length === 2; })()'
  # locked with the tests: the main thread may not change its body; the test-author may
  sp_pre "" tests/support.py 'return Order(Decimal(total))' 'return Order(Decimal(total) + 1)' "$W/sp2f.out"
  is_deny "$W/sp2f.out"
  contains "$W/sp2f.out" "Locked test support make_order"
  sp_pre hitl:test-author tests/support.py 'return Order(Decimal(total))' 'return Order(Decimal(total) + 1)' "$W/sp2g.out"
  empty_out "$W/sp2g.out"
}
step SP2 "test support: the tests lock refuses a stub builder; the test pass writes it, RED reaches the product stubs, the lock locks it; only the test-author edits it after" sSP2

sSP3() {
  cd "$SPA"
  cp variants/orders.py.impl orders.py
  CLI index --quiet
  CLI test --task QT-T2 --json > "$W/sp3a.json"
  afile "$W/sp3a.json" 'symStatus(d, "round_money") === "green" && symStatus(d, "apply_discount") === "green"'
  CLI status QT-T2 --json > "$W/sp3b.json"
  afile "$W/sp3b.json" '(() => { const t = d.tasks["QT-T2"]; return t.status === "green" && t.next === "/hitl:review QT-T2" && t.symbolStatus["tests/support.py#make_order"].status === "done"; })()'
  CLI status QT-T2 --work-order > "$W/sp3c.txt"
  contains "$W/sp3c.txt" "| — | 3 | make_order | test-author | done |"
  # a body changed since the lock: SUPPORT_CHANGED (drift), next is the tests re-lock
  cp tests/support.py "$W/support.py.bak"
  sed -i 's/    return Order(Decimal(total))/    return Order(Decimal(total) * 2)/' tests/support.py
  CLI index --quiet
  CLI drift --task QT-T2 --json > "$W/sp3d.json"
  afile "$W/sp3d.json" 'd.items.some((i) => i.code === "SUPPORT_CHANGED" && i.level === "warn" && i.symbol === "tests/support.py#make_order")'
  CLI status QT-T2 --json > "$W/sp3e.json"
  afile "$W/sp3e.json" 'd.tasks["QT-T2"].next === "/hitl:approve QT-T2 tests" && has(d.tasks["QT-T2"].supportChanged, "tests/support.py#make_order") && d.next.command === "/hitl:sync"'
  cp "$W/support.py.bak" tests/support.py
  CLI index --quiet
  CLI drift --task QT-T2 --json > "$W/sp3f.json"
  afile "$W/sp3f.json" '!d.items.some((i) => i.code === "SUPPORT_CHANGED")'
}
step SP3 "test support: implement turns the product green without touching it; a later body change is SUPPORT_CHANGED until re-locked" sSP3
