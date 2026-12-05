import { sql } from "drizzle-orm";

export function availableCustomerCreditSql(customerId: number) {
  return sql`
    SELECT coalesce(sum(greatest(a.amount - coalesce(a.reversed_amount, 0.00), 0.00)), 0.00)::text AS total
    FROM receipt_voucher_allocations a
    JOIN receipt_vouchers v ON v.id = a.receipt_voucher_id
    WHERE a.customer_id = ${customerId} AND a.source_type = 'customer_credit'
      AND a.posted_at IS NOT NULL AND coalesce(v.approval_status, 'executed') = 'executed'
  `;
}
