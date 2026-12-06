import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";
import {
  AccountingChartError,
  createChartAccount,
  parseChartAccountCreate,
  parseChartParentUpdate,
  readAccountingChart,
  updateChartAccountParent,
} from "../src/server/accounting-chart";

const target = assertSafeTestDatabase();
assert.equal(new URL(target.url).hostname, "127.0.0.1");
assert.match(target.database, /^ajn_.*_test_/);
const namespace = `ajn_chart_${randomUUID().replaceAll("-", "")}`;
const actor = { id: 88, name: "مدير اختبار" };
const options = `-c search_path=${namespace},pg_catalog`;
const pool = new pg.Pool({ connectionString: target.url, options, max: 3 });
let created = false;

try {
  const identity = await pool.query<{ database: string }>("SELECT current_database() AS database");
  assert.equal(identity.rows[0].database, target.database);
  await pool.query(`CREATE SCHEMA ${namespace}`);
  created = true;
  await pool.query(`
    CREATE TABLE financial_accounts (
      id serial PRIMARY KEY, code varchar(30) NOT NULL UNIQUE, name_ar text NOT NULL,
      account_type varchar(20) NOT NULL, is_system boolean NOT NULL DEFAULT true,
      is_active boolean NOT NULL DEFAULT true, department varchar(40),
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE financial_audit_logs (
      id serial PRIMARY KEY, action text NOT NULL, actor_id integer,
      actor_name text, old_values jsonb NOT NULL, new_values jsonb NOT NULL, reason text
    );
    CREATE TABLE financial_ledger_entries (account_id integer, amount numeric(16,2));
    INSERT INTO financial_accounts (code,name_ar,account_type,is_active) VALUES
      ('1000','الصندوق','asset',true),('2100','رواتب مستحقة','liability',true),('1010','قديم','asset',false);
    INSERT INTO financial_ledger_entries VALUES (1,100.01);
  `);
  await assert.rejects(readAccountingChart(pool), (error) => error instanceof AccountingChartError && error.status === 503);
  const migration = await readFile(new URL("../lib/db/migrations/0143_accounting_chart_hierarchy.sql", import.meta.url), "utf-8");
  await pool.query(migration);
  await pool.query(migration);
  const initial = (await readAccountingChart(pool)).accounts;
  assert.equal(initial.length, 3);
  assert.ok(initial.every((account) => account.parentId === null));
  assert.equal(initial.find((account) => account.code === "1010")?.active, false);
  assert.equal(parseChartAccountCreate.safeParse({ code: "not a code", name: "X", type: "asset" }).success, false);
  assert.equal(parseChartAccountCreate.safeParse({ code: "2001", name: "X", type: "other" }).success, false);
  assert.equal(parseChartParentUpdate.safeParse({ accountId: 1, parentId: 1 }).success, false);
  assert.equal(parseChartParentUpdate.safeParse({ accountId: 1 }).success, false);

  const add = async (code: string, parentId: number | null = null) => {
    return (await createChartAccount(pool, parseChartAccountCreate.parse({ code, name: code, type: "asset", parentId }), actor)).account;
  };
  const reparent = async (accountId: number, parentId: number | null) => {
    return (await updateChartAccountParent(pool, parseChartParentUpdate.parse({ accountId, parentId }), actor)).account;
  };
  const left = await add("ASSETS");
  const right = await add("PETTY", left.id);
  assert.equal(left.system, false);
  assert.equal(right.parentId, left.id);
  await assert.rejects(add("assets"), (error) => error instanceof AccountingChartError && error.status === 409);
  await assert.rejects(reparent(1, 2), (error) => error instanceof AccountingChartError && error.status === 409);
  await assert.rejects(reparent(1, 3), (error) => error instanceof AccountingChartError && error.status === 409);
  await assert.rejects(reparent(1, 999), (error) => error instanceof AccountingChartError && error.status === 404);
  await assert.rejects(reparent(999, null), (error) => error instanceof AccountingChartError && error.status === 404);
  await assert.rejects(reparent(left.id, right.id), (error) => error instanceof AccountingChartError && error.status === 409);
  assert.equal((await reparent(1, right.id)).parentId, right.id);
  assert.equal((await reparent(1, right.id)).parentId, right.id);
  assert.equal((await reparent(1, null)).parentId, null);
  const raceA = await add("RACE-A");
  const raceB = await add("RACE-B");
  const results = await Promise.allSettled([reparent(raceA.id, raceB.id), reparent(raceB.id, raceA.id)]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected");
  assert.ok(rejected?.reason instanceof AccountingChartError && rejected.reason.status === 409);
  await assert.rejects(pool.query("UPDATE financial_accounts SET parent_account_id=id WHERE id=1"), (error) => (error as { code: string }).code === "23514");
  await assert.rejects(pool.query("UPDATE financial_accounts SET parent_account_id=99999 WHERE id=1"), (error) => (error as { code: string }).code === "23503");

  const audit = await pool.query<{ action: string; actor_id: number; old_values: { parentId?: number | null }; new_values: { parentId: number | null } }>("SELECT action,actor_id,old_values,new_values FROM financial_audit_logs ORDER BY id");
  assert.equal(audit.rows.filter((row) => row.action === "chart_account_created").length, 4);
  const changes = audit.rows.filter((row) => row.action === "chart_account_parent_changed");
  assert.equal(changes.length, 3);
  assert.deepEqual(changes.map(({ actor_id }) => actor_id), [88, 88, 88]);
  assert.equal(changes[0].old_values.parentId, null);
  assert.equal(changes[0].new_values.parentId, right.id);
  assert.equal((await pool.query("SELECT amount FROM financial_ledger_entries WHERE account_id = 1")).rows[0].amount, "100.01");
  console.log("PASS hierarchy: additive migration, preserved history, exact audit trail, invalid parents, idempotent retry and concurrent cycle prevention.");
} finally {
  if (created) await pool.query(`DROP SCHEMA ${namespace} CASCADE`);
  await pool.end();
}
