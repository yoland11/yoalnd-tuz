/**
 * Printable vehicle documents: the partner payout receipt (branded A5 + 80mm) and the
 * vehicle's monthly report (A4). Pure builders over values the caller already
 * read from the server; they compute nothing financial and post nothing.
 */
import { sheetReportCss } from "@/views/admin/print-helpers";
import { buildBrandedReceiptHtml, type BrandedReceiptDoc, type BrandedReceiptSize } from "@/lib/branded-receipt";
import type { ReceiptBrand } from "@/lib/receipt-brand";
import { formatCurrency } from "@/lib/money";
import { clean, displayDate, esc } from "@/components/booking-thermal-receipt";
import { activeMonths, groupFeeBookingsCount, pendingExpensesCount, type FleetReport } from "@/lib/vehicle-fleet-report";

const printedAt = () => new Intl.DateTimeFormat("en-CA", { dateStyle: "short", timeStyle: "short" }).format(new Date());
const monthText = (month: string | null | undefined) => (month ? month.replace("-", " / ") : "");
const money = (value: number | null | undefined) => (value == null ? "—" : formatCurrency(value));
const percent = (points: number) => `${points % 100 ? (points / 100).toFixed(2).replace(/0$/, "") : points / 100}%`;
const METHOD: Record<string, string> = { cash: "نقدي", transfer: "تحويل", pos: "بطاقة" };

export type PartnerPayoutReceiptData = {
  id: number;
  transactionNo: string | null;
  date: string;
  /** The month this payout pays; null for payouts made before months were recorded. */
  month: string | null;
  amount: number;
  /** pending | executed | rejected | reversed | partially_reversed | cancelled */
  status: string;
  paymentMethod: string | null;
  note: string | null;
  partnerName: string;
  partnerPhone: string | null;
  vehicleName: string;
  plateNumber: string | null;
  /** That month's partner share and what is left of it, as shown on screen. */
  monthShare?: number | null;
  monthRemaining?: number | null;
};

/** Only an executed payout is a receipt of money; anything else says what it is. */
function payoutTitle(status: string) {
  if (status === "executed") return "وصل صرف حصة شريك";
  if (status === "pending") return "طلب صرف حصة شريك — بانتظار الموافقة";
  if (status === "reversed" || status === "partially_reversed") return "صرف حصة شريك — معكوس";
  return "طلب صرف حصة شريك — غير منفذ";
}

/** Says plainly when a printed payout is not money paid out. */
function payoutState(status: string): BrandedReceiptDoc["state"] {
  if (status === "executed") return null;
  if (status === "pending") return { text: "هذا طلب — المبلغ ما ينصرف إلا بعد موافقة الإدارة. ليس وصل دفع." };
  if (status === "reversed" || status === "partially_reversed") return { text: "هذا الصرف معكوس — ليس وصل دفع.", tone: "danger" };
  return { text: "هذا الطلب غير منفذ — ليس وصل دفع.", tone: "danger" };
}

export function buildPartnerPayoutReceiptHtml(data: PartnerPayoutReceiptData, size: BrandedReceiptSize, brand?: ReceiptBrand) {
  const executed = data.status === "executed";
  return buildBrandedReceiptHtml({
    documentTitle: payoutTitle(data.status),
    title: payoutTitle(data.status),
    icon: "cash-out",
    state: payoutState(data.status),
    facts: [
      { label: "رقم الحركة", value: data.transactionNo ?? `#${data.id}`, icon: "receipt" },
      { label: "تاريخ الصرف", value: displayDate(data.date), icon: "calendar" },
      { label: "الشريك", value: data.partnerName, icon: "user" },
      { label: "الهاتف", value: data.partnerPhone, icon: "phone" },
      { label: "السيارة", value: [data.vehicleName, data.plateNumber].filter(Boolean).join(" · "), icon: "car" },
      { label: "عن شهر", value: monthText(data.month), icon: "calendar" },
      { label: "طريقة الدفع", value: METHOD[data.paymentMethod ?? ""] ?? data.paymentMethod, icon: "wallet" },
    ],
    totals: [
      { label: executed ? "المبلغ المصروف" : "المبلغ المطلوب", value: formatCurrency(data.amount), tone: executed ? "due" : "strong" },
      ...(data.monthShare != null ? [{ label: "حصة الشريك لهذا الشهر", value: formatCurrency(data.monthShare) }] : []),
      ...(data.monthRemaining != null ? [{ label: "الباقي له من هذا الشهر", value: formatCurrency(data.monthRemaining) }] : []),
    ],
    totalsNote: executed ? "انصرف من الصندوق الرئيسي." : null,
    notes: clean(data.note) || null,
    signatures: ["توقيع الشريك المستلم", "توقيع المحاسب"],
    hideQr: true,
  }, size, brand);
}

