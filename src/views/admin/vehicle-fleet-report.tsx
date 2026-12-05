import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowRight, Car, ChevronDown, ChevronLeft, ChevronRight, Loader2, Printer, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { usePrint } from "@/components/print/print-provider";
import { buildFleetReportHtml, buildFleetSummaryReceiptHtml } from "@/components/vehicle-print";
import { basisPointsLabel, nextMonth } from "@/lib/vehicle-partner-share";
import { activeMonths, FLEET_REPORT_MAX_MONTHS, groupFeeBookingsCount, pendingExpensesCount, tripsCount, vehiclesCount, type FleetReport } from "@/lib/vehicle-fleet-report";
import { adminFetch, apiErrorMessage, formatCurrency } from "./_lib";

type Mode = "month" | "year" | "range";
type Period = { mode: Mode; from: string; to: string };

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MODES: Array<{ value: Mode; label: string }> = [
  { value: "month", label: "شهر" },
  { value: "year", label: "سنة" },
  { value: "range", label: "فترة" },
];
const SOURCE_LABEL: Record<string, string> = { kosha: "كوشة", service: "خدمات", trip: "نقل مستقل" };
const EXPENSE_STATUS: Record<string, string> = { executed: "منفذ", pending: "بانتظار الموافقة", rejected: "مرفوض", reversed: "معكوس", partially_reversed: "معكوس جزئياً", cancelled: "ملغي" };
const LOG_PAGE = 100;
const DETAILS_KEY = "ajn.vehicles.fleet-report.details";

function baghdadMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  return `${parts.find((part) => part.type === "year")!.value}-${parts.find((part) => part.type === "month")!.value}`;
}
function previousMonth(month: string) { const [year, mm] = month.split("-").map(Number); return mm === 1 ? `${year - 1}-12` : `${year}-${String(mm - 1).padStart(2, "0")}`; }
function monthsBetween(from: string, to: string) { const [fy, fm] = from.split("-").map(Number); const [ty, tm] = to.split("-").map(Number); return (ty - fy) * 12 + (tm - fm) + 1; }
const monthText = (month: string) => month.replace("-", " / ");

/** The period lives in the address (?from=&to=), so a report can be reopened or shared. */
function readPeriod(search: string, thisMonth: string): Period {
  const params = new URLSearchParams(search);
  const from = params.get("from") ?? "", to = params.get("to") ?? from;
  if (!MONTH.test(from) || !MONTH.test(to) || from > to) return { mode: "month", from: thisMonth, to: thisMonth };
  if (from === to) return { mode: "month", from, to };
  if (from.endsWith("-01") && to === `${from.slice(0, 4)}-12`) return { mode: "year", from, to };
  return { mode: "range", from, to };
}

function money(value: number, className = "") {
  return <span className={`whitespace-nowrap tabular-nums ${value < 0 ? "text-destructive" : ""} ${className}`}>{formatCurrency(value)}</span>;
}

function Card({ children, className = "", ...rest }: React.HTMLAttributes<HTMLElement>) {
  return <section {...rest} className={`rounded-2xl border border-border/40 bg-card shadow-sm ${className}`}>{children}</section>;
}

function Stepper({ label, onPrevious, onNext, nextDisabled, previousLabel, nextLabel }: { label: string; onPrevious: () => void; onNext: () => void; nextDisabled: boolean; previousLabel: string; nextLabel: string }) {
  return <div className="flex items-center rounded-xl border border-border/60 bg-card">
    <Button variant="ghost" size="icon" aria-label={previousLabel} onClick={onPrevious}><ChevronRight className="h-4 w-4" /></Button>
    <span className="min-w-[6.5rem] text-center text-sm font-semibold tabular-nums"><bdi dir="ltr">{label}</bdi></span>
    <Button variant="ghost" size="icon" aria-label={nextLabel} disabled={nextDisabled} onClick={onNext}><ChevronLeft className="h-4 w-4" /></Button>
  </div>;
}

