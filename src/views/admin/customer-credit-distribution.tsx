import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Coins } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { adminFetch, AjNApiError, apiErrorMessage, formatCurrency } from "./_lib";

/**
 * Money a customer already paid that sits as unallocated credit (receipt vouchers kept as
 * customer credit), and the one place that moves it onto the customer's open records,
 * oldest first (POST /admin/receipt-vouchers/credit-application). Shared by the customer
 * file's كشف حساب and the accounting statement so both show the same banner and dialog.
 */

export type CreditDocument = {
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

export type CreditPreview = {
  customerId: number;
  availableCredit: number;
  documents: CreditDocument[];
  plan: Array<{ sourceType: string; sourceId: number; reference: string; date: string | null; amount: number }>;
  planTotal: number;
  creditLeft: number;
};

export const DOCUMENT_LABEL: Record<string, string> = {
  sales_invoice: "فاتورة",
  kosha_booking: "حجز كوشة",
  service_order: "طلب خدمة",
  order: "طلب متجر",
  rental_order: "إيجار",
};

const fmtDate = (value: string | null) =>
  value ? new Date(value).toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" }) : "—";

/** The customer's unallocated credit and the oldest-first plan. 403 (no accounting access) is not retried. */
export function useCustomerCreditPreview(customerId?: number | null) {
  const query = useQuery<CreditPreview>({
    queryKey: ["admin", "customer-credit-application", customerId],
    queryFn: () => adminFetch(`/admin/receipt-vouchers/credit-application?customerId=${customerId}`),
    enabled: Boolean(customerId),
    staleTime: 15_000,
    retry: (count, cause) => !(cause instanceof AjNApiError && cause.status === 403) && count < 2,
  });
  const forbidden = query.error instanceof AjNApiError && query.error.status === 403;
  return { query, credit: query.data, forbidden };
}

/** Every view that shows this customer's balance, documents or vouchers. */
export function refreshCustomerAccount(queryClient: QueryClient, customerId: number | null | undefined) {
  for (const queryKey of [
    ["admin", "customer-statement", customerId],
    ["admin", "customer-credit-application", customerId],
    ["admin", "customer-account"],
    ["admin", "customer", customerId],
    ["admin", "receipt-vouchers"],
    ["admin", "statement", customerId],
    ["admin", "voucher-customer-account", customerId],
    ["admin", "accounting"],
  ])
    queryClient.invalidateQueries({ queryKey });
}

/** Banner «للعميل رصيد غير موزّع…» with the button and the confirm dialog. Renders nothing without credit. */
export function CustomerCreditDistribution({
  customerId,
  customerName,
  className = "",
}: {
  customerId?: number | null;
  customerName?: string | null;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const { query, credit, forbidden } = useCustomerCreditPreview(customerId);
  const [open, setOpen] = useState(false);

  const apply = useMutation({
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
      setOpen(false);
      refreshCustomerAccount(queryClient, customerId);
    },
    onError: (error) => toast.error(apiErrorMessage(error, "تعذّر توزيع الرصيد")),
  });

  if (!customerId) return null;
  if (query.isError && !forbidden)
    return <p className={`text-xs text-status-danger ${className}`}>تعذّر قراءة رصيد العميل غير الموزّع. {apiErrorMessage(query.error, "")}</p>;
  if (!credit || credit.availableCredit <= 0.005) return null;

  return (
    <>
      <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/25 bg-primary/5 px-3 py-2 text-xs ${className}`}>
        <p className="text-foreground">
          للعميل رصيد غير موزّع <b className="tabular-nums" dir="ltr">{formatCurrency(credit.availableCredit)}</b>
          {credit.plan.length
            ? <>، ويغطي {credit.plan.length} سجل مفتوح عليه (<span className="tabular-nums" dir="ltr">{formatCurrency(credit.planTotal)}</span>).</>
            : "، وما عليه سجلات مفتوحة يتوزّع عليها."}
        </p>
        {credit.plan.length ? (
          <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
            <Coins className="h-3.5 w-3.5" /> توزيع الرصيد على السجلات
          </Button>
        ) : null}
      </div>

      <Dialog open={open} onOpenChange={(next) => !next && !apply.isPending && setOpen(false)}>
        <DialogContent dir="rtl" className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>توزيع رصيد العميل على السجلات المفتوحة</DialogTitle>
            <DialogDescription>
              هذا المبلغ مقبوض سابقاً بسندات قبض ومحفوظ رصيداً للعميل. التوزيع ما يحرّك الصندوق: السجلات تصير مدفوعة من هذا الرصيد، الأقدم أولاً.
              {customerName ? ` · ${customerName}` : ""}
            </DialogDescription>
          </DialogHeader>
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
                        <td className="whitespace-nowrap p-2">{fmtDate(line.date)}</td>
                        <td className="hidden whitespace-nowrap p-2 tabular-nums sm:table-cell" dir="ltr">{formatCurrency(doc?.remaining ?? line.amount)}</td>
                        <td className="whitespace-nowrap p-2 font-semibold tabular-nums text-status-success" dir="ltr">{formatCurrency(line.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={apply.isPending} onClick={() => setOpen(false)}>إلغاء</Button>
            <Button disabled={apply.isPending || !credit.plan.length} onClick={() => apply.mutate(credit.plan)}>
              {apply.isPending ? "جارٍ التوزيع…" : `توزيع ${formatCurrency(credit.planTotal)}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
