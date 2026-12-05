import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { CustomerAgingBucket, CustomerReceivableAgingResult } from "@/server/customer-receivable-aging";
import { adminFetch, apiErrorMessage } from "./_lib";
import { financialSourceHref } from "./accounting-reference-details";

const buckets: ReadonlyArray<{ key: CustomerAgingBucket; label: string }> = [
  { key: "not-due", label: "غير متأخر" },
  { key: "1-30", label: "١–٣٠ يوم" },
  { key: "31-60", label: "٣١–٦٠ يوم" },
  { key: "61-90", label: "٦١–٩٠ يوم" },
  { key: "91-plus", label: "أكثر من ٩٠ يوم" },
  { key: "unknown", label: "بلا تاريخ استحقاق" },
];

const sourceLabels: Record<CustomerReceivableAgingResult["rows"][number]["sourceType"], string> = {
  sales_invoice: "فاتورة مبيعات",
  order: "طلب متجر",
  service_order: "حجز خدمة",
  kosha_booking: "حجز كوشة",
  installment: "قسط",
};

function Amount({ value }: { value: string }) {
  const [whole, fraction] = value.split(".");
  return <bdi className="whitespace-nowrap tabular-nums">{BigInt(whole).toLocaleString("en-US")}{fraction ? `.${fraction}` : ""} د.ع</bdi>;
}

const pageSize = 25;

export function CustomerReceivableAging() {
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [bucket, setBucket] = useState<CustomerAgingBucket>();
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  if (q) params.set("q", q);
  if (bucket) params.set("bucket", bucket);
  const query = useQuery({
    queryKey: ["admin", "accounting", "receivables", "aging", q, bucket, page],
    queryFn: () => adminFetch<CustomerReceivableAgingResult>(`/admin/accounting/receivables/aging?${params}`),
  });
  const data = query.data;
  const pageCount = Math.max(1, Math.ceil((data?.count ?? 0) / pageSize));

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(search.trim());
  }

  function selectBucket(next?: CustomerAgingBucket) {
    setBucket(next);
    setPage(1);
  }

  return (
    <section className="min-w-0 space-y-4" dir="rtl" aria-labelledby="customer-aging-heading">
      <div className="space-y-2 rounded-xl border bg-card p-4">
        <h2 id="customer-aging-heading" className="text-lg font-semibold">أعمار ذمم الزبائن</h2>
        {data && <p className="text-sm text-muted-foreground">الأرصدة الحالية في <bdi className="whitespace-nowrap">{data.date}</bdi> بتوقيت بغداد</p>}
        <p className="text-sm text-muted-foreground">
          يشمل التقرير فواتير المبيعات وطلبات المتجر وحجوزات الخدمات والكوشات. عند وجود خطة أقساط تُعرض الدفعات المجدولة حسب استحقاقها. المبالغ خارج الجدول تُراجع في الفاتورة.
        </p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={submitSearch}>
          <label className="min-w-0 flex-1 space-y-1 text-sm font-medium">
            <span>اسم الزبون أو مرجع المعاملة</span>
            <Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} />
          </label>
          <Button type="submit" variant="outline">بحث</Button>
        </form>
      </div>

      {query.isError && <div role="alert" className="rounded-lg border border-destructive/30 p-3 text-destructive">
        {apiErrorMessage(query.error, "تعذّر تحميل أعمار الذمم.")}
        <Button type="button" variant="outline" size="sm" className="ms-2" onClick={() => void query.refetch()}>إعادة المحاولة</Button>
      </div>}
      {query.isPending && <Skeleton aria-label="جاري تحميل أعمار الذمم" className="h-40 rounded-xl" />}

      {data && !query.isError && <>
        <div className="flex flex-wrap gap-x-5 gap-y-1 rounded-lg border bg-card p-3 text-sm">
          <span>إجمالي المتبقي المشمول <strong><Amount value={data.total} /></strong></span>
          <span>دفعات بانتظار الموافقة <strong><Amount value={data.pending} /></strong></span>
        </div>
        {data.reviewContracts > 0 && <p className="rounded-lg border border-status-warning/35 bg-status-warning/5 p-3 text-sm">
          عقود تحتاج مطابقة قبل عرض أعمارها <bdi className="font-semibold">{data.reviewContracts}</bdi>
        </p>}
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" aria-label="فئات التأخر">
          {buckets.map(({ key, label }) => {
            const { amount, count } = data.buckets[key];
            return <Button key={key} type="button" variant={bucket === key ? "secondary" : "outline"}
              aria-pressed={bucket === key} onClick={() => selectBucket(bucket === key ? undefined : key)}
              className="h-auto justify-between gap-2 whitespace-normal px-3 py-2 text-start">
              <span>{label} <bdi className="text-muted-foreground">({count})</bdi></span>
              <strong><Amount value={amount} /></strong>
            </Button>;
          })}
        </div>
        {bucket && <Button type="button" variant="ghost" size="sm" onClick={() => selectBucket()}>عرض جميع الفئات</Button>}
        <div className="overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[42rem] text-sm">
            <thead className="bg-muted/60">
              <tr>{["الزبون", "المستند", "تاريخ الاستحقاق", "أيام التأخر", "المتبقي", "بانتظار الموافقة"].map((column) =>
                <th key={column} scope="col" className="p-2 text-start">{column}</th>,
              )}</tr>
            </thead>
            <tbody className="divide-y [&_td]:p-2">
              {data.rows.map((row) => {
                const href = financialSourceHref(row.sourceType, row.sourceId, row.reference);
                return <tr key={`${row.sourceType}:${row.sourceId}`}>
                  <td>{row.customerName}</td>
                  <td>
                    <p className="text-xs text-muted-foreground">{sourceLabels[row.sourceType]}</p>
                    {href ? <Link href={href} className="font-medium text-primary hover:underline"><bdi>{row.reference}</bdi></Link> : <bdi>{row.reference}</bdi>}
                  </td>
                  <td>{row.dueDate ? <bdi>{row.dueDate}</bdi> : "غير محدد"}</td>
                  <td><bdi>{row.daysLate ?? "—"}</bdi></td>
                  <td><Amount value={row.remaining} /></td>
                  <td><Amount value={row.pending} /></td>
                </tr>;
              })}
              {!data.rows.length && <tr><td colSpan={6}>لا توجد ذمم مطابقة للتصفية.</td></tr>}
            </tbody>
          </table>
        </div>
        <nav className="flex flex-wrap items-center gap-2 text-sm" aria-label="صفحات أعمار الذمم">
          <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</Button>
          <bdi>{page} / {pageCount}</bdi>
          <Button type="button" variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>التالي</Button>
        </nav>
      </>}
    </section>
  );
}
