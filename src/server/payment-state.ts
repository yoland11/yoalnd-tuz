import { sql } from "drizzle-orm";
import { reconcilePartnershipPaymentState, type PartnershipPaymentSource, type PartnershipPaymentState } from "./vehicle-partnership/payment-state";
import { reconcilePartnershipDriverPaymentState, type DriverPaymentState } from "./vehicle-partnership/driver-payment-state";
import { readResearchCanonicalPaymentState, researchOrderForInvoice } from "./research-payment-state";

/**
 * The canonical, server-side view of a document's official payment state.
 *
 * Only executed financial transactions and posted receipt allocations count.
 * Pending, rejected and draft requests are intentionally excluded.  This
 * module owns the final paid/remaining/status update; source modules must not
 * infer the value from client input or a previously stored payment status.
 */
type DocumentPaymentStateSourceType =
  | "sales_invoice"
  | "purchase_invoice"
  | "kosha_booking"
  | "order"
  | "service_order"
  | "graduation_order"
  | "photography_order"
  | "rental_order"
  | "research_order";
export type PaymentStateSourceType = DocumentPaymentStateSourceType | PartnershipPaymentSource | "vehicle_partnership_driver_entitlement";

type SourceConfig = {
  table: string;
  total: string;
  paid: string;
  remaining: string;
  status: string;
  /** Some legacy source tables deliberately do not carry an updated_at field. */
  touchesUpdatedAt?: boolean;
  direction: "revenue" | "expense";
  receiptAllocations: boolean;
};

