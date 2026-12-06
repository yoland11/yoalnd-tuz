import { useEffect, useState, type ReactNode } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { AlertTriangle, Printer, ShieldCheck } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { usePrint } from "@/components/print/print-provider";
import { useToast } from "@/hooks/use-toast";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { logoSrc, usePublicSettings } from "@/lib/public-settings";
import type { AccountingBooks } from "@/server/accounting-books";
import { adminFetch, apiErrorMessage } from "./_lib";
import { financialSourceHref } from "./accounting-reference-details";
import { AccountingChartControls } from "./accounting-chart-controls";
import { GuillocheSeal, InkSheet, inkStyle, type Ink } from "./accounting-dinar";
import { buildAccountingSummaryHtml, changeLabel, groupDigits, isNegativeAmount, isZeroAmount, monthLabel, periodChange } from "./accounting-dinar-print";

export type BooksView = "overview" | "accounts" | "journal" | "ledger" | "trial" | "statements" | "departments" | "controls";

type Overview = NonNullable<AccountingBooks["overview"]>;

const departmentNames: Record<string, string> = {
  general: "الإدارة العامة", store: "المتجر", sales: "المبيعات", koshas: "الكوشات", kosha: "الكوشات",
  photography: "التصوير", audio: "الصوتيات والديجي", sound: "الصوتيات", gifts: "الهدايا", albums: "الألبومات",
  graduation: "التخرج", research: "البحوث", rental: "التأجير", transportation: "النقل", vehicles: "المركبات",
  hr: "الموظفون", inventory: "المخزون", penalties: "الغرامات والتلفيات",
};
const accountTypes: Record<string, string> = { asset: "الأصول", contra_asset: "مقابل الأصول", liability: "الالتزامات", equity: "حقوق الملكية", revenue: "الإيرادات", expense: "المصاريف" };
const issues = {
  "unbalanced": { label: "قيود غير متوازنة أو غير صالحة", severity: "عالية", action: "راجع طرفي القيد قبل اعتماد التقارير." },
  "missing-journal": { label: "حركات منفّذة بلا قيد", severity: "عالية", action: "طابق المستند مع حساباته وحدّد قيد التسوية المعتمد." },
  "missing-source": { label: "حركات بلا مرجع مصدر", severity: "مراجعة", action: "تحقق من المستند الأصلي أو دوّن سبب غياب المرجع." },
  "duplicate-source": { label: "مراجع متكررة تحتاج مراجعة", severity: "مراجعة", action: "قارن المستند والمبلغ والمرحلة قبل تحديد التكرار." },
} as const;
type Issue = keyof typeof issues;

function formatBookMoney(value: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return value;
  const [, sign, whole, fractional = ""] = match;
  return `${sign}${BigInt(whole).toLocaleString("en-US")}${fractional ? `.${fractional}` : ""} د.ع`;
}

function Money({ value }: { value?: string | null }) {
  return <bdi className="whitespace-nowrap tabular-nums">{value == null ? "—" : formatBookMoney(value)}</bdi>;
}

/** A ledger amount without the currency, for places where the dinar is already named nearby. */
function Amount({ value }: { value?: string | null }) {
  return <bdi className="whitespace-nowrap tabular-nums">{value == null ? "—" : groupDigits(value)}</bdi>;
}

/** An amount followed by a quiet «د.ع», the way the figures on the overview read. */
function Dinar({ value }: { value?: string | null }) {
  if (value == null) return <bdi>—</bdi>;
  return <bdi className="whitespace-nowrap tabular-nums">{groupDigits(value)}<span className="ms-1 text-[0.8em] font-semibold opacity-70">د.ع</span></bdi>;
}

/** First day of the month that lies `back` months before the month of `date` (YYYY-MM-DD). */
function monthStartBefore(date: string, back: number) {
  const index = Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - back;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

function monthSpan(from: string, to: string) {
  return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
}

function todayBaghdad() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit" }).format();
}

function bookQuery(view: string, params: string) {
  return adminFetch<AccountingBooks>(`/admin/accounting/books?view=${view}&${params}`);
}

function RowTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className="max-w-full overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full min-w-[40rem] text-sm">
        <thead className="bg-muted/70"><tr>{headers.map((header) => <th key={header} scope="col" className="px-3 py-2 text-start font-semibold">{header}</th>)}</tr></thead>
        <tbody className="divide-y divide-border/60 [&_td]:px-3 [&_td]:py-2">{children}</tbody>
      </table>
    </div>
  );
}

