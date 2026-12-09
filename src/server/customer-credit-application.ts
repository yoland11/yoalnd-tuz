import { sql } from "drizzle-orm";
import { getCustomerAccountDocuments } from "./customer-account";
import { readCollectionHeadroom, reconcilePaymentState } from "./payment-state";
import { planOldestFirst } from "@/lib/oldest-first-plan";

/**
 * Moves a customer's unallocated receipt money (receipt-voucher allocations kept as
 * `customer_credit`) onto that customer's open documents. No cash moves: the money is
 * already in the cash box and already in the voucher's journal. Each moved piece stays
 * on its original voucher: the credit allocation's `reversed_amount` grows and a posted
 * allocation for the document is added, so Σ(amount − reversed_amount) per voucher is
 * unchanged, the customer statement balance is unchanged, and reversing the voucher later
 * unwinds the document allocation like any other.
 */

/** Documents whose payment state is fully canonical and that have no deposit rules. */
export const CREDIT_APPLICATION_SOURCE_TYPES = ["sales_invoice", "kosha_booking", "service_order", "order"] as const;
export type CreditApplicationSourceType = (typeof CREDIT_APPLICATION_SOURCE_TYPES)[number];

export class CustomerCreditApplicationError extends Error {
  constructor(message: string, public status: 400 | 404 | 409 = 409) {
    super(message);
    this.name = "CustomerCreditApplicationError";
  }
}

type Executor = { execute: (query: any) => Promise<any> };

export type CreditApplicationDocument = {
  sourceType: string;
  sourceId: number;
  reference: string;
  date: string | null;
  total: number;
  remaining: number;
  /** What may still be collected now: remaining minus money already waiting for approval. */
  available: number;
  supported: boolean;
  /** false = matched to this customer by phone only (the document carries no customer id). */
  linkedById: boolean;
};

export type CreditApplicationLine = { sourceType: CreditApplicationSourceType; sourceId: number; reference: string; date: string | null; amount: number };

export type CreditApplicationPreview = {
  customerId: number;
  availableCredit: number;
  documents: CreditApplicationDocument[];
  /** Oldest open document first, until the credit runs out. */
  plan: CreditApplicationLine[];
  planTotal: number;
  creditLeft: number;
};

const money = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;
const isSupported = (type: string): type is CreditApplicationSourceType =>
  (CREDIT_APPLICATION_SOURCE_TYPES as readonly string[]).includes(type);

export async function availableCustomerCredit(executor: Executor, customerId: number): Promise<number> {
  const result = await executor.execute(sql`
    SELECT coalesce(sum(greatest(a.amount::numeric - coalesce(a.reversed_amount::numeric, 0), 0)), 0)::text AS total
    FROM receipt_voucher_allocations a
    JOIN receipt_vouchers v ON v.id = a.receipt_voucher_id
    WHERE a.customer_id = ${customerId} AND a.source_type = 'customer_credit'
      AND a.posted_at IS NOT NULL AND coalesce(v.approval_status, 'executed') = 'executed'
  `);
  return money((result.rows?.[0] as { total?: string } | undefined)?.total);
}

async function openDocuments(executor: Executor, customer: { id: number; phone?: string | null }) {
  const documents = await getCustomerAccountDocuments(customer, executor);
  const open: CreditApplicationDocument[] = [];
  for (const doc of documents) {
    if (doc.remaining <= 0.005) continue;
    const supported = isSupported(doc.sourceType);
    const headroom = supported ? await readCollectionHeadroom(executor, doc.sourceType, doc.sourceId) : null;
    open.push({
      sourceType: doc.sourceType,
      sourceId: doc.sourceId,
      reference: doc.reference,
      date: doc.date,
      total: money(doc.total),
      remaining: money(doc.remaining),
      available: headroom ? money(headroom.available) : 0,
      supported: supported && Boolean(headroom),
      linkedById: doc.linkedById,
    });
  }
  return open.sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")) || a.sourceId - b.sourceId);
}

