import assert from "node:assert/strict";
import { bookingStockShortageMessage } from "../src/lib/booking-stock-shortage-message";

const lines = [
  { productId: 1, variantId: null, productName: "ستاند ورود", variantLabel: null },
  { productId: 2, variantId: 23, productName: "مفرش", variantLabel: "ذهبي / كبير" },
  { productId: 2, variantId: 24, productName: "مفرش", variantLabel: "أبيض / صغير" },
  { productId: 9, variantId: null, productName: "منتج متاح", variantLabel: null },
];

assert.equal(bookingStockShortageMessage({ shortages: [
  { productId: 1, variantId: null, name: "ستاند ورود", requested: 5, available: 2 },
  { productId: 2, variantId: 24, name: "أبيض / صغير", requested: 3, available: 0 },
] }, lines), "«ستاند ورود» — المطلوب 5، المتاح 2\n«مفرش» (أبيض / صغير) — المطلوب 3، المتاح 0");

assert.equal(bookingStockShortageMessage({ shortages: [
  { productId: 22, variantId: null, name: "شمعدان", requested: 2, available: 0 },
] }, lines), "«شمعدان» — المطلوب 2، المتاح 0");
assert.equal(bookingStockShortageMessage({ shortages: [null, { productId: 1, available: 2 }] }, lines), undefined);
assert.equal(bookingStockShortageMessage({ error: "خطأ آخر" }, lines), undefined);
console.log("PASS reservation shortage lists only affected products, with correct variants and quantities");
