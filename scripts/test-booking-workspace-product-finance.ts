import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { PgDialect } from "drizzle-orm/pg-core";
import { bookingTotalWithProductCharge, getBookingFinancialSummary, workspaceProductLineAmount } from "../src/server/booking-finance";
import { BookingProductLineError, normalizeBookingProductLines, productLineKey, productLinesCharge, reservationItemsFromLines, storedProductLines } from "../src/lib/booking-product-lines";

const text = readFileSync("src/server/api.ts", "utf8");
const source = ts.createSourceFile("api.ts", text, ts.ScriptTarget.ES2022, true);
const handler = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "changeWorkspaceBookingProducts");
const billingOwner = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "hasOriginalBookingBilling");
const lineOwner = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "bookingProductLinesOrError");
assert.ok(handler && billingOwner && lineOwner);
const implementation = ts.transpileModule([billingOwner.getText(source), lineOwner.getText(source), handler.getText(source)].join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

assert.equal(workspaceProductLineAmount({quantity: 1.625, unitPrice: 10.99, discount: 0.85}), 17.01);
assert.equal(bookingTotalWithProductCharge(185000, 40000, 70000), 215000);
assert.equal(bookingTotalWithProductCharge(215000, 70000, 0), 145000);

for (const sourceType of ["kosha", "service"]) {
  const entityType = sourceType === "kosha" ? "kosha_booking" : "service_order";
  const booking = (details = {}) => ({
    status: "confirmed", customerName: "fixture", totalAmount: "160000",
    ...(sourceType === "kosha" ? {bookingDetails: details, paidAmount: "50000"} : {customFields: details, depositAmount: "50000"}),
  });
  let row = booking();
  let holds: unknown[] = [];
  let remaining = 110000;
  let logCount = 0;
  let failPosting = false;
  let approved = 50000;
  let applying = false;
  let parentLocked = false;
  let lineIds = 0;
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const tx = {
    select: () => ({from: () => ({where: () => ({for: (mode: string) => {
      assert.equal(applying, true);
      assert.equal(mode, "update");
      parentLocked = true;
      return [structuredClone(row)];
    }})})}),
    execute() {
      assert.equal(parentLocked, true);
      return {rows: [{count: holds.length, consumed: 0}]};
    },
    query: {productsTable: {findMany: () => []}},
    update: () => ({set: (values: {totalAmount: string}) => ({where: () => {
      assert.equal(parentLocked, true);
      row.totalAmount = values.totalAmount;
    }})}),
    insert: () => ({values: () => { logCount++; }}),
  };
  const sandbox = {
    db: {transaction: async (run: (value: typeof tx) => Promise<unknown>) => {
      const initial = structuredClone({row, holds, remaining, logCount});
      applying = true;
      try { return await run(tx); }
      catch (error) {
        ({row, holds, remaining, logCount} = initial);
        throw error;
      } finally { applying = false; parentLocked = false; }
    }},
    eq() {}, and() {}, inArray() {}, sql,
    ensureVariantTables() {}, ensureStockTrackingTables() {},
    CheckoutError: class extends Error { constructor(message: string, readonly status?: number) {super(message);} },
    koshaBookingsTable: {}, serviceOrdersTable: {}, productsTable: {}, entityTimelineTable: {},
    bookingOperationsState: (details: { bookingOperations?: object }) => details.bookingOperations ?? {},
    getSoundStoreProducts: () => [],
    bookingApprovedPaid: (_: string, id: number, db: typeof tx) => {
      assert.equal(id, 7);
      assert.equal(db, tx);
      return approved;
    },
    reserveStockForSource: async (_: string, id: number, _label: string, items: unknown[], _actor: unknown, options: {verify: (db: typeof tx) => unknown}, db: typeof tx) => {
      assert.equal(id, 7);
      assert.equal(db, tx);
      await options.verify(db);
      holds = items;
    },
    assertBookingLinesFitWarehouses() {}, checkAvailability: () => ({ok: true}),
    releaseReservations: (_: string, id: number, _actor: unknown, db: typeof tx) => {
      assert.equal(id, 7);
      assert.equal(db, tx);
      holds = [];
    },
    bookingTotalWithProductCharge, workspaceProductLineAmount, money: Number,
    BookingProductLineError, normalizeBookingProductLines, productLineKey, productLinesCharge, reservationItemsFromLines, storedProductLines,
    randomUUID: () => `id-${++lineIds}`,
    actor: () => ({}), erpActorFromAdmin: () => ({id: 1, name: "test"}),
    saveBookingOperations: (_: unknown, operations: object, db: typeof tx) => {
      assert.equal(db, tx);
      if ("bookingDetails" in row) row.bookingDetails = {bookingOperations: operations};
      else row.customFields = {bookingOperations: operations};
    },
    reconcilePaymentState: (db: typeof tx, identity: { sourceType: string; sourceId: number }) => {
      assert.equal(db, tx);
      assert.equal(identity.sourceType, entityType);
      assert.equal(identity.sourceId, 7);
      if (failPosting) throw new Error("simulated snapshot failure");
      remaining = Number(row.totalAmount) - approved;
    },
  };
  const change = vm.runInNewContext(implementation + "\nchangeWorkspaceBookingProducts", sandbox);
  const reference = { source: sourceType, entityType, id: 7 };
  const products = {action: "reserve", items: [{ productId: 3, quantity: 2, unitPrice: 22000, discount: 4000 }]};
  await change(reference, {}, products);
  assert.equal(row.totalAmount, "200000");
  assert.equal(remaining, 150000);
  assert.equal(holds.length, 1);
  await change(reference, {}, products);
  assert.equal(row.totalAmount, "200000");
  assert.equal(holds.length, 1);

  failPosting = true;
  await assert.rejects(() => change(reference, {}, {action: "release"}), /simulated snapshot failure/);
  assert.equal(row.totalAmount, "200000");
  assert.equal(holds.length, 1);
  assert.equal(remaining, 150000);
  failPosting = false;
  await change(reference, {}, {action: "release"});
  assert.equal(row.totalAmount, "160000");
  assert.equal(remaining, 110000);
  assert.equal(holds.length, 0);

  // Lines: the same product twice with different notes, plus a manual line with no stock.
  const lines = {action: "reserve", items: [
    { lineId: "a1", productId: 3, quantity: 2, unitPrice: 22000, discount: 4000, customerNote: "ورد أبيض", internalNote: "من الرف الثاني" },
    { lineId: "a2", productId: 3, quantity: 1, unitPrice: 22000, discount: 0, customerNote: "ورد أحمر" },
    { lineId: "m1", kind: "manual", name: "باقة مدخل يدوية", quantity: 1, unitPrice: 30000, discount: 0, internalNote: "شراء من السوق", productId: 99, warehouseId: 4 },
  ]};
  await change(reference, {}, lines);
  assert.equal(row.totalAmount, "252000", "manual lines count in the booking total");
  assert.equal(remaining, 202000);
  assert.deepEqual(holds.map((item: any) => [item.productId, item.quantity]), [[3, 3]], "one product held once for both lines; the manual line holds no stock");
  const stored = (row.bookingDetails ?? row.customFields).bookingOperations;
  assert.equal(stored.productCharges, 92000);
  assert.deepEqual(stored.productLines.map((line: any) => [line.lineId, line.kind, line.productId, line.warehouseId, line.customerNote, line.internalNote]), [
    ["a1", "catalog", 3, null, "ورد أبيض", "من الرف الثاني"],
    ["a2", "catalog", 3, null, "ورد أحمر", null],
    ["m1", "manual", null, null, null, "شراء من السوق"],
  ], "notes stay on their own line; a manual line keeps no product or warehouse");
  assert.equal(stored.productMeta["3:0"].note, "من الرف الثاني");
  await change(reference, {}, lines);
  assert.equal(row.totalAmount, "252000", "saving the same lines again never charges twice");
  assert.equal(holds.length, 1);
  await assert.rejects(() => change(reference, {}, {action: "reserve", items: [{ lineId: "x1", productId: 3, quantity: 1, warehouseId: 2 }, { lineId: "x2", productId: 3, quantity: 1, warehouseId: 5 }]}), /مخزن واحد/);
  await assert.rejects(() => change(reference, {}, {action: "reserve", items: [{ kind: "manual", name: "  ", quantity: 1, unitPrice: 5000 }]}), /اسم المنتج/);
  assert.equal(row.totalAmount, "252000", "a rejected line changes nothing");
  await change(reference, {}, {action: "release"});
  assert.equal(row.totalAmount, "160000");
  assert.equal(holds.length, 0);
  assert.ok((row.bookingDetails ?? row.customFields).bookingOperations.productLines.every((line: any) => line.status === "released"), "release marks manual lines released with the charge");

  approved = 0;
  await assert.rejects(() => change(reference, {}, products), /مطابقة/);
  assert.equal(row.totalAmount, "160000");
  assert.equal(holds.length, 0);
  approved = 50000;
  row = booking({sourceType: "sales_invoice", salesInvoiceId: 30});
  await assert.rejects(() => change(reference, {}, products), /للمستند الأصلي/);
  assert.equal(holds.length, 0);
}

const sqlDialect = new PgDialect();
for (const kind of ["service", "kosha"] as const) {
  const currentOps = { baseBookingAmount: 175000, productCharges: 41000 };
  const data = kind === "service"
    ? { total_amount: "205000", custom_fields: { bookingOperations: currentOps } }
    : { total_amount: "205000", products_total: "12000", booking_details: { pricing:{totalAmount: 175000}, bookingOperations: currentOps } };
  const summary = await getBookingFinancialSummary(kind, 7, {
    execute: async (query) => {
      const sql = sqlDialect.sqlToQuery(query).sql.trim();
      if (sql.startsWith("WITH direct")) return {rows:[{paid: "205000"}]};
      if (sql.startsWith("SELECT total_amount")) return {rows:[data]};
      assert.fail("a recorded product charge must use the booked amount without re-pricing inventory");
    },
  });
  assert.ok(summary);
  assert.equal(summary.products, kind === "service" ? 41000 : 53000);
  assert.equal(summary.base + summary.products, 205000);
  assert.equal(summary.finalTotal, 205000, "a prior discount or price edit must not become a different contract balance");
  assert.equal(summary.remaining, 0);
}

console.log("PASS workspace product charges: original booking/cash identity, reserve/release, no double-charge retry, atomic rollback, older unexplained payment and invoice ownership (controlled IO)");
console.log("PASS product lines: same product twice with its own notes holds stock once, manual lines count in the total without stock, one warehouse per product, named manual lines, release covers manual lines");
console.log("PASS legacy product totals honor the recorded booking balance and show the matching charge breakdown");