function SourceDocument({ item }: { item: { sourceType: string | null; sourceId: string | null; referenceNo: string | null } }) {
  const href = financialSourceHref(item.sourceType, item.sourceId, item.referenceNo);
  const reference = item.referenceNo || item.sourceId;
  if (!href) return <bdi>{reference || "—"}</bdi>;
  return <Link href={href} className="font-medium text-primary hover:underline">{item.referenceNo || "فتح المستند"}</Link>;
}

function ChangeNote({ current, previous }: { current: string; previous: string }) {
  const label = changeLabel(periodChange(current, previous));
  return label ? <><bdi className="tabular-nums">{label}</bdi> عن الفترة السابقة</> : <>لا قيود في الفترة السابقة</>;
}

export function AccountingBooksPanel({ view, onNavigate, canManageChart, printedBy }: { view: BooksView; onNavigate: (view: BooksView) => void; canManageChart: boolean; printedBy: string }) {
  const { toast } = useToast();
  const { print } = usePrint();
  const { data: settings } = usePublicSettings();
  const [from, setFrom] = useState(() => `${todayBaghdad().slice(0, 7)}-01`);
  const [to, setTo] = useState(todayBaghdad);
  const [department, setDepartment] = useState("");
  const [issue, setIssue] = useState<Issue | "">("");
  const [account, setAccount] = useState<number>();
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [view]);
  const valid = !!from && !!to && from <= to;
  const filters = new URLSearchParams({ from, to, ...(department ? { department } : {}) }).toString();
  const overview = useQuery({ queryKey: ["admin", "accounting", "books", "overview", filters], queryFn: () => bookQuery("overview", filters), enabled: valid });
  const trial = useQuery({ queryKey: ["admin", "accounting", "books", "trial", filters], queryFn: () => bookQuery("trial", filters), enabled: valid && ["overview", "accounts", "trial", "ledger"].includes(view) });
  const journal = useQuery({ queryKey: ["admin", "accounting", "books", "journal", filters, page, issue], queryFn: () => bookQuery("journal", `${filters}&page=${page}${issue ? `&issue=${issue}` : ""}`), enabled: valid && ["journal", "controls"].includes(view) });
  const recent = useQuery({ queryKey: ["admin", "accounting", "books", "recent", filters], queryFn: () => bookQuery("journal", `${filters}&page=1&limit=5`), enabled: valid && view === "overview" });
  const ledger = useQuery({ queryKey: ["admin", "accounting", "books", "ledger", filters, page, account], queryFn: () => bookQuery("ledger", `${filters}&page=${page}&account=${account}`), enabled: valid && view === "ledger" && !!account });
  const data = overview.data?.overview;
  const balances = trial.data?.trial;
  const entries = journal.data?.journal;
  const movements = ledger.data?.ledger;
  const departmentLabel = departmentNames[department] ?? (department || "جميع الأقسام");

  function focusIssue(selected: Issue) {
    setIssue(selected);
    setPage(1);
    onNavigate("controls");
  }

  function openAccount(id: number) {
    setAccount(id);
    setPage(1);
    onNavigate("ledger");
  }

  function printSummary() {
    if (!data) return;
    const totals = balances?.totals ?? null;
    print({
      documentLabel: `ملخص الحسابات ${from} — ${to}`,
      formats: [{
        id: "a4",
        sublabel: "ملخص الفترة",
        buildHtml: () => buildAccountingSummaryHtml({
          overview: data, trial: totals, from, to, departmentLabel,
          companyName: settings?.site_name ?? "مجموعة علي جان نهاد", logoUrl: logoSrc(settings), printedBy,
        }),
      }],
    });
  }

  async function exportTrial(mode: "download" | "print") {
    if (!balances) return;
    type Row = typeof balances.rows[number];
    const columns: ReportColumn<Row>[] = [
      { key: "code", header: "الرمز", width: 10, kind: "code" },
      { key: "name", header: "الحساب", width: 22 },
      ...([["opening", "الافتتاح"], ["debit", "مدين الفترة"], ["credit", "دائن الفترة"], ["closing", "الختام"]] as const).map(([key, header]) => ({ key, header, width: 17, value: (row: Row) => formatBookMoney(row[key]) })),
    ];
    try {
      await exportReport({
        columns, rows: balances.rows, filename: `ajn-trial-${from}-${to}.pdf`, mode,
        options: {
          title: "ميزان المراجعة الدفتري", orientation: "landscape", dateRange: { from, to },
          meta: [{ label: "القسم", value: departmentLabel }],
          summary: [{ label: "فرق مدين ودائن الفترة", value: formatBookMoney(balances.totals.difference) }],
          footerNote: "من القيود المرحّلة. الإشارة السالبة في الرصيد تعني دائناً. تعتمد القوائم الرسمية بعد المصالحة.",
        },
      });
    } catch (cause) {
      toast({ title: apiErrorMessage(cause, "تعذّر تصدير ميزان المراجعة."), variant: "destructive" });
    }
  }

  // On the overview the trial balance only feeds the seal, so its failure is shown there, not over the whole page.
  const trialBlocks = ["accounts", "trial", "ledger"].includes(view);
  const currentError = overview.error || (trialBlocks && trial.error)
    || (["journal", "controls"].includes(view) && journal.error) || (view === "ledger" && ledger.error);
  const loading = overview.isLoading || (trialBlocks && trial.isLoading)
    || (["journal", "controls"].includes(view) && journal.isLoading) || (view === "ledger" && ledger.isLoading);
  const totals = [
    ["قيود غير متوازنة أو غير صالحة", data?.unbalanced ?? 0, "unbalanced"],
    ["حركات منفّذة بلا قيد", data?.missingJournal ?? 0, "missing-journal"],
    ["حركات بلا مرجع مصدر", data?.missingSource ?? 0, "missing-source"],
    ["مراجع متكررة مرشّحة للمراجعة", data?.duplicateSource ?? 0, "duplicate-source"],
  ] as const;
  const trialBalanced = balances ? isZeroAmount(balances.totals.difference) : false;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
        <label className="min-w-36 flex-1 text-xs font-semibold text-muted-foreground">من تاريخ<Input type="date" className="mt-1" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} /></label>
        <label className="min-w-36 flex-1 text-xs font-semibold text-muted-foreground">إلى تاريخ<Input type="date" className="mt-1" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} /></label>
        <label className="min-w-40 flex-1 text-xs font-semibold text-muted-foreground">القسم
          <select className="mt-1 h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground" value={department} onChange={(event) => { setDepartment(event.target.value); setPage(1); }}>
            <option value="">جميع الأقسام</option>
            {(data?.departments ?? (department ? [department] : [])).map((key) => <option key={key} value={key}>{departmentNames[key] ?? key}</option>)}
          </select>
        </label>
        {view === "overview" && <Button type="button" variant="outline" className="max-sm:w-full" disabled={!data || trial.isLoading} onClick={printSummary}><Printer />طباعة ملخص الفترة</Button>}
      </div>
      {!valid ? <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-destructive">اختر بداية ونهاية صحيحتين للفترة.</p>
        : currentError ? <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-destructive">{apiErrorMessage(currentError, "تعذّرت قراءة الدفاتر المحاسبية.")}</p>
        : loading ? <OverviewSkeleton />
        : <>
          {(view === "statements" || view === "departments") && data && <div className="rounded-lg border border-status-warning/35 bg-status-warning/5 px-3 py-2 text-sm">
            الأرقام التالية تخص القيود المرحّلة. تحتاج التغطية التاريخية، والأرصدة الافتتاحية والاعتراف بالإيراد، إلى مطابقة قبل اعتماد القوائم الرسمية.
            {data.firstPosted && <span className="ms-2 text-muted-foreground">أقدم حركة منفّذة في الدفتر <bdi>{data.firstPosted}</bdi></span>}
          </div>}
          {view === "overview" && data && <OverviewBoard data={data} trial={trial} recent={recent} onIssue={focusIssue} onNavigate={onNavigate}
            onWiden={monthSpan(from, to) < 6 ? () => { setFrom(monthStartBefore(to, 5)); setPage(1); } : undefined} />}
          {view === "statements" && data && <div className="grid gap-3 md:grid-cols-2">
            <InkSheet ink="navy" className="p-4">
              <h2 className="mb-3 font-bold">أرصدة الميزانية من القيود حتى نهاية الفترة</h2>
              <dl className="divide-y divide-border text-sm">
                {([["الأصول", data.assets, "teal"], ["الالتزامات", data.liabilities, "plum"], ["حسابات حقوق الملكية", data.equity, "navy"]] as const).map(([label, value, ink]) => <div key={label} className="flex items-baseline justify-between gap-3 py-2" style={inkStyle(ink)}><dt>{label}</dt><dd className="ajn-ink font-bold"><Money value={value} /></dd></div>)}
              </dl>
              <p className="mt-2 text-xs text-muted-foreground">حسابات الملكية الظاهرة هي القيود المسجلة على حساباتها. نتيجة الفترة معروضة في قسم مستقل.</p>
            </InkSheet>
            <InkSheet ink="teal" className="p-4">
              <h2 className="mb-3 font-bold">نتيجة دفترية ومقارنة بالفترة السابقة</h2>
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-muted-foreground"><th scope="col" className="pb-1 text-start font-semibold"><span className="sr-only">البند</span></th><th scope="col" className="pb-1 text-end font-semibold">الفترة</th><th scope="col" className="pb-1 text-end font-semibold">السابقة</th></tr></thead>
                <tbody className="divide-y divide-border">
                  {([["الإيراد", data.revenue, data.previousRevenue, "teal"], ["المصاريف", data.expenses, data.previousExpenses, "brown"], ["النتيجة", data.result, data.previousResult, "navy"]] as const).map(([label, value, previous, ink]) => <tr key={label} style={inkStyle(ink)}><th scope="row" className="py-2 text-start font-semibold">{label}</th><td className="ajn-ink py-2 text-end font-bold"><Money value={value} /></td><td className="py-2 text-end text-muted-foreground"><Money value={previous} /></td></tr>)}
                </tbody>
              </table>
              <p className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-border pt-2 text-sm">صافي حركة حساب الصندوق <strong><Money value={data.cashMovement} /></strong></p>
            </InkSheet>
          </div>}
          {view === "departments" && data && <RowTable headers={["القسم", "الإيراد الدفتري", "المصاريف الدفترية", "نتيجة القيود", "التفاصيل"]}>
            {data.departmentResults.map((row) => <tr key={row.key}><td>{departmentNames[row.key] ?? row.key}</td><td><Money value={row.revenue} /></td><td><Money value={row.expenses} /></td><td><Money value={row.result} /></td><td><Button variant="ghost" onClick={() => { setDepartment(row.key); setIssue(""); setPage(1); onNavigate("journal"); }}>فتح القيود</Button></td></tr>)}
            {!data.departmentResults.length && <tr><td colSpan={5}>لا توجد قيود للقسم في الفترة المختارة.</td></tr>}
          </RowTable>}
          {view === "accounts" && balances && <>
            <p className="text-sm text-muted-foreground">الافتتاح والختام يعرضان صافي المدين. الإشارة السالبة تعني رصيداً دائناً.</p>
            <AccountingChartControls canManage={canManageChart} balances={balances.rows} formatMoney={formatBookMoney} onOpenLedger={openAccount} />
          </>}
          {view === "trial" && balances && <>
            <InkSheet ink={trialBalanced ? "teal" : "brown"} className="p-4">
              <div className="flex flex-wrap items-center gap-4">
                <GuillocheSeal balanced={trialBalanced} size={76} />
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="ajn-ink text-base font-bold">{trialBalanced ? "متوازن: مدين الفترة يساوي دائنها" : "غير متوازن: مدين الفترة لا يساوي دائنها"}</p>
                  <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    <div className="flex gap-2"><dt className="text-muted-foreground">مدين الفترة</dt><dd className="font-semibold"><Money value={balances.totals.debit} /></dd></div>
                    <div className="flex gap-2"><dt className="text-muted-foreground">دائن الفترة</dt><dd className="font-semibold"><Money value={balances.totals.credit} /></dd></div>
                    <div className="flex gap-2"><dt className="text-muted-foreground">فرق مدين ودائن الفترة</dt><dd className="ajn-ink font-bold"><Money value={balances.totals.difference} /></dd></div>
                  </dl>
                  <p className="text-xs text-muted-foreground">الافتتاح والختام يعرضان صافي المدين. الإشارة السالبة تعني رصيداً دائناً.</p>
                </div>
                <div className="flex gap-2 max-sm:w-full"><Button variant="outline" size="sm" className="max-sm:flex-1" onClick={() => void exportTrial("download")}>تنزيل PDF</Button><Button variant="outline" size="sm" className="max-sm:flex-1" onClick={() => void exportTrial("print")}>طباعة A4</Button></div>
              </div>
            </InkSheet>
            <RowTable headers={["الرمز", "الحساب", "النوع والحالة", "الافتتاح", "مدين الفترة", "دائن الفترة", "الختام"]}>
              {balances.rows.map((row) => <tr key={row.id}><td><bdi>{row.code}</bdi></td><td><Button variant="ghost" className="h-auto whitespace-normal p-0 text-start text-primary" onClick={() => openAccount(row.id)}>{row.name}</Button></td><td>{accountTypes[row.type] ?? row.type} · {row.active ? "نشط" : "غير نشط"}</td><td><Money value={row.opening} /></td><td><Money value={row.debit} /></td><td><Money value={row.credit} /></td><td><Money value={row.closing} /></td></tr>)}
              <tr className="bg-muted/50 font-semibold"><td colSpan={3}>الإجمالي</td><td><Money value={balances.totals.opening} /></td><td><Money value={balances.totals.debit} /></td><td><Money value={balances.totals.credit} /></td><td><Money value={balances.totals.closing} /></td></tr>
            </RowTable>
          </>}
          {view === "ledger" && balances && <>
            <label className="text-sm font-semibold">الحساب <select className="ms-1 rounded-md border border-input bg-card p-2" value={account ?? ""} onChange={(event) => { setAccount(Number(event.target.value) || undefined); setPage(1); }}>
              <option value="">اختر الحساب</option>{balances.rows.map((row) => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
            </select></label>
            {movements && <>
              <p className="text-sm">افتتاح الفترة <Money value={movements.opening} /> · ختام الفترة <Money value={movements.closing} /> · الرصيد الجاري صافي المدين</p>
              <RowTable headers={["التاريخ", "القيد", "المستند", "بيان", "مدين", "دائن", "الرصيد الجاري"]}>
                {movements.rows.map((row) => <tr key={row.id}><td><bdi>{row.date}</bdi></td><td><bdi>{row.number}</bdi></td><td><SourceDocument item={row} /></td><td>{row.description}</td><td><Money value={row.debit} /></td><td><Money value={row.credit} /></td><td><Money value={row.balance} /></td></tr>)}
                {!movements.rows.length && <tr><td colSpan={7}>لا توجد حركات في هذه الصفحة.</td></tr>}
              </RowTable>
              <Pager page={page} total={movements.total} onChange={setPage} />
            </>}
          </>}
          {view === "controls" && data && <div className="grid gap-2 sm:grid-cols-2">
            {totals.map(([label, count, id]) => <div key={id} className="rounded-xl border border-border bg-card p-3"><Button size="sm" variant="outline" onClick={() => focusIssue(id)}>{label} · {count}</Button>
              <p className="mt-2 text-sm text-muted-foreground">{issues[id].severity} · {issues[id].action}</p></div>)}
            <div className="rounded-xl border border-border bg-card p-3 text-sm">فرق رصيد الصندوق المسجل عن افتتاحه وحركات حسابه <strong><Money value={data.cashDifference} /></strong><p className="mt-1 text-muted-foreground">فحص عام للرصد الحالي. طابق الحساب 1000 مع سجل الصندوق قبل أي تسوية.</p></div>
          </div>}
          {(view === "journal" || view === "controls") && entries && <>
            <label className="text-sm font-medium">نوع المراجعة <select className="ms-1 rounded-md border border-input bg-card p-2" value={issue} onChange={(event) => { setIssue(event.target.value as Issue | ""); setPage(1); }}><option value="">كل الحركات المنفّذة</option>{Object.entries(issues).map(([id, detail]) => <option key={id} value={id}>{detail.label}</option>)}</select></label>
            <div className="space-y-2">{entries.rows.map((row) => <details key={row.id} className="rounded-xl border border-border bg-card px-3 py-2.5">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-sm [&::-webkit-details-marker]:hidden">
                <span className="ajn-ink-dot" style={inkStyle(row.issue ? "brown" : row.reversedId ? "plum" : "teal")} data-shape={row.issue ? "ring" : undefined} aria-hidden="true" />
                <bdi className="font-semibold">{row.number}</bdi><span className="text-muted-foreground" aria-hidden="true">·</span><bdi className="text-muted-foreground">{row.date}</bdi>
                <span className="min-w-0 flex-1">{row.description || (departmentNames[row.department] ?? row.department)}</span>
                {row.issue && <span className="font-semibold text-status-warning">{issues[row.issue as Issue]?.label}</span>}
                <b><Money value={row.debit} /></b>
              </summary>
              <div className="mt-3 space-y-2 border-t border-border pt-3 text-sm">
                <p>المصدر <SourceDocument item={row} />{row.reversedId && <span className="ms-2">عكس الحركة رقم <bdi>{row.reversedId}</bdi></span>}</p>
                <RowTable headers={["رمز الحساب", "الحساب", "مدين", "دائن"]}>
                  {row.lines.map((line) => <tr key={line.id}><td><bdi>{line.code}</bdi></td><td>{line.name}{line.side !== "debit" && line.side !== "credit" && <span className="ms-2 text-destructive">طرف غير صالح</span>}</td><td>{line.side === "debit" ? <Money value={line.amount} /> : "—"}</td><td>{line.side === "credit" ? <Money value={line.amount} /> : "—"}</td></tr>)}
                  {!row.lines.length && <tr><td colSpan={4}>الحركة بلا أطراف قيد.</td></tr>}
                  <tr className="bg-muted/50 font-semibold"><td colSpan={2}>الإجمالي</td><td><Money value={row.debit} /></td><td><Money value={row.credit} /></td></tr>
                </RowTable>
              </div>
            </details>)}</div>
            {!entries.rows.length && <p className="text-sm text-muted-foreground">لا توجد حركات تطابق التصفية.</p>}
            <Pager page={page} total={entries.total} onChange={setPage} />
          </>}
        </>}
    </div>
  );
}

