import type { Pool } from "pg";
import { z } from "zod";

const statementDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((iso) => {
  const value = new Date(`${iso}T00:00:00Z`);
  return !iso.startsWith("0000")
    && Number.isFinite(value.getTime())
    && value.toISOString().slice(0, 10) === iso;
}, "التاريخ غير صالح");

export const parseSupplierStatementFilters = z.object({
  supplierId: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().max(2147483647)),
  from: statementDate,
  to: statementDate,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(250).default(25),
}).refine(({ from, to }) => from <= to, {
  path: ["to"], message: "تاريخ النهاية يسبق البداية",
});

export type SupplierStatementRow = {
  id: number;
  date: string;
  kind: "purchase" | "payment" | "reversal";
  reference: string;
  invoiceId: number;
  invoiceNo: string;
  paymentMethod: string | null;
  amount: string;
  status: "recorded" | "excluded" | "pending";
  effect: string | null;
  balance: string;
};

export type SupplierAccountStatement = {
  supplier: { id: number; name: string; code: string | null; configuredOpening: string };
  summary: {
    opening: string;
    purchases: string;
    payments: string;
    reversals: string;
    closing: string;
    pendingCount: number;
    pendingRequested: string;
    currentInvoiceRemaining: string;
    unreconciledInvoiceCount: number;
  };
  rows: SupplierStatementRow[];
  total: number;
};

// Purchase invoice face amounts and individually posted payment movements are
// separate sources. Read the transaction direction used by payment-state.ts
// and never count an invoice's cached paid_amount as another payment.
const supplierStatementSql = `
  WITH supplier AS (
    SELECT id, name, supplier_code, opening_balance FROM suppliers WHERE id = $1
  ), invoices AS (
    SELECT pi.id, pi.invoice_no, pi.date, pi.total, pi.paid_amount, pi.remaining_amount, pi.status
    FROM purchase_invoices pi JOIN supplier s ON s.id = pi.supplier_id
  ), payments AS (
    SELECT t.id, t.transaction_no, t.transaction_date, t.amount, t.direction, t.payment_method,
      t.approval_status, i.id invoice_id, i.invoice_no, i.status invoice_status
    FROM invoices i
    JOIN financial_transactions t ON t.source_type = 'purchase_invoice' AND t.source_id = i.id::text
    WHERE t.approval_status IN ('executed', 'pending') AND t.direction IN ('expense', 'revenue')
  ), movements AS (
    SELECT i.id, i.date, 'purchase' kind, i.invoice_no reference, i.id invoice_id, i.invoice_no,
      NULL::text method, i.total amount, 0 sort_priority,
      CASE WHEN i.status = 'active' THEN 'recorded' ELSE 'excluded' END status,
      CASE WHEN i.status = 'active' THEN i.total ELSE NULL END effect
    FROM invoices i WHERE i.date <= $3::date
    UNION ALL
    SELECT p.id, p.transaction_date, CASE WHEN p.direction = 'expense' THEN 'payment' ELSE 'reversal' END,
      p.transaction_no, p.invoice_id, p.invoice_no, p.payment_method, p.amount, 1,
      CASE
        WHEN p.invoice_status <> 'active' THEN 'excluded'
        WHEN p.approval_status = 'pending' THEN 'pending'
        ELSE 'recorded'
      END,
      CASE WHEN p.invoice_status = 'active' AND p.approval_status = 'executed'
        THEN CASE WHEN p.direction = 'expense' THEN -p.amount ELSE p.amount END
      END
    FROM payments p WHERE p.transaction_date <= $3::date
      AND (p.approval_status = 'executed' OR p.transaction_date >= $2::date)
  ), totals AS (
    SELECT coalesce(sum(effect) FILTER (WHERE date < $2::date),0.00) opening,
      coalesce(sum(amount) FILTER (WHERE date >= $2::date AND kind = 'purchase' AND status = 'recorded'),0.00) purchases,
      coalesce(sum(amount) FILTER (WHERE date >= $2::date AND kind = 'payment' AND status = 'recorded'),0.00) payments,
      coalesce(sum(amount) FILTER (WHERE date >= $2::date AND kind = 'reversal' AND status = 'recorded'),0.00) reversals,
      coalesce(sum(effect),0.00) closing,
      count(*) FILTER (WHERE date >= $2::date AND status = 'pending')::int pending_count,
      coalesce(sum(amount) FILTER (WHERE date >= $2::date AND status = 'pending'),0.00) pending_requested,
      count(*) FILTER (WHERE date >= $2::date)::int total
    FROM movements
  ), running AS (
    SELECT m.*, totals.opening + coalesce(sum(m.effect) OVER (ORDER BY m.date, m.sort_priority, m.id ROWS UNBOUNDED PRECEDING),0.00) balance
    FROM movements m CROSS JOIN totals WHERE m.date >= $2::date
  ), page AS (
    SELECT id, date::text, kind, reference, invoice_id "invoiceId", invoice_no "invoiceNo", method "paymentMethod",
      amount::text, status, effect::text, balance::text, sort_priority
    FROM running ORDER BY date DESC, sort_priority DESC, id DESC LIMIT $4 OFFSET $5
  ), posted AS (
    SELECT invoice_id, sum(CASE WHEN direction = 'expense' THEN amount ELSE -amount END) paid
    FROM payments WHERE approval_status = 'executed' GROUP BY invoice_id
  ), snapshots AS (
    SELECT coalesce(sum(i.remaining_amount),0.00) current_invoice_remaining,
      count(*) FILTER (WHERE
        i.paid_amount <> least(i.total, greatest(coalesce(p.paid,0),0))
        OR i.remaining_amount <> greatest(i.total - greatest(coalesce(p.paid,0),0),0)
      )::int unreconciled_invoice_count
    FROM invoices i LEFT JOIN posted p ON p.invoice_id = i.id WHERE i.status = 'active'
  )
  SELECT jsonb_build_object('id', s.id, 'name', s.name, 'code', s.supplier_code,
      'configuredOpening', s.opening_balance::text) supplier,
    jsonb_build_object('opening', totals.opening::text, 'purchases', totals.purchases::text,
      'payments', totals.payments::text, 'reversals', totals.reversals::text, 'closing', totals.closing::text,
      'pendingCount', totals.pending_count, 'pendingRequested', totals.pending_requested::text,
      'currentInvoiceRemaining', snapshots.current_invoice_remaining::text,
      'unreconciledInvoiceCount', snapshots.unreconciled_invoice_count) summary,
    coalesce((SELECT jsonb_agg(to_jsonb(page) - 'sort_priority' ORDER BY date DESC, sort_priority DESC, id DESC) FROM page),'[]') rows,
    totals.total
  FROM supplier s CROSS JOIN totals CROSS JOIN snapshots
`;

export async function readSupplierStatement(
  filters: z.infer<typeof parseSupplierStatementFilters>,
  database: Pick<Pool, "query">,
): Promise<SupplierAccountStatement | null> {
  const { supplierId, from, to, page, limit } = filters;
  const result = await database.query<SupplierAccountStatement>(
    supplierStatementSql, [supplierId, from, to, limit, (page - 1) * limit],
  );
  return result.rows[0] ?? null;
}
