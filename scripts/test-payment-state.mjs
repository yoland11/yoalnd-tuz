import { readFileSync } from "node:fs";

let failures = 0;
function check(label, condition) {
  if (condition) console.log(`✓ ${label}`);
  else {
    failures += 1;
    console.error(`✗ ${label}`);
  }
}

const engine = readFileSync("src/server/payment-state.ts", "utf8");
const cashBox = readFileSync("src/server/master-cash-box.ts", "utf8");
const api = readFileSync("src/server/api.ts", "utf8");
const critical = readFileSync("scripts/run-critical-verification.mjs", "utf8");
const audit = readFileSync("scripts/audit-payment-status.mjs", "utf8");

for (const source of [
  "sales_invoice", "purchase_invoice", "kosha_booking", "order",
  "service_order", "graduation_order", "photography_order", "rental_order", "research_order",
]) check(`${source} has a canonical reconciliation adapter`, engine.includes(`${source}: {`));

check("only executed financial approvals count as official money", engine.includes("approval_status = 'executed'"));
check("pending and rejected requests are excluded by the executed-only source", engine.includes("approval_status = 'executed'"));
check("reversal directions net against original approved payments", engine.includes("ELSE -amount::numeric"));
check("receipt allocation reversals reduce officially paid money", engine.includes("a.reversed_amount"));
// Applied sales-return debt deductions settle like money for the status and
// remaining balance, but paid stays approved cash only; other sources add zero.
check("canonical state keeps zero paid documents unpaid", engine.includes("computed.approved_paid + computed.credits <= 0 THEN 'unpaid'"));
check("canonical state maps partial approved money to partial", engine.includes("ELSE 'partial'"));
check("canonical state maps full approved money to paid", engine.includes("computed.approved_paid + computed.credits >= computed.total_amount THEN 'paid'"));
check("sales-return credits lower remaining without counting as paid cash", engine.includes("SET ${paid} = least(computed.total_amount, computed.approved_paid),") && engine.includes("greatest(computed.total_amount - computed.approved_paid - computed.credits, 0)"));
check("only sales invoices read sales-return credits", engine.includes('sourceType === "sales_invoice" && (await salesReturnCreditsAvailable(tx))') && engine.includes("return_credits AS (SELECT 0::numeric AS value)"));
check("reconciliation locks the source row inside the caller transaction", engine.includes("FOR UPDATE"));
check("legacy service orders reconcile without writing a missing updated_at column", engine.includes("service_order: { table: \"service_orders\"") && engine.includes("touchesUpdatedAt: false") && engine.includes("config.touchesUpdatedAt !== false"));
check("approval execution invokes the canonical engine", cashBox.includes("await reconcilePaymentState(tx, { sourceType: transaction.sourceType, sourceId })"));
check("receipt posting invokes the canonical engine", cashBox.includes("for (const source of sourcesToReconcile.values())\n    await reconcilePaymentState(tx, source);"));
check("receipt reversal invokes the canonical engine", cashBox.includes("async function reverseReceiptVoucherAllocations") && cashBox.includes("sourcesToReconcile"));
// Double collection (Dec 2026: cashier payment + receipt voucher both approved on one invoice).
check("reconciliation and read-only checks share one canonical money query", engine.includes("async function canonicalPaymentCtes(") && engine.includes("await canonicalPaymentCtes(tx, input.sourceType as DocumentPaymentStateSourceType, sourceId, true)") && engine.includes("await canonicalPaymentCtes(tx, type, sourceId, false)"));
check("reconciliation reports uncapped approved money", engine.includes("computed.approved_paid::text AS collected_amount") && engine.includes("collectedAmount: String(row.collected_amount)"));
check("collection headroom subtracts pending requests and unapproved receipts", engine.includes("f.approval_status IN ('pending', 'draft') AND f.direction = 'revenue'") && engine.includes("a.posted_at IS NULL AND a.reversed_at IS NULL") && engine.includes("v.approval_status IN ('pending', 'draft')"));
check("approval refuses money above a document's total", cashBox.includes("function assertNotOverCollected(") && /assertNotOverCollected\(\s*await reconcilePaymentState\(tx, \{ sourceType: transaction\.sourceType, sourceId \}\),\s*transaction\.direction,/.test(cashBox));
check("receipt posting refuses money above a document's total", cashBox.includes("assertNotOverCollected(await reconcilePaymentState(tx, source), paymentCollectionDirection(source.sourceType))"));
check("over-collection guard covers customer collections only", cashBox.includes('if (direction !== "revenue" || paymentCollectionDirection(state.sourceType) !== "revenue") return;'));
check("receipt vouchers, collections and old-voucher links check pending-aware headroom", (api.match(/await readCollectionHeadroom\(/g) ?? []).length >= 3 && api.includes("plannedBySource"));
check("payment sync counts manual reversals chained to its rows", cashBox.includes("WITH RECURSIVE chain AS (") && cashBox.includes("SELECT f.id FROM financial_transactions f JOIN chain c ON f.reversed_transaction_id = c.id"));
// Customer credit (receipt money kept unallocated) settling open documents. Dec 2026: 43 vouchers
// (15.9M) were saved as credit from the statement while the same customers' invoices stayed unpaid.
const creditApply = readFileSync("src/server/customer-credit-application.ts", "utf8");
const statement = readFileSync("src/views/admin/customer-statement.tsx", "utf8");
check("credit application serializes per customer and locks the credit rows", creditApply.includes("pg_advisory_xact_lock(hashtext(") && creditApply.includes("FOR UPDATE OF a"));
check("credit application locks each document and re-checks pending-aware headroom", /await reconcilePaymentState\(tx, \{ sourceType: line\.sourceType, sourceId: line\.sourceId \}\);\s*const headroom = await readCollectionHeadroom\(tx, line\.sourceType, line\.sourceId\);/.test(creditApply));
check("credit application keeps each voucher's total (credit row shrinks, document row added on the same voucher)", creditApply.includes("SET reversed_amount = coalesce(reversed_amount::numeric, 0) + ${take}") && creditApply.includes("VALUES (${Number(source.receipt_voucher_id)}, ${customer.id}, ${line.sourceType}, ${line.sourceId}, ${take}, now())"));
check("credit application reconciles every document and refuses over-collection", creditApply.includes("const state = await reconcilePaymentState(tx, { sourceType: line.sourceType, sourceId: line.sourceId });") && creditApply.includes("money(state.collectedAmount) > money(state.totalAmount) + 0.005"));
check("credit application only settles documents of the same customer account", creditApply.includes("await getCustomerAccountDocuments(customer, tx)") && creditApply.includes("لا يتبع لهذا العميل"));
check("credit application is audited and manager-only", creditApply.includes("'customer_credit_applied'") && api.includes("توزيع رصيد العميل على السجلات متاح للمدير فقط.") && /db\.transaction\(\(tx\) =>\s*applyCustomerCredit\(/.test(api));
check("statement receipts settle the oldest open records before keeping credit", statement.includes("allocations: receiptPlan.map(") && statement.includes("planOldestFirst(") && statement.includes('doc.linkedById && doc.sourceType !== "service_order"'));
{
  // One banner + dialog for both statements (customer file and المحاسبة ← كشف حساب), and its toasts must render.
  const creditUi = readFileSync("src/views/admin/customer-credit-distribution.tsx", "utf8");
  const accountingUi = readFileSync("src/views/admin/accounting.tsx", "utf8");
  const app = readFileSync("src/App.tsx", "utf8");
  check("credit distribution UI posts the confirmed oldest-first plan to the one credit-application route", creditUi.includes('"/admin/receipt-vouchers/credit-application"') && creditUi.includes("apply.mutate(credit.plan)"));
  check("customer file and accounting statement share the same credit distribution", statement.includes("<CustomerCreditDistribution") && accountingUi.includes("<CustomerCreditDistribution customerId={selected.id}"));
  check("sonner toasts are mounted once at the app root", app.includes('from "@/components/ui/sonner"') && app.includes("<SonnerToaster"));
}
{
  const { planOldestFirst } = await import("../src/lib/oldest-first-plan.ts");
  const docs = [
    { sourceType: "sales_invoice", sourceId: 3, date: "2026-09-01", available: 50, supported: true },
    { sourceType: "sales_invoice", sourceId: 1, date: "2026-07-01", available: 30, supported: true },
    { sourceType: "sales_invoice", sourceId: 2, date: "2026-08-01", available: 0, supported: true },
    { sourceType: "research_order", sourceId: 9, date: "2026-06-01", available: 99, supported: false },
  ];
  const plan = planOldestFirst(60, docs);
  check("oldest-first plan skips unsupported and full documents and never exceeds the amount", plan.length === 2 && plan[0].sourceId === 1 && plan[0].amount === 30 && plan[1].sourceId === 3 && plan[1].amount === 30);
  check("oldest-first plan of more money than debt settles everything once", planOldestFirst(1000, docs).reduce((sum, line) => sum + line.amount, 0) === 80);
}
check("payment-state regression test is part of the critical gate", critical.includes("Payment-state reconciliation invariant") && critical.includes("test:payment-state"));
check("payment-status audit is read-only and never falls back to an application URL", audit.includes("BEGIN READ ONLY") && audit.includes("AJN_SCHEMA_DATABASE_URL") && !audit.includes("process.env.DATABASE_URL") && !audit.includes("process.env.TEST_DATABASE_URL"));
check("pending approval is not reported as an official unpaid mismatch", audit.includes("pending_approval") && audit.includes("approved_paid <= 0"));

if (failures) {
  console.error(`AJN PAYMENT STATE REGRESSION: ${failures} check(s) failed.`);
  process.exit(1);
}
console.log("AJN PAYMENT STATE CONTRACT PASSED — approved payment snapshots reconcile centrally.");
