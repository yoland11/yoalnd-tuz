import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Run the production route branches without loading the application's database.
const api = ts.createSourceFile("api.ts", readFileSync("src/server/api.ts", "utf8"), ts.ScriptTarget.Latest, true);
const declaration = (name) => api.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
function load(code, dependencies) {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 },
  });
  const context = vm.createContext(dependencies);
  vm.runInContext(outputText, context);
  return context.run;
}

const json = (body, status = 200) => Response.json(body, { status });
const queryFragment = Symbol("sql fragment");
function sql(strings, ...values) {
  const params = [];
  let query = strings[0];
  for (const [index, value] of values.entries()) {
    if (value?.[queryFragment]) {
      query += value.query;
      params.push(...value.params);
    } else {
      query += "?";
      params.push(value);
    }
    query += strings[index + 1];
  }
  return { [queryFragment]: true, query, params };
}

const supplier = { id: 7, name: "Supplier Seven" };
function supplierRoute({ permissions = ["accounting"], databaseFailure } = {}) {
  const linkedProducts = [];
  const db = {
    query: { suppliersTable: { findFirst: async ({ where }) => where === 7 ? supplier : null } },
    select: () => ({ from: () => ({ where: () => ({ orderBy: async () => [supplier] }) }) }),
    insert: () => ({ values: () => ({ returning: async () => [{ id: 8, name: "Unexpected supplier" }] }) }),
    async execute({ query, params }) {
      if (databaseFailure) throw databaseFailure;
      const statement = query.trim();
      if (statement.startsWith("select count(*)") && statement.includes("monthly_purchases")) {
        return { rows: [{ total: 1, active: 1, outstanding: 35, monthly_purchases: 50 }] };
      }
      if (statement.startsWith("select s.id,s.name")) return { rows: [{ id: 7, outstanding: 35 }] };
      if (statement.startsWith("select * from purchase_invoices")) {
        return { rows: [{ id: 20, invoice_no: "PUR-20" }] };
      }
      if (statement.startsWith("select sp.*")) return { rows: [{ product_id: 4 }] };
      if (statement.startsWith("select id,transaction_no")) return { rows: [{ id: 10, approval_status: "executed" }] };
      if (statement.includes("as invoice_count")) return { rows: [{ total_remaining: 35 }] };
      if (statement.startsWith("select * from suppliers")) {
        return { rows: params[0] === "%no match%" ? [] : [supplier] };
      }
      if (statement.startsWith("insert into supplier_products")) {
        linkedProducts.push({ supplierId: params[0], productId: params[1] });
        return { rows: [] };
      }
      throw new Error(`Unexpected supplier query: ${statement}`);
    },
  };
  const run = load(
    `${declaration("int").getText(api)}\n${declaration("handleSuppliers").getText(api)}\n${declaration("handleSalesInvoices").getText(api)}\nglobalThis.run = (req, parts) => parts[1] === "suppliers" ? handleSuppliers(req, parts, parts[1]) : handleSalesInvoices(req, parts, parts[1]);`,
    {
      db, sql, json,
      body: (req) => req.body,
      ensureProductBundleDeliveryFeeColumns: async () => {},
      ensurePurchasesTables: async () => {},
      ensureSalesInvoicesTables: async () => {},
      ensureStockTrackingTables: async () => {},
      eq: (_column, value) => value,
      error: (message, status) => json({ message }, status),
      isResponse: (value) => value instanceof Response,
      logAdminActivity: async () => {},
      nullableText: (value) => value ?? null,
      requirePermission: (_request, permission) => permissions.includes(permission) ? { id: 1 } : json({}, 403),
      suppliersTable: { id: "id", name: "name", isActive: "isActive" },
      textFallback: (...values) => values.find(Boolean),
    },
  );
  return {
    linkedProducts,
    request(route, method = "GET", body) {
      const nextUrl = new URL(route, "http://localhost");
      const parts = nextUrl.pathname.slice(1).split("/");
      return run({ method, nextUrl, body }, parts, parts[1]);
    },
  };
}

test("supplier dashboard returns its summary and ranked suppliers rather than the list payload", async () => {
  const response = await supplierRoute().request("/admin/suppliers/dashboard");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    total: 1, active: 1, outstanding: 35, monthly_purchases: 50, topSuppliers: [{ id: 7, outstanding: 35 }],
  });
});

test("supplier profile returns purchases, payments, products and the active-invoice balance", async () => {
  const { request } = supplierRoute();
  const response = await request("/admin/suppliers/7/profile");
  assert.ok(response, "supplier profile route must return a response");
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.supplier, supplier);
  assert.deepEqual(payload.invoices, [{ id: 20, invoice_no: "PUR-20" }]);
  assert.deepEqual(payload.payments, [{ id: 10, approval_status: "executed" }]);
  assert.deepEqual(payload.products, [{ product_id: 4 }]);
  assert.equal(payload.accountSummary.total_remaining, 35);
  assert.equal((await request("/admin/suppliers/999/profile")).status, 404);
});

test("supplier search filters results", async () => {
  const { request } = supplierRoute();
  assert.deepEqual(await (await request("/admin/suppliers/search?q=no+match")).json(), []);
  assert.deepEqual(await (await request("/admin/suppliers")).json(), [supplier]);
});

