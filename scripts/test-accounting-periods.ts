import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";
import { changeAccountingPeriod, parseAccountingPeriodChange, readAccountingPeriod } from "../src/server/accounting-periods";
import { mapWriteError } from "../src/server/write-safety";

const url = new URL(assertSafeTestDatabase().url);
assert.equal(url.hostname, "127.0.0.1");
assert.match(url.pathname, /^\/ajn_.*_test_/);
const namespace = `ajn_period_${randomUUID().replaceAll("-", "")}`;
const admin = new pg.Pool({ connectionString: url.toString() });
const pool = new pg.Pool({ connectionString: url.toString(), options: `-c search_path=${namespace},pg_catalog` });
const actor = { id: 1, name: "مدير الاختبار" };
const period = { kind: "month" as const, year: 2020, month: 1 };
const year = { kind: "year" as const, year: 2020 };
const change = (input: Record<string, unknown>) => changeAccountingPeriod(pool, parseAccountingPeriodChange.parse(input), actor);
const close = (expectedVersion = 0) => change({ ...period, action: "close", expectedVersion, confirmed: true, reason: "مصادقة أرصدة الفترة" });

try {
  assert.equal((await admin.query("select current_database() name")).rows[0].name, url.pathname.slice(1));
  await admin.query(`create schema ${namespace}`);
  await pool.query(`
    create table financial_transactions (id int primary key, transaction_date date not null, approval_status text not null,
      amount numeric(16,2) not null, source_type text, source_id text, reversal_txn_id int, reversed_at timestamp, updated_at timestamp);
    create table financial_ledger_entries (id serial primary key, transaction_id int references financial_transactions(id), entry_side text, amount numeric(16,2));
    create table financial_audit_logs (action text not null, actor_id int, actor_name text, old_values jsonb, new_values jsonb, reason text, created_at timestamptz default now());
    create table payroll_runs (id int primary key, status text not null);
  `);
  const migration = await readFile("lib/db/migrations/0144_accounting_periods.sql", "utf8");
  await pool.query(migration);
  await pool.query(migration);
  await pool.query(`
    insert into financial_transactions values (1,'2020-01-01','executed',10,null,null,null,null,null),
      (2,'2020-01-02','pending',5,null,null,null,null,null);
    insert into financial_ledger_entries(transaction_id,entry_side,amount) values (1,'debit',10),(1,'credit',9.99);
  `);
  const initial = await readAccountingPeriod(pool, period);
  assert.equal(initial.checklist.invalidJournals, 1);
  assert.equal(initial.checklist.pending, 1);
  await assert.rejects(close(), /فحص/);
  assert.equal(parseAccountingPeriodChange.safeParse({ ...period, action: "reopen", expectedVersion: 0, reason: " " }).success, false);
  await pool.query(`update financial_transactions set approval_status='rejected' where id=2;
    update financial_ledger_entries set amount=10 where transaction_id=1 and entry_side='credit';
    insert into payroll_runs values (5,'processing');
    insert into financial_transactions values (6,'2020-01-05','executed',10,'payroll_run','5',null,null,null);
    insert into financial_ledger_entries(transaction_id,entry_side,amount) values (6,'debit',10),(6,'credit',10);
  `);
  assert.equal((await readAccountingPeriod(pool, period)).checklist.unsettledPayroll, 1);
  await assert.rejects(close(), /فحص/);
  await pool.query("update payroll_runs set status='paid' where id=5");
  const results = await Promise.allSettled([close(), close()]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal((await readAccountingPeriod(pool, period)).history.length, 1);
  const locked = (error: unknown) => (error as { code?: string }).code === "AJ001";
  assert.equal(mapWriteError(new Error("driver", { cause: { code: "AJ001" } })).status, 409);
  await assert.rejects(pool.query("insert into financial_transactions values (3,'2020-01-03','pending',1,null,null,null,null,null)"), locked);
  await assert.rejects(pool.query("update financial_ledger_entries set amount=9.99 where transaction_id=1"), locked);
  await assert.rejects(pool.query("update financial_transactions set transaction_date='2020-02-01' where id=1"), locked);
  await pool.query("insert into financial_transactions values (3,'2020-02-03','executed',10,null,null,null,null,null)");
  await pool.query("update financial_transactions set reversal_txn_id=3,reversed_at=now(),updated_at=now() where id=1");
  await pool.query("insert into financial_ledger_entries(transaction_id,entry_side,amount) values (3,'credit',10),(3,'debit',10)");
  await assert.rejects(change({ ...year, action: "close", expectedVersion: 0, confirmed: true, reason: "مصادقة أرصدة السنة" }), /أشهر/);
  await change({ ...period, action: "reopen", expectedVersion: 1, reason: "تحقق المدير من سبب إعادة الفتح" });
  await pool.query("update financial_ledger_entries set amount=10 where transaction_id=1");
  await close(2);
  for (let month = 2; month <= 12; month++) {
    await change({ ...period, month, action: "close", expectedVersion: 0, confirmed: true, reason: "مصادقة أرصدة الشهر" });
  }
  await change({ ...year, action: "close", expectedVersion: 0, confirmed: true, reason: "مصادقة أرصدة السنة" });
  await assert.rejects(change({ ...period, action: "reopen", expectedVersion: 3, reason: "طلب فتح شهر من سنة مغلقة" }), /السنة/);
  await change({ ...year, action: "reopen", expectedVersion: 1, reason: "سبب إعادة فتح السنة للتدقيق" });
  assert.equal((await readAccountingPeriod(pool, period)).period.closed, true);
  assert.equal((await readAccountingPeriod(pool, period)).history.length, 3);

  // The close checks must see a pending request committed while the close waits.
  const writer = await pool.connect();
  try {
    await writer.query("begin");
    await writer.query("insert into financial_transactions values (8,'2021-01-01','pending',1,null,null,null,null,null)");
    const competing = assert.rejects(change({ ...period, year: 2021, action: "close", expectedVersion: 0, confirmed: true, reason: "مصادقة أثناء التزامن" }), /فحص/);
    await writer.query("commit");
    await competing;
  } finally {
    await writer.query("rollback");
    writer.release();
  }
  console.log("PASS accounting periods: migration, exact close checks, audit, hierarchy, protected postings and concurrent close");
} finally {
  await pool.end();
  await admin.query(`drop schema if exists ${namespace} cascade`);
  await admin.end();
}
