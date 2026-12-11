import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { settleAndRecord, type Receipt } from "../src/receipt.ts";

describe("settleAndRecord", () => {
  /** @covers settleAndRecord @ac FEE-T2.AC1 @kind example @origin test-author */
  it("FEE-T2.AC1 records one receipt per settlement", () => {
    const ledger: Receipt[] = [];
    settleAndRecord(10, ledger);
    assert.equal(ledger.length, 1);
  });
  /** @covers settleAndRecord @ac FEE-T2.AC1 @kind example @origin test-author */
  it("FEE-T2.AC1 the receipt shows amount, fee and total", () => {
    const ledger: Receipt[] = [];
    const total = settleAndRecord(10, ledger);
    assert.deepEqual(ledger[0], { amount: 10, fee: 1, total });
  });
});
