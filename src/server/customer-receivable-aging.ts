import type { Pool } from "pg";
import { z } from "zod";

export const agingBuckets = ["not-due", "1-30", "31-60", "61-90", "91-plus", "unknown"] as const;
export type CustomerAgingBucket = typeof agingBuckets[number];

export const parseCustomerAgingFilters = z.object({
  q: z.string().trim().max(100).optional(),
  bucket: z.enum(agingBuckets).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

type Filters = z.infer<typeof parseCustomerAgingFilters>;
type AgingRow = {
  sourceType: "sales_invoice" | "order" | "service_order" | "kosha_booking" | "installment";
  sourceId: number;
  customerId: number | null;
  customerName: string;
  reference: string;
  contractNo: string | null;
  dueDate: string | null;
  bucket: CustomerAgingBucket;
  daysLate: number | null;
  remaining: string;
  pending: string;
};
type BucketTotals = { count: number; amount: string };
export type CustomerReceivableAgingResult = {
  date: string;
  buckets: Record<CustomerAgingBucket, BucketTotals>;
  pending: string;
  total: string;
  reviewContracts: number;
  count: number;
  rows: AgingRow[];
};

// A plan provides the dated parts of its invoice balance. Once selected, its
// invoice is never added as a second open item. Unallocated amounts are outside
// the schedule and ledger links that cannot identify a specific payment need
// reconciliation before the contract can be aged.
const agingQuery = `
  WITH report_date AS (
    SELECT coalesce($1::date, (statement_timestamp() AT TIME ZONE 'Asia/Baghdad')::date) AS day
  ), plans AS (
    SELECT DISTINCT ON (i.id)
      p.id,p.contract_no,i.id invoice_id,i.customer_id,i.customer_name
    FROM installment_contracts p
    JOIN sales_invoices i ON i.id = coalesce(p.sales_invoice_id,p.source_id) AND p.source_type='sales_invoice'
    WHERE p.status IN ('active','paused','overdue','completed')
      AND i.status='active' AND NOT coalesce(i.financially_reversed,false) AND coalesce(i.is_internal,0)=0
    ORDER BY i.id, (p.status='completed'),p.id DESC
  ), documents AS (
    SELECT 'sales_invoice'::text source_type,i.id source_id,i.customer_id,i.customer_name,
      i.invoice_no reference,i.due_date,least(i.total,i.remaining_amount) remaining
    FROM sales_invoices i
    WHERE i.status='active' AND NOT coalesce(i.financially_reversed,false) AND coalesce(i.is_internal,0)=0
      AND i.remaining_amount > 0 AND i.total > 0
      AND NOT EXISTS (SELECT 1 FROM plans p WHERE p.invoice_id=i.id)
    UNION ALL
    SELECT 'order',o.id,o.customer_id,o.customer_name,coalesce(o.tracking_code,'ORD-'||o.id),
      o.due_date,least(o.total,o.remaining_amount)
    FROM orders o
    WHERE o.archived_at IS NULL AND o.status <> 'cancelled' AND NOT coalesce(o.financially_reversed,false)
      AND o.remaining_amount > 0 AND o.total > 0
    UNION ALL
    SELECT 'service_order',s.id,s.customer_id,s.customer_name,coalesce(s.tracking_code,'SRV-'||s.id),
      s.due_date,least(s.total_amount,s.remaining_amount)
    FROM service_orders s
    WHERE s.archived_at IS NULL AND s.status <> 'cancelled' AND NOT coalesce(s.financially_reversed,false)
      AND s.remaining_amount > 0 AND s.total_amount > 0
      AND coalesce(s.custom_fields->>'sourceType',s.custom_fields->>'bookingSource','')
        NOT IN ('sales_invoice','store','order','rental','rental_order')
      AND coalesce(s.custom_fields->>'externalReference','') !~ '^booking-link:(sales_invoice|store|order|rental|rental_order):'
      AND coalesce(s.custom_fields->>'salesInvoiceId',s.custom_fields->>'storeOrderId',s.custom_fields->>'rentalOrderId','')=''
    UNION ALL
    SELECT 'kosha_booking',k.id,k.customer_id,k.customer_name,coalesce(k.tracking_code,'KB-'||k.id),
      k.due_date,least(k.total_amount,k.remaining_amount)
    FROM kosha_bookings k
    WHERE k.archived_at IS NULL AND k.status <> 'cancelled'
      AND k.remaining_amount > 0 AND k.total_amount > 0
  ), receipts_pending AS (
    SELECT a.source_type,a.source_id,sum(a.amount) amount
    FROM receipt_voucher_allocations a
    JOIN receipt_vouchers v ON v.id=a.receipt_voucher_id AND v.approval_status='pending'
    WHERE a.posted_at IS NULL
    GROUP BY a.source_type,a.source_id
  ), document_rows AS (
    SELECT d.*,NULL::text contract_no,
      coalesce(p.amount,0.00) + coalesce(f.amount,0.00) pending
    FROM documents d
    LEFT JOIN receipts_pending p ON p.source_type=d.source_type AND p.source_id=d.source_id
    LEFT JOIN LATERAL (
      SELECT sum(ft.amount) amount
      FROM financial_transactions ft
      WHERE ft.source_type=d.source_type AND ft.source_id=d.source_id::text
        AND ft.approval_status='pending' AND ft.direction='revenue' AND ft.reversed_transaction_id IS NULL
    ) f ON true
  ), plan_payments AS (
    SELECT p.id,p.contract_id,
      CASE
        WHEN f.id IS NULL OR f.source_type IS DISTINCT FROM 'installment_payment'
          OR f.source_id IS DISTINCT FROM p.id::text OR f.direction IS DISTINCT FROM 'revenue'
          OR f.source_event IS DISTINCT FROM 'collection'
          OR f.amount IS DISTINCT FROM p.amount OR EXISTS (
            SELECT 1 FROM financial_transactions reversal
            WHERE reversal.reversed_transaction_id=f.id AND reversal.approval_status='executed'
          ) THEN 'review'
        WHEN f.approval_status IN ('executed','pending','rejected','draft') THEN f.approval_status
        ELSE 'review'
      END payment_stage
    FROM installment_payments p
    JOIN plans c ON c.id=p.contract_id
    LEFT JOIN financial_transactions f ON f.id=p.financial_transaction_id
    WHERE p.status='posted' AND p.reversed_at IS NULL
  ), unavailable_plans AS (
    SELECT c.id, c.invoice_id
    FROM plans c
    WHERE EXISTS (SELECT 1 FROM plan_payments p WHERE p.contract_id=c.id AND p.payment_stage='review')
      OR NOT EXISTS (SELECT 1 FROM installment_schedule s WHERE s.contract_id=c.id AND NOT s.is_cancelled)
  ), schedule_amounts AS (
    SELECT s.id, s.installment_no,p.customer_id,p.customer_name,p.contract_no,s.due_date,
      greatest(s.original_amount - coalesce(sum(a.amount) FILTER (WHERE pay.payment_stage='executed'),0.00),0.00) remaining,
      coalesce(sum(a.amount) FILTER (WHERE pay.payment_stage='pending'),0.00) pending
    FROM plans p
    JOIN installment_schedule s ON s.contract_id=p.id AND NOT s.is_cancelled
    LEFT JOIN installment_payment_allocations a ON a.installment_id=s.id
    LEFT JOIN plan_payments pay ON pay.id=a.payment_id AND pay.contract_id=p.id
    WHERE NOT EXISTS (SELECT 1 FROM unavailable_plans u WHERE u.id=p.id)
    GROUP BY s.id,s.installment_no,p.customer_id,p.customer_name,p.contract_no,s.due_date,s.original_amount
  ), open_items AS (
    SELECT * FROM document_rows
    UNION ALL
    SELECT 'installment',id,customer_id,customer_name,contract_no||' · '||installment_no,
      due_date,remaining,contract_no,pending
    FROM schedule_amounts
    WHERE remaining>0
  ), named AS (
    SELECT i.source_type,i.source_id,i.customer_id,
      coalesce(nullif(c.name,''),nullif(i.customer_name,''),'زبون غير مسمى') customer_name,
      i.reference,i.contract_no,i.due_date,i.remaining,i.pending,rd.day-i.due_date days_late
    FROM open_items i
    LEFT JOIN customers c ON c.id=i.customer_id
    CROSS JOIN report_date rd
  ), aged AS (
    SELECT *, CASE
      WHEN due_date IS NULL THEN 'unknown'
      WHEN days_late <= 0 THEN 'not-due'
      WHEN days_late <= 30 THEN '1-30'
      WHEN days_late <= 60 THEN '31-60'
      WHEN days_late <= 90 THEN '61-90'
      ELSE '91-plus'
    END bucket
    FROM named
    WHERE $2::text IS NULL OR strpos(lower(customer_name),lower($2))>0 OR strpos(lower(reference),lower($2))>0
  ), totals AS (
    SELECT bucket,count(*)::int count,sum(remaining)::text amount FROM aged GROUP BY bucket
  ), selected AS (
    SELECT source_type "sourceType", source_id "sourceId",customer_id "customerId",
      customer_name "customerName",reference,contract_no "contractNo",due_date::text "dueDate",bucket,
      CASE WHEN days_late IS NOT NULL THEN greatest(days_late,0) END "daysLate",
      remaining::text,pending::text,days_late
    FROM aged
    WHERE $3::text IS NULL OR bucket=$3
    ORDER BY days_late DESC NULLS LAST,source_type,source_id
    LIMIT $4 OFFSET $5
  )
  SELECT (SELECT day::text FROM report_date) date,
    coalesce((SELECT jsonb_object_agg(bucket,jsonb_build_object('count',count,'amount',amount)) FROM totals),'{}'::jsonb) buckets,
    (SELECT coalesce(sum(pending),0.00)::text FROM aged) pending,
    (SELECT coalesce(sum(remaining),0.00)::text FROM aged) total,
    (SELECT count(*)::int FROM unavailable_plans) "reviewContracts",
    (SELECT count(*)::int FROM aged WHERE $3::text IS NULL OR bucket=$3) count,
    coalesce((SELECT jsonb_agg(to_jsonb(selected)-'days_late' ORDER BY days_late DESC NULLS LAST,"sourceType","sourceId") FROM selected),'[]'::jsonb) rows
`;

export async function readCustomerReceivableAging(
  filters: Filters,
  database: Pick<Pool, "query">,
  calendarDay?: string,
): Promise<CustomerReceivableAgingResult> {
  const result = await database.query<CustomerReceivableAgingResult>(agingQuery, [
    calendarDay ?? null,
    filters.q || null,
    filters.bucket ?? null,
    filters.limit,
    (filters.page - 1) * filters.limit,
  ]);
  const row = result.rows[0];
  if (!row) throw new Error("Customer aging query returned no summary");
  const buckets = Object.fromEntries(agingBuckets.map((bucket) => [
    bucket, row.buckets[bucket] ?? { count: 0, amount: "0.00" },
  ])) as CustomerReceivableAgingResult["buckets"];
  return { ...row, buckets };
}