function PeriodPicker({ period, thisMonth, onChange }: { period: Period; thisMonth: string; onChange: (period: Period) => void }) {
  const thisYear = thisMonth.slice(0, 4);
  const [draft, setDraft] = useState({ from: period.from, to: period.to });
  const draftMonths = MONTH.test(draft.from) && MONTH.test(draft.to) ? monthsBetween(draft.from, draft.to) : 0;
  const draftProblem = !MONTH.test(draft.from) || !MONTH.test(draft.to) ? "اختر شهر البداية وشهر النهاية"
    : draft.from > draft.to ? "شهر البداية بعد شهر النهاية"
    : draftMonths > FLEET_REPORT_MAX_MONTHS ? `أقصى فترة ${FLEET_REPORT_MAX_MONTHS} شهراً` : null;
  const choose = (mode: Mode) => {
    if (mode === period.mode) return;
    if (mode === "month") onChange({ mode, from: period.to > thisMonth ? thisMonth : period.to, to: period.to > thisMonth ? thisMonth : period.to });
    else if (mode === "year") { const year = period.to.slice(0, 4); onChange({ mode, from: `${year}-01`, to: `${year}-12` }); }
    else { setDraft({ from: period.from, to: period.to }); onChange({ ...period, mode }); }
  };
  const year = period.from.slice(0, 4);
  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label="فترة التقرير">
    <div className="inline-flex rounded-xl border border-border/60 bg-muted/40 p-0.5">
      {MODES.map((mode) => <button key={mode.value} type="button" aria-pressed={period.mode === mode.value} onClick={() => choose(mode.value)}
        className={`h-9 rounded-[10px] px-3.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] ${period.mode === mode.value ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>{mode.label}</button>)}
    </div>
    {period.mode === "month" ? <>
      <Stepper label={monthText(period.from)} previousLabel="الشهر السابق" nextLabel="الشهر التالي" nextDisabled={period.from >= thisMonth}
        onPrevious={() => { const month = previousMonth(period.from); onChange({ mode: "month", from: month, to: month }); }}
        onNext={() => { const month = nextMonth(period.from); onChange({ mode: "month", from: month, to: month }); }} />
      {period.from !== thisMonth ? <Button variant="ghost" size="sm" onClick={() => onChange({ mode: "month", from: thisMonth, to: thisMonth })}>هذا الشهر</Button> : null}
    </> : period.mode === "year" ? <>
      <Stepper label={year} previousLabel="السنة السابقة" nextLabel="السنة التالية" nextDisabled={year >= thisYear}
        onPrevious={() => { const value = String(Number(year) - 1); onChange({ mode: "year", from: `${value}-01`, to: `${value}-12` }); }}
        onNext={() => { const value = String(Number(year) + 1); onChange({ mode: "year", from: `${value}-01`, to: `${value}-12` }); }} />
      {year !== thisYear ? <Button variant="ghost" size="sm" onClick={() => onChange({ mode: "year", from: `${thisYear}-01`, to: `${thisYear}-12` })}>هذه السنة</Button> : null}
    </> : <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (!draftProblem) onChange({ mode: "range", from: draft.from, to: draft.to }); }}>
      <label className="grid gap-1 text-xs text-muted-foreground">من شهر<DateField type="month" value={draft.from} onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))} className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground" /></label>
      <label className="grid gap-1 text-xs text-muted-foreground">إلى شهر<DateField type="month" value={draft.to} onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))} className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground" /></label>
      <Button type="submit" variant="outline" disabled={Boolean(draftProblem) || (draft.from === period.from && draft.to === period.to)}>عرض</Button>
      {draftProblem && (draft.from || draft.to) ? <p role="alert" className="w-full text-xs text-destructive">{draftProblem}</p> : null}
    </form>}
  </div>;
}

/** The answer to «اشكد ربح»: income − expenses = profit, then who gets it. */
function ProfitSummary({ report, busy }: { report: FleetReport; busy: boolean }) {
  const t = report.totals;
  const loss = t.net < 0;
  const hasPartner = report.vehicles.some((row) => row.partner);
  const operator = (sign: string) => <span aria-hidden="true" className="hidden select-none text-center text-2xl font-light text-muted-foreground sm:block">{sign}</span>;
  return <section aria-labelledby="fleet-summary" aria-busy={busy} className={`rounded-2xl border border-border/40 bg-card p-4 shadow-sm transition-opacity duration-150 sm:p-5 ${busy ? "opacity-70" : ""}`}>
    <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h2 id="fleet-summary" className="font-bold">الملخص الكلي</h2>
      <p className="text-xs text-muted-foreground tabular-nums">{vehiclesCount(t.vehicleCount)} · {tripsCount(t.tripCount)}</p>
    </header>
    <div className="mt-4 grid gap-y-2 sm:grid-cols-[minmax(0,1fr)_2rem_minmax(0,1fr)_2rem_minmax(0,1.3fr)] sm:items-center">
      <dl className="flex items-baseline justify-between gap-3 sm:block">
        <dt className="text-sm text-muted-foreground">دخل النقل</dt>
        <dd className="whitespace-nowrap text-lg font-semibold tabular-nums sm:mt-1 sm:text-2xl">{formatCurrency(t.income)}</dd>
      </dl>
      {operator("−")}
      <dl className="flex items-baseline justify-between gap-3 sm:block">
        <dt className="text-sm text-muted-foreground">المصاريف</dt>
        <dd className="whitespace-nowrap text-lg font-semibold tabular-nums sm:mt-1 sm:text-2xl"><span aria-hidden="true" className="text-muted-foreground sm:hidden">− </span>{formatCurrency(t.expenses)}</dd>
      </dl>
      {operator("=")}
      <div className={`mt-2 rounded-xl border p-3 sm:mt-0 sm:p-4 ${loss ? "border-destructive/30 bg-destructive/5" : "border-emerald-600/20 bg-emerald-50 dark:border-emerald-400/20 dark:bg-emerald-500/10"}`}>
        <dl className="flex items-baseline justify-between gap-3 sm:block">
          <dt className={`text-sm font-semibold ${loss ? "text-destructive" : "text-emerald-800 dark:text-emerald-300"}`}>{loss ? "الخسارة" : "الربح"}</dt>
          <dd className={`whitespace-nowrap text-2xl font-bold tabular-nums sm:mt-1 sm:text-3xl ${loss ? "text-destructive" : "text-emerald-700 dark:text-emerald-300"}`}>{formatCurrency(Math.abs(t.net))}</dd>
        </dl>
        {hasPartner ? <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-current/10 pt-2 text-sm">
          <div className="flex gap-1.5"><dt className="text-muted-foreground">للشركة</dt><dd className="font-semibold">{money(t.companyShare)}</dd></div>
          <div className="flex gap-1.5"><dt className="text-muted-foreground">للشركاء</dt><dd className="font-semibold">{money(t.partnerShare)}</dd></div>
        </dl> : null}
      </div>
    </div>
    {t.unallocatedTrips || t.pendingExpenses ? <div className="mt-3 space-y-1">
      {t.unallocatedTrips ? <p className="flex items-start gap-2 text-xs leading-5 text-amber-800 dark:text-amber-300"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{groupFeeBookingsCount(t.unallocatedTrips)} بأجرة كلية لعدة سيارات: الأجرة خارج الدخل لحد ما تحدد أجرة كل رحلة من الحجز.</p> : null}
      {t.pendingExpenses ? <p className="flex items-start gap-2 text-xs leading-5 text-amber-800 dark:text-amber-300"><TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{pendingExpensesCount(t.pendingExpenses)} بانتظار الموافقة: المصروف ينحسب بعد التنفيذ فقط.</p> : null}
    </div> : null}
  </section>;
}

function VehicleRows({ report }: { report: FleetReport }) {
  const hasPartner = report.vehicles.some((row) => row.partner);
  const monthParam = report.from === report.to ? `?month=${report.from}` : "";
  const t = report.totals;
  const partnerNote = (row: FleetReport["vehicles"][number]) => row.partner ? <span className="block text-xs text-muted-foreground">الشريك {row.partner.name} · {basisPointsLabel(row.partner.shareBasisPoints)}{row.partner.changed ? " · تغيّرت خلال الفترة" : ""}</span> : null;
  return <Card aria-labelledby="fleet-vehicles">
    <header className="flex items-baseline justify-between gap-3 px-4 pt-4"><h2 id="fleet-vehicles" className="font-bold">السيارات</h2><span className="text-xs text-muted-foreground tabular-nums">{vehiclesCount(report.vehicles.length)}</span></header>
    {!report.vehicles.length ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">لا توجد سيارات. أضف سيارة من صفحة المركبات.</p> : <>
      <div className="mt-3 hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[760px] text-right text-sm">
          <thead className="border-y border-border/40 bg-muted/30 text-xs text-muted-foreground"><tr>
            <th className="px-4 py-2.5 font-medium whitespace-nowrap">السيارة</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الرحلات</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">دخل النقل</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">المصاريف</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الصافي</th>
            {hasPartner ? <><th className="px-3 py-2.5 font-medium whitespace-nowrap">حصة الشريك</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">حصة الشركة</th><th className="px-4 py-2.5 font-medium whitespace-nowrap">الباقي للشريك</th></> : null}
          </tr></thead>
          <tbody>{report.vehicles.map((row) => <tr key={row.id} className="border-b border-border/20 last:border-b-0 hover:bg-muted/25">
            <td className="px-4 py-3"><Link href={`/admin/vehicles/${row.id}${monthParam}`} className="font-semibold underline-offset-4 hover:text-primary hover:underline">{row.name}</Link> <bdi dir="ltr" className="text-xs text-muted-foreground">{row.plateNumber}</bdi>{partnerNote(row)}</td>
            <td className="px-3 py-3 tabular-nums">{row.tripCount}</td>
            <td className="px-3 py-3">{money(row.income)}{row.unallocatedTrips ? <span className="block text-xs text-amber-800 dark:text-amber-300">+ {row.unallocatedTrips} غير موزّع</span> : null}</td>
            <td className="px-3 py-3">{money(row.expenses)}{row.pendingExpenses ? <span className="block text-xs text-muted-foreground">{row.pendingExpenses} بانتظار الموافقة</span> : null}</td>
            <td className="px-3 py-3 font-bold">{money(row.net)}</td>
            {hasPartner ? <><td className="px-3 py-3">{row.partner ? money(row.partner.share) : <span className="text-muted-foreground">—</span>}</td><td className="px-3 py-3">{money(row.companyShare)}</td><td className="px-4 py-3">{row.partner ? money(row.partner.remaining) : <span className="text-muted-foreground">—</span>}</td></> : null}
          </tr>)}</tbody>
          <tfoot className="border-t border-border/50 bg-muted/20 font-bold"><tr>
            <td className="px-4 py-3">المجموع</td><td className="px-3 py-3 tabular-nums">{t.tripCount}</td><td className="px-3 py-3">{money(t.income)}</td><td className="px-3 py-3">{money(t.expenses)}</td><td className="px-3 py-3">{money(t.net)}</td>
            {hasPartner ? <><td className="px-3 py-3">{money(t.partnerShare)}</td><td className="px-3 py-3">{money(t.companyShare)}</td><td className="px-4 py-3">{money(t.partnerRemaining)}</td></> : null}
          </tr></tfoot>
        </table>
      </div>
      <ul className="mt-3 divide-y divide-border/30 border-t border-border/30 sm:hidden">{report.vehicles.map((row) => <li key={row.id} className="px-4 py-3">
        <div className="flex items-baseline justify-between gap-2"><Link href={`/admin/vehicles/${row.id}${monthParam}`} className="min-w-0 truncate font-semibold hover:text-primary">{row.name}</Link><bdi dir="ltr" className="shrink-0 text-xs text-muted-foreground">{row.plateNumber}</bdi></div>
        {partnerNote(row)}
        <dl className="mt-2 grid grid-cols-[repeat(2,minmax(0,1fr))] gap-x-3 gap-y-1.5 text-sm">
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">الرحلات</dt><dd className="tabular-nums">{row.tripCount}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">الصافي</dt><dd className="font-bold">{money(row.net)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">الدخل</dt><dd>{money(row.income)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-muted-foreground">المصاريف</dt><dd>{money(row.expenses)}</dd></div>
          {row.partner ? <><div className="flex justify-between gap-2"><dt className="text-muted-foreground">الشريك</dt><dd>{money(row.partner.share)}</dd></div><div className="flex justify-between gap-2"><dt className="text-muted-foreground">الشركة</dt><dd>{money(row.companyShare)}</dd></div></> : null}
        </dl>
      </li>)}</ul>
      {hasPartner ? <dl aria-label="صرف حصص الشركاء" className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border/30 px-4 py-3 text-xs">
        <div className="flex gap-1.5"><dt className="text-muted-foreground">انصرف للشركاء</dt><dd className="font-semibold">{money(t.partnerPaid)}</dd></div>
        {t.partnerPending ? <div className="flex gap-1.5"><dt className="text-muted-foreground">طلبات صرف بانتظار الموافقة</dt><dd className="font-semibold">{money(t.partnerPending)}</dd></div> : null}
        <div className="flex gap-1.5"><dt className="text-muted-foreground">الباقي للشركاء</dt><dd className="font-semibold">{money(t.partnerRemaining)}</dd></div>
      </dl> : null}
    </>}
  </Card>;
}

function MonthlyTable({ report }: { report: FleetReport }) {
  const hasPartner = report.vehicles.some((row) => row.partner);
  return <Card aria-labelledby="fleet-months">
    <h2 id="fleet-months" className="px-4 pt-4 font-bold">حسب الشهر</h2>
    <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[560px] text-right text-sm">
      <thead className="border-y border-border/40 bg-muted/30 text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 font-medium whitespace-nowrap">الشهر</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الرحلات</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">دخل النقل</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">المصاريف</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الصافي</th>{hasPartner ? <><th className="px-3 py-2.5 font-medium whitespace-nowrap">حصة الشركاء</th><th className="px-4 py-2.5 font-medium whitespace-nowrap">حصة الشركة</th></> : null}</tr></thead>
      <tbody>{activeMonths(report.monthly).map((row) => { const quiet = !row.tripCount && !row.expenses; return <tr key={row.month} className={`border-b border-border/20 last:border-b-0 ${quiet ? "text-muted-foreground" : ""}`}>
        <td className="whitespace-nowrap px-4 py-2.5 tabular-nums"><bdi dir="ltr">{monthText(row.month)}</bdi></td><td className="px-3 py-2.5 tabular-nums">{row.tripCount}</td><td className="px-3 py-2.5">{money(row.income)}</td><td className="px-3 py-2.5">{money(row.expenses)}</td><td className="px-3 py-2.5 font-semibold">{money(row.net)}</td>
        {hasPartner ? <><td className="px-3 py-2.5">{money(row.partnerShare)}</td><td className="px-4 py-2.5">{money(row.companyShare)}</td></> : null}
      </tr>; })}</tbody>
    </table></div>
  </Card>;
}

function Breakdown({ report }: { report: FleetReport }) {
  const total = report.totals.expenses;
  return <div className="grid gap-4 lg:grid-cols-2">
    <Card aria-labelledby="fleet-categories" className="p-4">
      <h2 id="fleet-categories" className="font-bold">المصاريف حسب النوع</h2>
      {report.categories.length ? <ul className="mt-3 space-y-2.5">{report.categories.map((row) => { const share = total > 0 ? Math.max(0, Math.round((row.amount / total) * 100)) : 0; return <li key={row.type}>
        <div className="flex items-baseline justify-between gap-3 text-sm"><span>{row.label} <span className="text-xs text-muted-foreground tabular-nums">({row.count})</span></span><span className="font-semibold">{money(row.amount)} <span className="text-xs font-normal text-muted-foreground tabular-nums">{share}%</span></span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true"><div className="h-full rounded-full bg-primary/70" style={{ width: `${share}%` }} /></div>
      </li>; })}</ul> : <p className="mt-3 text-sm text-muted-foreground">لا توجد مصاريف منفذة بهذه الفترة.</p>}
    </Card>
    <Card aria-labelledby="fleet-drivers" className="p-4">
      <h2 id="fleet-drivers" className="font-bold">السائقون</h2>
      {report.drivers.length ? <table className="mt-3 w-full text-right text-sm"><thead className="text-xs text-muted-foreground"><tr><th className="pb-2 pe-4 font-medium whitespace-nowrap">السائق</th><th className="pb-2 pe-4 font-medium whitespace-nowrap">الرحلات</th><th className="pb-2 font-medium whitespace-nowrap">السيارات</th></tr></thead>
        <tbody>{report.drivers.map((row) => <tr key={row.name} className="border-t border-border/20"><td className="whitespace-nowrap py-2 pe-4">{row.name}</td><td className="py-2 pe-4 tabular-nums">{row.tripCount}</td><td className="py-2 text-xs text-muted-foreground">{row.vehicles.join("، ")}</td></tr>)}</tbody></table>
        : <p className="mt-3 text-sm text-muted-foreground">لا توجد رحلات بهذه الفترة.</p>}
    </Card>
  </div>;
}

function Logs({ report }: { report: FleetReport }) {
  const [log, setLog] = useState<"trips" | "expenses">("trips");
  const [limit, setLimit] = useState(LOG_PAGE);
  const rows = log === "trips" ? report.trips : report.expenses;
  const pick = (next: "trips" | "expenses") => { setLog(next); setLimit(LOG_PAGE); };
  return <Card aria-labelledby="fleet-logs">
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
      <h2 id="fleet-logs" className="font-bold">السجل</h2>
      <div className="inline-flex rounded-xl border border-border/60 bg-muted/40 p-0.5">
        {([["trips", `الرحلات (${report.trips.length})`], ["expenses", `المصاريف (${report.expenses.length})`]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={log === value} onClick={() => pick(value)}
          className={`h-8 rounded-[10px] px-3 text-sm tabular-nums transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.97] ${log === value ? "bg-card font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>{label}</button>)}
      </div>
    </header>
    {!rows.length ? <p className="px-4 py-10 text-center text-sm text-muted-foreground">{log === "trips" ? "لا توجد رحلات بهذه الفترة." : "لا توجد مصاريف بهذه الفترة."}</p> : <div className="mt-3 overflow-x-auto">
      {log === "trips" ? <table className="w-full min-w-[720px] text-right text-sm">
        <thead className="border-y border-border/40 bg-muted/30 text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 font-medium whitespace-nowrap">التاريخ</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">السيارة</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الرقم</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">الزبون</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">السائق</th><th className="px-4 py-2.5 font-medium whitespace-nowrap">الأجرة</th></tr></thead>
        <tbody>{report.trips.slice(0, limit).map((row, index) => <tr key={`${row.source}-${row.bookingId}-${row.vehicleId}-${index}`} className="border-b border-border/20 last:border-b-0">
          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums"><bdi dir="ltr">{row.date?.slice(0, 10) ?? "—"}</bdi></td><td className="px-3 py-2.5">{row.vehicleName}</td>
          <td className="px-3 py-2.5">{row.source === "trip" ? <span className="tabular-nums">{row.number}</span> : <Link href={`/admin/bookings/${row.source}/${row.bookingId}`} className="tabular-nums underline-offset-4 hover:text-primary hover:underline">{row.number}</Link>} <span className="text-xs text-muted-foreground">{SOURCE_LABEL[row.source]}{row.tripCount > 1 ? ` · ${row.tripCount} رحلات` : ""}</span></td>
          <td className="px-3 py-2.5">{row.customer || "—"}</td><td className="px-3 py-2.5">{row.driver || "—"}</td><td className="px-4 py-2.5">{row.fee == null ? <span className="text-xs text-amber-800 dark:text-amber-300">أجرة كلية لعدة سيارات</span> : money(row.fee)}</td>
        </tr>)}</tbody>
      </table> : <table className="w-full min-w-[720px] text-right text-sm">
        <thead className="border-y border-border/40 bg-muted/30 text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 font-medium whitespace-nowrap">التاريخ</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">السيارة</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">النوع</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">ملاحظة</th><th className="px-3 py-2.5 font-medium whitespace-nowrap">المبلغ</th><th className="px-4 py-2.5 font-medium whitespace-nowrap">الحالة</th></tr></thead>
        <tbody>{report.expenses.slice(0, limit).map((row, index) => <tr key={`${row.vehicleId}-${row.date}-${index}`} className={`border-b border-border/20 last:border-b-0 ${row.counted ? "" : "text-muted-foreground"}`}>
          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums"><bdi dir="ltr">{row.date.slice(0, 10)}</bdi></td><td className="px-3 py-2.5">{row.vehicleName}</td><td className="px-3 py-2.5">{row.type}</td>
          <td className="max-w-[16rem] px-3 py-2.5"><span className="line-clamp-2 break-words">{row.description || row.bookingNo || "—"}</span></td><td className="px-3 py-2.5">{money(row.amount)}</td>
          <td className="px-4 py-2.5 text-xs">{row.counted ? "محسوب" : `${EXPENSE_STATUS[row.status] ?? row.status} — غير محسوب`}</td>
        </tr>)}</tbody>
      </table>}
      {rows.length > limit ? <div className="border-t border-border/30 p-3 text-center"><Button variant="ghost" size="sm" onClick={() => setLimit(rows.length)}>عرض الكل ({rows.length})</Button></div> : null}
    </div>}
  </Card>;
}

export default function VehicleFleetReport() {
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const thisMonth = baghdadMonth();
  const period = useMemo(() => readPeriod(search, thisMonth), [search, thisMonth]);
  const [rangeMode, setRangeMode] = useState(period.mode === "range");
  const shown: Period = rangeMode && period.mode !== "range" ? { ...period, mode: "range" } : period;
  const [logs, setLogs] = useState<boolean | null>(null);
  const withLogs = logs ?? period.from === period.to;
  // Short by default: the overall summary; the rest opens on request and is remembered.
  const [showDetails, setShowDetails] = useState(false);
  useEffect(() => { try { setShowDetails(window.localStorage.getItem(DETAILS_KEY) === "1"); } catch { /* private mode: stay short */ } }, []);
  const toggleDetails = () => setShowDetails((current) => { const next = !current; try { window.localStorage.setItem(DETAILS_KEY, next ? "1" : "0"); } catch { /* not remembered */ } return next; });
  const { print } = usePrint();
  const report = useQuery<FleetReport & { generatedAt: string }>({
    queryKey: ["admin", "vehicles", "fleet-report", period.from, period.to],
    queryFn: () => adminFetch(`/admin/enterprise/vehicles/fleet-report?${new URLSearchParams({ from: period.from, to: period.to })}`),
    placeholderData: (previous) => previous,
    staleTime: 15_000,
  });
  const change = (next: Period) => {
    setRangeMode(next.mode === "range");
    if (next.from === period.from && next.to === period.to) return;
    setLocation(`${location}?${new URLSearchParams({ from: next.from, to: next.to })}`, { replace: true });
  };
  const data = report.data;
  const periodText = period.from === period.to ? monthText(period.from) : `${monthText(period.from)} — ${monthText(period.to)}`;
  const stale = Boolean(data && (data.from !== period.from || data.to !== period.to));
  const printReport = () => {
    if (!data || stale) return;
    print({
      documentLabel: `تقرير المركبات — ${periodText}`,
      defaultFormat: showDetails ? "a4" : "a5",
      formats: [
        { id: "a5", buildHtml: () => buildFleetSummaryReceiptHtml(data, "a5"), sublabel: "الملخص + صورة واتساب", imageName: `ملخص أرباح السيارات ${data.from === data.to ? data.from : `${data.from} - ${data.to}`}` },
        { id: "a4", buildHtml: () => buildFleetReportHtml(data, { details: withLogs }), sublabel: withLogs ? "التقرير الكامل + السجلات" : "التقرير الكامل" },
        { id: "thermal80", buildHtml: () => buildFleetSummaryReceiptHtml(data, "80mm"), sublabel: "ملخص حراري" },
      ],
    });
  };

  return <div dir="rtl" className="mx-auto max-w-6xl space-y-5 p-4 lg:p-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <Button variant="ghost" size="sm" className="-ms-2 mb-0.5 h-7 gap-1 px-2 text-muted-foreground" onClick={() => setLocation("/admin/vehicles")}><ArrowRight className="h-4 w-4" />المركبات</Button>
        <h1 className="text-2xl font-bold">تقرير المركبات</h1>
        <p className="mt-1 text-sm text-muted-foreground">ربح كل السيارات للفترة <bdi dir="ltr" className="tabular-nums">{periodText}</bdi>.</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {showDetails ? <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={withLogs} onChange={(event) => setLogs(event.target.checked)} className="h-4 w-4 accent-primary" />التقرير الكامل مع السجلات</label> : null}
        <Button className="gap-2" disabled={!data || stale || report.isFetching} onClick={printReport}>{report.isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}طباعة</Button>
      </div>
    </header>

    <PeriodPicker key={shown.mode} period={shown} thisMonth={thisMonth} onChange={change} />

    {report.isError ? <Card className="p-4"><p role="alert" className="text-sm text-destructive">تعذر تجهيز تقرير المركبات: {apiErrorMessage(report.error)}</p><Button variant="outline" className="mt-3" onClick={() => void report.refetch()}>إعادة المحاولة</Button></Card> : null}
    {!data ? (report.isLoading ? <Card className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جاري تجهيز التقرير…</Card> : null) : <>
      {stale && report.isError ? <p className="text-xs text-muted-foreground">المعروض أدناه للفترة السابقة <bdi dir="ltr">{data.from === data.to ? monthText(data.from) : `${monthText(data.from)} — ${monthText(data.to)}`}</bdi>.</p> : null}
      <ProfitSummary report={data} busy={report.isFetching} />
      {!data.vehicles.length ? <Card className="p-8 text-center"><Car className="mx-auto h-8 w-8 text-muted-foreground" /><p className="mt-3 text-sm text-muted-foreground">لا توجد سيارات بعد.</p><Link href="/admin/vehicles" className="mt-3 inline-flex h-9 items-center rounded-md border border-border/50 px-3 text-sm hover:border-primary/50">إضافة سيارة من صفحة المركبات</Link></Card> : <>
        <Button variant="outline" className="w-full gap-2 sm:w-auto" aria-expanded={showDetails} aria-controls={showDetails ? "fleet-details" : undefined} onClick={toggleDetails}>
          {showDetails ? "إخفاء التفاصيل" : "عرض التفاصيل"}<span className="text-xs font-normal text-muted-foreground">كل سيارة، الأشهر، المصاريف، السائقين</span>
          <ChevronDown className={`h-4 w-4 transition-transform duration-200 ease-out motion-reduce:transition-none ${showDetails ? "rotate-180" : ""}`} />
        </Button>
        {showDetails ? <div id="fleet-details" className={`space-y-5 transition-opacity duration-150 ${report.isFetching ? "opacity-70" : ""}`}>
          <VehicleRows report={data} />
          {activeMonths(data.monthly).length > 1 ? <MonthlyTable report={data} /> : null}
          <Breakdown report={data} />
          <Logs key={`${data.from}-${data.to}`} report={data} />
        </div> : null}
      </>}
    </>}
  </div>;
}
