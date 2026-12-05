import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";
import { parseSupplierStatementFilters, readSupplierStatement } from "../src/server/supplier-account-statement";

const { url } = assertSafeTestDatabase();
const target = new URL(url);
assert.equal(target.hostname, "127.0.0.1");
assert.match(target.pathname, /^\/ajn_.*_test_/);
const pool = new pg.Pool({ connectionString: url, max: 1 });
const db = await pool.connect();
try {
  assert.equal((await db.query("select current_database() name")).rows[0].name, target.pathname.slice(1));
  await db.query("begin");
  const namespace = `ajn_supplier_statement_${randomUUID().replaceAll("-", "")}`;
  await db.query(`create schema ${namespace}; set local search_path to ${namespace}, pg_catalog`);
  await db.query(`
    create table suppliers (id integer primary key, name text not null, supplier_code text, opening_balance numeric(16,2) not null);
    create table purchase_invoices (id integer primary key, supplier_id integer not null, invoice_no text not null, date date not null,
      total numeric(14,2) not null, paid_amount numeric(14,2) not null, remaining_amount numeric(14,2) not null, status text not null);
    create table financial_transactions (id integer primary key, transaction_no text not null, transaction_date date not null, direction text not null,
      amount numeric(16,2) not null, source_type text not null, source_id text not null, approval_status text not null, payment_method text);
    insert into suppliers values (1, 'مورد اختبار', 'SUP-01', 33.33), (2, 'مورد آخر','SUP-02', 0), (3,'مورد بلا حركة',null,0);
    insert into purchase_invoices values
      (1,1,'PI-1','2026-10-05',100.05,29.04,71.01,'active'),
      (2,1,'PI-2','2026-11-17',50.07,5.00,45.07,'active'),
      (3,1,'PI-3','2026-11-18',90.00,0.00,0.00,'deleted'),
      (4,2,'PI-4','2026-11-20',900.00,0.00,900.00,'active'),
      (5,1,'PI-5','2026-12-04',84.55,0.00,84.55,'active');
    insert into financial_transactions values
      (1,'FT-1','2026-10-20','expense',25.02,'purchase_invoice','1','executed','cash'),
      (2,'FT-2','2026-11-12','revenue',5.01,'purchase_invoice','1','executed','cash'),
      (3,'FT-3','2026-12-04','expense',9.03,'purchase_invoice','1','executed','cash'),
      (4,'FT-4','2026-11-22','expense',10.02,'purchase_invoice','2','executed','bank'),
      (5,'FT-5','2026-11-22','expense',13.00,'purchase_invoice','2','pending','cash'),
      (6,'FT-6','2026-11-22','expense',12.00,'purchase_invoice','2','rejected','cash'),
      (7,'FT-7','2026-11-20','expense',70.00,'purchase_invoice','3','executed','cash'),
      (8,'FT-8','2026-11-21','revenue',70.00,'purchase_invoice','3','executed','cash'),
      (9,'FT-9','2026-11-22','expense',55.00,'purchase_invoice','4','executed','cash'),
      (10,'FT-10','2026-11-23','expense',77.00,'sales_invoice','1','executed','cash');
  `);
  const dates = { from: "2026-11-01", to: "2026-11-30" };
  const query = (filters: Record<string, unknown> = {}) => readSupplierStatement(
    parseSupplierStatementFilters.parse({ ...dates, supplierId: "1", ...filters }),
    db,
  );
  assert.equal(parseSupplierStatementFilters.safeParse({ ...dates, supplierId: "1foo" }).success, false);
  assert.equal(parseSupplierStatementFilters.safeParse({ ...dates, supplierId: "1", from: "2026-11-31" }).success, false);
  assert.equal(parseSupplierStatementFilters.safeParse({ ...dates, supplierId: "1", to: "2026-10-31" }).success, false);
  const report = await query();
  assert.ok(report);
  assert.equal(report.supplier.configuredOpening, "33.33");
  assert.deepEqual(report.summary, {
    opening: "75.03", purchases: "50.07", payments: "10.02", reversals: "5.01", closing: "120.09",
    pendingCount: 1, pendingRequested: "13.00", currentInvoiceRemaining: "200.63", unreconciledInvoiceCount: 1,
  });
  assert.equal(report.total, 7);
  assert.deepEqual(report.rows.map((row) => row.reference), ["FT-5", "FT-4", "FT-8", "FT-7", "PI-3", "PI-2", "FT-2"]);
  assert.deepEqual(
    report.rows.map((row) => ({ status: row.status, effect: row.effect, balance: row.balance })),
    [
      { status: "pending", effect: null, balance: "120.09" },
      { status: "recorded", effect: "-10.02", balance: "120.09" },
      { status: "excluded", effect: null, balance: "130.11" },
      { status: "excluded", effect: null, balance: "130.11" },
      { status: "excluded", effect: null, balance: "130.11" },
      { status: "recorded", effect: "50.07", balance: "130.11" },
      { status: "recorded", effect: "5.01", balance: "80.04" },
    ],
  );
  const page = await query({ limit: 2, page: 2 });
  assert.deepEqual(page?.rows, report.rows.slice(2, 4));
  assert.equal(page?.total, report.total);
  assert.deepEqual(page?.summary, report.summary);
  assert.deepEqual((await query({ limit: 2, page: 20 }))?.rows, []);
  assert.equal(await query({ supplierId: "40" }), null);
  assert.equal((await query({ supplierId: "3" }))?.summary.closing, "0.00");
  console.log("PASS supplier statement: exact dated movements, opening and closing, linked reversals, pending requests, excluded cancelled invoices, reconciliation, and paging");
} finally {
  await db.query("rollback");
  db.release();
  await pool.end();
}
