import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import ts from "typescript";
import { getCustomerAccountSummary, getCustomerStatement } from "@/server/customer-account";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

const safe = assertSafeTestDatabase();
assert.equal(new URL(safe.url).hostname, "127.0.0.1");
const client = new pg.Client({ connectionString: safe.url });
const customer = { id: 7, phone: "07700000007" };
let failures = 0;

async function check(label: string, run: () => Promise<void>) {
  try {
    await run();
    console.log(`PASS  ${label}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${label}`, error);
  }
}

await client.connect();
try {
  await client.query(`
    CREATE TEMP TABLE sales_invoices (
      id int, invoice_no text, created_at timestamp, total numeric, remaining_amount numeric,
      payment_status text, financially_reversed bool, status text, customer_id int, customer_phone text
    );
    CREATE TEMP TABLE orders (
      id int, created_at timestamp, total numeric, remaining_amount numeric,
      payment_status text, archived_at timestamp, status text, customer_id int, customer_phone text, tracking_code text
    );
    CREATE TEMP TABLE service_orders (
      id int, tracking_code text, created_at timestamp, total_amount numeric, remaining_amount numeric,
      payment_status text, archived_at timestamp, status text, customer_id int, phone text
    );
    CREATE TEMP TABLE kosha_bookings (LIKE service_orders);
    CREATE TEMP TABLE financial_transactions (
      id int, transaction_date date, transaction_time timestamp, transaction_no text, notes text, description text,
      direction text, amount numeric, customer_id int, approval_status text, source_type text, source_id text
    );
    CREATE TEMP TABLE receipt_vouchers (id int, date date, voucher_no text, approval_status text);
    CREATE TEMP TABLE receipt_voucher_allocations (
      receipt_voucher_id int, posted_at timestamp, amount numeric, reversed_amount numeric,
      customer_id int, source_type text, source_id int
    );
    INSERT INTO service_orders VALUES
      (11, 'SRV-LEGACY', '2025-11-01', 100, 70, 'partial', NULL, 'active', NULL, '07700000007'),
      (12, 'SRV-OTHER', '2025-11-01', 100, 30, 'partial', NULL, 'active', 8, '07700000007'),
      (13, 'SRV-CANCELLED', '2025-11-01', 100, 50, 'partial', NULL, 'cancelled', 7, '07700000007'),
      (14, 'SRV-OTHER-PHONE', '2025-11-01', 100, 50, 'partial', NULL, 'active', NULL, '07700000008'),
      (15, 'SRV-ARCHIVED', '2025-11-01', 100, 50, 'partial', '2025-11-03', 'active', 7, '07700000007');
    INSERT INTO sales_invoices VALUES
      (11, 'SI-11', '2025-11-01', 150, 100, 'partial', false, 'active', 7, '07700000009');
    INSERT INTO financial_transactions VALUES
      (1, '2025-12-01', '2025-12-02', 'LEGACY-DIRECT', NULL, NULL, 'revenue', 10, NULL, 'executed', 'service_order', '11'),
      (2, '2025-12-01', '2025-12-02', 'DIRECT', NULL, NULL, 'revenue', 50, 7, 'executed', 'sales_invoice', '11'),
      (3, '2025-12-01', '2025-12-02', 'WRONG-OWNER', NULL, NULL, 'revenue', 70, 8, 'executed', 'service_order', '11'),
      (4, '2025-12-01', '2025-12-02', 'WRONG-ORDER', NULL, NULL, 'revenue', 70, 7, 'executed', 'service_order', '12'),
      (5, '2025-12-01', '2025-12-02', 'CANCELLED', NULL, NULL, 'revenue', 50, 7, 'executed', 'service_order', '13'),
      (6, '2025-12-01', '2025-12-02', 'PENDING', NULL, NULL, 'revenue', 40, 7, 'pending', 'service_order', '11'),
      (7, '2025-12-01', '2025-12-02', 'ARCHIVED', NULL, NULL, 'revenue', 50, 7, 'executed', 'service_order', '15'),
      (8, '2025-12-01', '2025-12-02', 'WRONG-SOURCE-TYPE', NULL, NULL, 'revenue', 60, 7, 'executed', 'order', '11');
    ALTER TABLE financial_transactions ADD COLUMN source_event text, ADD COLUMN transaction_type text, ADD COLUMN executed_at timestamp;
    INSERT INTO receipt_vouchers VALUES
      (1, '2025-12-01', 'RECEIPT', 'executed'),
      (2, '2025-12-01', 'CANCELLED-RECEIPT', 'executed'),
      (3, '2025-12-01', 'WRONG-OWNER-RECEIPT', 'executed'),
      (4, '2025-12-01', 'PENDING-RECEIPT', 'pending');
    INSERT INTO receipt_voucher_allocations VALUES
      (1, '2025-12-02', 25, 5, 7, 'service_order', 11),
      (2, '2025-12-02', 20, 0, 7, 'service_order', 13),
      (3, '2025-12-02', 20, 0, 8, 'service_order', 11),
      (4, '2025-12-02', 20, 0, 7, 'service_order', 11);
  `);
  const executor = drizzle(client);

  await check("account summary includes exact-phone legacy rows and preserves existing customer links", async () => {
    const account = await getCustomerAccountSummary(customer, executor);
    assert.deepEqual(account.sources.map((source) => [source.reference, source.linkedById]).sort(),
      [["SI-11", true], ["SRV-LEGACY", false]]);
    assert.equal(account.currentBalance, 170);
    const stored = await client.query("SELECT customer_id FROM service_orders WHERE id = 11");
    assert.equal(stored.rows[0].customer_id, null);
  });

  await check("statement counts only executed payments on valid customer documents, using their business dates", async () => {
    const statement = await getCustomerStatement(customer, executor);
    assert.deepEqual(statement.entries.filter((entry) => entry.credit > 0)
      .map((entry) => [entry.reference, entry.date?.slice(0, 10), entry.credit]).sort(),
    [["DIRECT", "2025-12-01", 50], ["LEGACY-DIRECT", "2025-12-01", 10], ["RECEIPT", "2025-12-01", 20]]);
    assert.equal(statement.closingBalance, 170);
  });

  const source = ts.createSourceFile("api.ts", readFileSync("src/server/api.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const handler = source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "handleAdmin");
  assert.ok(handler && ts.isFunctionDeclaration(handler) && handler.body);
  const customerSection = handler.body.statements.find((node) =>
    ts.isIfStatement(node) && node.expression.getText(source) === 'section === "customers"');
  assert.ok(customerSection && ts.isIfStatement(customerSection) && ts.isBlock(customerSection.thenStatement));
  const branches = customerSection.thenStatement.statements.filter((node) =>
    ts.isIfStatement(node) && /parts\[3\] === "(account|statement)"/.test(node.expression.getText(source)));
  assert.equal(branches.length, 2);
  const code = ts.transpileModule(`globalThis.run = async (parts) => {
    const method = "GET";
    ${branches.map((branch) => branch.getText(source)).join("\n")}
  };`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

  await check("both customer detail GETs derive legacy balances without triggering backfill", async () => {
    const backfillCalls: string[] = [];
    const globals = {
      db: { query: { customersTable: { findFirst: () => Promise.resolve(customer) } } },
      int: Number,
      eq: (_column: string, value: number) => value,
      customersTable: { id: "id" },
      ensureServiceOrderCustomerLinks: async () => { backfillCalls.push("service order links"); },
      getCustomerAccountSummary: (row: typeof customer) => getCustomerAccountSummary(row, executor),
      getCustomerStatement: (row: typeof customer) => getCustomerStatement(row, executor),
      json: (data: unknown) => data,
    };
    const context = vm.createContext(globals);
    vm.runInContext(code, context);
    assert.equal((await context.run(["admin", "customers", "7", "account"])).account.currentBalance, 170);
    await context.run(["admin", "customers", "7", "statement"]);
    assert.deepEqual(backfillCalls, []);
    const stored = await client.query("SELECT customer_id FROM service_orders WHERE id = 11");
    assert.equal(stored.rows[0].customer_id, null);
  });
} finally {
  // All fixture objects are session-local and disappear when the connection closes.
  await client.end();
}
if (failures) process.exitCode = 1;