export async function previewCustomerCreditApplication(
  executor: Executor,
  customer: { id: number; phone?: string | null },
): Promise<CreditApplicationPreview> {
  const [availableCredit, documents] = await Promise.all([
    availableCustomerCredit(executor, customer.id),
    openDocuments(executor, customer),
  ]);
  const plan = planOldestFirst(availableCredit, documents).map((line) => ({
    sourceType: line.sourceType as CreditApplicationSourceType,
    sourceId: line.sourceId,
    reference: line.reference,
    date: line.date,
    amount: line.amount,
  }));
  const planTotal = money(plan.reduce((sum, line) => sum + line.amount, 0));
  return { customerId: customer.id, availableCredit, documents, plan, planTotal, creditLeft: money(availableCredit - planTotal) };
}

export type CreditApplicationResult = {
  applied: Array<{ sourceType: string; sourceId: number; reference: string; amount: number; voucherNo: string; allocationId: number }>;
  appliedTotal: number;
  creditLeft: number;
};

/**
 * Applies exactly the confirmed lines. Must run inside a transaction. Every line is
 * re-validated under lock: the document must belong to the customer, be a supported
 * type, and still have that much collectable headroom (so a retried request can never
 * apply the same credit twice), and the customer must still hold enough credit.
 */
export async function applyCustomerCredit(
  tx: Executor,
  customer: { id: number; phone?: string | null },
  lines: Array<{ sourceType: string; sourceId: number; amount: number }>,
  actor: { id: number | null; name: string },
): Promise<CreditApplicationResult> {
  if (!lines.length) throw new CustomerCreditApplicationError("لا توجد سجلات لتوزيع الرصيد عليها.", 400);
  // One application per customer at a time.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ajn:customer-credit:${customer.id}`}))`);

  const creditRows = ((await tx.execute(sql`
    SELECT a.id, a.receipt_voucher_id, v.voucher_no,
      (a.amount::numeric - coalesce(a.reversed_amount::numeric, 0))::text AS available
    FROM receipt_voucher_allocations a
    JOIN receipt_vouchers v ON v.id = a.receipt_voucher_id
    WHERE a.customer_id = ${customer.id} AND a.source_type = 'customer_credit'
      AND a.posted_at IS NOT NULL AND coalesce(v.approval_status, 'executed') = 'executed'
      AND a.amount::numeric - coalesce(a.reversed_amount::numeric, 0) > 0.005
    ORDER BY v.date ASC, v.id ASC, a.id ASC
    FOR UPDATE OF a
  `)).rows ?? []) as Array<{ id: number; receipt_voucher_id: number; voucher_no: string; available: string }>;
  const credit = creditRows.map((row) => ({ ...row, left: money(row.available) }));
  const totalCredit = money(credit.reduce((sum, row) => sum + row.left, 0));

  const documents = await getCustomerAccountDocuments(customer, tx);
  const byKey = new Map(documents.map((doc) => [`${doc.sourceType}:${doc.sourceId}`, doc]));
  const merged = new Map<string, { sourceType: CreditApplicationSourceType; sourceId: number; amount: number; reference: string }>();
  for (const line of lines) {
    const amount = money(line.amount);
    if (!(amount > 0)) throw new CustomerCreditApplicationError("مبلغ التوزيع يجب أن يكون أكبر من صفر.", 400);
    if (!isSupported(line.sourceType))
      throw new CustomerCreditApplicationError("هذا النوع من السجلات لا يُسدَّد من رصيد العميل هنا.", 400);
    const key = `${line.sourceType}:${line.sourceId}`;
    const doc = byKey.get(key);
    if (!doc) throw new CustomerCreditApplicationError(`السجل ${line.sourceId} لا يتبع لهذا العميل.`, 404);
    const previous = merged.get(key);
    merged.set(key, { sourceType: line.sourceType, sourceId: line.sourceId, reference: doc.reference, amount: money((previous?.amount ?? 0) + amount) });
  }
  const requested = money([...merged.values()].reduce((sum, line) => sum + line.amount, 0));
  if (requested > totalCredit + 0.005)
    throw new CustomerCreditApplicationError(`رصيد العميل المتاح ${totalCredit.toLocaleString("en-US")} أقل من المطلوب توزيعه ${requested.toLocaleString("en-US")}. حدّث الصفحة.`);

  const applied: CreditApplicationResult["applied"] = [];
  let cursor = 0;
  for (const line of merged.values()) {
    // Lock the document before reading what it can still take.
    await reconcilePaymentState(tx, { sourceType: line.sourceType, sourceId: line.sourceId });
    const headroom = await readCollectionHeadroom(tx, line.sourceType, line.sourceId);
    if (!headroom) throw new CustomerCreditApplicationError(`السجل ${line.reference} لا يُسدَّد من رصيد العميل هنا.`, 400);
    if (line.amount > headroom.available + 0.005) {
      const waiting = money(headroom.pendingRequests + headroom.pendingReceipts);
      throw new CustomerCreditApplicationError(
        waiting > 0
          ? `على ${line.reference} مبلغ ${waiting.toLocaleString("en-US")} بانتظار الاعتماد؛ المتاح الآن ${headroom.available.toLocaleString("en-US")}. اعتمده أو ارفضه ثم أعد المحاولة.`
          : `المتبقي على ${line.reference} صار ${headroom.available.toLocaleString("en-US")}؛ على الأغلب تسدد قبل قليل. حدّث الصفحة.`,
      );
    }
    let need = line.amount;
    while (need > 0.005) {
      const source = credit[cursor];
      if (!source) throw new CustomerCreditApplicationError("رصيد العميل لا يكفي. حدّث الصفحة.");
      const take = money(Math.min(source.left, need));
      if (take <= 0) { cursor += 1; continue; }
      await tx.execute(sql`
        UPDATE receipt_voucher_allocations
        SET reversed_amount = coalesce(reversed_amount::numeric, 0) + ${take}
        WHERE id = ${Number(source.id)}
          AND amount::numeric - coalesce(reversed_amount::numeric, 0) >= ${take} - 0.005
      `);
      const inserted = await tx.execute(sql`
        INSERT INTO receipt_voucher_allocations (receipt_voucher_id, customer_id, source_type, source_id, amount, posted_at)
        VALUES (${Number(source.receipt_voucher_id)}, ${customer.id}, ${line.sourceType}, ${line.sourceId}, ${take}, now())
        RETURNING id
      `);
      const allocationId = Number((inserted.rows?.[0] as { id?: number } | undefined)?.id);
      await tx.execute(sql`
        INSERT INTO financial_audit_logs (transaction_id, action, actor_id, actor_name, old_values, new_values, reason)
        VALUES (NULL, 'customer_credit_applied', ${actor.id}, ${actor.name},
          ${JSON.stringify({ creditAllocationId: Number(source.id), creditBefore: source.left })}::jsonb,
          ${JSON.stringify({ customerId: customer.id, voucherId: Number(source.receipt_voucher_id), voucherNo: source.voucher_no, allocationId, sourceType: line.sourceType, sourceId: line.sourceId, amount: take })}::jsonb,
          ${`توزيع رصيد العميل على ${line.reference}`})
      `);
      applied.push({ sourceType: line.sourceType, sourceId: line.sourceId, reference: line.reference, amount: take, voucherNo: source.voucher_no, allocationId });
      source.left = money(source.left - take);
      need = money(need - take);
      if (source.left <= 0.005) cursor += 1;
    }
    const state = await reconcilePaymentState(tx, { sourceType: line.sourceType, sourceId: line.sourceId });
    if (state?.collectedAmount != null && money(state.collectedAmount) > money(state.totalAmount) + 0.005)
      throw new CustomerCreditApplicationError(`المقبوض على ${line.reference} سيصبح أكبر من إجماليه. لم يُوزَّع شيء.`);
  }
  const appliedTotal = money(applied.reduce((sum, row) => sum + row.amount, 0));
  return { applied, appliedTotal, creditLeft: money(totalCredit - appliedTotal) };
}
