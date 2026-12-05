/** «تقرير المركبات»: fleet totals, partner split, months, drivers — pure arithmetic and route/UI contracts. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { arabicCount, buildFleetReport, fleetReportMonths, FleetReportError, FLEET_REPORT_MAX_MONTHS, tripsCount, vehiclesCount, type FleetVehicleInput } from "../src/lib/vehicle-fleet-report";
import { buildFleetReportHtml, buildFleetSummaryReceiptHtml } from "../src/components/vehicle-print";
import { formatCurrency } from "../src/lib/money";

// Period validation.
assert.deepEqual(fleetReportMonths("2026-11", "2027-01"), ["2026-11", "2026-12", "2027-01"]);
assert.deepEqual(fleetReportMonths("2026-11", "2026-11"), ["2026-11"]);
for (const [from, to] of [["2026-13", "2026-13"], ["2026-11", "2026-10"], ["", ""], ["2026-1", "2026-02"]]) assert.throws(() => fleetReportMonths(from, to), FleetReportError, `${from}..${to}`);
assert.throws(() => fleetReportMonths("2020-01", "2026-12"), FleetReportError, "a range longer than the cap is refused");
assert.equal(fleetReportMonths("2025-01", "2026-12").length, FLEET_REPORT_MAX_MONTHS, "two full years fit");

const trip = (over: Partial<FleetVehicleInput["trips"][number]>): FleetVehicleInput["trips"][number] => ({ source: "kosha", bookingId: 1, bookingNo: "KB-1", customerName: "زبون", eventDate: null, transportationFee: 0, driverName: null, ...over });
const expense = (over: Partial<FleetVehicleInput["expenses"][number]>): FleetVehicleInput["expenses"][number] => ({ id: 1, date: "2026-11-01T09:00:00.000Z", expenseType: "fuel", expenseTypeLabel: "وقود", amount: 0, effectiveAmount: 0, status: "executed", description: null, bookingNo: null, ...over });

const vehicles: FleetVehicleInput[] = [
  {
    vehicle: { id: 1, name: "كيا A", plateNumber: "11 أ 111", status: "available", isActive: true },
    trips: [
      trip({ bookingId: 10, bookingNo: "KB-10", eventDate: "2026-11-10", transportationFee: 50000, driverName: "علي" }),
      // A plan split over several vehicles without a per-trip fee: two trips, no income.
      trip({ source: "service", bookingId: 20, bookingNo: "S-20", eventDate: "2026-11-20", transportationFee: null, driverName: "علي، حسن", operations: [{ driverName: "علي" }, { driverName: "حسن" }] }),
      trip({ source: "trip", bookingId: 30, bookingNo: "T-30", eventDate: "2026-12-01", transportationFee: 20000, driverName: null }),
    ],
    expenses: [
      expense({ id: 1, date: "2026-11-05T09:00:00.000Z", expenseType: "fuel", expenseTypeLabel: "وقود", amount: 10000, effectiveAmount: 10000 }),
      expense({ id: 2, date: "2026-11-06T09:00:00.000Z", expenseType: "repair", expenseTypeLabel: "تصليح", amount: 5000, effectiveAmount: 0, status: "pending" }),
      expense({ id: 3, date: "2026-12-02T09:00:00.000Z", expenseType: "repair", expenseTypeLabel: "تصليح", amount: 8000, effectiveAmount: 3000, status: "partially_reversed" }),
    ],
    partner: null,
  },
  {
    vehicle: { id: 2, name: "تويوتا B", plateNumber: "22 ب 222", status: "outside", isActive: true },
    trips: [
      trip({ bookingId: 40, bookingNo: "KB-40", eventDate: "2026-10-15", transportationFee: 30000, driverName: "حسن" }),
      trip({ bookingId: 41, bookingNo: "KB-41", eventDate: "2026-11-15", transportationFee: 100000, driverName: "علي" }),
    ],
    expenses: [expense({ id: 4, date: "2026-11-16T09:00:00.000Z", expenseType: "driver_wage", expenseTypeLabel: "أجرة سائق", amount: 20000, effectiveAmount: 20000 })],
    partner: {
      terms: [{ startsMonth: "2026-11", partnerName: "أبو حسين", partnerPhone: "0770", shareBasisPoints: 4000 }],
      payouts: [{ month: "2026-09", paid: 999, pending: 0 }, { month: "2026-11", paid: 10000, pending: 5000 }],
    },
  },
  { vehicle: { id: 3, name: "متوقفة C", plateNumber: "33", status: "inactive", isActive: false }, trips: [], expenses: [], partner: null },
  { vehicle: { id: 4, name: "جديدة D", plateNumber: "44", status: "available", isActive: true }, trips: [], expenses: [], partner: null },
];

const report = buildFleetReport({ from: "2026-10", to: "2026-12", vehicles });
assert.deepEqual(report.vehicles.map((row) => row.id), [1, 2, 4], "a stopped vehicle with nothing in the range is left out; an active empty one stays");

const [a, b, d] = report.vehicles;
assert.equal(a.tripCount, 4, "a plan counts each of its trips");
assert.equal(a.unallocatedTrips, 1);
assert.equal(a.income, 70000, "an unallocated fee adds no income");
assert.equal(a.expenses, 13000, "executed expenses net of reversals; pending never counts");
assert.equal(a.pendingExpenses, 1);
assert.equal(a.net, 57000);
assert.equal(a.partner, null);
assert.equal(a.companyShare, 57000, "without a partner the company keeps the net");

assert.equal(b.tripCount, 2);
assert.equal(b.income, 130000);
assert.equal(b.net, 110000);
assert.ok(b.partner);
assert.equal(b.partner.name, "أبو حسين");
assert.equal(b.partner.shareBasisPoints, 4000);
assert.equal(b.partner.share, 32000, "only November is partnered: (100000 - 20000) x 40%");
assert.equal(b.partner.paid, 10000, "payouts of months outside the range are not counted");
assert.equal(b.partner.pending, 5000);
assert.equal(b.partner.remaining, 17000);
assert.equal(b.partner.changed, true, "a partner for only part of the range is flagged");
assert.equal(b.companyShare, 78000, "October (before the partner) stays with the company");
assert.equal(d.tripCount, 0);
assert.equal(d.net, 0);

assert.deepEqual(report.totals, {
  vehicleCount: 3, tripCount: 6, unallocatedTrips: 1, income: 200000, expenses: 33000, pendingExpenses: 1, net: 167000,
  partnerShare: 32000, partnerPaid: 10000, partnerPending: 5000, partnerRemaining: 17000, companyShare: 135000,
});
assert.deepEqual(report.monthly, [
  { month: "2026-10", tripCount: 1, income: 30000, expenses: 0, net: 30000, partnerShare: 0, companyShare: 30000 },
  { month: "2026-11", tripCount: 4, income: 150000, expenses: 30000, net: 120000, partnerShare: 32000, companyShare: 88000 },
  { month: "2026-12", tripCount: 1, income: 20000, expenses: 3000, net: 17000, partnerShare: 0, companyShare: 17000 },
]);
const sum = (key: "tripCount" | "income" | "expenses" | "net" | "partnerShare" | "companyShare") => report.monthly.reduce((total, row) => total + row[key], 0);
for (const key of ["tripCount", "income", "expenses", "net", "partnerShare", "companyShare"] as const) assert.equal(sum(key), report.totals[key], `months add up to the total ${key}`);
assert.deepEqual(report.categories, [
  { type: "driver_wage", label: "أجرة سائق", amount: 20000, count: 1 },
  { type: "fuel", label: "وقود", amount: 10000, count: 1 },
  { type: "repair", label: "تصليح", amount: 3000, count: 1 },
], "executed expense types by amount; the pending repair is not one of them");
assert.deepEqual(report.drivers, [
  { name: "علي", tripCount: 3, vehicles: ["كيا A", "تويوتا B"] },
  { name: "حسن", tripCount: 2, vehicles: ["كيا A", "تويوتا B"] },
  { name: "بدون سائق", tripCount: 1, vehicles: ["كيا A"] },
], "each trip of a plan counts for its own driver; trips without a driver come last");
assert.deepEqual(report.trips.map((row) => row.number), ["T-30", "S-20", "KB-41", "KB-10", "KB-40"], "newest first");
assert.equal(report.expenses.length, 4, "the log lists every expense, counted or not");
assert.equal(report.expenses.find((row) => row.status === "pending")?.counted, false);

// Losses are shared the same way as profit, and money stays exact in fils.
const loss = buildFleetReport({ from: "2026-11", to: "2026-11", vehicles: [{
  vehicle: { id: 9, name: "خسارة", plateNumber: null, status: "available", isActive: true },
  trips: [trip({ eventDate: "2026-11-02", transportationFee: 0.1 }), trip({ bookingId: 2, eventDate: "2026-11-03", transportationFee: 0.2 })],
  expenses: [expense({ date: "2026-11-04T09:00:00.000Z", amount: 10000.3, effectiveAmount: 10000.3 })],
  partner: { terms: [{ startsMonth: "2026-01", partnerName: "ش", partnerPhone: null, shareBasisPoints: 5000 }], payouts: [] },
}] });
assert.equal(loss.totals.income, 0.3, "fils arithmetic: 0.1 + 0.2 is exactly 0.3");
assert.equal(loss.totals.net, -10000);
assert.equal(loss.totals.partnerShare, -5000, "a losing month reduces the partner's share too");
assert.equal(loss.totals.companyShare, -5000);
assert.equal(loss.vehicles[0].partner?.changed, false);

// A4 print.
const html = buildFleetReportHtml(report, { details: true });
for (const text of ["تقرير المركبات", "كيا A", "تويوتا B", "أبو حسين", "حسب الشهر", "المصاريف حسب النوع", "السائقون", "سجل الرحلات", "سجل المصاريف", "T-30", "غير محسوب"]) assert.ok(html.includes(text), `print shows ${text}`);
assert.ok(html.includes("2026 / 10 — 2026 / 12"), "print names the period");
const short = buildFleetReportHtml(report, { details: false });
assert.ok(!short.includes("سجل الرحلات") && !short.includes("T-30"), "without details the logs are left out");
const escaped = buildFleetReportHtml(buildFleetReport({ from: "2026-11", to: "2026-11", vehicles: [{ vehicle: { id: 5, name: "<b>x</b>", plateNumber: null, status: "available", isActive: true }, trips: [], expenses: [], partner: null }] }), { details: true });
assert.ok(escaped.includes("&lt;b&gt;x&lt;/b&gt;") && !escaped.includes("<b>x</b>"), "names are escaped in print");
assert.ok(!buildFleetReportHtml(buildFleetReport({ from: "2026-11", to: "2026-11", vehicles: vehicles.slice(0, 1) }), { details: false }).includes("حصة الشريك"), "no partner columns when no vehicle has a partner");

// Arabic number agreement in the short labels.
assert.deepEqual([0, 1, 2, 3, 10, 11, 12, 100, 103, 111].map(vehiclesCount), ["0 سيارة", "1 سيارة", "سيارتان", "3 سيارات", "10 سيارات", "11 سيارة", "12 سيارة", "100 سيارة", "103 سيارات", "111 سيارة"]);
assert.equal(tripsCount(2), "رحلتان");
assert.equal(arabicCount(5, "مصروف", "مصروفان", "مصاريف"), "5 مصاريف");

// Short overall summary (A5 + WhatsApp image, 80mm): income − expenses = profit, then company/partner shares.
const summary = buildFleetSummaryReceiptHtml(report, "a5");
for (const text of ["ملخص أرباح السيارات", "2026 / 10 — 2026 / 12", "دخل النقل", "المصاريف", "الربح", formatCurrency(200000), formatCurrency(33000), formatCurrency(167000), "حصة الشركة", formatCurrency(135000), "حصة الشركاء", formatCurrency(32000)]) assert.ok(summary.includes(text), `summary shows ${text}`);
assert.ok(!summary.includes("الخسارة"), "a profit is never labelled a loss");
assert.ok(!summary.includes("كيا A") && !summary.includes("T-30"), "the summary stays short: no per-vehicle rows or logs");
if (report.totals.unallocatedTrips) assert.ok(summary.includes("بأجرة كلية لعدة سيارات، الأجرة خارج الحساب"), "uncounted group fees are noted");
if (report.totals.pendingExpenses) assert.ok(summary.includes("بانتظار الموافقة"), "pending expenses are noted");
const lossSummary = buildFleetSummaryReceiptHtml(loss, "80mm");
assert.ok(lossSummary.includes("الخسارة") && lossSummary.includes(formatCurrency(10000)) && !lossSummary.includes("الربح"), "a loss is shown as a loss amount, not a negative profit");
assert.ok(lossSummary.includes(formatCurrency(-5000)), "the company's share of a loss is shown");
const soloSummary = buildFleetSummaryReceiptHtml(buildFleetReport({ from: "2026-11", to: "2026-11", vehicles: vehicles.slice(0, 1) }), "a5");
assert.ok(!soloSummary.includes("حصة الشركاء") && !soloSummary.includes("حصة الشركة"), "no share lines when nobody has a partner");
assert.ok(soloSummary.includes("2026 / 11") && !soloSummary.includes("2026 / 11 — 2026 / 11"), "a single month is named once, not as a range");

// Route contract: one read per vehicle through its own report, never a silent empty report.
const api = readFileSync("src/server/api.ts", "utf8");
const routeStart = api.indexOf('if (section === "vehicles" && parts[1] === "fleet-report" && !parts[2] && method === "GET")');
assert.ok(routeStart > 0, "the fleet report route exists");
assert.ok(routeStart < api.indexOf('  if (section === "vehicles") {\n    if (method === "GET") {'), "it is matched before the vehicle list GET");
const route = api.slice(routeStart, api.indexOf("// «إضافة نقل»", routeStart));
assert.match(route, /fleetReportMonths\(from, to\)/);
assert.match(route, /cause instanceof FleetReportError \|\| cause instanceof PartnerShareError\) return error\(cause\.message, cause\.status, \{ code: "VALIDATION_ERROR" \}\)/);
assert.match(route, /await vehicleFinancialReport\(vehicle, `\$\{from\}-01`, lastDayOfMonth\(to\)\)/, "each vehicle reads the same report as its own page");
assert.match(route, /if \(!\(cause instanceof TransportPlanError\) \|\| months\.length === 1\) throw cause;/, "a busy range falls back to one read per month; anything else fails loudly");
assert.match(route, /await vehiclePartnerState\(vehicle\)/, "partner payouts come from the partner account itself");
assert.match(route, /throw new Error\("Invalid vehicle partners response"\)/, "a bad read is an error, never an empty list");
assert.match(route, /"Cache-Control", "private, no-store"/);
assert.doesNotMatch(route, /\.catch\(\s*\(\)\s*=>/, "no swallowed failures");
assert.doesNotMatch(route, /\b(insert|update|delete)\b/i, "the report never writes");

// Screen: reachable from the vehicles page, failure shown as an error with retry.
const vehiclesPage = readFileSync("src/views/admin/vehicles.tsx", "utf8");
assert.match(vehiclesPage, /<Link href="\/admin\/vehicles\/report"/);
assert.match(vehiclesPage, /if \(\/\^\\\/admin\\\/vehicles\\\/report\\\/\?\$\/\.test\(location\)\) return <VehicleFleetReport \/>;/);
const page = readFileSync("src/views/admin/vehicle-fleet-report.tsx", "utf8");
assert.match(page, /adminFetch\(`\/admin\/enterprise\/vehicles\/fleet-report\?\$\{new URLSearchParams\(\{ from: period\.from, to: period\.to \}\)\}`\)/);
assert.match(page, /<p role="alert" className="text-sm text-destructive">تعذر تجهيز تقرير المركبات: \{apiErrorMessage\(report\.error\)\}<\/p>/);
assert.match(page, /disabled=\{!data \|\| stale \|\| report\.isFetching\}/, "a report for another period is never printed");
assert.doesNotMatch(page, /\.catch\(\s*\(\)\s*=>/);
// «اشكد ربح»: the overall profit comes first; the detailed tables open only on request.
assert.ok(page.indexOf("<ProfitSummary report={data}") > 0 && page.indexOf("<ProfitSummary report={data}") < page.indexOf("<VehicleRows report={data}"), "the overall summary is shown before any detail");
assert.match(page, /const \[showDetails, setShowDetails\] = useState\(false\);/, "details start collapsed");
assert.match(page, /\{showDetails \? <div id="fleet-details"/, "the detailed tables render only when opened");
assert.match(page, /aria-expanded=\{showDetails\}/);
for (const total of ["t.partnerPaid", "t.partnerPending", "t.partnerRemaining"]) assert.ok(page.includes(`{money(${total})}`), `partner payouts stay visible in the details: ${total}`);
assert.match(page, /\{ id: "a5", buildHtml: \(\) => buildFleetSummaryReceiptHtml\(data, "a5"\)/, "the short summary prints on A5 with a WhatsApp image");
assert.match(page, /\{ id: "thermal80", buildHtml: \(\) => buildFleetSummaryReceiptHtml\(data, "80mm"\)/);
assert.match(page, /\{ id: "a4", buildHtml: \(\) => buildFleetReportHtml\(data, \{ details: withLogs \}\)/, "the full A4 report stays available");

console.log("vehicle fleet report: ok");
