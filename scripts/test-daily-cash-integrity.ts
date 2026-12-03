import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

const safe = assertSafeTestDatabase();
const url = new URL(safe.url);
assert.equal(url.hostname, "127.0.0.1");
const name = `ajn_daily_cash_test_${randomUUID().replaceAll("-", "")}`;
const admin = new pg.Pool({ connectionString: safe.url });
url.pathname = name;
const fixture = new pg.Pool({ connectionString: url.toString() });
let closeApplicationPool: (() => Promise<void>) | undefined;
let created = false;

try {
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
  created = true;
  const folder = new URL("../lib/db/migrations/", import.meta.url);
  const migrations = (await readdir(folder))
    .filter((file) => /^\d+.*\.sql$/.test(file))
    .sort((a, b) => a.localeCompare(b, "en"));
  for (const migration of migrations) {
    try {
      await fixture.query(await readFile(new URL(migration, folder), "utf8"));
    } catch (cause) {
      throw new Error(`Daily cash fixture migration failed: ${migration}`, { cause });
    }
  }
  process.env.DATABASE_URL = url.toString();
  const { pool } = await import("@workspace/db");
  closeApplicationPool = () => pool.end();
  const cash = await import("../src/server/daily-cash");
  const manager = { id: null, name: "Manager fixture", canOverride: true };
  const clerk = { id: null, name: "Clerk fixture" };
  const reportDate = "2026-08-04";
  const addRevenue = (reference: string, amount: string) =>
    fixture.query(
      `INSERT INTO financial_transactions
        (transaction_no, transaction_date, direction, amount, transaction_type, idempotency_key, approval_status)
        VALUES ($1, $2, 'revenue', $3, 'fixture_income', $1, 'executed')`,
      [reference, reportDate, amount],
    );

  await addRevenue("daily-fixture-first", "12.35");
  await cash.upsertDailyCashReport({ reportDate, openingBalance: 20 }, clerk);
  await cash.upsertDailyCashReconciliation({ reportDate, actualCashInDrawer: 30 }, clerk);
  await cash.approveDailyCashReconciliation(reportDate, "Accepted fixture", manager);
  const frozen = await cash.closeDailyCashDay(reportDate, clerk);
  assert.equal(frozen.closingBalance, 32.35);
  assert.equal(frozen.reportStatus, "closed");
  assert.equal(frozen.approvalStatus, "approved");
  await addRevenue("daily-fixture-late", "18.45");
  const reopenedView = await cash.getDailyCashRow(reportDate);
  assert.equal(reopenedView.closingBalance, 32.35, "late entries must not rewrite a closed report");
  assert.equal(reopenedView.totalSales, 12.35);
  assert.equal((await cash.listDailyCashRows({ from: reportDate, to: reportDate })).data[0].closingBalance, 32.35);
  assert.equal(await cash.suggestOpeningBalance("2026-08-05"), 32.35);
  assert.equal((await cash.closeDailyCashDay(reportDate, manager)).closedByName, clerk.name, "repeated close must preserve closing metadata");
  await assert.rejects(cash.upsertDailyCashReport({ reportDate, openingBalance: 24 }, manager), /مقفل/);
  await assert.rejects(cash.upsertDailyCashReconciliation({ reportDate, actualCashInDrawer: 47 }, manager), /مقفل/);
  await assert.rejects(cash.reopenDailyCashDay(reportDate, clerk, "Late fixture receipt"), /صلاحية/);
  await assert.rejects(cash.reopenDailyCashDay(reportDate, manager, "  "), /سبب/);

  await cash.reopenDailyCashDay(reportDate, manager, "Late fixture receipt");
  const audit = await fixture.query(
    "select user_name, metadata from admin_activity_logs where action = 'daily_cash_day_reopened'",
  );
  assert.equal(audit.rowCount, 1);
  assert.equal(audit.rows[0].user_name, manager.name);
  assert.equal(audit.rows[0].metadata.reason, "Late fixture receipt");
  const edited = await cash.upsertDailyCashReconciliation({ reportDate, actualCashInDrawer: 47 }, clerk);
  assert.equal(edited.closingBalance, 50.80);
  assert.equal(edited.difference, -3.80);
  assert.equal(edited.approvalStatus, "pending", "changing counted cash must require a new approval");
  assert.equal(edited.approvedByName, "");
  assert.equal(edited.approvedAt, null);
  await cash.approveDailyCashReconciliation(reportDate, "Accepted second count", manager);
  assert.equal((await cash.upsertDailyCashReconciliation({ reportDate, actualCashInDrawer: 47 }, clerk)).approvalStatus, "approved");

  const concurrent = await Promise.allSettled([
    cash.closeDailyCashDay(reportDate, clerk),
    cash.upsertDailyCashReconciliation({ reportDate, actualCashInDrawer: 45 }, manager),
  ]);
  assert.equal(concurrent[0].status, "fulfilled");
  const closed = await cash.getDailyCashRow(reportDate);
  assert.equal(closed.reportStatus, "closed");
  assert.equal(closed.difference, Number((closed.actualCashInDrawer! - closed.closingBalance).toFixed(2)));
  console.log("PASS daily cash snapshots, opening carry-forward, closed write protection, approval invalidation, and concurrent close/edit");

  const rentalDay = "2026-08-11";
  const deposit = (number: string, type: string, direction: string, amount: number) =>
    fixture.query(`
      INSERT INTO financial_transactions
        (transaction_no, transaction_date, transaction_type, direction, amount, source_type, idempotency_key, approval_status)
      VALUES ($1, $2, $3, $4, $5, 'equipment_rental_deposit', $1, 'executed')
    `, [number, rentalDay, type, direction, amount]);
  await deposit("DAILY-DEPOSIT-IN", "er_deposit_collect", "revenue", 120);
  await deposit("DAILY-DEPOSIT-OUT", "er_deposit_refund", "expense", 30);
  await deposit("DAILY-DEPOSIT-APPLY", "er_deposit_apply", "expense", 25);
  await cash.upsertDailyCashReport({ reportDate: rentalDay, openingBalance: 10 }, clerk);
  const rentalCount = await cash.upsertDailyCashReconciliation({ reportDate: rentalDay, actualCashInDrawer: 100 }, clerk);
  assert.equal(rentalCount.totalSales, 0);
  assert.equal(rentalCount.totalExpenses, 0);
  assert.equal(rentalCount.difference, 0);
  assert.equal((await cash.closeDailyCashDay(rentalDay, clerk)).closingBalance, 100);
  await deposit("DAILY-DEPOSIT-LATE", "er_deposit_collect", "revenue", 10);
  assert.equal((await cash.getDailyCashRow(rentalDay)).closingBalance, 100);
  assert.equal((await cash.getDailyCashRow(rentalDay)).breakdown.rentalDepositsNet, 90);
  console.log("PASS equipment deposits affect physical cash once, and their net is preserved in a closed report");

  const tenderDay = "2026-08-20";
  await fixture.query(`
    INSERT INTO financial_accounts (code, name_ar, account_type)
    VALUES ('1010', 'Fixture bank', 'asset'), ('1200', 'Fixture receivables', 'asset'),
           ('1019', 'Renamed destination account', 'asset')
    ON CONFLICT (code) DO NOTHING
  `);
  const postTender = async (no: string, method: string, amount: string, options: {
    direction?: "revenue" | "expense";
    ledger?: { account: string; amount: string };
    status?: "pending" | "rejected" | "executed";
    source?: string;
    reverses?: number;
    date?: string;
  } = {}) => {
    const direction = options.direction ?? "revenue";
    const transaction = await fixture.query<{ id: number }>(`
      INSERT INTO financial_transactions
        (transaction_no, transaction_date, direction, amount, transaction_type, source_type,
         payment_method, idempotency_key, approval_status, reversed_transaction_id)
      VALUES ($1, $2, $3, $4, 'fixture_tender', $5, $6, $1, $7, $8)
      RETURNING id
    `, [no, options.date ?? tenderDay, direction, amount, options.source ?? null, method, options.status ?? "executed", options.reverses ?? null]);
    if (options.ledger) {
      await fixture.query(`
        INSERT INTO financial_ledger_entries (transaction_id, account_id, entry_side, amount)
        SELECT $1::integer, id, CASE WHEN code = $2 THEN $3 ELSE $4 END,
               CASE WHEN code = $2 THEN $5::numeric ELSE $6::numeric END
        FROM financial_accounts WHERE code IN ($2, '4000')
        UNION ALL
        SELECT $1::integer, id, $3, $6::numeric - $5::numeric
        FROM financial_accounts WHERE code = '1200' AND $6::numeric > $5::numeric
      `, [transaction.rows[0].id, options.ledger.account,
        direction === "revenue" ? "debit" : "credit", direction === "revenue" ? "credit" : "debit",
        options.ledger.amount, amount]);
    }
    return transaction.rows[0].id;
  };
  await postTender("TENDER-CASH", "cash", "120.15", { ledger: { account: "1000", amount: "120.15" } });
  await postTender("TENDER-REFUND", "cash", "30.05", { direction: "expense", ledger: { account: "1000", amount: "30.05" } });
  await postTender("TENDER-POS", "pos", "35.07", { ledger: { account: "1000", amount: "35.07" } });
  await postTender("TENDER-OLD-CARD", "card", "1.00", { ledger: { account: "1000", amount: "1.00" } });
  await postTender("TENDER-TRANSFER", "transfer", "60.01", { ledger: { account: "1000", amount: "60.01" } });
  await postTender("TENDER-PARTIAL-ASSET-CASH", "other", "200.00", { source: "asset_sale", ledger: { account: "1000", amount: "40.20" } });
  await postTender("TENDER-PARTIAL-ASSET-BANK", "transfer", "300.00", { source: "asset_sale", ledger: { account: "1010", amount: "55.10" } });
  const customBankSale = await postTender("TENDER-CUSTOM-BANK-SALE", "transfer", "350.00", {
    source: "asset_sale", ledger: { account: "1019", amount: "45.13" },
  });
  await fixture.query(`
    WITH asset AS (
      INSERT INTO products (name, name_ar, price, is_asset)
      VALUES ('Fixture asset', 'Fixture asset', 350, true)
      RETURNING id
    )
    INSERT INTO asset_sales (sale_no, product_id, buyer_name, sale_date, purchase_cost, book_value,
      accumulated_depreciation, sale_price, paid_amount, receivable_amount, payment_method, collection_method,
      reason, disposal_reference, financial_transaction_id, financial_account_id)
    SELECT 'TENDER-ASSET', asset.id, 'Fixture buyer', $2, 300, 300, 0, 350, 45.13, 304.87, 'partial',
      'bank_transfer', 'Fixture sale', 'TENDER-ASSET', $1, account.id
    FROM asset CROSS JOIN financial_accounts account WHERE account.code = '1019'
  `, [customBankSale, tenderDay]);
  await postTender("TENDER-CUSTOM-BANK-REVERSAL", "transfer", "350.00", {
    direction: "expense", source: "asset_sale", reverses: customBankSale, ledger: { account: "1019", amount: "45.13" },
  });
  await postTender("TENDER-UNKNOWN", "other", "12.02", { ledger: { account: "1000", amount: "12.02" } });
  await postTender("TENDER-MISSING-LEDGER", "cash", "512.02");
  await postTender("TENDER-CREDIT", "other", "399.99", { ledger: { account: "1200", amount: "399.99" } });
  await postTender("TENDER-PENDING", "cash", "700.00", { status: "pending" });
  await postTender("TENDER-REJECTED", "cash", "800.00", { status: "rejected" });
  await postTender("TENDER-LATER", "cash", "9.00", { date: "2026-08-21", ledger: { account: "1000", amount: "9.00" } });

  const tenders = {
    cash: { received: "160.35", paid: "30.05" },
    card: { received: "36.07", paid: "0.00" },
    transfer: { received: "160.24", paid: "45.13" },
    unspecified: { received: "12.02", paid: "0.00" },
    missingLedgerCount: 1,
  };
  assert.deepEqual((await cash.listDailyCashRows({ from: tenderDay, to: tenderDay })).paymentMovements, tenders);
  const tenderRange = { from: tenderDay, to: "2026-08-25", limit: 5 };
  assert.deepEqual((await cash.listDailyCashRows({ ...tenderRange, search: tenderDay })).paymentMovements, tenders);
  const paged = await cash.listDailyCashRows(tenderRange);
  assert.equal(paged.data.length, 5);
  assert.equal(paged.paymentMovements.cash.received, "169.35");
  assert.equal((await cash.listDailyCashRows({ ...tenderRange, search: "missing date" })).paymentMovements.cash.received, "0.00");
  console.log("PASS posted payment method totals, partial asset amounts, unknown and legacy entries, search and pagination");
} finally {
  await closeApplicationPool?.();
  await fixture.end();
  if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
