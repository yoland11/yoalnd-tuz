export type AccountingReferenceTransaction = {
  reference: string;
  date: string;
  serviceType: string;
  total: number;
  paid: number;
  remaining: number;
  paymentHistory?: Array<{ date: string; amount: number; reference?: string }>;
  href?: string | null;
};

export function findAccountingReferenceTransaction<T extends AccountingReferenceTransaction>(
  reference: string,
  transactions: readonly T[],
): T | null {
  const normalizedReference = reference.trim().toLocaleLowerCase("en-US");
  if (!normalizedReference) return null;

  return transactions.find(
    (transaction) =>
      transaction.reference.trim().toLocaleLowerCase("en-US") === normalizedReference,
  ) ?? null;
}

/** The accounting and cash-box views link to the same originating document. */
export function financialSourceHref(
  sourceType: string | null | undefined,
  sourceId: string | number | null | undefined,
  referenceNo?: string | null,
): string | null {
  if (sourceId == null || String(sourceId).trim() === "") return null;
  const id = encodeURIComponent(String(sourceId));
  switch (sourceType) {
    case "photography_order": return `/staff/photography/orders/${id}`;
    case "kosha_booking": return `/admin/invoice/${id}?type=kosha`;
    case "order":
    case "rental_order": return `/admin/invoice/${id}`;
    case "service_order": return `/admin/invoice/${id}?type=booking`;
    case "sales_invoice": return `/admin/sales?invoice=${id}`;
    case "purchase_invoice": return `/admin/purchases?invoice=${id}`;
    case "receipt_voucher": return `/admin/accounting?tab=receipts&focus=${id}`;
    case "payment_voucher": return `/admin/accounting?tab=payments&focus=${id}`;
    case "payroll_run": return `/admin/hr?tab=payroll&focus=${id}`;
    case "expense": return `/admin/finance/expenses?focus=${id}`;
    case "vehicle_expense": {
      const vehicleId = /^VE-(\d+)-/.exec(String(referenceNo ?? ""))?.[1];
      return `/admin/command-center?tab=vehicle-profitability${vehicleId ? `&vehicle=${encodeURIComponent(vehicleId)}` : ""}`;
    }
    default: return null;
  }
}
