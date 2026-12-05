import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowDownUp, ChartNoAxesCombined, Landmark, Scale, Wallet } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import type { AccountingBooks } from "@/server/accounting-books";
import { adminFetch, apiErrorMessage } from "./_lib";
import { financialSourceHref } from "./accounting-reference-details";

export type BooksView = "overview" | "accounts" | "journal" | "ledger" | "trial" | "statements" | "departments" | "controls";

const departmentNames: Record<string, string> = {
  general: "الإدارة العامة", store: "المتجر", sales: "المبيعات", koshas: "الكوشات", kosha: "الكوشات",
  photography: "التصوير", audio: "الصوتيات والديجي", sound: "الصوتيات", gifts: "الهدايا", albums: "الألبومات",
  graduation: "التخرج", research: "البحوث", rental: "التأجير", transportation: "النقل", vehicles: "المركبات",
  hr: "الموظفون", inventory: "المخزون", penalties: "الغرامات والتلفيات",
};
const accountTypes: Record<string, string> = { asset: "الأصول", liability: "الالتزامات", equity: "حقوق الملكية", revenue: "الإيرادات", expense: "المصاريف" };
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

function todayBaghdad() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit" }).format();
}

function bookQuery(view: string, params: string) {
  return adminFetch<AccountingBooks>(`/admin/accounting/books?view=${view}&${params}`);
}

