import { settle } from "./settle.ts";

export interface Receipt { amount: number; fee: number; total: number; }

/**
 * Builds the receipt of one settlement from the charged amount and the total paid; the fee is the difference.
 * @task FEE-T2 @impl agent @status skeleton @prio 1
 * @concurrency none
 */
export function buildReceipt(amount: number, total: number): Receipt {
  // TODO(impl): 1. compute the fee
  // TODO(impl): 2. return amount, fee and total
  throw new Error("TODO(impl): buildReceipt");
}

/**
 * Settles a charge, appends its receipt to the ledger and returns the total paid.
 * @task FEE-T2 @impl agent @status skeleton @prio 2
 * @calls settle, buildReceipt
 * @concurrency none
 */
export function settleAndRecord(amount: number, ledger: Receipt[]): number {
  // TODO(impl): 1. settle the amount
  // TODO(impl): 2. append the receipt to the ledger
  // TODO(impl): 3. return the total
  throw new Error("TODO(impl): settleAndRecord");
}