function OverviewSkeleton() {
  return <div className="space-y-3" aria-busy="true" aria-label="جاري قراءة الدفاتر">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((key) => <Skeleton key={key} className="h-28 rounded-[10px]" />)}</div>
    <Skeleton className="h-11 rounded-lg" />
    <div className="grid gap-3 lg:grid-cols-2"><Skeleton className="h-64 rounded-[10px]" /><Skeleton className="h-64 rounded-[10px]" /></div>
  </div>;
}

function OverviewBoard({ data, trial, recent, onIssue, onNavigate, onWiden }: {
  data: Overview;
  trial: UseQueryResult<AccountingBooks>;
  recent: UseQueryResult<AccountingBooks>;
  onIssue: (issue: Issue) => void;
  onNavigate: (view: BooksView) => void;
  /** Present when the chosen period is shorter than six months. */
  onWiden?: () => void;
}) {
  const loss = isNegativeAmount(data.result);
  const resultChange = changeLabel(periodChange(data.result, data.previousResult));
  const figures: { ink: Ink; label: string; value: string | null; note: ReactNode }[] = [
    { ink: "teal", label: "الإيراد من القيود", value: data.revenue, note: <ChangeNote current={data.revenue} previous={data.previousRevenue} /> },
    { ink: "brown", label: "المصاريف", value: data.expenses, note: <ChangeNote current={data.expenses} previous={data.previousExpenses} /> },
    { ink: "navy", label: "صافي النتيجة", value: data.result, note: <>{loss ? "خسارة الفترة" : "ربح الفترة"}{resultChange && <> · <bdi className="tabular-nums">{resultChange}</bdi></>}</> },
    { ink: "plum", label: "رصيد الصندوق المسجل الآن", value: data.currentCash, note: <>حركة الفترة <Amount value={data.cashMovement} /></> },
  ];
  type Review = { key: string; label: string; count: number; issue?: Issue; href?: string };
  const urgent: Review[] = [];
  if (data.unbalanced > 0) urgent.push({ key: "unbalanced", label: "قيود غير متوازنة", count: data.unbalanced, issue: "unbalanced" });
  if (data.missingJournal > 0) urgent.push({ key: "missing-journal", label: "حركات منفّذة بلا قيد", count: data.missingJournal, issue: "missing-journal" });
  if (data.pending > 0) urgent.push({ key: "pending", label: "موافقات معلقة", count: data.pending, href: "/admin/approvals" });
  const minor = data.missingSource + data.duplicateSource;
  const classes: { label: string; value: string; ink: Ink }[] = [
    { label: "الأصول", value: data.assets, ink: "teal" },
    { label: "الالتزامات", value: data.liabilities, ink: "plum" },
    { label: "حقوق الملكية", value: data.equity, ink: "navy" },
    { label: "الإيرادات", value: data.revenue, ink: "teal-2" },
    { label: "المصاريف", value: data.expenses, ink: "brown" },
  ];
  const scale = Math.max(0, ...classes.map((row) => Math.abs(Number(row.value)) || 0));
  const trialTotals = trial.data?.trial?.totals;
  const balanced = trialTotals ? isZeroAmount(trialTotals.difference) : false;
  const recentRows = recent.data?.journal?.rows ?? [];
  const months = data.months.map((row) => ({ ...row, chartRevenue: Number(row.revenue), chartExpenses: Number(row.expenses) }));
  // A fixed bar width keeps each month's pair together; maxBarSize alone spreads a few bars across the whole width.
  const barSize = months.length <= 4 ? 24 : months.length <= 8 ? 16 : 10;
  const reviewLink = "rounded-md px-1.5 py-0.5 underline decoration-current/40 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-current";

  return <div className="space-y-4">
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {figures.map((item) => <InkSheet key={item.label} ink={item.ink} as="div" className="px-4 pb-3.5 pt-4">
        <p className="text-sm font-semibold text-muted-foreground">{item.label}</p>
        <p className="ajn-ink-figure mt-1"><Amount value={item.value} /><span className="ms-1.5 text-sm font-semibold opacity-75">د.ع</span></p>
        <p className="mt-1 text-xs text-muted-foreground">{item.note}</p>
      </InkSheet>)}
    </div>

    <div className="ajn-review-line flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 text-sm font-semibold" data-clear={urgent.length ? "false" : "true"} role="status">
      {urgent.length ? <>
        <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>راجع قبل إقفال الفترة:</span>
        {urgent.map((item) => item.href
          ? <Link key={item.key} href={item.href} className={reviewLink}>{item.label} <bdi>{item.count}</bdi></Link>
          : <button key={item.key} type="button" onClick={() => item.issue && onIssue(item.issue)} className={reviewLink}>{item.label} <bdi>{item.count}</bdi></button>)}
      </> : <>
        <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>لا قيود غير متوازنة ولا حركات بلا قيد ولا موافقات معلقة في هذه الفترة.</span>
      </>}
      {minor > 0 && <button type="button" onClick={() => onNavigate("controls")} className="ms-auto rounded-md px-1.5 py-0.5 text-xs text-muted-foreground underline decoration-current/40 underline-offset-4 hover:text-foreground">مراجع ناقصة أو مكررة <bdi>{minor}</bdi></button>}
    </div>

    <div className="grid gap-4 lg:grid-cols-2">
      <InkSheet ink="teal" className="p-4" labelledBy="ajn-classes-title">
        <h2 id="ajn-classes-title" className="text-base font-bold">أرصدة فئات الحسابات</h2>
        <p className="mt-0.5 text-xs text-muted-foreground text-pretty">على مقياس واحد: الأرصدة حتى نهاية الفترة، والإيرادات والمصاريف خلالها.</p>
        <ul className="mt-4 space-y-3">
          {classes.map((row) => {
            const size = Math.abs(Number(row.value)) || 0;
            const width = scale > 0 && size > 0 ? Math.max(1.5, (size / scale) * 100) : 0;
            const negative = isNegativeAmount(row.value);
            return <li key={row.label} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3 text-sm" style={inkStyle(row.ink)}>
              <span className="font-semibold">{row.label}</span>
              <span className="ajn-class-track" aria-hidden="true"><i style={{ width: `${width}%` }} data-negative={negative ? "true" : "false"} /></span>
              <b className="ajn-ink text-end"><Amount value={row.value} />{negative && <span className="sr-only"> (رصيد معاكس)</span>}</b>
            </li>;
          })}
        </ul>
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-3 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">ذمم الزبائن في الدفتر</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.receivables} /></dd></div>
          <div><dt className="text-xs text-muted-foreground">السلف في الدفتر</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.advances} /></dd></div>
          <div><dt className="text-xs text-muted-foreground">باقي فواتير الموردين حالياً</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.purchaseInvoicePayables} /></dd></div>
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">رصيد الصندوق المسجل وباقي فواتير الموردين لقطتان حاليتان لكل الأقسام. باقي الفواتير يعرض ذمم الشراء المسجلة على الفواتير.</p>
      </InkSheet>

      <InkSheet ink={trialTotals && !balanced ? "brown" : "teal"} className="p-4" labelledBy="ajn-seal-title">
        <h2 id="ajn-seal-title" className="text-base font-bold">ميزان المراجعة</h2>
        {trial.isLoading ? <Skeleton className="mt-3 h-24 rounded-lg" />
          : trial.error ? <p role="alert" className="mt-3 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{apiErrorMessage(trial.error, "تعذّرت قراءة ميزان المراجعة.")}</p>
          : trialTotals && <div className="mt-3 flex items-center gap-4">
            <GuillocheSeal balanced={balanced} />
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-semibold text-muted-foreground">{balanced ? "مدين الفترة يساوي دائنها" : "مدين الفترة لا يساوي دائنها"}</p>
              <p className="text-2xl font-bold"><Amount value={trialTotals.debit} /><span className="ms-1.5 text-sm font-semibold text-muted-foreground">د.ع</span></p>
              <p className="ajn-ink font-bold">{balanced ? "متوازن" : <>غير متوازن · الفرق <Dinar value={trialTotals.difference} /></>}</p>
              <button type="button" onClick={() => onNavigate("trial")} className="text-xs font-semibold text-primary underline decoration-current/30 underline-offset-4 hover:decoration-current">فتح ميزان المراجعة</button>
            </div>
          </div>}
        <div className="mt-5 flex items-baseline justify-between gap-2">
          <h3 className="text-sm font-bold">آخر القيود</h3>
          <button type="button" onClick={() => onNavigate("journal")} className="text-xs font-semibold text-primary underline decoration-current/30 underline-offset-4 hover:decoration-current">كل القيود</button>
        </div>
        {recent.isLoading ? <Skeleton className="mt-2 h-28 rounded-lg" />
          : recent.error ? <p role="alert" className="mt-2 rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{apiErrorMessage(recent.error, "تعذّرت قراءة آخر القيود.")}</p>
          : recentRows.length ? <ol className="mt-1 divide-y divide-border">
            {recentRows.map((row) => <li key={row.id} className="flex items-center gap-2 py-2 text-sm">
              <span className="ajn-ink-dot" style={inkStyle(row.issue ? "brown" : row.reversedId ? "plum" : "teal")} data-shape={row.issue ? "ring" : undefined} aria-hidden="true" />
              <bdi className="shrink-0 text-xs text-muted-foreground">{row.number}</bdi>
              <span className="min-w-0 flex-1 truncate">{row.description || (departmentNames[row.department] ?? row.department)}</span>
              {row.issue && <span className="shrink-0 text-xs font-semibold text-status-warning">{issues[row.issue as Issue]?.label ?? "للمراجعة"}</span>}
              <b className="shrink-0"><Amount value={row.debit} /></b>
            </li>)}
          </ol>
          : <p className="mt-2 text-sm text-muted-foreground">لا توجد قيود منفّذة في الفترة المختارة.</p>}
      </InkSheet>
    </div>

    <InkSheet ink="navy" className="p-4" labelledBy="ajn-months-title">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="ajn-months-title" className="text-base font-bold">الإيراد والمصاريف شهرياً بحسب القيود</h2>
        <p className="flex items-center gap-4 text-xs font-semibold text-muted-foreground">
          <span className="flex items-center gap-1.5" style={inkStyle("teal")}><span className="ajn-ink-dot" aria-hidden="true" />الإيراد</span>
          <span className="flex items-center gap-1.5" style={inkStyle("brown")}><span className="ajn-ink-dot" aria-hidden="true" />المصاريف</span>
        </p>
      </div>
      {months.length > 1 ? <div className="mt-3 h-56 min-w-0" dir="ltr">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={months} barGap={4} barSize={barSize}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="key" fontSize={11} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tick={{ fill: "hsl(var(--muted-foreground))" }} tickFormatter={(key: string) => monthLabel(key, false)} />
            <YAxis fontSize={11} tickLine={false} axisLine={false} width={52} tick={{ fill: "hsl(var(--muted-foreground))" }} tickFormatter={(value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value)} />
            <Tooltip cursor={{ fill: "hsl(var(--muted))" }} labelFormatter={(key) => monthLabel(String(key))} formatter={(_value, name, item) => [formatBookMoney(name === "الإيراد" ? item.payload.revenue : item.payload.expenses), name]} />
            <Bar dataKey="chartRevenue" name="الإيراد" fill="hsl(var(--ink-teal))" radius={[3, 3, 0, 0]} />
            <Bar dataKey="chartExpenses" name="المصاريف" fill="hsl(var(--ink-brown))" radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div> : <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-3 py-4 text-sm">
        <p className="min-w-0 flex-1 text-muted-foreground text-pretty">
          {months.length ? <>قيود الفترة كلها في {monthLabel(months[0].key)}، وأرقامها في البطاقات أعلاه. يقارن الرسم بين شهرين أو أكثر.</> : "لا توجد قيود للرسم في الفترة المختارة."}
        </p>
        {onWiden && <Button type="button" variant="outline" size="sm" className="max-sm:w-full" onClick={onWiden}>عرض آخر ستة أشهر</Button>}
      </div>}
    </InkSheet>

    <p className="text-xs leading-6 text-muted-foreground">
      الأرقام أعلاه تخص القيود المرحّلة. تحتاج التغطية التاريخية، والأرصدة الافتتاحية والاعتراف بالإيراد، إلى مطابقة قبل اعتماد القوائم الرسمية.
      {data.firstPosted && <> أقدم حركة منفّذة في الدفتر <bdi>{data.firstPosted}</bdi>.</>}
    </p>
  </div>;
}

function Pager({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <Button variant="outline" size="sm" disabled={page === 1} onClick={() => onChange(page - 1)}>السابق</Button>
    <span>صفحة {page} من {Math.max(1, Math.ceil(total / 25))} · {total} حركة</span>
    <Button variant="outline" size="sm" disabled={page * 25 >= total} onClick={() => onChange(page + 1)}>التالي</Button>
  </div>;
}
