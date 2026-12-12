/**
 * Booking products tab: per-line notes (customer / internal), manual products,
 * one stock reservation per product however many lines share it, and where each
 * note may appear. Pure functions, document renderers and a controlled
 * preparation reader; touches no database.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {
  BookingProductLineError,
  customerProductLine,
  legacyProductLineId,
  normalizeBookingProductLines,
  normalizeProductLineNote,
  productLinesCharge,
  reservationItemsFromLines,
  storedProductLines,
} from "../src/lib/booking-product-lines";
import { agreementBlocks, type AgreementSnapshot } from "../src/lib/booking-agreement-docs";
import { bookingProductInvoiceLines } from "../src/lib/booking-invoice-lines";
import { bookingProductStickerHtml } from "../src/components/booking-thermal-print";
import { normalizeRepeatedBookingDetails } from "../src/lib/booking-repeat";
import { getBookingPreparationSummary } from "../src/server/booking-preparation";

let ids = 0;
const newId = () => `gen-${++ids}`;

// 1. Normalising one save.
const lines = normalizeBookingProductLines([
  { lineId: "a1", productId: 3, quantity: 2, unitPrice: 22000, discount: 4000, customerNote: "  ورد أبيض\r\n\r\n\r\nبلا عطر  ", internalNote: "الرف الثاني" },
  { lineId: "a1", productId: 3, variantId: null, quantity: 1, unitPrice: 22000, customerNote: "ورد أحمر", noteOnSticker: true },
  { kind: "manual", name: " باقة مدخل ", quantity: 1, unitPrice: 30000, productId: 9, variantId: 4, warehouseId: 2, imageUrl: "javascript:alert(1)", category: "ورد", note: "ملاحظة قديمة" },
  { lineId: "bad id with spaces", productId: 5, variantId: 7, quantity: 1.5, unitPrice: 10000, warehouseId: 2, note: "ملاحظة قديمة للمنتج" },
], newId);
assert.equal(lines.length, 4);
assert.equal(lines[0].lineId, "a1");
assert.equal(lines[1].lineId, "gen-1", "a repeated line id gets a fresh one");
assert.equal(lines[2].lineId, "gen-2", "a missing line id gets a fresh one");
assert.equal(lines[3].lineId, "gen-3", "an unsafe line id is replaced");
assert.equal(lines[0].customerNote, "ورد أبيض\n\nبلا عطر", "multiline Arabic kept; CRLF and runaway blank lines tidied");
assert.equal(lines[1].noteOnSticker, true);
assert.deepEqual([lines[2].kind, lines[2].productId, lines[2].variantId, lines[2].warehouseId, lines[2].name, lines[2].imageUrl], ["manual", null, null, null, "باقة مدخل", null], "a manual line never keeps stock links or unsafe image URLs");
assert.equal(lines[2].internalNote, "ملاحظة قديمة", "a legacy single note is staff-only");
assert.equal(lines[3].internalNote, "ملاحظة قديمة للمنتج");
assert.equal(lines[3].customerNote, null, "a legacy note never becomes customer-facing");
assert.throws(() => normalizeBookingProductLines([{ kind: "manual", name: "   ", quantity: 1 }], newId), BookingProductLineError);
assert.throws(() => normalizeBookingProductLines([{ kind: "catalog", quantity: 1 }], newId), /اختر منتجاً/);
assert.throws(() => normalizeBookingProductLines([{ productId: 3, quantity: 0 }], newId), /الكمية/);
assert.equal(normalizeProductLineNote("   "), null);
assert.equal(normalizeProductLineNote("x".repeat(2500))?.length, 2000);

// 2. Stock: one reservation per product:variant, manual lines never reach stock.
const reservations = reservationItemsFromLines(lines);
assert.deepEqual(reservations.map((item) => [item.key, item.quantity, item.warehouseId]), [["3:0", 3, null], ["5:7", 1.5, 2]]);
assert.equal(reservations[0].discount, 4000);
assert.equal(reservations[0].unitPrice, 22000);
assert.throws(() => reservationItemsFromLines(normalizeBookingProductLines([
  { productId: 3, quantity: 1, warehouseId: 1 }, { productId: 3, quantity: 1, warehouseId: 2 },
], newId)), /مخزن واحد/, "lines of one product draw on one warehouse");

// 3. Money: every line (manual included) counts, with the shared line formula.
assert.equal(productLinesCharge(lines), 40000 + 22000 + 30000 + 15000);
assert.equal(productLinesCharge([{ quantity: 1.625, unitPrice: 10.99, discount: 0.85 }]), 17.01);

// 4. Stored lines: tolerant of legacy and damaged JSON.
assert.equal(storedProductLines({}), null, "bookings saved before lines exist read as legacy");
assert.equal(storedProductLines({ productLines: "x" }), null);
const stored = storedProductLines({ productLines: [null, { lineId: "c1", kind: "catalog" }, { lineId: "m1", kind: "manual", name: "يدوي", quantity: 2, status: "released" }, { lineId: "c2", productId: 4, quantity: 1, internalNote: "داخلي" }] })!;
assert.deepEqual(stored.map((line) => [line.lineId, line.kind, line.status ?? "live"]), [["m1", "manual", "released"], ["c2", "catalog", "live"]]);
assert.equal(legacyProductLineId(3, null), "k3-0");

// 5. Customer view never carries the internal note.
const view = customerProductLine({ productName: "باقة", kind: "manual", quantity: 2, customerNote: "للزبون", internalNote: "سري" } as any);
assert.equal("internalNote" in view, false);
assert.deepEqual([view.name, view.quantity, view.customerNote, view.manual], ["باقة", 2, "للزبون", true]);

// 6. Agreement PDFs: products appear; the customer copy never shows internal notes.
const baseSnapshot = {
  booking: { number: "K-12", customerName: "زبون", phone: "0770", eventType: null, eventDate: "2026-12-20", eventTime: null, venue: null, bookingDate: null, responsibleEmployee: null },
  components: [],
};
const products = [
  { name: "ورد طبيعي", variant: "أبيض / كبير", quantity: 3, customerNote: "ملاحظة-الزبون-1", internalNote: "ملاحظة-داخلية-1", imageUrl: null, manual: false, code: "BC-1" },
  { name: "باقة مدخل", variant: null, quantity: 1, customerNote: null, internalNote: "ملاحظة-داخلية-2", imageUrl: null, manual: true, code: null },
];
const customerHtml = agreementBlocks({ ...baseSnapshot, docType: "customer", products } as AgreementSnapshot, { version: 1 }).join("");
assert.match(customerHtml, /منتجات الحجز/);
assert.match(customerHtml, /ورد طبيعي/);
assert.match(customerHtml, /باقة مدخل/, "manual products are part of the agreement");
assert.match(customerHtml, /ملاحظة-الزبون-1/);
assert.doesNotMatch(customerHtml, /ملاحظة-داخلية/, "internal notes never reach the customer agreement, even if present in the data");
for (const docType of ["crew", "warehouse"] as const) {
  const html = agreementBlocks({ ...baseSnapshot, docType, products } as AgreementSnapshot, { version: 1 }).join("");
  assert.match(html, /ملاحظة-داخلية-1/, `${docType} copy shows internal notes`);
  assert.match(html, /غير مرتبط بالمخزون/, `${docType} copy marks manual products`);
}
const legacyHtml = agreementBlocks({ ...baseSnapshot, docType: "customer" } as AgreementSnapshot, { version: 1 }).join("");
assert.doesNotMatch(legacyHtml, /منتجات الحجز/, "a version saved before products joined renders as before");

// 7. Booking invoice: the customer note only, one row per line.
const invoiceLines = bookingProductInvoiceLines([
  { id: 11, lineId: "a1", productName: "ورد", variantLabel: "أبيض", quantity: 2, unitPrice: 22000, discount: 4000, status: "reserved", customerNote: "نص-للزبون", internalNote: "نص-داخلي" } as any,
  { id: 11, lineId: "a2", productName: "ورد", variantLabel: "أحمر", quantity: 1, unitPrice: 22000, discount: 0, status: "reserved" },
  { id: 0, lineId: "m1", productName: "باقة يدوية", color: "ذهبي", size: "كبير", quantity: 1, unitPrice: 30000, discount: 0, status: "manual" },
  { id: 0, lineId: "m2", productName: "محررة", quantity: 1, unitPrice: 5000, discount: 0, status: "released" },
]);
assert.deepEqual(invoiceLines.map((line) => line.id), ["product-a1", "product-a2", "product-m1"], "lines sharing a product keep separate invoice rows; released lines leave");
assert.equal(invoiceLines[0].description, "أبيض · نص-للزبون");
assert.equal(invoiceLines[2].description, "ذهبي / كبير");
assert.doesNotMatch(JSON.stringify(invoiceLines), /نص-داخلي/, "the invoice never shows internal notes");

// 8. Sticker: the customer note only when asked; the internal note never.
const sticker = { productName: "ورد طبيعي", variantLabel: "أبيض", quantity: 3, customerNote: "ضعه قرب المدخل", internalNote: "سري-داخلي", barcode: "BC-1" } as any;
const data = { bookingNumber: "K-12", coupleName: "علي & زهراء", eventDate: "20 / 12 / 2026", phone: "0770", bookingId: 12 };
const plain = bookingProductStickerHtml(data, sticker, "58mm", { withNote: false });
const noted = bookingProductStickerHtml(data, sticker, "80mm", { withNote: true });
assert.match(plain, /ورد طبيعي/);
assert.match(plain, /K-12/);
assert.doesNotMatch(plain, /ضعه قرب المدخل/);
assert.match(noted, /ضعه قرب المدخل/);
assert.doesNotMatch(plain + noted, /سري-داخلي/);
assert.doesNotMatch(plain + noted, /د\.ع|IQD|سعر/, "stickers carry no prices");

// 9. Repeated booking keeps agreed lines and notes, never released ones.
const repeated = normalizeRepeatedBookingDetails({ bookingOperations: { productCharges: 52000, productLines: [
  { lineId: "a1", kind: "catalog", productId: 3, quantity: 2, unitPrice: 22000, discount: 4000, customerNote: "أبيض", internalNote: "رف 2", prepEvidence: "x" },
  { lineId: "m1", kind: "manual", name: "يدوي", quantity: 1, unitPrice: 12000, discount: 0, status: "released" },
] } });
assert.equal(repeated.ok, true);
const repeatedLines = repeated.ok ? repeated.value.bookingOperations.productLines : [];
assert.equal(repeatedLines.length, 1);
assert.equal(repeatedLines[0].customerNote, "أبيض");
assert.equal("prepEvidence" in repeatedLines[0], false, "only commercial line fields are copied");
assert.equal(normalizeRepeatedBookingDetails({ bookingOperations: { productLines: "bad" } }).ok, false);

// 10. Preparation: manual lines become items (no stock); catalog items show their lines' notes.
const executor = {
  calls: 0,
  async execute() {
    this.calls++;
    if (this.calls === 1) return { rows: [{ details: { bookingOperations: { productMeta: { "line:m1": { prep: { status: "ready" } } }, productLines: [
      { lineId: "a1", kind: "catalog", productId: 3, quantity: 2, customerNote: "أبيض", internalNote: "رف 2" },
      { lineId: "a2", kind: "catalog", productId: 3, quantity: 1, customerNote: "أحمر" },
      { lineId: "m1", kind: "manual", name: "باقة ورد يدوية", category: "ورد", quantity: 2, internalNote: "شراء" },
      { lineId: "m2", kind: "manual", name: "محررة", quantity: 1, status: "released" },
    ] } } }] };
    return { rows: [{ reservation_id: 40, product_id: 3, variant_id: null, quantity: "3", reservation_status: "reserved", name: "ورد طبيعي", barcode: "BC-1", category: "ورد", stock: "10", reserved_others: "0" }] };
  },
};
const summary = (await getBookingPreparationSummary("kosha", 12, executor))!;
assert.equal(summary.items.length, 2, "one stock item for the shared product + one manual item; released lines leave");
const [stockItem, manualItem] = summary.items;
assert.equal(stockItem.customerNote, "أبيض\nأحمر");
assert.equal(stockItem.internalNote, "رف 2");
assert.deepEqual([manualItem.key, manualItem.unlinked, manualItem.reservationId, manualItem.required, manualItem.status, manualItem.department, manualItem.internalNote], ["line:m1", true, null, 2, "ready", "flowers", "شراء"]);
assert.equal(manualItem.manual, undefined, "a manual product line is not a deletable checklist entry");

// 11. Agreement fingerprints: products join at version 2; older approvals compare without them.
{
  const detailsText = readFileSync("src/server/booking-details.ts", "utf8");
  const ast = ts.createSourceFile("booking-details.ts", detailsText, ts.ScriptTarget.ES2022, true);
  const pick = (name: string) => ast.statements.find((node) =>
    (ts.isFunctionDeclaration(node) && node.name?.text === name) ||
    (ts.isVariableStatement(node) && node.declarationList.declarations.some((d) => d.name.getText(ast) === name)))!.getText(ast);
  const code = ts.transpileModule([pick("FINGERPRINT_VERSION"), pick("customerFingerprint"), pick("matchesCustomerVersion")].join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const { customerFingerprint, matchesCustomerVersion } = vm.runInNewContext(code + "\n({ customerFingerprint, matchesCustomerVersion })", { createHash });
  const base = { components: [{ productId: 1, name: "كوشة", code: "K1", color: null, size: null, quantity: 1, specs: {}, customerNote: null, unitPrice: 100 }], design: { specs: { theme: "ذهبي" }, images: { main: [] } }, booking: { finance: { finalPrice: 100, discount: 0 } } };
  // An approval saved before products existed: fingerprint of the original (version-1) view, no version field.
  const legacyView = { components: [[1, "كوشة", "K1", null, null, 1, {}, null, 100]], specs: { theme: "ذهبي" }, mainImages: [], finance: [100, 0] };
  const legacySaved = { fingerprint: createHash("sha256").update(JSON.stringify(legacyView)).digest("hex") };
  const withProducts = { ...base, products: [{ name: "ورد", variant: null, quantity: 3, customerNote: "أبيض", manual: false }] };
  assert.equal(customerFingerprint(base, 1), legacySaved.fingerprint, "version 1 is byte-for-byte the original fingerprint");
  assert.equal(matchesCustomerVersion(withProducts, legacySaved), true, "adding products does not invalidate an approval made before products joined");
  assert.equal(matchesCustomerVersion({ ...withProducts, booking: { finance: { finalPrice: 120, discount: 0 } } }, legacySaved), false, "a real price change still does");
  const v2Saved = { fingerprint: customerFingerprint(withProducts), fingerprintVersion: 2 };
  assert.equal(matchesCustomerVersion(withProducts, v2Saved), true);
  assert.equal(matchesCustomerVersion({ ...withProducts, products: [{ ...withProducts.products[0], customerNote: "أحمر" }] }, v2Saved), false, "a changed customer note needs a new version");
  assert.equal(matchesCustomerVersion({ ...withProducts, products: [{ ...withProducts.products[0], internalNote: "داخلي" }] }, v2Saved), true, "an internal note never invalidates the customer's version");
  assert.equal(matchesCustomerVersion({ ...withProducts, products: [...withProducts.products, { name: "باقة", variant: null, quantity: 1, customerNote: null, manual: true }] }, v2Saved), false, "a new manual product needs a new version");
}

// 12. Source contracts: the server and UI keep the agreed behaviour.
const api = readFileSync("src/server/api.ts", "utf8");
const workspace = readFileSync("src/views/admin/booking-operations-workspace.tsx", "utf8");
const daily = readFileSync("src/lib/booking-daily-operations.ts", "utf8");
assert.match(api, /const \{ lines, reservations: items \} = planned;/, "reservations come from summed catalog lines");
assert.match(api, /productLinesCharge\(planned\.lines\)/, "the booking charge counts every line");
assert.match(api, /async function changeWorkspaceBookingProductNote\(/);
assert.match(api, /raw\?\.action === "notes"/);
assert.doesNotMatch(api.slice(api.indexOf("async function changeWorkspaceBookingProductNote("), api.indexOf("async function bookingOperationAssets(")), /reserveStockForSource|reconcilePaymentState|totalAmount: String/, "saving a note never touches stock or money");
assert.match(api, /if \(!stored\) return rows\.map\(legacyItem\);/, "legacy bookings read exactly as before");
assert.match(api, /for \(const row of rows\) if \(!covered\.has\(keyOf\(row\)\)\) items\.push\(legacyItem\(row\)\);/, "reservations written elsewhere stay visible");
assert.match(api, /imageUrl: item\.kind === "manual" \? item\.imageUrl \?\? null : byProduct\.get\(item\.productId\) \?\? null/);
assert.match(daily, /line:\$\{String\(line\.lineId\)\.trim\(\)\}/);
for (const label of ["إضافة منتج يدوي", "استيراد من المتجر", "إضافة ملاحظة", "تعديل الملاحظة", "عرض الملاحظة", "نسخ المنتج", "طباعة استيكر", "حذف المنتج", "ربط بمنتج من المخزون", "غير مرتبط بالمخزون", "إضافة يدوية", "حفظ المنتج في كتالوج المتجر", "ملاحظات الزبون", "ملاحظات داخلية", "الإجمالي التلقائي"])
  assert.ok(workspace.includes(label), `products tab offers «${label}»`);
assert.match(workspace, /if \(form\.saveToCatalog && !savedProductId\)/, "a catalog product is created only when asked");

console.log("PASS booking product lines: per-line customer/internal notes, manual products without stock, one reservation per product, totals, agreements/invoice/sticker visibility, preparation, repeat copy, legacy reads");
