import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownCircle, ArrowUpCircle, Coins, Download, FileText, Loader2, MessageCircle, Wallet } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { downloadElementPdf } from "@/lib/pdf";
import { adminFetch, AjNApiError, apiErrorMessage, formatCurrency } from "./_lib";
import { planOldestFirst } from "@/lib/oldest-first-plan";
import { DateField } from "@/components/ui/date-field";

const VOUCHER_METHODS: Array<[string, string]> = [
  ["cash", "نقداً"],
  ["transfer", "تحويل"],
  ["card", "بطاقة"],
];

/**
 * CustomerStatement — the shared كشف حساب العميل view. It renders the canonical
 * chronological ledger from GET /admin/customers/:id/statement (debit = a
 * receivable document, credit = an executed payment) with a running balance.
 * Read-only; every value comes from one server derivation.
 *
 * It also offers a "تحميل PDF" export of a clean, self-contained A4 statement
 * (built off a hidden print node so the file stays theme-independent and sharp).
 */

type StatementEntry = {
  date: string | null;
  type: string;
  reference: string;
  description: string;
  debit: number;
  credit: number;
  balance: number;
};

type CreditDocument = {
  sourceType: string;
  sourceId: number;
  reference: string;
  date: string | null;
  total: number;
  remaining: number;
  available: number;
  supported: boolean;
  linkedById: boolean;
};

type CreditPreview = {
  customerId: number;
  availableCredit: number;
  documents: CreditDocument[];
  plan: Array<{ sourceType: string; sourceId: number; reference: string; date: string | null; amount: number }>;
  planTotal: number;
  creditLeft: number;
};

const DOCUMENT_LABEL: Record<string, string> = {
  sales_invoice: "فاتورة",
  kosha_booking: "حجز كوشة",
  service_order: "طلب خدمة",
  order: "طلب متجر",
  rental_order: "إيجار",
};

/** A receipt voucher accepts at most this many distribution lines; the rest stays customer credit. */
const MAX_RECEIPT_LINES = 100;

