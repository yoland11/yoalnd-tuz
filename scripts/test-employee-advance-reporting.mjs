import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { runInThisContext } from "node:vm";
import { drizzle } from "drizzle-orm/node-postgres";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import ts from "typescript";

const require = createRequire(import.meta.url);
const advance = pgTable("employee_advances", { id: integer(), employeeId: integer(), status: text(), remainingAmount: text(), createdAt: text() });
const repayment = pgTable("employee_advance_repayments", { id: integer().primaryKey(), advanceId: integer(), paymentDate: text(), amount: text(), kind: text(), financialTransactionId: integer() });
const financial = pgTable("financial_transactions", { id: integer(), approvalStatus: text(), reversedTransactionId: integer(), amount: text() });
const staff = pgTable("staff", { id: integer(), department: text(), fullName: text(), username: text(), baseSalary: text() });

const source = readFileSync(new URL("../src/server/employee-advances.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const load = runInThisContext(`(function (require, exports) { ${code}\n})`);

function reportingApi(advances, repayments = []) {
  const moduleExports = {};
  const db = {
    execute: async () => ({ rows: [] }),
    select(fields) {
      return { from(table) {
        if (table === advance) return {
          innerJoin() { return this; },
          where() { return this; },
          orderBy: async () => advances.map((row) => ({ advance: row, employeeName: "Employee", employeeUsername: "employee", department: "store", baseSalary: "1000" })),
        };
        assert.equal(table, repayment);
        const query = drizzle.mock().select(fields).from(table);
        const read = {
          leftJoin(...args) { query.leftJoin(...args); return read; },
          where(condition) { query.where(condition); return read; },
          async groupBy(...columns) {
            const { sql, params } = query.groupBy(...columns).toSQL();
            assert.match(sql, /left join "financial_transactions" "advance_repayment_reversal" on \("advance_repayment_reversal"\."reversedTransactionId" = "employee_advance_repayments"\."financialTransactionId" and "advance_repayment_reversal"\."approvalStatus" = \$1\)/);
            assert.equal(params[0], "executed");
            return repayments.filter((row) => params.slice(1).includes(row.advanceId));
          },
        };
        return read;
      } };
    },
  };
  load((name) => {
    if (name === "@workspace/db") return { db, staffTable: staff, employeeAdvancesTable: advance, employeeAdvanceRepaymentsTable: repayment, financialTransactionsTable: financial };
    if (name === "@/server/master-cash-box") return { ensureMasterCashBoxTables: async () => {} };
    return require(name);
  }, moduleExports);
  return moduleExports;
}

function record(id, status, requestDate, amount, repaidAmount, remainingAmount, dueDate = null) {
  return { id, status, requestDate, amount, repaidAmount, remainingAmount, dueDate, monthlyDeduction: 0, financialTransactionId: null };
}

test("only issued advances contribute to confirmed balances and overdue debt", async () => {
  const api = reportingApi([
    record(1, "pending", "2020-01-01", 500, 0, 500, "2020-02-01"),
    record(2, "rejected", "2020-01-02", 600, 0, 600, "2020-02-01"),
    record(3, "cancelled", "2020-01-03", 700, 0, 700, "2020-02-01"),
    record(4, "approved", "2020-01-04", 30, 0, 30, "2020-02-01"),
    record(5, "paid", "2020-01-05", 100, 60, 40, "2099-01-01"),
    record(6, "completed", "2020-01-06", 25, 25, 0, "2020-02-01"),
  ]);
  const dashboard = await api.getEmployeeAdvanceDashboard();
  assert.equal(dashboard.cards.totalOutstanding, 70);
  assert.equal(dashboard.cards.overdueRepayments, 1);
  assert.equal(dashboard.cards.totalActiveAdvances, 2);
  assert.equal(dashboard.cards.totalPendingRequests, 1);
  assert.equal(dashboard.cards.totalRepaid, 85);
  assert.equal(dashboard.departments[0].outstanding, 70);
  const summary = await api.getEmployeeAdvanceSummary(1);
  assert.equal(summary.outstandingBalance, 70);
  assert.equal(summary.totalAdvances, 155);
  assert.equal(summary.history.length, 6);
  assert.deepEqual((await api.getEmployeeAdvanceReport()).map((row) => row.outstanding), [0, 0, 0, 30, 40, 0]);
});

test("monthly collections follow recorded payment dates and omit reversed receipts", async () => {
  const api = reportingApi([
    record(1, "paid", "2020-01-04", 100, 85, 15),
    record(2, "cancelled", "2020-01-03", 100, 30, 70),
    record(3, "completed", "2020-01-01", 50, 50, 0),
  ], [
    { advanceId: 1, paymentDate: "2020-02-01", amount: "40", kind: "payroll", financialTransactionId: null, financialStatus: null, reversedAmount: "0" },
    { advanceId: 1, paymentDate: "2020-02-04", amount: "10", kind: "manual", financialTransactionId: null, financialStatus: null, reversedAmount: "0" },
    { advanceId: 1, paymentDate: "2020-03-01", amount: "90", kind: "reversed_payroll", financialTransactionId: null, financialStatus: null, reversedAmount: "0" },
    { advanceId: 1, paymentDate: "2020-03-10", amount: "25", kind: "manual", financialTransactionId: 10, financialStatus: "executed", reversedAmount: "10" },
    { advanceId: 1, paymentDate: "2020-04-02", amount: "20", kind: "manual", financialTransactionId: 11, financialStatus: "executed", reversedAmount: "20" },
    { advanceId: 1, paymentDate: "2020-04-03", amount: "15", kind: "manual", financialTransactionId: 12, financialStatus: "cancelled", reversedAmount: "0" },
    { advanceId: 2, paymentDate: "2020-04-01", amount: "30", kind: "manual", financialTransactionId: null, financialStatus: null, reversedAmount: "0" },
  ]);
  const { monthly } = await api.getEmployeeAdvanceDashboard();
  assert.deepEqual(monthly, [
    { month: "2020-01", advances: 150, repayments: 0 },
    { month: "2020-02", advances: 0, repayments: 50 },
    { month: "2020-03", advances: 0, repayments: 15 },
  ]);
});
