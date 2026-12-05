import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileDown, Printer } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import type { SupplierAccountStatement, SupplierStatementRow } from "@/server/supplier-account-statement";
import { adminFetch, apiErrorMessage } from "./_lib";

const pageSize = 25;
const movementLabels = { purchase: "فاتورة شراء", payment: "سداد", reversal: "عكس أو تصحيح سداد" };
const statusLabels = { recorded: "ضمن الرصيد", excluded: "فاتورة غير نشطة", pending: "بانتظار الموافقة" };
const coverageNote = "الرصيد مبني على الفواتير النشطة الحالية وحركات الدفع المرتبطة بتواريخها. قد تتغيّر نتائج الفترة عند تعديل فاتورة قديمة. تظهر الحركات المرتبطة بفواتير غير نشطة للمراجعة خارج الرصيد. يلزم سجل مستقل معتمد للسلف والسندات غير المرتبطة وأعمار الديون.";

function exactMoney(value: string | null) {
  if (value === null) return "—";
  const [whole, decimals = "00"] = value.split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${formatted}.${decimals.padEnd(2, "0")} د.ع`;
}

const exportColumns: ReportColumn<SupplierStatementRow>[] = [
  { key: "date", header: "التاريخ", width: 13, kind: "code" },
  { key: "kind", header: "الحركة", width: 16, value: (row) => movementLabels[row.kind] },
  { key: "reference", header: "المرجع", width: 15, kind: "code" },
  { key: "invoiceNo", header: "الفاتورة", width: 14, kind: "code" },
  { key: "amount", header: "المبلغ", width: 14, kind: "number", value: (row) => exactMoney(row.amount) },
  { key: "status", header: "الحالة", width: 15, value: (row) => statusLabels[row.status] },
  { key: "balance", header: "الرصيد الجاري", width: 16, kind: "number", value: (row) => exactMoney(row.balance) },
];

function csvField(value: string, numeric = false) {
  const safe = !numeric && /^[\s\u0000-\u001f]*[=+\-@]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

function downloadStatementPage(rows: SupplierStatementRow[], filename: string) {
  const header = ["التاريخ", "الحركة", "المرجع", "الفاتورة", "المبلغ", "الحالة", "أثر الحركة", "الرصيد الجاري"];
  const lines = [header.map((value) => csvField(value)).join(",")];
  for (const row of rows) {
    lines.push([
      csvField(row.date), csvField(movementLabels[row.kind]), csvField(row.reference),
      csvField(row.invoiceNo), csvField(row.amount, true), csvField(statusLabels[row.status]),
      csvField(row.effect ?? "", true), csvField(row.balance, true),
    ].join(","));
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\ufeff", lines.join("\r\n")], { type: "text/csv;charset=utf-8" }));
  link.download = `${filename}.csv`;
  link.click();
  const url = link.href;
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SupplierStatement({ supplierId }: { supplierId: number }) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit" }).format();
  const [from, setFrom] = useState(() => `${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const { toast } = useToast();
  const valid = Boolean(from && to && from <= to);
  const query = useQuery({
    queryKey: ["admin", "suppliers", supplierId, "statement", from, to, page],
    queryFn: ({ signal }) => {
      const filters = new URLSearchParams({ from, to, page: String(page), limit: String(pageSize) });
      return adminFetch<SupplierAccountStatement>(`/admin/suppliers/${supplierId}/statement?${filters}`, { signal });
    },
    enabled: valid,
  });

  const data = query.data;
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  const filename = `supplier-${supplierId}-statement-${from}-${to}-p${page}`;
  async function printPage(mode: "download" | "print", statement: SupplierAccountStatement) {
    setExporting(true);
    try {
      await exportReport({
        rows: statement.rows,
        columns: exportColumns,
        options: {
          title: `كشف مشتريات المورد — ${statement.supplier.name}`,
          subtitle: `حركات الصفحة ${page} من ${pageCount} مع ملخص الفترة`,
          orientation: "landscape",
          dateRange: { from, to },
          meta: statement.supplier.code ? [{ label: "رمز المورد", value: statement.supplier.code }] : [],
          summary: [
            { label: "رصيد النشاط قبل الفترة", value: exactMoney(statement.summary.opening) },
            { label: "صافي رصيد النشاط حتى نهاية الفترة", value: exactMoney(statement.summary.closing) },
            { label: "افتتاح مضبوط في ملف المورد", value: exactMoney(statement.supplier.configuredOpening) },
          ],
          emptyText: "لا توجد حركات في هذه الصفحة",
          footerNote: coverageNote,
        },
        filename: `${filename}.pdf`,
        mode,
      });
    } catch (cause) {
      toast({ title: "تعذر تجهيز الكشف", description: apiErrorMessage(cause), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  }

  return (
    <section aria-label="كشف مشتريات المورد" className="min-w-0 space-y-3">
      <h3 className="font-semibold">كشف مشتريات المورد للفترة</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">من تاريخ
          <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
        </label>
        <label className="grid gap-1 text-sm">إلى تاريخ
          <Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
        </label>
      </div>
      {!valid && <p role="alert" className="text-sm text-destructive">اختر بداية ونهاية صحيحتين للفترة.</p>}
      {valid && query.isPending && <p role="status" className="text-sm text-muted-foreground">جاري تحميل الكشف…</p>}
      {valid && query.isError && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(query.error, "تعذر تحميل كشف المورد.")}</p>}
      {valid && !query.isError && data && (
        <>
          <p className="rounded-lg border bg-muted/50 p-2 text-xs text-muted-foreground">{coverageNote}</p>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            {([
              ["رصيد النشاط قبل الفترة", data.summary.opening],
              ["المشتريات خلال الفترة", data.summary.purchases],
              ["السداد المنفّذ خلال الفترة", data.summary.payments],
              ["عكس أو تصحيح السداد خلال الفترة", data.summary.reversals],
              ["صافي رصيد النشاط حتى نهاية الفترة", data.summary.closing],
              ["طلبات بانتظار الموافقة خلال الفترة", data.summary.pendingRequested],
              ["متبقي الفواتير النشطة حالياً", data.summary.currentInvoiceRemaining],
              ["افتتاح مضبوط في ملف المورد", data.supplier.configuredOpening],
            ] as const).map(([label, amount]) => (
              <div key={label} className="rounded-lg border bg-card p-2">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 text-sm font-semibold"><bdi>{exactMoney(amount)}</bdi></dd>
              </div>
            ))}
          </dl>
          {data.summary.unreconciledInvoiceCount > 0 && <p role="status" className="rounded-lg border border-status-warning/45 p-2 text-sm">
            تحتاج {data.summary.unreconciledInvoiceCount} فاتورة إلى مطابقة رصيدها المسجل مع حركات الدفع المرتبطة.
          </p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={exporting} onClick={() => void printPage("download", data)}><FileDown className="h-4 w-4" /> PDF الصفحة</Button>
            <Button type="button" size="sm" variant="outline" disabled={exporting} onClick={() => void printPage("print", data)}><Printer className="h-4 w-4" /> طباعة الصفحة A4</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => downloadStatementPage(data.rows, filename)}><FileDown className="h-4 w-4" /> CSV الصفحة</Button>
          </div>
          <div className="max-w-full overflow-x-auto rounded-lg border">
            <table className="w-full min-w-[640px] text-sm">
              <thead className="bg-muted/60 text-xs">
                <tr>{exportColumns.map((column) => <th key={column.key} scope="col" className="p-2 text-start font-semibold">{column.header}</th>)}</tr>
              </thead>
              <tbody className="divide-y">
                {data.rows.map((row) => (
                  <tr key={`${row.kind}-${row.id}`} className="[&_td]:p-2">
                    <td><bdi>{row.date}</bdi></td>
                    <td>{movementLabels[row.kind]}</td>
                    <td><bdi>{row.reference}</bdi></td>
                    <td><Link href={`/admin/purchases?invoice=${row.invoiceId}`} className="text-primary hover:underline"><bdi>{row.invoiceNo}</bdi></Link></td>
                    <td><bdi className="whitespace-nowrap">{exactMoney(row.amount)}</bdi></td>
                    <td>{statusLabels[row.status]}</td>
                    <td><bdi className="whitespace-nowrap">{exactMoney(row.balance)}</bdi></td>
                  </tr>
                ))}
                {!data.rows.length && <tr><td colSpan={exportColumns.length} className="p-3 text-muted-foreground">لا توجد حركات في هذه الصفحة.</td></tr>}
              </tbody>
            </table>
          </div>
          <div aria-label="صفحات كشف المورد" className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button>
            <span className="text-sm text-muted-foreground">الصفحة {page} من {pageCount} · {data.total} حركة</span>
            <Button type="button" size="sm" variant="outline" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>التالي</Button>
          </div>
        </>
      )}
    </section>
  );
}