const fmtDate = (value: string | null) =>
  value
    ? new Date(value).toLocaleDateString("ar-IQ-u-nu-latn", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
    : "—";

const printedAt = () =>
  new Date().toLocaleString("ar-IQ-u-nu-latn", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function CustomerStatement({
  customerId,
  customerName,
  customerPhone,
  customerCode,
}: {
  customerId?: number | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerCode?: string | null;
}) {
  const query = useQuery<{
    statement: { entries: StatementEntry[]; closingBalance: number };
  }>({
    queryKey: ["admin", "customer-statement", customerId],
    queryFn: () => adminFetch(`/admin/customers/${customerId}/statement`),
    enabled: Boolean(customerId),
    staleTime: 15_000,
  });

  const printRef = useRef<HTMLDivElement>(null);
  const [exporting, setExporting] = useState(false);
  const queryClient = useQueryClient();
  const [voucherOpen, setVoucherOpen] = useState(false);
  const [voucherType, setVoucherType] = useState<"receipt" | "payment">("receipt");
  const [voucherAmount, setVoucherAmount] = useState("");
  const [voucherMethod, setVoucherMethod] = useState("cash");
  const [voucherNote, setVoucherNote] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [autoAllocate, setAutoAllocate] = useState(true);
  const [creditOpen, setCreditOpen] = useState(false);

  // Money the customer already paid that sits as unallocated credit, and the open records it can settle.
  const creditQuery = useQuery<CreditPreview>({
    queryKey: ["admin", "customer-credit-application", customerId],
    queryFn: () => adminFetch(`/admin/receipt-vouchers/credit-application?customerId=${customerId}`),
    enabled: Boolean(customerId),
    staleTime: 15_000,
    retry: (count, cause) => !(cause instanceof AjNApiError && cause.status === 403) && count < 2,
  });
  const creditForbidden = creditQuery.error instanceof AjNApiError && creditQuery.error.status === 403;
  const credit = creditQuery.data;

  const refreshAccount = () => {
    queryClient.invalidateQueries({ queryKey: ["admin", "customer-statement", customerId] });
    queryClient.invalidateQueries({ queryKey: ["admin", "customer-credit-application", customerId] });
    queryClient.invalidateQueries({ queryKey: ["admin", "customer-account"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
    queryClient.invalidateQueries({ queryKey: ["admin", "receipt-vouchers"] });
  };

  // A receipt from the statement settles the oldest open records first; only the excess stays credit.
  const receiptPlan =
    voucherType === "receipt" && autoAllocate && credit
      ? planOldestFirst(
          Number(voucherAmount) || 0,
          // Service orders are matched by phone when a receipt posts; they are settled from credit instead.
          credit.documents.filter((doc) => doc.linkedById && doc.sourceType !== "service_order"),
        ).slice(0, MAX_RECEIPT_LINES)
      : [];
  const receiptPlanTotal = receiptPlan.reduce((sum, line) => sum + line.amount, 0);

  const applyCredit = useMutation({
    mutationFn: (lines: CreditPreview["plan"]) =>
      adminFetch<{ appliedTotal: number; creditLeft: number }>("/admin/receipt-vouchers/credit-application", {
        method: "POST",
        body: JSON.stringify({
          customerId,
          lines: lines.map(({ sourceType, sourceId, amount }) => ({ sourceType, sourceId, amount })),
        }),
      }),
    onSuccess: (result, lines) => {
      toast.success(`تم توزيع ${formatCurrency(result.appliedTotal)} على ${lines.length} سجل`, {
        description: result.creditLeft > 0 ? `بقي للعميل رصيد ${formatCurrency(result.creditLeft)}` : undefined,
      });
      setCreditOpen(false);
      refreshAccount();
    },
    onError: (error) => toast.error(apiErrorMessage(error, "تعذّر توزيع الرصيد")),
  });

  const submitVoucher = useMutation({
    mutationFn: () => {
      const amount = Number(voucherAmount) || 0;
      const date = new Date().toISOString().slice(0, 10);
      if (voucherType === "receipt") {
        // سند قبض — money received from the customer (credits their statement,
        // adds to the cash box). An unallocated receipt is saved as a customer credit.
        return adminFetch("/admin/receipt-vouchers", {
          method: "POST",
          body: JSON.stringify({
            date,
            amount,
            customerId,
            accountType: "customer",
            accountId: customerId,
            payerName: customerName || "",
            customerPhone: customerPhone || "",
            method: voucherMethod,
            allocations: receiptPlan.map(({ sourceType, sourceId, amount }) => ({ sourceType, sourceId, amount })),
            saveRemainderAsCredit: true,
            notes: voucherNote || undefined,
          }),
        });
      }
      // سند صرف — money paid out to the customer.
      return adminFetch("/admin/payment-vouchers", {
        method: "POST",
        body: JSON.stringify({
          date,
          amount,
          customerId,
          payeeName: customerName || "",
          customerPhone: customerPhone || "",
          method: voucherMethod,
          notes: voucherNote || undefined,
        }),
      });
    },
    onSuccess: () => {
      toast.success(voucherType === "receipt" ? "تم تسجيل سند القبض" : "تم تسجيل سند الصرف");
      setVoucherOpen(false);
      refreshAccount();
      queryClient.invalidateQueries({ queryKey: ["admin", "payment-vouchers"] });
    },
    onError: (error) => toast.error(apiErrorMessage(error, "تعذّر حفظ السند")),
  });

  if (!customerId) return null;

  const allEntries = query.data?.statement.entries ?? [];
  const entries = allEntries.filter((entry) => {
    const day = entry.date?.slice(0, 10) ?? "";
    return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
  });
  const openingBalance = dateFrom
    ? [...allEntries].filter((entry) => (entry.date?.slice(0, 10) ?? "") < dateFrom).at(-1)?.balance ?? 0
    : 0;
  const currentBalance = query.data?.statement.closingBalance ?? 0;
  const closing = entries.at(-1)?.balance ?? openingBalance;
  const totalDebit = entries.reduce((sum, entry) => sum + (Number(entry.debit) || 0), 0);
  const totalCredit = entries.reduce((sum, entry) => sum + (Number(entry.credit) || 0), 0);

  const openVoucher = (type: "receipt" | "payment" = "receipt") => {
    setVoucherType(type);
    setVoucherAmount(String(Math.max(0, Math.round(currentBalance)) || ""));
    setVoucherMethod("cash");
    setVoucherNote("");
    setAutoAllocate(true);
    setVoucherOpen(true);
  };

  const shareWhatsApp = () => {
    if (!customerPhone) return;
    const digits = customerPhone.replace(/\D/g, "");
    const internationalPhone = digits.startsWith("0") ? `964${digits.slice(1)}` : digits.startsWith("964") ? digits : `964${digits}`;
    const period = dateFrom || dateTo ? ` (${dateFrom || "البداية"} — ${dateTo || "اليوم"})` : "";
    const text = `كشف حساب ${customerName || "العميل"}${period}\nالرصيد المستحق: ${formatCurrency(closing)}\nإجمالي المدين: ${formatCurrency(totalDebit)}\nإجمالي الدائن: ${formatCurrency(totalCredit)}`;
    window.open(`https://wa.me/${internationalPhone}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  };

  const downloadPdf = async () => {
    if (!printRef.current || !entries.length) return;
    setExporting(true);
    try {
      const namePart = (customerName || customerCode || customerId).toString().replace(/[\\/:*?"<>|]/g, "").trim();
      await downloadElementPdf(printRef.current, `كشف-حساب-${namePart}.pdf`, {
        format: "a4",
        margin: [10, 10, 12, 10],
        pagebreakMode: ["css", "legacy"],
      });
      toast.success("تم حفظ كشف الحساب PDF");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "تعذر إنشاء ملف PDF");
    } finally {
      setExporting(false);
    }
  };

  return (
    <section className="rounded-xl border border-border/25 bg-background/40 p-4" dir="rtl">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <FileText className="h-4 w-4 text-primary" /> كشف حساب العميل
        </h4>
        <div className="flex items-center gap-2">
          <label className="text-[10px] text-muted-foreground">من<DateField aria-label="من تاريخ كشف الحساب" type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => setDateFrom(event.target.value)} className="mr-1 rounded border bg-background px-1.5 py-1 text-xs text-foreground" /></label>
          <label className="text-[10px] text-muted-foreground">إلى<DateField aria-label="إلى تاريخ كشف الحساب" type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => setDateTo(event.target.value)} className="mr-1 rounded border bg-background px-1.5 py-1 text-xs text-foreground" /></label>
          <Button type="button" variant="outline" size="sm" disabled={!customerPhone} onClick={shareWhatsApp}><MessageCircle className="h-3.5 w-3.5" />واتساب</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => openVoucher("receipt")}>
            <Wallet className="h-3.5 w-3.5" /> قبض / صرف
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={downloadPdf}
            disabled={exporting || !entries.length}
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            تحميل PDF
          </Button>
        </div>
      </div>
      {credit && credit.availableCredit > 0.005 ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs">
          <p className="text-foreground">
            للعميل رصيد غير موزّع <b className="tabular-nums" dir="ltr">{formatCurrency(credit.availableCredit)}</b>
            {credit.plan.length
              ? <>، ويغطي {credit.plan.length} سجل مفتوح عليه (<span className="tabular-nums" dir="ltr">{formatCurrency(credit.planTotal)}</span>).</>
              : "، وما عليه سجلات مفتوحة يتوزّع عليها."}
          </p>
          {credit.plan.length ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setCreditOpen(true)}>
              <Coins className="h-3.5 w-3.5" /> توزيع الرصيد على السجلات
            </Button>
          ) : null}
        </div>
      ) : creditQuery.isError && !creditForbidden ? (
        <p className="mb-3 text-xs text-status-danger">تعذّر قراءة رصيد العميل غير الموزّع. {apiErrorMessage(creditQuery.error, "")}</p>
      ) : null}
      {query.isLoading ? (
        <p className="text-xs text-muted-foreground">جارٍ تحميل كشف الحساب…</p>
      ) : query.isError ? (
        <p className="text-xs text-status-danger">تعذر تحميل كشف الحساب.</p>
      ) : entries.length ? (
        <div className="overflow-x-auto rounded-lg border border-border/30">
          <table className="w-full min-w-[720px] text-right text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                {["التاريخ", "النوع", "المرجع", "البيان", "مدين", "دائن", "الرصيد"].map((head) => (
                  <th key={head} className="p-2 font-semibold">{head}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(dateFrom || dateTo) && <tr className="border-t border-border/20 bg-muted/20"><td className="p-2" colSpan={4}>رصيد أول المدة</td><td className="p-2">{openingBalance > 0 ? formatCurrency(openingBalance) : "—"}</td><td className="p-2">—</td><td className="p-2 font-bold">{formatCurrency(openingBalance)}</td></tr>}
              {entries.map((entry, index) => (
                <tr key={index} className="border-t border-border/20">
                  <td className="p-2 whitespace-nowrap">{fmtDate(entry.date)}</td>
                  <td className="p-2 font-semibold">{entry.type}</td>
                  <td className="p-2 tabular-nums" dir="ltr">{entry.reference}</td>
                  <td className="p-2">{entry.description}</td>
                  <td className="p-2 tabular-nums text-status-danger">{entry.debit ? formatCurrency(entry.debit) : "—"}</td>
                  <td className="p-2 tabular-nums text-status-success">{entry.credit ? formatCurrency(entry.credit) : "—"}</td>
                  <td className="p-2 tabular-nums font-bold">{formatCurrency(entry.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr
                className="cursor-pointer border-t-2 border-border/40 font-bold transition hover:bg-primary/5"
                onClick={() => openVoucher("receipt")}
                title="اضغط لتسجيل سند قبض أو صرف"
              >
                  <td className="p-2" colSpan={6}>
                  {(dateFrom || dateTo) ? "الرصيد حتى نهاية الفترة" : "الرصيد الحالي في الذمة"}
                  <span className="mr-2 text-[11px] font-normal text-primary">(اضغط للقبض/الصرف)</span>
                </td>
                <td className="p-2 tabular-nums text-status-danger">{formatCurrency(closing)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{dateFrom || dateTo ? "لا توجد حركات ضمن الفترة المحددة." : "لا توجد حركات في كشف الحساب."}</p>
      )}

      {/* Hidden, theme-independent A4 layout used only for the PDF export. */}
      {entries.length ? (
        <div style={{ position: "fixed", left: "-100000px", top: 0, pointerEvents: "none" }} aria-hidden>
          <div
            ref={printRef}
            dir="rtl"
            style={{
              width: "794px",
              background: "#ffffff",
              color: "#111827",
              padding: "24px",
              fontFamily: "Cairo, Tahoma, Arial, sans-serif",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "16px", borderBottom: "2px solid #111827", paddingBottom: "10px", marginBottom: "12px" }}>
              <div>
                <div style={{ fontSize: "20px", fontWeight: 800 }}>AJN — مجموعة علي جان نهاد</div>
                <div style={{ fontSize: "12px", color: "#4b5563" }}>لتنظيم المناسبات</div>
                <div style={{ fontSize: "15px", fontWeight: 700, marginTop: "4px" }}>كشف حساب العميل</div>
              </div>
              <div style={{ fontSize: "12px", lineHeight: 1.9, textAlign: "left" }}>
                {customerName ? <div><b>العميل:</b> {customerName}</div> : null}
                {customerPhone ? <div dir="ltr" style={{ textAlign: "left" }}><b>الهاتف:</b> {customerPhone}</div> : null}
                {customerCode ? <div dir="ltr" style={{ textAlign: "left" }}><b>الكود:</b> {customerCode}</div> : null}
                {(dateFrom || dateTo) ? <div><b>الفترة:</b> {dateFrom || "البداية"} — {dateTo || "اليوم"}</div> : null}
                <div><b>تاريخ الطباعة:</b> {printedAt()}</div>
              </div>
            </div>

            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr>
                  {["التاريخ", "النوع", "المرجع", "البيان", "مدين", "دائن", "الرصيد"].map((head) => (
                    <th key={head} style={{ border: "1px solid #111827", background: "#f3f4f6", padding: "6px", fontWeight: 800, textAlign: "right" }}>{head}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(dateFrom || dateTo) ? <tr><td style={{ border: "1px solid #d1d5db", padding: "5px 6px" }}>—</td><td colSpan={3} style={{ border: "1px solid #d1d5db", padding: "5px 6px", fontWeight: 700 }}>رصيد أول المدة</td><td style={{ border: "1px solid #d1d5db", padding: "5px 6px" }}>{openingBalance > 0 ? formatCurrency(openingBalance) : "—"}</td><td style={{ border: "1px solid #d1d5db", padding: "5px 6px" }}>—</td><td style={{ border: "1px solid #d1d5db", padding: "5px 6px", fontWeight: 700 }}>{formatCurrency(openingBalance)}</td></tr> : null}
                {entries.map((entry, index) => (
                  <tr key={index} style={{ breakInside: "avoid" }}>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", whiteSpace: "nowrap" }}>{fmtDate(entry.date)}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", fontWeight: 700 }}>{entry.type}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", direction: "ltr", textAlign: "right" }}>{entry.reference}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px" }}>{entry.description}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", direction: "ltr", textAlign: "left", whiteSpace: "nowrap" }}>{entry.debit ? formatCurrency(entry.debit) : "—"}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", direction: "ltr", textAlign: "left", whiteSpace: "nowrap" }}>{entry.credit ? formatCurrency(entry.credit) : "—"}</td>
                    <td style={{ border: "1px solid #d1d5db", padding: "5px 6px", direction: "ltr", textAlign: "left", whiteSpace: "nowrap", fontWeight: 800 }}>{formatCurrency(entry.balance)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ border: "1px solid #111827", padding: "6px", fontWeight: 800, background: "#f3f4f6" }}>الإجماليات</td>
                  <td style={{ border: "1px solid #111827", padding: "6px", direction: "ltr", textAlign: "left", fontWeight: 800, background: "#f3f4f6", whiteSpace: "nowrap" }}>{formatCurrency(totalDebit)}</td>
                  <td style={{ border: "1px solid #111827", padding: "6px", direction: "ltr", textAlign: "left", fontWeight: 800, background: "#f3f4f6", whiteSpace: "nowrap" }}>{formatCurrency(totalCredit)}</td>
                  <td style={{ border: "1px solid #111827", padding: "6px", background: "#f3f4f6" }} />
                </tr>
              </tfoot>
            </table>

            <div style={{ marginTop: "12px", display: "flex", justifyContent: "space-between", alignItems: "center", border: "2px solid #111827", padding: "8px 12px", fontSize: "15px", fontWeight: 800 }}>
              <span>الرصيد الحالي في الذمة</span>
              <span style={{ direction: "ltr" }}>{formatCurrency(closing)}</span>
            </div>
            <div style={{ marginTop: "24px", fontSize: "11px", color: "#6b7280", textAlign: "center" }}>
              كشف للقراءة والطباعة فقط · لا ينشئ ولا يعدّل أي حركة مالية · صادر من نظام AJN.
            </div>
          </div>
        </div>
      ) : null}

      <Dialog open={voucherOpen} onOpenChange={(open) => !open && setVoucherOpen(false)}>
        <DialogContent dir="rtl" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{voucherType === "receipt" ? "سند قبض" : "سند صرف"}</DialogTitle>
            <DialogDescription>
              {voucherType === "receipt" ? "استلام مبلغ من العميل — يُضاف للصندوق ويقيَّد في كشف الحساب." : "صرف مبلغ للعميل — يخرج من الصندوق."}
              {customerName ? ` · ${customerName}` : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-muted/40 p-1">
              <Button variant="ghost"
                type="button"
                onClick={() => setVoucherType("receipt")}
                className={`flex items-center justify-center gap-1 rounded-md px-3 py-2 text-sm font-semibold transition ${voucherType === "receipt" ? "bg-status-success text-white" : "text-muted-foreground hover:text-foreground"}`}
              >
                <ArrowDownCircle className="h-4 w-4" /> سند قبض
              </Button>
              <Button variant="ghost"
                type="button"
                onClick={() => setVoucherType("payment")}
                className={`flex items-center justify-center gap-1 rounded-md px-3 py-2 text-sm font-semibold transition ${voucherType === "payment" ? "bg-status-danger text-white" : "text-muted-foreground hover:text-foreground"}`}
              >
                <ArrowUpCircle className="h-4 w-4" /> سند صرف
              </Button>
            </div>
            <div className="rounded-lg border border-border/40 bg-background/60 px-3 py-2 text-xs text-muted-foreground">
              الرصيد الحالي في الذمة: <b className="text-foreground tabular-nums" dir="ltr">{formatCurrency(currentBalance)}</b>
            </div>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">المبلغ (د.ع)</span>
              <input
                type="number"
                min={0}
                value={voucherAmount}
                onChange={(event) => setVoucherAmount(event.target.value)}
                className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm tabular-nums outline-none focus:border-primary"
                dir="ltr"
                autoFocus
              />
            </label>
            {voucherType === "receipt" && credit && credit.documents.some((doc) => doc.linkedById && doc.sourceType !== "service_order" && doc.supported && doc.available > 0.005) ? (
              <div className="rounded-lg border border-border/40 bg-background/60 px-3 py-2 text-xs">
                <label className="flex items-center gap-2 font-medium text-foreground">
                  <input type="checkbox" checked={autoAllocate} onChange={(event) => setAutoAllocate(event.target.checked)} />
                  تسديد أقدم السجلات المفتوحة بهذا المبلغ
                </label>
                {autoAllocate && receiptPlan.length ? (
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {receiptPlan.slice(0, 4).map((line) => (
                      <li key={`${line.sourceType}:${line.sourceId}`} className="flex justify-between gap-2">
                        <span>{DOCUMENT_LABEL[line.sourceType] ?? "سجل"} <bdi dir="ltr">{line.reference}</bdi> · {fmtDate(line.date)}</span>
                        <span className="tabular-nums text-foreground" dir="ltr">{formatCurrency(line.amount)}</span>
                      </li>
                    ))}
                    {receiptPlan.length > 4 ? <li>و{receiptPlan.length - 4} سجل آخر</li> : null}
                    {Number(voucherAmount) - receiptPlanTotal > 0.005 ? (
                      <li className="flex justify-between gap-2 border-t border-border/30 pt-1">
                        <span>يبقى رصيداً للعميل</span>
                        <span className="tabular-nums" dir="ltr">{formatCurrency(Number(voucherAmount) - receiptPlanTotal)}</span>
                      </li>
                    ) : null}
                  </ul>
                ) : !autoAllocate ? (
                  <p className="mt-1 text-muted-foreground">المبلغ كله يُحفظ رصيداً للعميل.</p>
                ) : null}
              </div>
            ) : null}
            <label className="block text-sm">
              <span className="mb-1 block font-medium">طريقة الدفع</span>
              <select
                value={voucherMethod}
                onChange={(event) => setVoucherMethod(event.target.value)}
                className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
              >
                {VOUCHER_METHODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">ملاحظة (اختياري)</span>
              <input
                value={voucherNote}
                onChange={(event) => setVoucherNote(event.target.value)}
                className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                placeholder="بيان السند"
              />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoucherOpen(false)}>إلغاء</Button>
            <Button
              disabled={submitVoucher.isPending || !(Number(voucherAmount) > 0) || (voucherType === "receipt" && creditQuery.isLoading)}
              onClick={() => submitVoucher.mutate()}
              className={voucherType === "receipt" ? "bg-status-success text-white hover:bg-status-success/90" : "bg-status-danger text-white hover:bg-status-danger/90"}
            >
              {submitVoucher.isPending ? "جارٍ الحفظ…" : voucherType === "receipt" ? "تسجيل القبض" : "تسجيل الصرف"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={creditOpen} onOpenChange={(open) => !open && !applyCredit.isPending && setCreditOpen(false)}>
        <DialogContent dir="rtl" className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>توزيع رصيد العميل على السجلات المفتوحة</DialogTitle>
            <DialogDescription>
              هذا المبلغ مقبوض سابقاً بسندات قبض ومحفوظ رصيداً للعميل. التوزيع ما يحرّك الصندوق: السجلات تصير مدفوعة من هذا الرصيد، الأقدم أولاً.
              {customerName ? ` · ${customerName}` : ""}
            </DialogDescription>
          </DialogHeader>
          {credit ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2 text-xs">
                {[
                  ["الرصيد المتاح", credit.availableCredit],
                  [`يتوزّع على ${credit.plan.length} سجل`, credit.planTotal],
                  ["يبقى رصيداً للعميل", credit.creditLeft],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-lg border border-border/40 bg-background/60 px-3 py-2">
                    <span className="block text-muted-foreground">{label}</span>
                    <b className="block whitespace-nowrap tabular-nums text-xs text-foreground sm:text-sm" dir="ltr">{formatCurrency(Number(value))}</b>
                  </div>
                ))}
              </div>
              <div className="max-h-[50vh] overflow-auto rounded-lg border border-border/30">
                <table className="w-full text-right text-xs">
                  <thead className="sticky top-0 bg-muted text-muted-foreground">
                    <tr>
                      <th className="p-2 font-semibold">السجل</th>
                      <th className="p-2 font-semibold">التاريخ</th>
                      <th className="hidden p-2 font-semibold sm:table-cell">الباقي عليه</th>
                      <th className="p-2 font-semibold">يُسدَّد</th>
                    </tr>
                  </thead>
                  <tbody>
                    {credit.plan.map((line) => {
                      const doc = credit.documents.find((item) => item.sourceType === line.sourceType && item.sourceId === line.sourceId);
                      return (
                        <tr key={`${line.sourceType}:${line.sourceId}`} className="border-t border-border/20">
                          <td className="p-2">{DOCUMENT_LABEL[line.sourceType] ?? "سجل"} <bdi dir="ltr" className="whitespace-nowrap">{line.reference}</bdi></td>
                          <td className="p-2 whitespace-nowrap">{fmtDate(line.date)}</td>
                          <td className="hidden whitespace-nowrap p-2 tabular-nums sm:table-cell" dir="ltr">{formatCurrency(doc?.remaining ?? line.amount)}</td>
                          <td className="whitespace-nowrap p-2 tabular-nums font-semibold text-status-success" dir="ltr">{formatCurrency(line.amount)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" disabled={applyCredit.isPending} onClick={() => setCreditOpen(false)}>إلغاء</Button>
            <Button
              disabled={applyCredit.isPending || !credit?.plan.length}
              onClick={() => credit && applyCredit.mutate(credit.plan)}
            >
              {applyCredit.isPending ? "جارٍ التوزيع…" : `توزيع ${formatCurrency(credit?.planTotal ?? 0)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