// Every identifier here is a fixed application-owned SQL identifier. Never
// accept table or column names from a request.
const SOURCES: Record<DocumentPaymentStateSourceType, SourceConfig> = {
  sales_invoice: { table: "sales_invoices", total: "total", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  purchase_invoice: { table: "purchase_invoices", total: "total", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "expense", receiptAllocations: false },
  kosha_booking: { table: "kosha_bookings", total: "total_amount", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  order: { table: "orders", total: "total", paid: "deposit_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  // service_orders is a legacy table without updated_at. Reconciliation must
  // remain compatible with existing records instead of failing the entire
  // approval transaction after cash-box posting has begun.
  service_order: { table: "service_orders", total: "total_amount", paid: "deposit_amount", remaining: "remaining_amount", status: "payment_status", touchesUpdatedAt: false, direction: "revenue", receiptAllocations: true },
  graduation_order: { table: "graduation_orders", total: "total_amount", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  photography_order: { table: "photography_orders", total: "total_amount", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  rental_order: { table: "rental_orders", total: "total_amount", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
  research_order: { table: "research_orders", total: "total_amount", paid: "paid_amount", remaining: "remaining_amount", status: "payment_status", direction: "revenue", receiptAllocations: true },
};

export type ReconciledPaymentState = {
  sourceType: PaymentStateSourceType;
  sourceId: number;
  totalAmount: string;
  approvedPaidAmount: string;
  remainingAmount: string;
  paymentStatus: "unpaid" | "partial" | "paid";
  /**
   * All approved money on the document before "paid" is capped at the total. Above the total means
   * the same money was recorded twice (for example a cashier payment and a receipt voucher), which
   * the capped snapshot would otherwise hide. Absent for sources with their own engine (research).
   */
  collectedAmount?: string;
};

/** The direction that adds money to a document (revenue for sales/bookings, expense for purchases). */
export function paymentCollectionDirection(sourceType: string | null | undefined): "revenue" | "expense" | null {
  return sourceType && Object.prototype.hasOwnProperty.call(SOURCES, sourceType)
    ? SOURCES[sourceType as DocumentPaymentStateSourceType].direction
    : null;
}

/**
 * Read-only: what a new receipt may still collect on a document, from approved money (the same
 * canonical CTEs as reconciliation, never the stored snapshot: some legacy collection paths lower
 * the stored remaining before approval). Money already waiting for approval on the same document (a
 * cashier payment request, or another receipt voucher that is not approved yet) is subtracted too:
 * without that, both get approved later and the document is paid twice. Returns null where this
 * check does not apply (expense documents; research receivables and their mirror invoices, which
 * have their own engine and approval guard).
 */
export async function readCollectionHeadroom(
  tx: { execute: (query: any) => Promise<any> },
  sourceType: string,
  sourceId: number,
): Promise<{ remaining: number; pendingRequests: number; pendingReceipts: number; available: number } | null> {
  if (!Object.prototype.hasOwnProperty.call(SOURCES, sourceType) || !Number.isInteger(sourceId) || sourceId <= 0) return null;
  const type = sourceType as DocumentPaymentStateSourceType;
  if (SOURCES[type].direction !== "revenue" || type === "research_order") return null;
  if (type === "sales_invoice" && (await researchOrderForInvoice(tx, sourceId))) return null;
  const { ctes } = await canonicalPaymentCtes(tx, type, sourceId, false);
  const result = await tx.execute(sql`
    ${ctes}
    SELECT greatest(computed.total_amount - computed.approved_paid - computed.credits, 0)::text AS remaining,
      (SELECT coalesce(sum(f.amount::numeric), 0) FROM financial_transactions f
        WHERE f.source_type = ${type} AND f.source_id = ${String(sourceId)}
          AND f.approval_status IN ('pending', 'draft') AND f.direction = 'revenue')::text AS pending_requests,
      (SELECT coalesce(sum(a.amount::numeric), 0) FROM receipt_voucher_allocations a
        JOIN receipt_vouchers v ON v.id = a.receipt_voucher_id
        WHERE a.source_type = ${type} AND a.source_id = ${sourceId}
          AND a.posted_at IS NULL AND a.reversed_at IS NULL
          AND v.approval_status IN ('pending', 'draft'))::text AS pending_receipts
    FROM computed
  `);
  const row = (result.rows ?? [])[0] as { remaining: string; pending_requests: string; pending_receipts: string } | undefined;
  if (!row) return null;
  const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100) / 100;
  const remaining = cents(row.remaining);
  const pendingRequests = cents(row.pending_requests);
  const pendingReceipts = cents(row.pending_receipts);
  return { remaining, pendingRequests, pendingReceipts, available: Math.max(cents(remaining - pendingRequests - pendingReceipts), 0) };
}

export function isPaymentStateSourceType(value: string | null | undefined): value is PaymentStateSourceType {
  return value === "vehicle_partnership_right" || value === "vehicle_partnership_settlement" || value === "vehicle_partnership_driver_entitlement" || Boolean(value && Object.prototype.hasOwnProperty.call(SOURCES, value));
}

// Grouped sales returns (migration 0130) lower an invoice's remaining debt
// through applied invoice_credit settlements. They are not cash: paid_amount
// stays the money actually received. Until the table exists the term is zero.
let salesReturnCreditsReady = false;
async function salesReturnCreditsAvailable(tx: { execute: (query: any) => Promise<any> }) {
  if (salesReturnCreditsReady) return true;
  const result = await tx.execute(sql`SELECT to_regclass('public.sales_return_settlements') IS NOT NULL AS ready`);
  salesReturnCreditsReady = (result.rows ?? [])[0]?.ready === true;
  return salesReturnCreditsReady;
}

/**
 * The canonical money CTEs for one document, ending in `computed` (total_amount, approved_paid,
 * credits). Shared by the reconciliation UPDATE and by read-only checks, so both always count the
 * same approved money. `lock` adds FOR UPDATE on the document row.
 */
async function canonicalPaymentCtes(
  tx: { execute: (query: any) => Promise<any> },
  sourceType: DocumentPaymentStateSourceType,
  sourceId: number,
  lock: boolean,
) {
  const config = SOURCES[sourceType];
  const table = sql.raw(config.table);
  const total = sql.raw(config.total);
  const allocations = config.receiptAllocations
    ? sql`, allocations AS (
        SELECT coalesce(sum(greatest(a.amount::numeric - coalesce(a.reversed_amount::numeric, 0), 0)), 0)::numeric AS value
        FROM receipt_voucher_allocations a
        JOIN receipt_vouchers v ON v.id = a.receipt_voucher_id
        WHERE a.source_type = ${sourceType}
          AND a.source_id = ${sourceId}
          AND a.posted_at IS NOT NULL
          AND coalesce(v.approval_status, 'executed') = 'executed'
      )`
    : sql`, allocations AS (SELECT 0::numeric AS value)`;
  // Installment cash has its own source identity. It is disjoint from direct
  // sales-invoice collections and receipt allocations, including net reversals.
  const installments = sourceType === "sales_invoice"
    ? sql`, installment_financials AS (
        SELECT coalesce(sum(CASE WHEN f.direction='revenue' THEN f.amount::numeric ELSE -f.amount::numeric END),0)::numeric AS value
        FROM financial_transactions f
        WHERE f.approval_status='executed' AND (
          (f.source_type='installment_payment' AND EXISTS (
            SELECT 1 FROM installment_payments p JOIN installment_contracts c ON c.id=p.contract_id
            WHERE p.id::text=f.source_id AND c.sales_invoice_id=${sourceId}
          )) OR (f.source_type='installment_contract' AND f.source_event IN ('payment','reconciliation','reversal') AND EXISTS (
            SELECT 1 FROM installment_contracts c WHERE c.id::text=f.source_id AND c.sales_invoice_id=${sourceId}
          ))
        )
      )`
    : sql`, installment_financials AS (SELECT 0::numeric AS value)`;
  const returnCredits = sourceType === "sales_invoice" && (await salesReturnCreditsAvailable(tx))
    ? sql`, return_credits AS (
        SELECT coalesce(sum(s.amount::numeric), 0)::numeric AS value
        FROM sales_return_settlements s
        WHERE s.kind = 'invoice_credit' AND s.status = 'applied' AND s.invoice_id = ${sourceId}
      )`
    : sql`, return_credits AS (SELECT 0::numeric AS value)`;
  // A deposit is a liability until one approved noncash application settles
  // this original rental. Its reversal restores both liability and receivable.
  // Financial source strings require no new table, keeping legacy installs safe.
  const rentalDepositApplications = sourceType === "rental_order"
    ? sql`, rental_deposit_applications AS (
        SELECT coalesce(sum(CASE WHEN direction='expense' THEN amount::numeric ELSE -amount::numeric END),0)::numeric AS value
        FROM financial_transactions
        WHERE source_type='equipment_rental_deposit' AND source_id=${String(sourceId)}
          AND transaction_type IN ('er_deposit_apply','er_deposit_apply_reversal')
          AND approval_status='executed'
      )`
    : sql`, rental_deposit_applications AS (SELECT 0::numeric AS value)`;

  const ctes = sql`
    WITH source AS (
      SELECT id, ${total}::numeric AS total_amount
      FROM ${table}
      WHERE id = ${sourceId}
      ${lock ? sql`FOR UPDATE` : sql``}
    ), direct_financials AS (
      SELECT coalesce(sum(CASE
        WHEN direction = ${config.direction} THEN amount::numeric
        ELSE -amount::numeric
      END), 0)::numeric AS value
      FROM financial_transactions
      WHERE source_type = ${sourceType}
        AND source_id = ${String(sourceId)}
        AND approval_status = 'executed'
    )
    ${allocations}${installments}${returnCredits}${rentalDepositApplications}, computed AS (
      SELECT source.id, source.total_amount,
        greatest(direct_financials.value + allocations.value + installment_financials.value + rental_deposit_applications.value, 0)::numeric AS approved_paid,
        greatest(return_credits.value, 0)::numeric AS credits
      FROM source, direct_financials, allocations, installment_financials, return_credits, rental_deposit_applications
    )`;
  return { config, ctes };
}

/**
 * Rebuild the stored payment snapshot from approved money inside the caller's
 * transaction. Reversal entries net against their original executed entry by
 * direction, while receipt allocation reversals reduce their allocation.
 */
export function reconcilePaymentState(
  tx: { execute: (query: any) => Promise<any> },
  input: { sourceType: "vehicle_partnership_driver_entitlement"; sourceId: string | number | null | undefined },
): Promise<DriverPaymentState>;
export function reconcilePaymentState(
  tx: { execute: (query: any) => Promise<any> },
  input: { sourceType: PartnershipPaymentSource; sourceId: string | number | null | undefined },
): Promise<PartnershipPaymentState>;
export function reconcilePaymentState(
  tx: { execute: (query: any) => Promise<any> },
  input: { sourceType: string | null | undefined; sourceId: string | number | null | undefined },
): Promise<ReconciledPaymentState | null>;
export async function reconcilePaymentState(
  tx: { execute: (query: any) => Promise<any> },
  input: { sourceType: string | null | undefined; sourceId: string | number | null | undefined },
): Promise<ReconciledPaymentState | null> {
  if (input.sourceType === "vehicle_partnership_driver_entitlement")
    return reconcilePartnershipDriverPaymentState(tx,input.sourceId);
  if (input.sourceType === "vehicle_partnership_right" || input.sourceType === "vehicle_partnership_settlement")
    return reconcilePartnershipPaymentState(tx, { sourceType: input.sourceType, sourceId: input.sourceId });
  if (!isPaymentStateSourceType(input.sourceType)) return null;
  const sourceId = Number(input.sourceId);
  if (!Number.isInteger(sourceId) || sourceId <= 0) return null;

  // A research invoice mirrors the original receivable. Either collection
  // identity (including receipt reversals and approved invoice credits) must
  // rebuild both snapshots from one disjoint history.
  if (input.sourceType === "research_order" || input.sourceType === "sales_invoice") {
    const researchId = input.sourceType === "research_order" ? sourceId : await researchOrderForInvoice(tx, sourceId);
    if (researchId) {
      const state = await readResearchCanonicalPaymentState(tx, researchId, true);
      return { ...state, sourceType: input.sourceType, sourceId };
    }
  }

  const { config, ctes } = await canonicalPaymentCtes(tx, input.sourceType as DocumentPaymentStateSourceType, sourceId, true);
  const table = sql.raw(config.table);
  const paid = sql.raw(config.paid);
  const remaining = sql.raw(config.remaining);
  const status = sql.raw(config.status);
  const updatedAt =
    config.touchesUpdatedAt !== false ? sql`, updated_at = now()` : sql``;

  const result = await tx.execute(sql`
    ${ctes}
    UPDATE ${table} document
    SET ${paid} = least(computed.total_amount, computed.approved_paid),
        ${remaining} = greatest(computed.total_amount - computed.approved_paid - computed.credits, 0),
        ${status} = CASE
          WHEN computed.total_amount <= 0 OR computed.approved_paid + computed.credits <= 0 THEN 'unpaid'
          WHEN computed.approved_paid + computed.credits >= computed.total_amount THEN 'paid'
          ELSE 'partial'
        END${updatedAt}
    FROM computed
    WHERE document.id = computed.id
    RETURNING document.id,
      computed.total_amount::text AS total_amount,
      least(computed.total_amount, computed.approved_paid)::text AS approved_paid_amount,
      greatest(computed.total_amount - computed.approved_paid - computed.credits, 0)::text AS remaining_amount,
      document.${status}::text AS payment_status,
      computed.approved_paid::text AS collected_amount
  `);
  const row = (result.rows ?? [])[0];
  if (!row) throw new Error("تعذر إعادة تسوية حالة دفع السجل المرتبط.");
  // Graduation issues a sales document for the same original order, not a
  // second collection. Project the canonical result (including pending=0 and
  // reversals) onto that document. An invoice with its own financial history
  // retains that history's authority; never erase independently posted money.
  if (input.sourceType === "graduation_order") {
    await tx.execute(sql`
      UPDATE sales_invoices invoice
      SET paid_amount = ${String(row.approved_paid_amount)},
          remaining_amount = ${String(row.remaining_amount)},
          payment_status = ${String(row.payment_status)}, updated_at = now()
      FROM graduation_orders source
      WHERE source.id = ${sourceId} AND invoice.id = source.invoice_id
        AND invoice.total::numeric = source.total_amount::numeric
        AND NOT EXISTS (SELECT 1 FROM financial_transactions f
          WHERE f.source_type = 'sales_invoice' AND f.source_id = invoice.id::text)
        AND NOT EXISTS (SELECT 1 FROM receipt_voucher_allocations a
          WHERE a.source_type = 'sales_invoice' AND a.source_id = invoice.id)
        AND NOT EXISTS (SELECT 1 FROM installment_contracts c
          WHERE c.sales_invoice_id = invoice.id)
    `);
  }
  return {
    sourceType: input.sourceType,
    sourceId,
    totalAmount: String(row.total_amount),
    approvedPaidAmount: String(row.approved_paid_amount),
    remainingAmount: String(row.remaining_amount),
    paymentStatus: String(row.payment_status) as ReconciledPaymentState["paymentStatus"],
    collectedAmount: String(row.collected_amount),
  };
}
