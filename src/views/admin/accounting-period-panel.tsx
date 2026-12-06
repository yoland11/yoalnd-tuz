import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import type { AccountingPeriodReport } from "@/server/accounting-periods";
import { adminFetch, apiErrorMessage } from "./_lib";
import { InkSheet, inkStyle, type Ink } from "./accounting-dinar";
import { monthLabel } from "./accounting-dinar-print";

const endpoint = "/admin/accounting/periods";
const dateInBaghdad = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit" });
const stampInBaghdad = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, "0"));
const fieldLabel = "grid min-w-32 flex-1 gap-1 text-xs font-semibold text-muted-foreground sm:flex-none";
const selectCls = "h-10 w-full rounded-md border border-input bg-background px-2 text-sm font-normal text-foreground";

function baghdadStamp(at: string) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : stampInBaghdad.format(date).replace(", ", " ");
}

export function AccountingPeriodPanel({ canManage }: { canManage: boolean }) {
  const [currentYear, currentMonth] = dateInBaghdad.format().split("-");
  const [kind, setKind] = useState<"month" | "year">("month");
  const [year, setYear] = useState(currentYear);
  const [month, setMonth] = useState(currentMonth);
  const [action, setAction] = useState<"close" | "reopen" | null>(null);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const selection = { kind, year, ...(kind === "month" ? { month } : {}) };
  const query = new URLSearchParams(selection).toString();
  const queryKey = ["admin", "accounting", "periods", query];
  const yearValid = /^\d{4}$/.test(year) && Number(year) >= 1900 && Number(year) <= 9998;
  const { data, error, isLoading } = useQuery({
    queryKey,
    queryFn: () => adminFetch<AccountingPeriodReport>(`${endpoint}?${query}`),
    enabled: yearValid,
    retry: false,
  });
  const save = useMutation({
    mutationFn: () => adminFetch<AccountingPeriodReport>(endpoint, {
      method: "POST",
      body: JSON.stringify({ ...selection, action, reason, confirmed, expectedVersion: data!.period.version }),
    }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
      setAction(null);
      toast({ title: updated.period.closed ? "تم إقفال الفترة" : "تمت إعادة فتح الفترة" });
    },
    onError: () => { void queryClient.invalidateQueries({ queryKey }); },
  });
  const canClose = data?.ended && !data.period.closed && !data.annualClosed
    && !data.checklist.invalidJournals && !data.checklist.pending && !data.checklist.unsettledPayroll
    && (kind !== "year" || data.closedMonths === 12);
  const periodName = kind === "year" ? `سنة ${year}` : monthLabel(`${year}-${month}`);
  const closed = !!data && (data.period.closed || data.annualClosed);
  const checks: { key: string; label: string; value: string; ink: Ink; problem: boolean }[] = data ? [
    { key: "posted", label: "الحركات المنفّذة في الفترة", value: String(data.checklist.posted), ink: "navy", problem: false },
    ...([
      ["invalid", "حركات بقيود ناقصة أو غير متوازنة", data.checklist.invalidJournals],
      ["pending", "معاملات بانتظار الموافقة", data.checklist.pending],
      ["payroll", "دورات رواتب تحتاج مطابقة", data.checklist.unsettledPayroll],
    ] as const).map(([key, label, count]) => ({ key, label, value: String(count), ink: (count ? "brown" : "teal") as Ink, problem: count > 0 })),
    ...(kind === "year" ? [{ key: "months", label: "الأشهر المغلقة من السنة", value: `${data.closedMonths}/12`, ink: (data.closedMonths === 12 ? "teal" : "brown") as Ink, problem: data.closedMonths !== 12 }] : []),
  ] : [];
  const blocked = checks.some((item) => item.problem);

  function confirmAction(value: "close" | "reopen") {
    save.reset();
    setReason("");
    setConfirmed(false);
    setAction(value);
  }

  return (
    <section aria-label="الإغلاق المحاسبي" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
        <label className={fieldLabel}>نوع الفترة
          <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)} className={selectCls}>
            <option value="month">شهرية</option><option value="year">سنوية</option>
          </select>
        </label>
        <label className={fieldLabel}>السنة الميلادية
          <Input inputMode="numeric" className="sm:w-32" value={year} onChange={(event) => setYear(event.target.value)} />
        </label>
        {kind === "month" && <label className={fieldLabel}>الشهر
          <select value={month} onChange={(event) => setMonth(event.target.value)} className={selectCls}>
            {MONTHS.map((value) => <option key={value} value={value}>{monthLabel(`2000-${value}`, false)} ({Number(value)})</option>)}
          </select>
        </label>}
      </div>
      {!yearValid && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">أدخل سنة ميلادية صحيحة من أربعة أرقام.</p>}
      {yearValid && isLoading && <div className="space-y-3" aria-busy="true" aria-label="جاري فحص الفترة">
        <Skeleton className="h-56 rounded-[10px]" />
        <Skeleton className="h-28 rounded-[10px]" />
      </div>}
      {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{apiErrorMessage(error, "تعذّر فحص الفترة المحاسبية")}</p>}
      {data && <>
        <InkSheet ink={closed ? "navy" : "teal"} className="p-4" labelledBy="ajn-period-title">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id="ajn-period-title" className="text-lg font-bold">{periodName}</h2>
              <p className="ajn-ink font-bold">
                {data.period.closed ? "مغلقة · الترحيل فيها موقوف" : data.annualClosed ? "مغلقة بإقفال السنة · الترحيل فيها موقوف" : "مفتوحة · الترحيل فيها مسموح"}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">من <bdi>{data.from}</bdi> حتى بداية <bdi>{data.until}</bdi> · بتوقيت بغداد</p>
            </div>
            {canManage && (data.period.closed
              ? <Button variant="outline" className="max-sm:w-full" disabled={kind === "month" && data.annualClosed} onClick={() => confirmAction("reopen")}>إعادة فتح الفترة</Button>
              : <Button className="max-sm:w-full" disabled={!canClose} onClick={() => confirmAction("close")}>إقفال الفترة</Button>)}
          </div>
          <h3 className="mt-4 text-sm font-bold">فحص ما قبل الإقفال</h3>
          <ul className="mt-1 grid gap-x-8 text-sm sm:grid-cols-2">
            {checks.map((item) => <li key={item.key} className="flex items-center gap-2 border-b border-border py-2" style={inkStyle(item.ink)}>
              <span className="ajn-ink-dot" data-shape={item.problem ? "ring" : undefined} aria-hidden="true" />
              <span className="min-w-0 flex-1">{item.label}</span>
              <b className={item.problem ? "ajn-ink" : undefined}><bdi>{item.value}</bdi>{item.problem && <span className="sr-only"> (يمنع الإقفال)</span>}</b>
            </li>)}
          </ul>
          <div className="mt-3 space-y-1 text-sm">
            {!data.ended && <p>يصبح الإقفال متاحاً بعد نهاية الفترة.</p>}
            {data.ended && !closed && blocked && <p className="font-semibold text-status-warning">عالج البنود المعلّمة قبل الإقفال.</p>}
            {kind === "month" && data.annualClosed && <p>أعد فتح السنة أولاً حتى تتمكن من إعادة فتح الشهر.</p>}
            <p className="text-xs leading-6 text-muted-foreground text-pretty">يحسب ميزان المراجعة رصيد افتتاح الفترة من القيود السابقة. يتطلب إقفال الإيرادات والمصاريف وترحيل نتيجة السنة قيود تسوية معتمدة.</p>
          </div>
        </InkSheet>
        <InkSheet ink="navy" className="p-4" labelledBy="ajn-period-history">
          <h2 id="ajn-period-history" className="text-base font-bold">سجل الإقفال وإعادة الفتح</h2>
          {data.history.length ? <ol className="mt-1 divide-y divide-border text-sm">{data.history.map((event, index) => {
            const closing = event.action === "accounting_period_closed";
            return <li key={`${event.at}-${index}`} className="flex gap-2 py-2.5" style={inkStyle(closing ? "navy" : "plum")}>
              <span className="ajn-ink-dot mt-1.5" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p><b className="ajn-ink">{closing ? "إقفال" : "إعادة فتح"}</b> · {event.actorName} · <bdi className="text-muted-foreground">{baghdadStamp(event.at)}</bdi></p>
                <p className="break-words text-muted-foreground">{event.reason}</p>
              </div>
            </li>;
          })}</ol> : <p className="mt-2 text-sm text-muted-foreground">لا توجد إجراءات إقفال مسجّلة لهذه الفترة.</p>}
        </InkSheet>
      </>}
      <Dialog open={action !== null} onOpenChange={(open) => { if (!open && !save.isPending) setAction(null); }}>
        <DialogContent dir="rtl" className="ajn-dinar-dialog">
          <DialogHeader>
            <DialogTitle>{action === "close" ? `تأكيد إقفال ${periodName}` : `تأكيد إعادة فتح ${periodName}`}</DialogTitle>
            <DialogDescription>{action === "close" ? "بعد الإقفال تُرفض القيود الجديدة وتعديلات القيود المرحلة في الفترة." : "سيُسمح بالترحيل في الفترة المفتوحة. يُحفظ السبب في سجل التدقيق."}</DialogDescription>
          </DialogHeader>
          <label className="grid gap-1 text-sm font-semibold">سبب الإجراء
            <Textarea className="min-h-20 font-normal" maxLength={500} value={reason} aria-describedby="ajn-period-reason-hint" onChange={(event) => setReason(event.target.value)} />
            <span id="ajn-period-reason-hint" className="text-xs font-normal text-muted-foreground">خمسة أحرف على الأقل. يظهر السبب في سجل الإقفال.</span>
          </label>
          {action === "close" && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            طابقت أرصدة الفترة والمستندات والذمم وراجعت نتائج الفحص.
          </label>}
          {save.error && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(save.error, "تعذّر حفظ حالة الفترة")}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={save.isPending} onClick={() => setAction(null)}>إلغاء</Button>
            <Button disabled={!data || save.isPending || reason.trim().length < 5 || (action === "close" && !confirmed)} onClick={() => save.mutate()}>{save.isPending ? "جاري الحفظ…" : "تأكيد"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
