import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";
import { parseCustomerAgingFilters, readCustomerReceivableAging } from "../src/server/customer-receivable-aging";

assert.equal(parseCustomerAgingFilters.safeParse({ bucket: "unsupported" }).success, false);
assert.equal(parseCustomerAgingFilters.safeParse({ page: "0" }).success, false);
const input = assertSafeTestDatabase().url;
const url = new URL(input);
assert.equal(url.hostname, "127.0.0.1");
assert.match(url.pathname, /^\/ajn_.*_test_/);

const pool = new pg.Pool({ connectionString: input, max: 1 });
const connection = await pool.connect();
try {
  assert.equal((await connection.query("select current_database() name")).rows[0].name, url.pathname.slice(1));
  await connection.query("begin");
  const namespace = `ajn_aging_${randomUUID().replaceAll("-", "")}`;
  await connection.query(`create schema ${namespace}; set local search_path to ${namespace}, pg_catalog`);
  await connection.query(`
    create table customers (id int primary key, name text);
    create table sales_invoices (id int primary key, invoice_no text, customer_id int, customer_name text, date date, due_date date, total numeric(14,2), remaining_amount numeric(14,2), status text default 'active', financially_reversed boolean, is_internal int);
    create table orders (id int primary key, tracking_code text, customer_id int, customer_name text, created_at timestamp default now(), due_date date, total numeric(14,2), remaining_amount numeric(14,2), archived_at timestamp, status text default 'pending', financially_reversed boolean);
    create table service_orders (id int primary key, tracking_code text, customer_id int, customer_name text, created_at timestamp default now(), due_date date, total_amount numeric(14,2), remaining_amount numeric(14,2), archived_at timestamp, status text default 'pending', financially_reversed boolean, custom_fields jsonb);
    create table kosha_bookings (id int primary key, tracking_code text, customer_id int, customer_name text, created_at timestamp default now(), due_date date, total_amount numeric(14,2), remaining_amount numeric(14,2), archived_at timestamp, status text default 'pending', financially_reversed boolean);
    create table installment_contracts (id int primary key, source_type text, source_id int, sales_invoice_id int, contract_no text, status text);
    create table installment_schedule (id int primary key, contract_id int, installment_no int, due_date date, original_amount numeric(14,2), is_cancelled boolean);
    create table installment_payments (id int primary key, contract_id int, amount numeric(14,2), status text, financial_transaction_id int, reversed_at timestamp);
    create table installment_payment_allocations (payment_id int, installment_id int, amount numeric(14,2));
    create table financial_transactions (id int primary key, source_type text, source_id text, source_event text, approval_status text, amount numeric(14,2), direction text default 'revenue', reversed_transaction_id int);
    create table receipt_vouchers (id int primary key, approval_status text);
    create table receipt_voucher_allocations (receipt_voucher_id int, source_type text, source_id int, amount numeric(14,2), posted_at timestamp);
    insert into customers values (1,'المعتمد'),(2,'عميل ثان');
    insert into sales_invoices values
      (1,'SI-1',1,'اسم قديم','2026-01-01','2026-10-01',300.00,81.90,'active',false,0),
      (2,'SI-2',1,'اسم قديم','2026-01-01','2026-10-01',100.00,500.00,'active',false,0),
      (3,'SI-3',null,'عميل قديم','2026-01-01',null,70.00,15.90,'active',false,0),
      (4,'SI-4',1,'اسم قديم','2026-01-01',null,180.00,180.00,'cancelled',false,0),
      (5,'SI-5',1,'اسم قديم','2026-01-01',null,280.00,280.00,'active',true,0),
      (6,'SI-6',1,'اسم قديم','2026-01-01',null,380.00,380.00,'active',false,1),
      (7,'SI-7',2,'عميل ثان','2026-11-01',null,100.00,0.00,'active',false,0),
      (8,'SI-8',2,'عميل ثان','2026-11-01',null,100.00,10.00,'active',false,0);
    insert into orders(id,tracking_code,customer_id,customer_name,due_date,total,remaining_amount) values
      (1,'ORD-1',2,'اسم قديم','2026-12-05',130.00,30.10),
      (2,'ORD-2',2,'اسم قديم','2026-11-05',130.00,30.20);
    insert into service_orders(id,tracking_code,customer_id,customer_name,due_date,total_amount,remaining_amount,custom_fields) values
      (1,'MIRROR-INV',1,'اسم قديم','2026-10-01',100.00,90.00,'{"sourceType":"sales_invoice","sourceId":2}'),
      (2,'MIRROR-STORE',2,'اسم قديم','2026-10-02',100.00,90.00,'{"externalReference":"booking-link:store:2"}'),
      (3,'BOOK-3',2,'عميل ثان','2026-10-05',100.00,61.10,null),
      (4,'BOOK-4',2,'عميل ثان','2026-11-04',100.00,31.10,null);
    insert into kosha_bookings(id,tracking_code,customer_id,customer_name,due_date,total_amount,remaining_amount) values
      (1,'KOSHA-1',2,'عميل ثان','2026-09-05',200.00,91.10),
      (2,'KOSHA-2',2,'عميل ثان','2026-09-06',200.00,90.10),
      (3,'KOSHA-3',null,'عميل بلا تاريخ',null,25.00,23.25);
    insert into installment_contracts values
      (1,'sales_invoice',1,1,'CT-1','active'),
      (2,'sales_invoice',7,7,'CT-2','completed'),
      (3,'sales_invoice',8,8,'CT-3','active');
    insert into installment_schedule values
      (1,1,1,'2026-11-04',90.00,false),
      (2,1,2,'2026-12-06',70.00,false),
      (3,1,3,'2026-11-04',12.00,true),
      (4,2,1,'2026-11-12',100.00,false),
      (5,3,1,'2026-11-12',100.00,false);
    insert into installment_payments values
      (1,1,20.10,'posted',1,null),
      (2,1,18.00,'posted',2,null),
      (3,1,40.00,'posted',3,null),
      (4,2,100.00,'posted',4,null),
      (5,3,90.00,'posted',5,null);
    insert into installment_payment_allocations values
      (1,1,20.10),(2,1,18.00),(3,2,40.00),(4,4,100.00),(5,5,90.00);
    insert into financial_transactions values
      (1,'installment_payment','1','collection','executed',20.10,'revenue',null),
      (2,'installment_payment','2','collection','pending',18.00,'revenue',null),
      (3,'installment_payment','3','collection','rejected',40.00,'revenue',null),
      (4,'installment_payment','4','collection','pending',100.00,'revenue',null),
      (5,'installment_contract','3','reconciliation','executed',90.00,'revenue',null),
      (6,'order','1','primary','pending',9.00,'revenue',null);
    insert into receipt_vouchers values (1,'pending'),(2,'executed');
    insert into receipt_voucher_allocations values
      (1,'sales_invoice',3,0.10,null),(2,'sales_invoice',3,30.00,now());
  `);
  const read = (filters: Record<string, unknown> = {}) =>
    readCustomerReceivableAging(parseCustomerAgingFilters.parse(filters), connection, "2026-12-05");
  const data = await read();
  assert.equal(data.date, "2026-12-05");
  assert.deepEqual(Object.fromEntries(Object.entries(data.buckets).map(([bucket, row]) => [bucket, row.amount])), {
    "not-due": "100.10", "1-30": "130.20", "31-60": "101.00", "61-90": "251.20", "91-plus": "91.10", unknown: "39.15",
  });
  assert.equal(data.pending, "127.10");
  assert.equal(data.reviewContracts, 1);
  assert.equal(data.rows.find((row) => row.reference === "SI-2")?.customerName, "المعتمد");
  assert.equal(data.rows.some((row) => row.reference.startsWith("MIRROR")), false);
  assert.equal(data.rows.some((row) => row.reference === "SI-1"), false);
  assert.equal(data.rows.some((row) => row.reference === "SI-7"), false);
  assert.equal(data.rows.some((row) => row.reference === "SI-8"), false);
  assert.equal(data.rows.filter((row) => row.contractNo === "CT-2")[0]?.pending, "100.00");
  const selected = await read({ q: "عميل بلا", bucket: "unknown", limit: "1" });
  assert.equal(selected.count, 1);
  assert.equal(selected.rows[0]?.reference, "KOSHA-3");
  assert.equal((await read({ page: "2", limit: "1" })).rows.length, 1);
  assert.equal((await read({ page: "99", limit: "1" })).rows.length, 0);
  console.log("PASS receivable aging: exact buckets, mirror exclusion, installments, approvals, canonical customer identity, and pagination");
} finally {
  await connection.query("rollback");
  connection.release();
  await pool.end();
}
