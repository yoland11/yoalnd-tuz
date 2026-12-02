import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/server/master-cash-box.ts", import.meta.url), "utf8");

function functionSource(name, nextName) {
  const start = source.indexOf(`export async function ${name}(`);
  const end = source.indexOf(`export async function ${nextName}(`, start + 1);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

test("MASTER recalculation locks before totaling and writes in the same transaction", () => {
  const recalculate = functionSource("recalculateMasterCashBox", "getMasterCashDashboard");
  assert.match(recalculate, /return db\.transaction\(async \(tx\) =>/);
  const lock = recalculate.indexOf('.for("update")');
  const aggregate = recalculate.indexOf(".from(financialTransactionsTable)");
  const update = recalculate.indexOf(".update(masterCashBoxTable)");
  assert.ok(lock >= 0 && lock < aggregate && aggregate < update);
  assert.doesNotMatch(recalculate, /::float|money\(/);
});

test("reversals read the ledger after obtaining the lock and default to the remainder", () => {
  const reverse = functionSource("reverseFinancialTransaction", "listFinancialTransactions");
  const lock = reverse.indexOf("FOR UPDATE");
  const priorReversals = reverse.indexOf("const [priorReversal]");
  assert.ok(lock >= 0 && lock < priorReversals);
  assert.match(reverse, /options\?\.amount == null\s*\? remainingReversible/);
});

test("list counts and money totals share one query over the same filters", () => {
  const list = functionSource("listFinancialTransactions", "getFinancialTransaction");
  assert.match(list, /\.select\(\{\s*count:.*\n\s*revenue:/);
  assert.equal(list.match(/\.from\(financialTransactionsTable\)/g)?.length, 2);
});
