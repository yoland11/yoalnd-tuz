const fs = require("node:fs");

const salesPath = "src/views/admin/sales.tsx";
const uiPath = "src/views/admin/sales-invoice-ui.tsx";
const sales = fs.readFileSync(salesPath, "utf8");
const ui = fs.existsSync(uiPath) ? fs.readFileSync(uiPath, "utf8") : "";

const checks = [
  ["existing save mutation stays canonical", sales.includes("async function saveInvoice") && sales.includes('adminFetch<{ invoice: SalesInvoice') && sales.includes('"/admin/sales-invoices"')],
  ["barcode keyboard flow remains", sales.includes("function handleSearchKey")],
  ["delivery section remains reused", sales.includes("<DeliverySection")],
  ["canonical cash settlement helper remains", sales.includes("isCashPaymentMethod")],
  ["decimal quantity remains supported", sales.includes('min="0.001"') && sales.includes('step="0.001"')],
  ["premium header component exists", ui.includes("export function SalesInvoiceHeader")],
  ["real category chips component exists", ui.includes("export function ProductCategoryChips")],
  ["invoice items component exists", ui.includes("export function InvoiceItemsCard")],
  ["mobile invoice cards expose editable unit price", /md:hidden[\s\S]*سعر الوحدة[\s\S]*onUpdate\(index, "unitPrice", e\.target\.value\)/.test(ui)],
  ["totals component exists", ui.includes("export function InvoiceTotalsCard")],
  ["mobile save bar exists", ui.includes("export function InvoiceMobileSaveBar")],
  // Dec 2026: every page of the register (screen and print/PDF) ends with its own total.
  ["register screen page ends with its total", /<tfoot>[\s\S]{0,400}مجموع هذه الصفحة[\s\S]{0,900}sumMoney\(invoices, \(inv\) => inv\.total\)[\s\S]{0,300}inv\.paidAmount[\s\S]{0,300}inv\.remainingAmount/.test(sales)],
  ["printed register pages carry page and running totals", (() => {
    const helpers = fs.readFileSync("src/views/admin/print-helpers.ts", "utf8");
    return helpers.includes("paginateWithTotals(") && helpers.includes("مجموع هذه الصفحة") && helpers.includes("المجموع المتراكم حتى هذه الصفحة") && helpers.includes("المجموع الكلي لكل الصفحات") && helpers.includes(".register-page + .register-page { break-before:page;");
  })()],
  ["PDF copy of an off-screen report host is drawn in place (not blank)", /const rootPosition = window\.getComputedStyle\(element\)\.position;\s*if \(rootPosition === "fixed" \|\| rootPosition === "absolute"\) \{\s*clone\.style\.position = "relative";\s*clone\.style\.left = "auto";/.test(fs.readFileSync("src/lib/pdf.ts", "utf8"))],
  ["printed register shortens long names as text (html2canvas halves clipped Arabic)", (() => { const helpers = fs.readFileSync("src/views/admin/print-helpers.ts", "utf8"); return helpers.includes("clipText(row.customerName") && !/sales-register-sheet[^\n]*\.clip \{/.test(helpers); })()],
];

let failed = 0;
for (const [label, ok] of checks) {
  if (ok) console.log(`PASS ${label}`);
  else {
    failed += 1;
    console.error(`FAIL ${label}`);
  }
}

{
  const { paginateWithTotals, sumMoney } = require("../src/lib/page-totals.ts");
  const rows = Array.from({ length: 40 }, (_, i) => ({ total: "1000.10", paid: i % 2 ? 1000.1 : 0 }));
  const pages = paginateWithTotals(rows, ["total", "paid"], (row, key) => row[key], { firstPage: 14, otherPages: 24 });
  const ok = pages.length === 3 && pages[0].rows.length === 14 && pages[1].rows.length === 24 && pages[2].rows.length === 2
    && pages[0].pageTotals.total === 14001.4 && pages[1].runningTotals.total === 38003.8 && pages[1].start === 14
    && pages[2].start === 38 && pages[2].runningTotals.total === 40004 && pages[2].runningTotals.paid === 20002
    && pages[2].runningCount === 40 && pages.every((page) => page.pageCount === 3) && sumMoney(rows, (row) => row.total) === 40004
    && paginateWithTotals([], ["total"], () => 0, { firstPage: 14, otherPages: 24 }).length === 0;
  if (ok) console.log("PASS page totals split rows and add up without float drift");
  else { failed += 1; console.error("FAIL page totals split rows and add up without float drift", JSON.stringify(pages.map((p) => [p.rows.length, p.pageTotals, p.runningTotals]))); }
}

if (failed) {
  console.error(`\n${failed} sales invoice UI contract check(s) failed.`);
  process.exit(1);
}

console.log("\nSales invoice UI contract verified.");
