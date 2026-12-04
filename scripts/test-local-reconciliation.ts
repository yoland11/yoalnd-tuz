import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { reconcileSnapshots, type ReconciliationSnapshot } from "../src/server/local-reconciliation";

const source: ReconciliationSnapshot = {
  identity: "source", tableCounts: { customers: 10, invoices: 4 }, sequences: { invoices_id_seq: 5 },
  orphanCounts: { invoice_customer: 0 }, customerBalance: 125000, supplierBalance: 45000,
  invoiceGross: 210000, invoicePaid: 85000, invoiceRemaining: 125000,
  ledgerDebit: 310000, ledgerCredit: 310000, cashBoxBalance: 40000,
  inventoryQuantity: 128, approvalCounts: { pending: 2, approved: 10, rejected: 1 },
  duplicateIdempotencyKeys: [], fileReferences: ["customers/1/id.jpg", "receipts/4.pdf"],
};
const target: ReconciliationSnapshot = structuredClone(source);
target.identity = "isolated-local";
const pass = reconcileSnapshots(source, target, new Set(source.fileReferences));
assert.equal(pass.ok, true);
assert.equal(pass.checks.every((check) => check.ok), true);

const broken = structuredClone(target);
broken.tableCounts.invoices = 3;
broken.customerBalance = 124999;
broken.ledgerCredit = 309000;
broken.cashBoxBalance = 39000;
broken.inventoryQuantity = 127;
broken.duplicateIdempotencyKeys = ["payment:1"];
const fail = reconcileSnapshots(source, broken, new Set(["customers/1/id.jpg"]));
assert.equal(fail.ok, false);
for (const key of ["table-counts", "customer-balance", "ledger-balance", "cash-box", "inventory", "idempotency", "file-references"])
  assert.equal(fail.checks.some((check) => check.key === key && !check.ok), true, key);

const preflightSource = await readFile(new URL("./local-server/preflight.mjs", import.meta.url), "utf8");
assert.match(preflightSource, /AJN_MIGRATION_SOURCE_ACCESS/);
assert.match(preflightSource, /read-only/);
assert.match(preflightSource, /source === process\.env\.DATABASE_URL/);
const exportSource = await readFile(new URL("./local-server/export-supabase-files.mjs", import.meta.url), "utf8");
assert.match(exportSource, /AJN_MIGRATION_STORAGE_ACCESS/);
assert.doesNotMatch(exportSource, /(?:PATCH|POST|DELETE)/);

console.log("PASS reconciliation fails closed across records, financials, inventory, approvals, idempotency, and files");