function RowTable({ headers, children }: { headers: string[]; children: React.ReactNode }) {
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

export function AccountingBooksPanel({ view, onNavigate }: { view: BooksView; onNavigate: (view: BooksView) => void }) {
  const { toast } = useToast();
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
  const trial = useQuery({ queryKey: ["admin", "accounting", "books", "trial", filters], queryFn: () => bookQuery("trial", filters), enabled: valid && ["accounts", "trial", "ledger"].includes(view) });
  const journal = useQuery({ queryKey: ["admin", "accounting", "books", "journal", filters, page, issue], queryFn: () => bookQuery("journal", `${filters}&page=${page}${issue ? `&issue=${issue}` : ""}`), enabled: valid && ["journal", "controls"].includes(view) });
  const ledger = useQuery({ queryKey: ["admin", "accounting", "books", "ledger", filters, page, account], queryFn: () => bookQuery("ledger", `${filters}&page=${page}&account=${account}`), enabled: valid && view === "ledger" && !!account });
  const data = overview.data?.overview;
  const balances = trial.data?.trial;
  const entries = journal.data?.journal;
  const movements = ledger.data?.ledger;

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
          meta: [{ label: "القسم", value: departmentNames[department] ?? (department || "جميع الأقسام") }],
          summary: [{ label: "فرق مدين ودائن الفترة", value: formatBookMoney(balances.totals.difference) }],
          footerNote: "من القيود المرحّلة. الإشارة السالبة في الرصيد تعني دائناً. تعتمد القوائم الرسمية بعد المصالحة.",
        },
      });
    } catch (cause) {
      toast({ title: apiErrorMessage(cause, "تعذّر تصدير ميزان المراجعة."), variant: "destructive" });
    }
  }

  const currentError = overview.error || (["accounts", "trial", "ledger"].includes(view) && trial.error)
    || (["journal", "controls"].includes(view) && journal.error) || (view === "ledger" && ledger.error);
  const loading = overview.isLoading || (["accounts", "trial", "ledger"].includes(view) && trial.isLoading)
    || (["journal", "controls"].includes(view) && journal.isLoading) || (view === "ledger" && ledger.isLoading);
  const totals = [
    ["قيود غير متوازنة أو غير صالحة", data?.unbalanced ?? 0, "unbalanced"],
    ["حركات منفّذة بلا قيد", data?.missingJournal ?? 0, "missing-journal"],
    ["حركات بلا مرجع مصدر", data?.missingSource ?? 0, "missing-source"],
    ["مراجع متكررة مرشّحة للمراجعة", data?.duplicateSource ?? 0, "duplicate-source"],
  ] as const;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
        <label className="min-w-36 flex-1 text-xs font-medium">من تاريخ<Input type="date" className="mt-1" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} /></label>
        <label className="min-w-36 flex-1 text-xs font-medium">إلى تاريخ<Input type="date" className="mt-1" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} /></label>
        <label className="min-w-40 flex-1 text-xs font-medium">القسم
          <select className="mt-1 h-10 w-full rounded-md border border-input bg-background px-2 text-sm" value={department} onChange={(event) => { setDepartment(event.target.value); setPage(1); }}>
            <option value="">جميع الأقسام</option>
            {(data?.departments ?? (department ? [department] : [])).map((key) => <option key={key} value={key}>{departmentNames[key] ?? key}</option>)}
          </select>
        </label>
      </div>
      {!valid ? <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-destructive">اختر بداية ونهاية صحيحتين للفترة.</p>
        : currentError ? <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-destructive">{apiErrorMessage(currentError, "تعذّرت قراءة الدفاتر المحاسبية.")}</p>
        : loading ? <Skeleton className="h-52 rounded-xl" />
        : <>
          {(view === "overview" || view === "statements" || view === "departments") && data && <div className="rounded-lg border border-status-warning/35 bg-status-warning/5 px-3 py-2 text-sm">
            الأرقام التالية تخص القيود المرحّلة. تحتاج التغطية التاريخية، والأرصدة الافتتاحية والاعتراف بالإيراد، إلى مطابقة قبل اعتماد القوائم الرسمية.
            {data.firstPosted && <span className="ms-2 text-muted-foreground">أقدم حركة منفّذة في الدفتر <bdi>{data.firstPosted}</bdi></span>}
          </div>}
          {view === "overview" && data && <>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {([
                ["الإيراد الدفتري", data.revenue, ChartNoAxesCombined], ["المصاريف الدفترية", data.expenses, ArrowDownUp],
                ["نتيجة القيود", data.result, Scale], ["حركة حساب الصندوق", data.cashMovement, Wallet],
                ["رصيد الصندوق المسجل الآن", data.currentCash, Wallet], ["ذمم الزبائن في الدفتر", data.receivables, Landmark],
                ["السلف في الدفتر", data.advances, Landmark], ["الموافقات المعلقة في الفترة", data.pending, Scale],
                ["باقي فواتير الموردين حالياً", data.purchaseInvoicePayables, Landmark], ["الأصول الدفترية", data.assets, Landmark],
                ["الالتزامات الدفترية", data.liabilities, Scale], ["حسابات حقوق الملكية", data.equity, Scale],
              ] as const).map(([label, value, Icon]) => <div key={label} className="rounded-xl border border-border bg-card p-3 shadow-sm">
                <p className="mb-2 flex items-center gap-2 text-sm text-muted-foreground"><Icon className="h-4 w-4 text-primary" />{label}</p>
                <strong className="text-lg">{typeof value === "number" ? value : <Money value={value} />}</strong>
              </div>)}
            </div>
            <p className="text-xs text-muted-foreground">رصيد الصندوق المسجل وباقي فواتير الموردين لقطتان حاليتان لكل الأقسام. باقي الفواتير يعرض ذمم الشراء المسجلة على الفواتير.</p>
            <div className="grid gap-3 lg:grid-cols-[2fr_1fr]">
              <section className="rounded-xl border border-border bg-card p-4">
                <h2 className="mb-3 font-semibold">الإيراد والمصاريف الشهرية بحسب القيود</h2>
                {data.months.length ? <div className="h-56 min-w-0" dir="ltr">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.months.map((row) => ({ ...row, chartRevenue: Number(row.revenue), chartExpenses: Number(row.expenses) }))}>
                      <CartesianGrid vertical={false} stroke="hsl(var(--border))" /><XAxis dataKey="key" fontSize={11} /><YAxis fontSize={11} />
                      <Tooltip formatter={(_value, name, item) => formatBookMoney(name === "الإيراد" ? item.payload.revenue : item.payload.expenses)} />
                      <Bar dataKey="chartRevenue" name="الإيراد" fill="hsl(var(--primary))" /><Bar dataKey="chartExpenses" name="المصاريف" fill="#64748b" />
                    </BarChart>
                  </ResponsiveContainer>
                </div> : <p className="text-sm text-muted-foreground">لا توجد قيود للرسم في الفترة المختارة.</p>}
              </section>
              <section className="space-y-2 rounded-xl border border-border bg-card p-4">
                <h2 className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4 text-primary" /> تنبيهات مالية</h2>
                {totals.map(([label, count, id]) => <Button key={id} type="button" variant="outline" onClick={() => focusIssue(id)} className="flex h-auto w-full justify-between gap-2 whitespace-normal p-2.5 text-start"><span>{label}</span><bdi>{count}</bdi></Button>)}
              </section>
            </div>
          </>}
          {view === "statements" && data && <div className="grid gap-3 md:grid-cols-2">
            <section className="space-y-3 rounded-xl border bg-card p-4">
              <h2 className="font-semibold">أرصدة الميزانية من القيود حتى نهاية الفترة</h2>
              <p>الأصول <Money value={data.assets} /></p><p>الالتزامات <Money value={data.liabilities} /></p><p>حسابات حقوق الملكية <Money value={data.equity} /></p>
              <p className="text-xs text-muted-foreground">حسابات الملكية الظاهرة هي القيود المسجلة على حساباتها. نتيجة الفترة معروضة في قسم مستقل.</p>
            </section>
            <section className="space-y-3 rounded-xl border bg-card p-4">
              <h2 className="font-semibold">نتيجة دفترية ومقارنة بالفترة السابقة</h2>
              <p>الإيراد <Money value={data.revenue} /> · السابق <Money value={data.previousRevenue} /></p>
              <p>المصاريف <Money value={data.expenses} /> · السابق <Money value={data.previousExpenses} /></p>
              <p>النتيجة <Money value={data.result} /> · السابق <Money value={data.previousResult} /></p>
              <p>صافي حركة حساب الصندوق <Money value={data.cashMovement} /></p>
            </section>
          </div>}
          {view === "departments" && data && <RowTable headers={["القسم", "الإيراد الدفتري", "المصاريف الدفترية", "نتيجة القيود", "التفاصيل"]}>
            {data.departmentResults.map((row) => <tr key={row.key}><td>{departmentNames[row.key] ?? row.key}</td><td><Money value={row.revenue} /></td><td><Money value={row.expenses} /></td><td><Money value={row.result} /></td><td><Button variant="ghost" onClick={() => { setDepartment(row.key); setIssue(""); setPage(1); onNavigate("journal"); }}>فتح القيود</Button></td></tr>)}
            {!data.departmentResults.length && <tr><td colSpan={5}>لا توجد قيود للقسم في الفترة المختارة.</td></tr>}
          </RowTable>}
          {(view === "accounts" || view === "trial") && balances && <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">الافتتاح والختام يعرضان صافي المدين. الإشارة السالبة تعني رصيداً دائناً.</p>
              <div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => void exportTrial("download")}>تنزيل PDF</Button><Button variant="outline" size="sm" onClick={() => void exportTrial("print")}>طباعة A4</Button></div>
            </div>
            <RowTable headers={["الرمز", "الحساب", "النوع والحالة", "الافتتاح", "مدين الفترة", "دائن الفترة", "الختام"]}>
              {balances.rows.map((row) => <tr key={row.id}><td><bdi>{row.code}</bdi></td><td><Button variant="ghost" className="h-auto whitespace-normal p-0 text-start text-primary" onClick={() => openAccount(row.id)}>{row.name}</Button></td><td>{accountTypes[row.type] ?? row.type} · {row.active ? "نشط" : "غير نشط"}</td><td><Money value={row.opening} /></td><td><Money value={row.debit} /></td><td><Money value={row.credit} /></td><td><Money value={row.closing} /></td></tr>)}
              <tr className="bg-muted/50 font-semibold"><td colSpan={3}>الإجمالي</td><td><Money value={balances.totals.opening} /></td><td><Money value={balances.totals.debit} /></td><td><Money value={balances.totals.credit} /></td><td><Money value={balances.totals.closing} /></td></tr>
            </RowTable>
            <p className="text-sm">فرق مدين ودائن الفترة <Money value={balances.totals.difference} /></p>
          </>}
          {view === "ledger" && balances && <>
            <label className="text-sm font-semibold">الحساب <select className="ms-1 rounded-md border bg-card p-2" value={account ?? ""} onChange={(event) => { setAccount(Number(event.target.value) || undefined); setPage(1); }}>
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
            {totals.map(([label, count, id]) => <div key={id} className="rounded-xl border bg-card p-3"><Button size="sm" variant="outline" onClick={() => focusIssue(id)}>{label} · {count}</Button>
              <p className="mt-2 text-sm text-muted-foreground">{issues[id].severity} · {issues[id].action}</p></div>)}
            <div className="rounded-xl border bg-card p-3 text-sm">فرق رصيد الصندوق المسجل عن افتتاحه وحركات حسابه <strong><Money value={data.cashDifference} /></strong><p className="mt-1 text-muted-foreground">فحص عام للرصد الحالي. طابق الحساب 1000 مع سجل الصندوق قبل أي تسوية.</p></div>
          </div>}
          {(view === "journal" || view === "controls") && entries && <>
            <label className="text-sm font-medium">نوع المراجعة <select className="ms-1 rounded-md border bg-card p-2" value={issue} onChange={(event) => { setIssue(event.target.value as Issue | ""); setPage(1); }}><option value="">كل الحركات المنفّذة</option>{Object.entries(issues).map(([id, detail]) => <option key={id} value={id}>{detail.label}</option>)}</select></label>
            <div className="space-y-2">{entries.rows.map((row) => <details key={row.id} className="rounded-xl border bg-card p-3">
              <summary className="cursor-pointer text-sm"><bdi>{row.number}</bdi> · <bdi>{row.date}</bdi> · {row.description || (departmentNames[row.department] ?? row.department)}{row.issue && <span className="ms-2 font-semibold text-status-warning">{issues[row.issue as Issue]?.label}</span>}</summary>
              <div className="mt-3 space-y-2 text-sm">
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

function Pager({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  return <div className="flex flex-wrap items-center gap-2 text-sm">
    <Button variant="outline" size="sm" disabled={page === 1} onClick={() => onChange(page - 1)}>السابق</Button>
    <span>صفحة {page} من {Math.max(1, Math.ceil(total / 25))} · {total} حركة</span>
    <Button variant="outline" size="sm" disabled={page * 25 >= total} onClick={() => onChange(page + 1)}>التالي</Button>
  </div>;
}
