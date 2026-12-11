import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ui = readFileSync("src/views/admin/sales.tsx", "utf8");
const api = readFileSync("src/server/api.ts", "utf8");

const lookupStart = ui.indexOf("function CustomerLookup(");
const lookupEnd = ui.indexOf("// ── Main Component", lookupStart);
assert.notEqual(lookupStart, -1, "Sales customer lookup exists");
const lookup = ui.slice(lookupStart, lookupEnd);

assert.match(
  lookup,
  /\/admin\/sales-invoices\/customer-search\?search=/,
  "Invoice customer lookup uses its accounting-authorized endpoint",
);
assert.match(lookup, /customers\.isError/, "Lookup distinguishes API errors from empty results");
assert.match(lookup, /customers\.refetch\(\)/, "Lookup provides a retry action");
assert.match(lookup, /لا يوجد عميل مطابق/, "Lookup retains an explicit empty state");
assert.match(lookup, /deferredSearch\.length\s*>=\s*1/, "Lookup starts matching from the first typed character");

const handlerStart = api.indexOf("async function handleSalesInvoices(");
const handlerEnd = api.indexOf("\nasync function ", handlerStart + 20);
assert.notEqual(handlerStart, -1, "Sales invoice API handler exists");
const handler = api.slice(handlerStart, handlerEnd === -1 ? undefined : handlerEnd);
assert.match(handler, /parts\[2\]\s*===\s*["']customer-search["']/, "Dedicated customer-search API route exists");
assert.match(handler, /requirePermission\([\s\S]{0,400}accounting/, "Customer search stays behind invoice permission");
assert.match(handler, /limit:\s*12/, "Customer search results are bounded");
assert.match(handler, /query\.length\s*<\s*1/, "API accepts a single-character search");
assert.match(handler, /customersTable\.(name|fullName|phone)/, "Search uses customer identity fields");
assert.match(handler, /status[\s\S]{0,80}deleted|deleted[\s\S]{0,80}status/, "Deleted customers are excluded");
const customerSearchStart = handler.indexOf("if (isCustomerSearch)");
const customerSearch = handler.slice(customerSearchStart, customerSearchStart + 1_500);
assert.doesNotMatch(customerSearch, /businessName/, "Search only selects fields present in the production customer schema");

// Dec 2026: a customer saved a moment ago, a phone typed as 07…, or ه/ة, ى/ي and hamza spellings
// all showed «لا يوجد عميل مطابق».
assert.match(lookup, /staleTime:\s*0\b/, "Lookup asks the server again instead of reusing an old empty result");
assert.match(customerSearch, /customerSearchMatch\(query, \[customersTable\.name, customersTable\.fullName\]\)/, "Invoice search uses the shared spelling- and phone-tolerant match");
assert.match(api, /function customerSearchMatch\([\s\S]{0,700}foldedArabicColumn\(column\)[\s\S]{0,300}phoneSearchCore|function customerSearchMatch\([\s\S]{0,700}phoneSearchCore[\s\S]{0,300}foldedArabicColumn\(column\)/, "Match folds Arabic letters and strips the phone prefix");
assert.match(api, /translate\(lower\(coalesce\(\$\{column\}, ''\)\), \$\{ARABIC_FOLD_FROM \+ ARABIC_DROP\}, \$\{ARABIC_FOLD_TO\}\)/, "SQL folding uses the same letter tables as foldArabic()");
{
  const { foldArabic, phoneSearchCore, ARABIC_FOLD_FROM, ARABIC_FOLD_TO } = await import("../src/lib/arabic-search.ts");
  assert.equal(ARABIC_FOLD_FROM.length, ARABIC_FOLD_TO.length, "Every folded letter has a replacement");
  assert.equal(foldArabic("أحمد"), foldArabic("احمد"));
  assert.equal(foldArabic("إيمان"), foldArabic("ايمان"));
  assert.equal(foldArabic("فاطمة"), foldArabic("فاطمه"));
  assert.equal(foldArabic("مصطفى"), foldArabic("مصطفي"));
  assert.equal(foldArabic("عَلِيّ"), "علي");
  assert.equal(foldArabic("عباس  و  منى"), foldArabic("عباس و منى"));
  assert.equal(phoneSearchCore("07801112"), "7801112");
  assert.equal(phoneSearchCore("9647801112233"), "7801112233");
  assert.equal(phoneSearchCore("009647801"), "7801");
  assert.equal(phoneSearchCore("07"), "", "Too few digits do not match every phone");
}

console.log("Sales invoice customer search contract passed.");
