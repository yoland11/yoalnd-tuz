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
} finally {
  await closeApplicationPool?.();
  await fixture.end();
  if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await admin.end();
}