test("the supplier products endpoint links the requested product", async () => {
  const { request, linkedProducts } = supplierRoute();
  const response = await request("/admin/suppliers/7/products", "POST", { productId: 4 });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { supplierId: 7, productId: 4 });
  assert.deepEqual(linkedProducts, [{ supplierId: 7, productId: 4 }]);
  assert.equal((await request("/admin/suppliers/7/products", "POST", { productId: 0 })).status, 400);
});

test("supplier routes require accounting permission and propagate a database failure", async () => {
  const { request } = supplierRoute({ permissions: ["products"] });
  for (const path of ["dashboard", "7/profile", "search", "7/products"]) {
    assert.equal((await request(`/admin/suppliers/${path}`, path.endsWith("products") ? "POST" : "GET")).status, 403);
  }
  const databaseFailure = new Error("database read failed");
  await assert.rejects(supplierRoute({ databaseFailure }).request("/admin/suppliers/dashboard"), databaseFailure);
});

test("the former supplier-product URL cannot fall through to sales invoice creation", async () => {
  const { request, linkedProducts } = supplierRoute();
  const response = await request("/admin/sales-invoices/7/products", "POST", { productId: 4 });
  assert.equal(response?.status, 404);
  assert.deepEqual(linkedProducts, []);
});

function receivablesRoute(database) {
  const accountingHandler = declaration("handleAccounting");
  const accountingSection = accountingHandler.body.statements.find((node) =>
    ts.isIfStatement(node) && node.expression.getText(api) === 'section === "accounting"');
  const receivablesBranch = accountingSection.thenStatement.statements.find((node) =>
    ts.isIfStatement(node) && node.expression.getText(api).includes('parts[2] === "receivables"'));
  return load(
    `globalThis.run = (req) => { const method = "GET", parts = ["admin", "accounting", "receivables"]; return report(req, method, parts); };\nasync function report(req, method, parts) { ${receivablesBranch.getText(api)} }`,
    {
      json, sql,
      db: {
        execute({ query, params }) {
          // Fixture dates are stored as ISO date strings. SQLite supports the
          // same FILTER aggregates used by this query; strip PostgreSQL casts.
          const sqlForFixture = query.replace(/::(?:text|numeric|date|int|float)\b/g, "");
          return { rows: database.prepare(sqlForFixture).all(...params) };
        },
      },
    },
  );
}

test("only open documents with a past due date make a receivable overdue", async () => {
  const database = new DatabaseSync(":memory:");
  try {
    database.function("regexp_replace", (value, pattern, replacement, flags) =>
      value.replace(new RegExp(pattern, flags), replacement));
    database.exec(`
      CREATE TABLE orders (customer_id, customer_name, customer_phone, tracking_code, created_at, due_date, total, deposit_amount, remaining_amount, archived_at, status);
      CREATE TABLE service_orders (id, customer_name, phone, tracking_code, created_at, due_date, total_amount, deposit_amount, remaining_amount, archived_at, status);
      CREATE TABLE kosha_bookings (id, customer_id, customer_name, phone, tracking_code, created_at, due_date, total_amount, paid_amount, remaining_amount, archived_at, status);
      CREATE TABLE sales_invoices (customer_id, customer_name, customer_phone, invoice_no, date, due_date, total, paid_amount, remaining_amount, status, financially_reversed);
      INSERT INTO sales_invoices VALUES
        (1, 'Future open', '111', 'SI-1', '2025-11-01', '2000-01-01', 100, 100, 0, 'active', false),
        (1, 'Future open', '111', 'SI-2', '2025-11-02', '9999-11-15', 100, 60, 40, 'active', false),
        (2, 'Overdue partial', '222', 'SI-3', '2025-11-01', '2000-01-01', 100, 100, 0, 'active', false),
        (2, 'Overdue partial', '222', 'SI-4', '2025-11-02', '2000-03-01', 100, 70, 30, 'active', false),
        (3, 'Missing due date', '333', 'SI-5', '2025-11-01', '2000-01-01', 100, 100, 0, 'active', false),
        (3, 'Missing due date', '333', 'SI-6', '2025-11-02', NULL, 50, 0, 50, 'active', false),
        (4, 'Due today', '444', 'SI-7', '2025-11-01', CURRENT_DATE, 100, 50, 50, 'active', false),
        (5, 'Paid', '555', 'SI-8', '2025-11-01', '2000-02-01', 40, 40, 0, 'active', false);
    `);
    const run = receivablesRoute(database);
    async function report(type) {
      const nextUrl = new URL(`http://localhost/admin/accounting/receivables?type=${type}&from=2025-11-01&to=2025-11-30`);
      return (await (await run({ nextUrl })).json()).rows;
    }
    const overdue = await report("overdue");
    assert.deepEqual(overdue.map((row) => [row.customer_id, row.oldest_due_date, row.remaining, row.open_invoices]), [
      [2, "2000-03-01", 30, 1],
    ]);
    const outstanding = await report("outstanding");
    assert.equal(outstanding.find((row) => row.customer_id === 1).oldest_due_date, "9999-11-15");
    assert.equal(outstanding.find((row) => row.customer_id === 3).oldest_due_date, null);
    assert.equal(outstanding.find((row) => row.customer_id === 2).total, 200);
    const paid = await report("paid");
    assert.deepEqual(paid.map((row) => [row.customer_id, row.oldest_due_date, row.open_invoices]), [[5, null, 0]]);
  } finally {
    database.close();
  }
});
