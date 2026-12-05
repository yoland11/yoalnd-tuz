import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { PgDialect } from "drizzle-orm/pg-core";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";
import { parseBookFilters, readAccountingBooks } from "../src/server/accounting-books";
import { availableCustomerCreditSql } from "../src/server/customer-credit";

const input = assertSafeTestDatabase().url;
const url = new URL(input);
assert.equal(url.hostname, "127.0.0.1");
assert.match(url.pathname, /^\/ajn_.*_test_/);
const pool = new pg.Pool({ connectionString: input, max: 1 });
const connection = await pool.connect();
try {
  assert.equal((await connection.query("select current_database() name")).rows[0].name, url.pathname.slice(1));
  await connection.query("begin");
  const namespace = `ajn_books_${randomUUID().replaceAll("-", "")}`;
  await connection.query(`create schema ${namespace}; set local search_path to ${namespace}, pg_catalog`);
  await connection.query(`
    create table financial_accounts(id serial primary key, code text not null unique, name_ar text not null, account_type text not null, department text, is_active boolean not null);
    create table financial_transactions(id serial primary key, transaction_no text not null, transaction_date date not null, approval_status text not null, department text not null, amount numeric(16,2) not null, direction text not null default 'revenue', description text not null default '', source_type text, source_id text, source_event text not null default 'primary', reference_no text, reversed_transaction_id integer);
    create table financial_ledger_entries(id serial primary key, transaction_id integer not null, account_id integer not null, entry_side text not null, amount numeric(16,2) not null);
    create table master_cash_box(code text primary key, opening_balance numeric(16,2), current_balance numeric(16,2));
    create table purchase_invoices(id serial primary key, status text not null, supplier_id int, remaining_amount numeric(16,2) not null);
    insert into purchase_invoices(status,supplier_id,remaining_amount) values ('active',1,44.15),('active',1,10.10),('cancelled',1,99),('active',null,77),('active',2,-1.00);
    insert into financial_accounts(code,name_ar,account_type,is_active) values ('1000','Cash','asset',true),('2300','Loan','liability',true),('4000','Sales','revenue',true),('5000','Costs','expense',true),('1300','Advances','asset',false),('3000','Equity','equity',true);
    insert into master_cash_box values ('MASTER',50,135.10);
    insert into financial_transactions (transaction_no,transaction_date,approval_status,department,amount,source_type,source_id) values
      ('opening','2026-10-01','executed','general',40,'company_loan','1'),
      ('sale','2026-11-02','executed','photography',105.10,'sales_invoice','1'),
      ('reversal','2026-11-03','executed','photography',20,'sales_invoice','1'),
      ('paid-cost','2026-11-04','executed','photography',35,'expense','2'),
      ('advance','2026-11-05','executed','general',5,'employee_advance','3'),
      ('draft','2026-11-06','pending','photography',999,'sales_invoice','4'),
      ('missing','2026-11-07','executed','photography',7,null,null),
      ('penny','2026-11-08','executed','photography',1,'expense','5'),
      ('future','2026-12-03','executed','photography',500,'sales_invoice','6');
    update financial_transactions set reversed_transaction_id=2 where transaction_no='reversal';
    insert into financial_ledger_entries(transaction_id,account_id,entry_side,amount) values
      (1,1,'debit',40),(1,2,'credit',40),
      (2,1,'debit',105.10),(2,3,'credit',105.10),
      (3,3,'debit',20),(3,1,'credit',20),
      (4,4,'debit',35),(4,1,'credit',35),
      (5,5,'debit',5),(5,1,'credit',5),
      (6,1,'debit',999),(6,3,'credit',999),
      (8,4,'debit',1),(8,1,'credit',0.99),
      (9,1,'debit',500),(9,3,'credit',500);
  `);
  const options = { from: "2026-11-01", to: "2026-11-30" };
  assert.equal(parseBookFilters.safeParse({ from: "2026-02-30", to: "2026-03-01" }).success, false);
  assert.equal(parseBookFilters.safeParse({ from: "2026-11-30", to: "2026-11-01" }).success, false);
  const read = (view: string, extra: Record<string, unknown> = {}) => readAccountingBooks(parseBookFilters.parse({ ...options, ...extra, view }), connection);
  const overview = (await read("overview")).overview!;
  assert.equal(overview.revenue, "85.10");
  assert.equal(overview.expenses, "36.00");
  assert.equal(overview.result, "49.10");
  assert.equal(overview.cashMovement, "44.11");
  assert.equal(overview.pending, 1);
  assert.equal(overview.missingJournal, 1);
  assert.equal(overview.unbalanced, 1);
  assert.equal(overview.previousRevenue, "0.00");
  assert.equal(overview.advances, "5.00");
  assert.equal(overview.purchaseInvoicePayables, "54.25");
  assert.equal(overview.currentCash, "135.10");
  assert.equal(overview.cashDifference, "-499.01");
  const trial = (await read("trial")).trial!;
  assert.equal(trial.rows.find((row) => row.code === "1000")?.opening, "40.00");
  assert.equal(trial.rows.find((row) => row.code === "1000")?.closing, "84.11");
  assert.equal(trial.rows.find((row) => row.code === "1300")?.active, false);
  assert.equal(trial.totals.difference, "0.01");
  const scoped = (await read("overview", { department: "photography" })).overview!;
  assert.equal(scoped.advances, "0.00");
  assert.equal(scoped.cashMovement, "49.11");
  const journal = (await read("journal", { issue: "unbalanced" })).journal!;
  assert.equal(journal.rows.length, 1);
  assert.equal(journal.rows[0].number, "penny");
  assert.equal(journal.rows[0].lines.length, 2);
  assert.equal((await read("journal", { issue: "missing-journal" })).journal?.rows[0].number, "missing");
  assert.equal((await read("journal", { page: 99 })).journal?.total, 6);
  assert.deepEqual((await read("journal", { limit: 2, page: 2 })).journal?.rows.map((row) => row.number), ["advance", "paid-cost"]);
  const ledger = (await read("ledger", { account: 1, limit: 2, page: 2 })).ledger!;
  assert.equal(ledger.total, 5);
  assert.equal(ledger.rows[0].number, "paid-cost");
  assert.equal(ledger.rows[0].balance, "90.10");
  await connection.query(`
    create table receipt_vouchers (id int primary key, approval_status text);
    create table receipt_voucher_allocations (receipt_voucher_id int, customer_id int, source_type text, amount numeric(16,2), reversed_amount numeric(16,2), posted_at timestamp);
    insert into receipt_vouchers values (1,'executed'),(2,'pending'),(3,null);
    insert into receipt_voucher_allocations values
      (1,1,'customer_credit',100,40,now()),(1,1,'customer_credit',100,100,now()),(2,1,'customer_credit',999,0,now()),
      (3,1,'customer_credit',2.33,null,now()),(1,2,'customer_credit',400,0,now()),(1,1,'customer_credit',500,0,null);
  `);
  const credit = new PgDialect().sqlToQuery(availableCustomerCreditSql(1));
  assert.equal((await connection.query(credit.sql, credit.params)).rows[0].total, "62.33");
  const noCredit = new PgDialect().sqlToQuery(availableCustomerCreditSql(3));
  assert.equal((await connection.query(noCredit.sql, noCredit.params)).rows[0].total, "0.00");
  console.log("PASS accounting books: exact decimals, historical opening, reversals, status, issues, filters, and paginated running balances");

  if (process.env.AJN_BENCHMARK_ACCOUNTING === "1") {
    await connection.query(`
      insert into financial_transactions (transaction_no,transaction_date,approval_status,department,amount,source_type,source_id)
      select 'BENCH-'||i, '2026-11-01'::date+(i % 30), 'executed', 'photography',10.25,'sales_invoice','B-'||i
      from generate_series(1,20000) i;
      insert into financial_ledger_entries(transaction_id,account_id,entry_side,amount)
      select id,1,'debit',amount from financial_transactions where transaction_no like 'BENCH-%'
      union all select id,3,'credit',amount from financial_transactions where transaction_no like 'BENCH-%';
      create index on financial_transactions(transaction_date);
      create index on financial_ledger_entries(transaction_id);
      analyze financial_transactions; analyze financial_ledger_entries;
    `);
    let statement = "";
    let args: unknown[] = [];
    const recorder = { query: async (text: string, values: unknown[]) => {
      statement = text;
      args = values;
      return connection.query(text, values);
    } } as unknown as Pick<pg.Pool, "query">;
    const measured = await readAccountingBooks(parseBookFilters.parse({ ...options, view: "journal", department: "photography" }), recorder);
    assert.equal(measured.journal?.rows.length, 25);
    assert.equal(measured.journal?.total, 20005);
    assert.deepEqual(measured.journal?.rows.map((row) => row.lines.length), Array(25).fill(2));
    const times: number[] = [];
    for (let attempt = 0; attempt < 8; attempt++) {
      const result = await connection.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement}`, args);
      if (attempt > 0) times.push(result.rows[0]["QUERY PLAN"][0]["Execution Time"]);
    }
    times.sort((left, right) => left - right);
    console.log(JSON.stringify({ case: "filtered first journal page, 20000 synthetic postings", medianMs: times[3], times }));
  }
} finally {
  await connection.query("rollback");
  connection.release();
  await pool.end();
}
