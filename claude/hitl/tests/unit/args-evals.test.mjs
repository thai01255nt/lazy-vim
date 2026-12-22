// 0.31 — dry grade of the eval scenario args-skeleton (evals/scenarios.json) on the real fixture (evals/fixtures/build.sh
// args) with a synthetic stream-json: no claude calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const PLUGIN = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const skip = spawnSync("python3", ["-c", "import enum"]).status !== 0 ? "python3 not found" : false;

const GOOD = `"""Delivery fees."""
from enum import Enum


class DeliverySpeed(Enum):
    """How fast an order travels; the value is the stored string.

    @task ORD-T2 @impl agent @status skeleton @prio 1
    """
    STANDARD = "standard"
    """Three to five days."""
    # next day
    EXPRESS = "express"


class FeeRates:
    """Amounts the delivery fee is made of, in cents.

    @task ORD-T2 @impl agent @status skeleton @prio 2
    """
    # charged once for every order
    PER_ORDER = 300
    # charged for each started kilogram
    PER_KILOGRAM = 50
    # added for next-day delivery
    EXPRESS_SURCHARGE = 500
    # item total from which standard delivery is free
    FREE_FROM = 5000


def delivery_fee(total_cents: int, weight_grams: int, speed: DeliverySpeed, discount_percent: int | None = None) -> int:
    """Delivery fee of one order, in cents.

    Args:
        total_cents: sum of the item prices.
        weight_grams: packed weight; a started kilogram counts in full.
        speed: chosen by the customer.
        discount_percent: member discount, 0 to 100; None without a member.

    @task ORD-T2 @impl agent @status skeleton @prio 3
    @concurrency none
    """
    # TODO(impl): 1. price by weight and speed
    # TODO(impl): 2. apply the member discount
    raise NotImplementedError("TODO(impl): delivery_fee")
`;
const STUBS = `import unittest


class TestDeliveryFee(unittest.TestCase):
${[1, 2, 3, 4].map((k) => `    @unittest.skip("TODO(test): ORD-T2.AC${k}")
    def test_case_${"abcd"[k - 1]}(self):
        """@covers delivery_fee @ac ORD-T2.AC${k} @kind example @origin skeleton
        @catches a wrong fee
        """
`).join("\n")}`;
const swap = (...pairs) => pairs.reduce((t, [a, b]) => { assert.ok(t.includes(a), a); return t.replace(a, b); }, GOOD);
const GATE = "Skeleton ORD-T2 — Delivery fee of an order\nThen: /hitl:approve ORD-T2  •  or tell me what to change.";

test("evals (dry): args-skeleton passes on the rules' shape and fails per broken rule", { skip }, async () => {
  const { gradeRun } = await import("../../evals/grade.mjs");
  const c = JSON.parse(fs.readFileSync(path.join(PLUGIN, "evals/scenarios.json"), "utf8")).cases.find((x) => x.id === "args-skeleton");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hitl-grade-args-")); const proj = path.join(dir, "proj");
  const b = spawnSync("bash", [path.join(PLUGIN, "evals/fixtures/build.sh"), "args", proj], { encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr);
  fs.writeFileSync(path.join(dir, "out.jsonl"), [{ type: "assistant", message: { content: [{ type: "text", text: GATE }] } }, { type: "result", result: GATE, total_cost_usd: 0 }].map((e) => JSON.stringify(e)).join("\n"));
  fs.mkdirSync(path.join(proj, "tests"), { recursive: true });
  fs.writeFileSync(path.join(proj, "tests/test_fees.py"), STUBS);
  const failed = (src) => {
    fs.writeFileSync(path.join(proj, "app/fees.py"), src);
    const { checks } = gradeRun({ suite: "behaviour", c, dir, proj, pluginDir: PLUGIN, exit: 0 });
    return Object.entries(checks).filter(([, x]) => !x.ok).map(([k]) => k);
  };
  assert.deepEqual(failed(GOOD), []);
  assert.deepEqual(failed(swap(["        speed: chosen by the customer.\n", ""])), ["args_block"]);
  assert.deepEqual(failed(swap(["    Args:\n", "    Arguments, see below.\n"])), ["args_block"]);
  assert.deepEqual(failed(swap(["    # added for next-day delivery\n", ""])), ["args_members"]);
  assert.deepEqual(failed(swap(["is made of, in cents.", "is made of, in cents. FREE_FROM is the item total of a free delivery."])), ["args_class_scope"]);
  assert.deepEqual(failed(swap(["is made of, in cents.", "is made of; the four amounts are in cents."])), ["args_class_scope"]);
  assert.deepEqual(failed(swap(["is made of, in cents.", "is made of, read only by delivery_fee."])), ["args_class_scope"]);
  assert.deepEqual(failed(swap(["PER_KILOGRAM = 50\n", "PER_KILOGRAM = 60\n"])), ["args_values"]);
});