export type VehicleMonthReportData = {
  vehicleName: string;
  plateNumber: string | null;
  month: string;
  summary: { tripCount: number; income: number | null; expenses: number; net: number | null; unallocatedBookings: number };
  trips: Array<{ date: string | null; number: string; customer: string; driver: string | null; fee: number | null; standalone: boolean }>;
  expenses: Array<{ date: string; type: string; description: string | null; amount: number; counted: boolean; status: string }>;
  partner: null | { name: string; shareBasisPoints: number; partnerShare: number; companyShare: number; paid: number; pending: number; remaining: number };
  payouts: Array<{ date: string; number: string; amount: number; status: string }>;
};

const STATUS: Record<string, string> = { executed: "منفذ", pending: "بانتظار الموافقة", rejected: "مرفوض", reversed: "معكوس", partially_reversed: "معكوس جزئياً", cancelled: "ملغي" };

/** A4 monthly vehicle report: what the car earned, what it cost, and who gets what. */
export function buildVehicleMonthReportHtml(data: VehicleMonthReportData) {
  const stat = (label: string, value: string) => `<div class="report-stat">${esc(label)}<strong class="num">${esc(value)}</strong></div>`;
  const trips = data.trips.map((trip) => `<tr><td class="num">${esc(displayDate(trip.date) || "—")}</td><td class="num">${esc(trip.number)}${trip.standalone ? " <small>(نقل مستقل)</small>" : ""}</td><td>${esc(trip.customer)}</td><td>${esc(trip.driver || "—")}</td><td class="num">${esc(trip.fee == null ? "أجرة كلية لعدة سيارات" : formatCurrency(trip.fee))}</td></tr>`).join("");
  const expenses = data.expenses.map((row) => `<tr${row.counted ? "" : ' class="muted"'}><td class="num">${esc(displayDate(row.date))}</td><td>${esc(row.type)}</td><td>${esc(row.description || "—")}</td><td class="num">${esc(formatCurrency(row.amount))}</td><td>${esc(row.counted ? "محسوب" : `${STATUS[row.status] ?? row.status} — غير محسوب`)}</td></tr>`).join("");
  const payouts = data.payouts.map((row) => `<tr><td class="num">${esc(displayDate(row.date))}</td><td class="num">${esc(row.number)}</td><td class="num">${esc(formatCurrency(row.amount))}</td><td>${esc(STATUS[row.status] ?? row.status)}</td></tr>`).join("");
  const partner = data.partner;
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>تقرير ${esc(data.vehicleName)} — ${esc(monthText(data.month))}</title><style>${sheetReportCss("a4")}
    h2 { font-size: 14px; margin: 16px 0 6px; }
    .num { font-variant-numeric: tabular-nums; }
    .report-table thead { display: table-header-group; }
    .report-table tr { break-inside: avoid; page-break-inside: avoid; }
    .report-table tr.muted td { color: #555; }
    .report-table tfoot td { font-weight: 800; background: #f7f7f7; }
    .split { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
    .split div { border: 1px solid #000; padding: 8px; }
    .split strong { display: block; font-size: 15px; margin-top: 3px; }
    .split .main { border-width: 2px; }
    .note { border: 1px dashed #000; padding: 6px 8px; margin: 8px 0; font-size: 11px; }
    .empty { border: 1px solid #000; padding: 10px; text-align: center; color: #444; }
    .signs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 30px; margin-top: 46px; }
    .signs div { border-top: 1px solid #000; padding-top: 6px; text-align: center; font-size: 11px; font-weight: 700; }
  </style></head><body><main class="report-sheet">
    <header class="report-head">
      <div><div class="report-company">مجموعة علي جان نهاد</div><div class="report-title">تقرير السيارة الشهري</div></div>
      <div class="report-meta">السيارة: <b>${esc(data.vehicleName)}${data.plateNumber ? ` · <span class="num">${esc(data.plateNumber)}</span>` : ""}</b><br>الشهر: <b class="num">${esc(monthText(data.month))}</b><br>تاريخ الطباعة: <span class="num">${esc(printedAt())}</span></div>
    </header>
    <section class="report-summary">
      ${stat("عدد الرحلات", String(data.summary.tripCount))}
      ${stat("دخل النقل", money(data.summary.income))}
      ${stat("مصاريف السيارة", formatCurrency(data.summary.expenses))}
      ${stat("الصافي", money(data.summary.net))}
    </section>
    ${data.summary.unallocatedBookings ? `<p class="note">${data.summary.unallocatedBookings} حجز بأجرة كلية لعدة سيارات، أجرته غير محسوبة لهذه السيارة.</p>` : ""}
    ${partner ? `<h2>تقسيم الصافي</h2>
    <section class="split">
      <div class="main">حصة الشريك ${esc(partner.name)} (${esc(percent(partner.shareBasisPoints))})<strong class="num">${esc(formatCurrency(partner.partnerShare))}</strong></div>
      <div>حصة الشركة<strong class="num">${esc(formatCurrency(partner.companyShare))}</strong></div>
      <div>انصرف للشريك عن هذا الشهر<strong class="num">${esc(formatCurrency(partner.paid))}</strong>${partner.pending ? `<small>بانتظار الموافقة: ${esc(formatCurrency(partner.pending))}</small>` : ""}</div>
    </section>
    <p class="note">الباقي للشريك من هذا الشهر: <b class="num">${esc(formatCurrency(partner.remaining))}</b></p>` : `<p class="note">لا يوجد شريك بهذا الشهر؛ الصافي كله للشركة.</p>`}
    <h2>الرحلات</h2>
    ${data.trips.length ? `<table class="report-table"><thead><tr><th>التاريخ</th><th>الرقم</th><th>الزبون</th><th>السائق</th><th>الأجرة</th></tr></thead><tbody>${trips}</tbody><tfoot><tr><td colspan="4">مجموع الأجور</td><td class="num">${esc(money(data.summary.income))}</td></tr></tfoot></table>` : `<div class="empty">لا توجد رحلات بهذا الشهر.</div>`}
    <h2>المصاريف</h2>
    ${data.expenses.length ? `<table class="report-table"><thead><tr><th>التاريخ</th><th>النوع</th><th>ملاحظة</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>${expenses}</tbody><tfoot><tr><td colspan="3">المصاريف المحسوبة (المنفذة)</td><td class="num">${esc(formatCurrency(data.summary.expenses))}</td><td></td></tr></tfoot></table>` : `<div class="empty">لا توجد مصاريف بهذا الشهر.</div>`}
    ${partner ? `<h2>صرف حصة الشريك عن هذا الشهر</h2>
    ${data.payouts.length ? `<table class="report-table"><thead><tr><th>التاريخ</th><th>رقم الحركة</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>${payouts}</tbody></table>` : `<div class="empty">لم يُصرف شيء عن هذا الشهر.</div>`}` : ""}
    <section class="signs"><div>المحاسب</div><div>${partner ? "الشريك" : "السائق"}</div><div>المدير</div></section>
    <footer class="report-footer">مجموعة علي جان نهاد — تقرير ${esc(data.vehicleName)} لشهر ${esc(monthText(data.month))}</footer>
  </main></body></html>`;
}

const SOURCE_LABEL: Record<string, string> = { kosha: "حجز كوشة", service: "حجز خدمات", trip: "نقل مستقل" };

/**
 * A4 «تقرير المركبات»: every vehicle's trips, income, expenses, net and partner
 * split for the chosen months, then the fleet's months, expense types and drivers.
 * `details` adds the full trip and expense logs.
 */
export function buildFleetReportHtml(report: FleetReport, options: { details: boolean }) {
  const period = report.from === report.to ? monthText(report.from) : `${monthText(report.from)} — ${monthText(report.to)}`;
  const t = report.totals;
  const hasPartner = report.vehicles.some((row) => row.partner);
  const stat = (label: string, value: string) => `<div class="report-stat">${esc(label)}<strong class="num">${esc(value)}</strong></div>`;
  const signed = (value: number) => `<span class="num money${value < 0 ? " neg" : ""}">${esc(formatCurrency(value))}</span>`;
  const vehicleRows = report.vehicles.map((row) => `<tr>
      <td><b>${esc(row.name)}</b>${row.plateNumber ? ` <small class="num">${esc(row.plateNumber)}</small>` : ""}${row.partner ? `<br><small>الشريك: ${esc(row.partner.name)} (${esc(percent(row.partner.shareBasisPoints))}${row.partner.changed ? "، تغيّرت بالفترة" : ""})</small>` : ""}</td>
      <td class="num">${row.tripCount}</td>
      <td>${signed(row.income)}${row.unallocatedTrips ? `<br><small>+ ${row.unallocatedTrips} غير موزّع</small>` : ""}</td>
      <td>${signed(row.expenses)}</td>
      <td><b>${signed(row.net)}</b></td>
      ${hasPartner ? `<td>${row.partner ? signed(row.partner.share) : "—"}</td><td>${signed(row.companyShare)}</td><td>${row.partner ? signed(row.partner.remaining) : "—"}</td>` : ""}
    </tr>`).join("");
  const months = activeMonths(report.monthly);
  const monthRows = months.map((row) => `<tr><td class="num">${esc(monthText(row.month))}</td><td class="num">${row.tripCount}</td><td>${signed(row.income)}</td><td>${signed(row.expenses)}</td><td><b>${signed(row.net)}</b></td>${hasPartner ? `<td>${signed(row.partnerShare)}</td><td>${signed(row.companyShare)}</td>` : ""}</tr>`).join("");
  const categoryRows = report.categories.map((row) => `<tr><td>${esc(row.label)}</td><td class="num">${row.count}</td><td>${signed(row.amount)}</td><td class="num">${t.expenses > 0 ? `${Math.round((row.amount / t.expenses) * 100)}%` : "—"}</td></tr>`).join("");
  const driverRows = report.drivers.map((row) => `<tr><td>${esc(row.name)}</td><td class="num">${row.tripCount}</td><td>${esc(row.vehicles.join("، "))}</td></tr>`).join("");
  const tripRows = report.trips.map((row) => `<tr><td class="num">${esc(displayDate(row.date) || "—")}</td><td>${esc(row.vehicleName)}</td><td class="num">${esc(row.number)} <small>${esc(SOURCE_LABEL[row.source] ?? "")}</small></td><td>${esc(row.customer || "—")}</td><td>${esc(row.driver || "—")}</td><td>${row.fee == null ? "<small>أجرة كلية لعدة سيارات</small>" : signed(row.fee)}</td></tr>`).join("");
  const expenseRows = report.expenses.map((row) => `<tr${row.counted ? "" : ' class="muted"'}><td class="num">${esc(displayDate(row.date))}</td><td>${esc(row.vehicleName)}</td><td>${esc(row.type)}</td><td>${esc(row.description || row.bookingNo || "—")}</td><td>${signed(row.amount)}</td><td>${esc(row.counted ? "محسوب" : `${STATUS[row.status] ?? row.status} — غير محسوب`)}</td></tr>`).join("");
  const empty = (text: string) => `<div class="empty">${esc(text)}</div>`;
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>تقرير المركبات — ${esc(period)}</title><style>${sheetReportCss("a4")}
    h2 { font-size: 14px; margin: 16px 0 6px; break-after: avoid; page-break-after: avoid; }
    .num { font-variant-numeric: tabular-nums; }
    .neg { font-weight: 800; }
    .money, .report-table td.num { white-space: nowrap; }
    .report-table.fleet { font-size: 10px; }
    .report-table.fleet th, .report-table.fleet td { padding: 5px 4px; }
    .report-table { font-size: 11px; }
    .report-table thead { display: table-header-group; }
    .report-table tr { break-inside: avoid; page-break-inside: avoid; }
    .report-table tr.muted td { color: #555; }
    .report-table tfoot td { font-weight: 800; background: #f7f7f7; }
    .report-table small { font-size: 9.5px; color: #333; }
    .report-summary.three { grid-template-columns: repeat(3, 1fr); margin-top: 0; }
    .note { border: 1px dashed #000; padding: 6px 8px; margin: 8px 0; font-size: 11px; }
    .empty { border: 1px solid #000; padding: 10px; text-align: center; color: #444; }
    .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-items: start; }
    .signs { display: grid; grid-template-columns: repeat(2, 1fr); gap: 60px; margin-top: 46px; break-inside: avoid; }
    .signs div { border-top: 1px solid #000; padding-top: 6px; text-align: center; font-size: 11px; font-weight: 700; }
  </style></head><body><main class="report-sheet">
    <header class="report-head">
      <div><div class="report-company">مجموعة علي جان نهاد</div><div class="report-title">تقرير المركبات</div></div>
      <div class="report-meta">الفترة: <b class="num">${esc(period)}</b><br>عدد السيارات: <b class="num">${t.vehicleCount}</b><br>تاريخ الطباعة: <span class="num">${esc(printedAt())}</span></div>
    </header>
    <section class="report-summary">
      ${stat("عدد الرحلات", String(t.tripCount))}
      ${stat("دخل النقل", formatCurrency(t.income))}
      ${stat("مصاريف السيارات", formatCurrency(t.expenses))}
      ${stat("الصافي", formatCurrency(t.net))}
    </section>
    ${hasPartner ? `<section class="report-summary three">
      ${stat("حصة الشركاء", formatCurrency(t.partnerShare))}
      ${stat("حصة الشركة", formatCurrency(t.companyShare))}
      ${stat("الباقي للشركاء عن الفترة", formatCurrency(t.partnerRemaining))}
    </section>` : ""}
    ${t.unallocatedTrips ? `<p class="note">${groupFeeBookingsCount(t.unallocatedTrips)} بأجرة كلية لعدة سيارات، الأجرة خارج دخل السيارات.</p>` : ""}
    ${t.pendingExpenses ? `<p class="note">${pendingExpensesCount(t.pendingExpenses)} بانتظار الموافقة، خارج المصاريف.</p>` : ""}
    <h2>السيارات</h2>
    ${report.vehicles.length ? `<table class="report-table fleet"><thead><tr><th>السيارة</th><th>الرحلات</th><th>دخل النقل</th><th>المصاريف</th><th>الصافي</th>${hasPartner ? "<th>حصة الشريك</th><th>حصة الشركة</th><th>الباقي للشريك</th>" : ""}</tr></thead><tbody>${vehicleRows}</tbody>
      <tfoot><tr><td>المجموع</td><td class="num">${t.tripCount}</td><td>${signed(t.income)}</td><td>${signed(t.expenses)}</td><td>${signed(t.net)}</td>${hasPartner ? `<td>${signed(t.partnerShare)}</td><td>${signed(t.companyShare)}</td><td>${signed(t.partnerRemaining)}</td>` : ""}</tr></tfoot></table>` : empty("لا توجد سيارات.")}
    ${months.length > 1 ? `<h2>حسب الشهر</h2><table class="report-table"><thead><tr><th>الشهر</th><th>الرحلات</th><th>دخل النقل</th><th>المصاريف</th><th>الصافي</th>${hasPartner ? "<th>حصة الشركاء</th><th>حصة الشركة</th>" : ""}</tr></thead><tbody>${monthRows}</tbody></table>` : ""}
    <section class="pair">
      <div><h2>المصاريف حسب النوع</h2>${report.categories.length ? `<table class="report-table"><thead><tr><th>النوع</th><th>العدد</th><th>المبلغ</th><th>النسبة</th></tr></thead><tbody>${categoryRows}</tbody></table>` : empty("لا توجد مصاريف منفذة بهذه الفترة.")}</div>
      <div><h2>السائقون</h2>${report.drivers.length ? `<table class="report-table"><thead><tr><th>السائق</th><th>الرحلات</th><th>السيارات</th></tr></thead><tbody>${driverRows}</tbody></table>` : empty("لا توجد رحلات بهذه الفترة.")}</div>
    </section>
    ${options.details ? `<h2>سجل الرحلات</h2>${report.trips.length ? `<table class="report-table"><thead><tr><th>التاريخ</th><th>السيارة</th><th>الرقم</th><th>الزبون</th><th>السائق</th><th>الأجرة</th></tr></thead><tbody>${tripRows}</tbody></table>` : empty("لا توجد رحلات بهذه الفترة.")}
    <h2>سجل المصاريف</h2>${report.expenses.length ? `<table class="report-table"><thead><tr><th>التاريخ</th><th>السيارة</th><th>النوع</th><th>ملاحظة</th><th>المبلغ</th><th>الحالة</th></tr></thead><tbody>${expenseRows}</tbody></table>` : empty("لا توجد مصاريف بهذه الفترة.")}` : ""}
    <section class="signs"><div>المحاسب</div><div>المدير</div></section>
    <footer class="report-footer">مجموعة علي جان نهاد — تقرير المركبات للفترة ${esc(period)}</footer>
  </main></body></html>`;
}

const periodText = (from: string, to: string) => (from === to ? monthText(from) : `${monthText(from)} — ${monthText(to)}`);

/**
 * «ملخص أرباح السيارات»: the fleet's overall result on one short slip — income,
 * expenses, profit (or loss) and the company/partner split. A5 (with a WhatsApp
 * image) or a compact 80mm slip; the full A4 report stays separate.
 */
export function buildFleetSummaryReceiptHtml(report: FleetReport, size: BrandedReceiptSize, brand?: ReceiptBrand) {
  const t = report.totals;
  const period = periodText(report.from, report.to);
  const loss = t.net < 0;
  const hasPartner = report.vehicles.some((row) => row.partner);
  const notes = [
    t.unallocatedTrips ? `${groupFeeBookingsCount(t.unallocatedTrips)} بأجرة كلية لعدة سيارات، الأجرة خارج الحساب.` : "",
    t.pendingExpenses ? `${pendingExpensesCount(t.pendingExpenses)} بانتظار الموافقة، خارج الحساب.` : "",
  ].filter(Boolean).join("\n");
  return buildBrandedReceiptHtml({
    documentTitle: `ملخص أرباح السيارات — ${period}`,
    title: "ملخص أرباح السيارات",
    icon: "car",
    facts: [
      { label: "الفترة", value: period, icon: "calendar", wide: true },
      { label: "السيارات", value: String(t.vehicleCount), icon: "car" },
      { label: "الرحلات", value: String(t.tripCount), icon: "truck" },
    ],
    totals: [
      { label: "دخل النقل", value: formatCurrency(t.income) },
      { label: "المصاريف", value: formatCurrency(t.expenses) },
      { label: loss ? "الخسارة" : "الربح", value: formatCurrency(Math.abs(t.net)), tone: "due" },
      ...(hasPartner ? [
        { label: "حصة الشركة", value: formatCurrency(t.companyShare), tone: "strong" as const },
        { label: "حصة الشركاء", value: formatCurrency(t.partnerShare) },
      ] : []),
    ],
    totalsNote: `${loss ? "الخسارة" : "الربح"} = دخل النقل − المصاريف المنفذة`,
    notes: notes || null,
    signatures: ["المحاسب", "المدير"],
    hideQr: true,
    thanks: "ملخص داخلي للإدارة",
    compact: size !== "a5",
  }, size, brand);
}
