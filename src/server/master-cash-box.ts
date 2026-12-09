import {readClosingReopenDetail} from "./vehicle-partnership/closing-reopen-detail";
import { assertGenericEquipmentRentalInput, isEquipmentRentalFinancial, lockEquipmentRentalReceiptSources, executeEquipmentRentalFinancial, rejectEquipmentRentalFinancial, reverseEquipmentRentalFinancial } from "./equipment-rental-finance";
import { equipmentRentalEffect, type EquipmentRentalMoneyKind } from "../lib/equipment-rental-finance";
import { equipmentRentalCashPredicate, equipmentRentalOperatingPredicate } from "./equipment-rental-classification";
import { randomUUID } from "node:crypto";
import { assertGenericFinancialSourceInput, resolvePartnershipFinancialEffect, partnershipCashPredicate, partnershipOperatingPredicate } from "./vehicle-partnership/financial-classification";
import { preparePartnershipFinancialRequest, type PartnershipFinancialRequestReference } from "./vehicle-partnership/accounting";
import { authorizePartnership, type PartnershipActor } from "./vehicle-partnership/agreements";
import { appendPartnershipAudit, partnershipRows, PartnershipRepositoryError, type PartnershipExecutor } from "./vehicle-partnership/repository";
import { parseMoney } from "../lib/vehicle-partnership/money";
import { PartnershipValidationError } from "../lib/vehicle-partnership/types";
import { executePartnershipFinancialTransaction, rejectPartnershipFinancialTransaction, reversePartnershipFinancialTransaction } from "./vehicle-partnership/posting";
import { lockPartnershipOriginalVehicleExpense } from "./vehicle-partnership/costing";
import { prepareDistributionExecution, finishDistributionExecution, type DistributionExecution } from "./vehicle-partnership/distributions";
import { prepareAdvancePaymentExecution, finishAdvancePaymentExecution, type AdvancePaymentExecution } from "./vehicle-partnership/advance-payments";
import { prepareDriverPaymentExecution, finishDriverPaymentExecution, type DriverPaymentExecution } from "./vehicle-partnership/driver-payments";
import { calculatePartnershipCashPosting, calculatePartnershipCashReversal } from "../lib/vehicle-partnership/cash";
import { preparePartnershipCashReversal, finishPartnershipCashReversal, type PartnershipCashReversalPlan } from "./vehicle-partnership/cash-reversal";
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { attachBookingLinks, bookingEntityType, bookingTransactionCondition } from "./booking-cash-link";
import { z } from "zod/v4";
import {
  db,
  financialAccountsTable,
  financialAuditLogsTable,
  financialLedgerEntriesTable,
  financialTransactionsTable,
  masterCashBoxTable,
  purchaseInvoicesTable,
  salesInvoicesTable,
  companyLoansTable,
  companyLoanRepaymentsTable,
  photographyOrdersTable,
  photographyOrderEventsTable,
  photographyPaymentRequestsTable,
  vehicleExpensesTable,
} from "@workspace/db";
import { isPaymentStateSourceType, paymentCollectionDirection, reconcilePaymentState } from "./payment-state";
import { lockGraduationPaymentSource } from "./graduation-write-guard";
import { guardResearchFinancialApproval, lockResearchPaymentSources as lockResearchPaymentSourcesRaw, researchOrderForInvoice } from "./research-payment-state";
import { ResearchFinanceError } from "./research-payment-rules";
import { postApprovedInstallmentPayment, rejectPendingInstallmentPayment, reconcileLegacyInstallmentInvoice, reversePostedInstallmentPayment } from "./installment-payment-posting";

/** A known approval rule (balance, state, missing link) the reviewer can act on.
 * Same message as before, so callers that read the message are unaffected. */
export class FinancialApprovalError extends Error {
  constructor(message: string, public status: 403 | 404 | 409 = 409) {
    super(message);
    this.name = "FinancialApprovalError";
  }
}
async function lockResearchPaymentSources(...args: Parameters<typeof lockResearchPaymentSourcesRaw>) {
  try { return await lockResearchPaymentSourcesRaw(...args); }
  catch (cause) {
    if (cause instanceof ResearchFinanceError) throw new FinancialApprovalError(cause.message, cause.status === 404 ? 404 : cause.status === 403 ? 403 : 409);
    throw cause;
  }
}
const iqd = (value: number) => `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)} د.ع`;

export type FinancialActor = {
  id: number | null;
  name: string;
  role: string;
  permissions?: string[];
};

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "صيغة التاريخ غير صحيحة");
const optionalText = z.string().trim().max(2000).optional().nullable();

/** Cash movements that settle a balance-sheet account, never operating income/expense. */
function isBalanceSheetTransfer(transaction: Pick<typeof financialTransactionsTable.$inferSelect, "transactionType" | "sourceType"> & Partial<Pick<typeof financialTransactionsTable.$inferSelect,"sourceEvent"|"direction"|"reversedTransactionId">>) {
  if (transaction.sourceType === "equipment_rental_deposit" || transaction.sourceType === "equipment_rental_charge") return true;
  if (String(transaction.sourceType??"").startsWith("vehicle_partnership_") || transaction.transactionType.startsWith("vp_")) {
    const effect=resolvePartnershipFinancialEffect({...transaction,sourceEvent:transaction.sourceEvent??"",direction:transaction.direction??""});
    return effect?.operating==="none";
  }
  return ["company_loan_received", "company_loan_repayment", "employee_advance", "employee_advance_repayment"].includes(transaction.transactionType)
    || ["company_loan", "company_loan_repayment", "employee_advance"].includes(String(transaction.sourceType ?? ""));
}

/**
 * Cash direction and profit/loss classification are intentionally separate.
 * The persisted direction remains compatible with the historic cash-box
 * schema; callers receive this semantic classification for display/export.
 */
function cashMovementPresentation(transaction: Pick<typeof financialTransactionsTable.$inferSelect, "direction" | "transactionType" | "sourceType"> & Partial<Pick<typeof financialTransactionsTable.$inferSelect,"sourceEvent"|"reversedTransactionId">>) {
  if (isEquipmentRentalFinancial(transaction)) {
    const effect = equipmentRentalEffect(transaction.transactionType.replace(/^er_/, "").replace(/_reversal$/, "") as EquipmentRentalMoneyKind, transaction.transactionType.endsWith("_reversal"));
    const labels = { revenue: "تحصيل إيجار", liability_inflow: "تأمين مسترد / التزام", liability_repayment: "إعادة تأمين / تخفيض التزام", liability_settlement: "تسوية تأمين غير نقدية", receivable_charge: "رسوم مستحقة غير نقدية" };
    return { ...effect, cashDirectionLabel: effect.cashDirection === "noncash" ? "غير نقدي" : effect.cashDirection === "inflow" ? "وارد" : "صادر", accountingClassificationLabel: labels[effect.accountingClassification] };
  }
  if (String(transaction.sourceType??"").startsWith("vehicle_partnership_") || transaction.transactionType.startsWith("vp_")) {
    const effect=resolvePartnershipFinancialEffect({...transaction,sourceEvent:transaction.sourceEvent??""})!;
    return {
      cashDirection:effect.cash==="none"?"noncash" as const:effect.cash==="in"?"inflow" as const:"outflow" as const,
      cashDirectionLabel:effect.cash==="none"?"غير نقدي":effect.cash==="in"?"وارد":"صادر",
      accountingClassification:effect.operating==="none"?"partnership_transfer" as const:"expense" as const,
      accountingClassificationLabel:effect.operating==="none"?"تسوية شراكة / خارج نتيجة التشغيل":effect.reversal?"عكس مصروف شراكة":"مصروف شراكة",
    };
  }
  if (transaction.transactionType === "company_loan_received" || transaction.sourceType === "company_loan") {
    return { cashDirection: "inflow" as const, cashDirectionLabel: "وارد", accountingClassification: "liability_inflow" as const, accountingClassificationLabel: "استلام قرض / التزام" };
  }
  if (transaction.transactionType === "company_loan_repayment" || transaction.sourceType === "company_loan_repayment") {
    return { cashDirection: "outflow" as const, cashDirectionLabel: "صادر", accountingClassification: "liability_repayment" as const, accountingClassificationLabel: "تسديد قرض / تخفيض التزام" };
  }
  return transaction.direction === "revenue"
    ? { cashDirection: "inflow" as const, cashDirectionLabel: "وارد", accountingClassification: "revenue" as const, accountingClassificationLabel: "إيراد" }
    : { cashDirection: "outflow" as const, cashDirectionLabel: "صادر", accountingClassification: "expense" as const, accountingClassificationLabel: "مصروف" };
}

/** SQL counterpart of isBalanceSheetTransfer for reports and recalculation. */
function balanceSheetTransferSql() {
  return sql`(
    coalesce(${financialTransactionsTable.sourceType}, '') in ('company_loan', 'company_loan_repayment', 'employee_advance')
    or ${financialTransactionsTable.transactionType} in ('company_loan_received', 'company_loan_repayment', 'employee_advance', 'employee_advance_repayment')
    or NOT ${partnershipOperatingPredicate({sourceType:sql`${financialTransactionsTable.sourceType}`,transactionType:sql`${financialTransactionsTable.transactionType}`})}
    or NOT ${equipmentRentalOperatingPredicate({sourceType:sql`${financialTransactionsTable.sourceType}`,transactionType:sql`${financialTransactionsTable.transactionType}`})}
  )`;
}

function cashImpactSql() {
  return sql`(${partnershipCashPredicate({sourceType:sql`${financialTransactionsTable.sourceType}`,transactionType:sql`${financialTransactionsTable.transactionType}`})} AND ${equipmentRentalCashPredicate({sourceType:sql`${financialTransactionsTable.sourceType}`,transactionType:sql`${financialTransactionsTable.transactionType}`})})`;
}

/** Signed change to MASTER for a single executed financial transaction. */
export function masterCashSignedAmountSql() {
  return sql`CASE
    WHEN ${financialTransactionsTable.sourceType} = 'asset_sale' OR ${financialTransactionsTable.transactionType} = 'asset_sale' THEN
      COALESCE((
        SELECT SUM(CASE ${financialLedgerEntriesTable.entrySide}
          WHEN 'debit' THEN ${financialLedgerEntriesTable.amount}
          WHEN 'credit' THEN -${financialLedgerEntriesTable.amount}
        END)
        FROM ${financialLedgerEntriesTable}
        JOIN ${financialAccountsTable} ON ${financialAccountsTable.id} = ${financialLedgerEntriesTable.accountId}
        WHERE ${financialLedgerEntriesTable.transactionId} = ${financialTransactionsTable.id}
          AND ${financialAccountsTable.code} = '1000'
      ), CASE
        WHEN ${financialTransactionsTable.transactionType} = 'asset_sale'
          AND ${financialTransactionsTable.reversedTransactionId} IS NULL
          AND ${financialTransactionsTable.paymentMethod} <> 'transfer'
          AND ${financialTransactionsTable.balanceAfter} - ${financialTransactionsTable.balanceBefore} > 0
          AND ${financialTransactionsTable.balanceAfter} - ${financialTransactionsTable.balanceBefore} <= ${financialTransactionsTable.amount}
        THEN ${financialTransactionsTable.balanceAfter} - ${financialTransactionsTable.balanceBefore}
        ELSE 0
      END)
    WHEN ${cashImpactSql()} AND ${financialTransactionsTable.direction} = 'revenue' THEN ${financialTransactionsTable.amount}
    WHEN ${cashImpactSql()} AND ${financialTransactionsTable.direction} = 'expense' THEN -${financialTransactionsTable.amount}
    ELSE 0
  END`;
}

/** Refunds of rent reduce collections revenue; their reversals restore it. */
function operatingReversalSql() {
  return sql`CASE WHEN ${financialTransactionsTable.transactionType}='er_rent_refund' THEN true WHEN ${financialTransactionsTable.transactionType}='er_rent_refund_reversal' THEN false ELSE ${financialTransactionsTable.transactionType} LIKE '%_reversal' END`;
}

export const financialTransactionInputSchema = z.object({
  transactionDate: dateSchema.optional(),
  direction: z.enum(["revenue", "expense"], { error: "نوع الحركة مطلوب" }),
  amount: z.coerce
    .number()
    .positive("المبلغ يجب أن يكون أكبر من صفر")
    .max(999_999_999_999),
  department: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-zA-Z0-9_-]+$/, "رمز القسم غير صحيح")
    .default("general"),
  transactionType: z.string().trim().min(1, "نوع المعاملة مطلوب").max(60),
  referenceNo: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().max(500).optional().default(""),
  paymentMethod: z
    .enum(["cash", "transfer", "card", "pos", "other"])
    .default("cash"),
  sourceType: z.string().trim().max(60).optional().nullable(),
  sourceId: z
    .union([z.string(), z.number()])
    .optional()
    .nullable()
    .transform((value) => (value == null ? null : String(value))),
  sourceEvent: z.string().trim().max(60).optional().default("primary"),
  idempotencyKey: z.string().trim().max(180).optional(),
  approvalStatus: z.enum(["draft", "pending"]).optional().default("pending"),
  customerId: z.coerce.number().int().positive().optional().nullable(),
  customerName: z.string().trim().max(200).optional().nullable(),
  customerPhone: z.string().trim().max(30).optional().nullable(),
  dueDate: dateSchema.optional().nullable(),
  inventoryItemId: z.coerce.number().int().positive().optional().nullable(),
  responsibleUserId: z.coerce.number().int().positive().optional().nullable(),
  responsibleUserName: z.string().trim().max(200).optional().nullable(),
  notes: optionalText,
  attachments: z.array(z.string().max(2000)).max(20).optional().default([]),
});

export const financialTransactionPatchSchema = financialTransactionInputSchema
  .omit({ direction: true, amount: true, transactionType: true })
  .partial()
  .extend({
    direction: z.enum(["revenue", "expense"]).optional(),
    amount: z.coerce.number().positive().max(999_999_999_999).optional(),
    transactionType: z.string().trim().min(1).max(60).optional(),
    reason: z.string().trim().min(3, "سبب التعديل مطلوب").max(500),
  });

export const financialTransactionListSchema = z.object({
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  status: z
    .enum(["draft", "pending", "approved", "rejected", "executed"])
    .optional(),
  direction: z.enum(["revenue", "expense"]).optional(),
  department: z.string().trim().max(40).optional(),
  voucherType: z.string().trim().max(60).optional(),
  requestedBy: z.string().trim().max(120).optional(),
  bookingSource: z.enum(["kosha", "service"]).optional(),
  bookingId: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(120).optional().default(""),
  page: z.coerce.number().int().min(1).optional().default(1),
  // Approval feeds request a large single page so the displayed rows match
  // the dashboard badge even when older pending rows accumulate.
  limit: z.coerce.number().int().min(5).max(5000).optional().default(20),
});

const ACCOUNT_SEEDS = [
  ["1200", "ذمم العملاء", "asset", null],
  ["1300", "Employee advances", "asset", "hr"],
  ["5070", "Payroll and incentives", "expense", "hr"],
  ["5071", "Bonus expense", "expense", "hr"],
  ["5072", "Allowance expense", "expense", "hr"],
  ["2100", "Salary payable", "liability", "hr"],
  ["2200", "Payroll deductions payable", "liability", "hr"],
  ["2300", "قروض وتمويل مستحق للغير", "liability", "general"],
  ["1000", "الصندوق الرئيسي", "asset", null],
  ["4000", "إيرادات عامة", "revenue", "general"],
  ["4010", "إيرادات المتجر", "revenue", "store"],
  ["4020", "إيرادات الكوشات", "revenue", "koshas"],
  ["4030", "إيرادات التصوير", "revenue", "photography"],
  ["4040", "إيرادات الصوتيات", "revenue", "audio"],
  ["4050", "إيرادات الهدايا والتوزيعات", "revenue", "gifts"],
  ["4060", "إيرادات تجهيزات التخرج", "revenue", "graduation"],
  // Collected booking penalties (damage/loss compensation) — a SEPARATE revenue
  // classification, never mixed with normal sales/service revenue.
  ["4070", "غرامات وتلفيات", "revenue", "penalties"],
  ["5000", "مصاريف عامة", "expense", "general"],
  ["5010", "مصاريف المتجر", "expense", "store"],
  ["5020", "مصاريف الكوشات", "expense", "koshas"],
  ["5030", "مصاريف التصوير", "expense", "photography"],
  ["5040", "مصاريف الصوتيات", "expense", "audio"],
  ["5050", "مصاريف الهدايا والتوزيعات", "expense", "gifts"],
  ["5060", "مصاريف تجهيزات التخرج", "expense", "graduation"],
  ["5090", "خسائر التلف والفقدان", "expense", "inventory"],
] as const;

let masterCashTablesReady: Promise<void> | null = null;

export async function ensureMasterCashBoxTables() {
  if (!masterCashTablesReady) {
    masterCashTablesReady = db
      .execute(
        sql`select 1`,
      )
      .then(async () => {
        // Reversal / adjustment linkage columns (additive, idempotent).
        await db.execute(sql`select 1`);
        for (const [code, nameAr, accountType, department] of ACCOUNT_SEEDS) {
          await db
            .insert(financialAccountsTable)
            .values({ code, nameAr, accountType, department })
            .onConflictDoNothing();
        }
      })
      .then(() => undefined)
      .catch((error) => {
        masterCashTablesReady = null;
        throw error;
      });
  }
  await masterCashTablesReady;
}

function todayBaghdad(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baghdad",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function money(value: unknown): number {
  const parsed = Number.parseFloat(String(value ?? 0));
  return Number.isFinite(parsed)
    ? Math.round((parsed + Number.EPSILON) * 100) / 100
    : 0;
}

type FinancialCounterparty = {
  counterpartyName: string | null;
  counterpartyType: "customer" | "supplier" | "party";
  sourceReference: string | null;
};

/**
 * Historical financial rows did not always persist the customer/supplier name.
 * Enrich invoice-backed rows at read time so the cash box remains useful without
 * changing any financial record or relying on a destructive data backfill.
 */
async function attachFinancialCounterparties<T extends { sourceType: string | null; sourceId: string | null; customerName: string | null; referenceNo: string | null; direction: string; transactionType: string }>(transactions: T[]) {
  const idsFor = (sourceType: string) => [...new Set(transactions
    .filter((row) => row.sourceType === sourceType && /^\d+$/.test(String(row.sourceId ?? "")))
    .map((row) => Number(row.sourceId)))];
  const salesIds = idsFor("sales_invoice");
  const purchaseIds = idsFor("purchase_invoice");
  const [sales, purchases] = await Promise.all([
    salesIds.length
      ? db.select({ id: salesInvoicesTable.id, invoiceNo: salesInvoicesTable.invoiceNo, customerName: salesInvoicesTable.customerName }).from(salesInvoicesTable).where(inArray(salesInvoicesTable.id, salesIds))
      : Promise.resolve([]),
    purchaseIds.length
      ? db.select({ id: purchaseInvoicesTable.id, invoiceNo: purchaseInvoicesTable.invoiceNo, supplierName: purchaseInvoicesTable.supplierName }).from(purchaseInvoicesTable).where(inArray(purchaseInvoicesTable.id, purchaseIds))
      : Promise.resolve([]),
  ]);
  const salesById = new Map(sales.map((row) => [row.id, row]));
  const purchasesById = new Map(purchases.map((row) => [row.id, row]));

  return transactions.map((transaction) => {
    const sourceId = Number(transaction.sourceId);
    const salesInvoice = transaction.sourceType === "sales_invoice" ? salesById.get(sourceId) : null;
    const purchaseInvoice = transaction.sourceType === "purchase_invoice" ? purchasesById.get(sourceId) : null;
    const counterparty: FinancialCounterparty = purchaseInvoice
      ? { counterpartyName: purchaseInvoice.supplierName || transaction.customerName || null, counterpartyType: "supplier", sourceReference: purchaseInvoice.invoiceNo }
      : salesInvoice
        ? { counterpartyName: salesInvoice.customerName || transaction.customerName || null, counterpartyType: "customer", sourceReference: salesInvoice.invoiceNo }
        : { counterpartyName: transaction.customerName || null, counterpartyType: "party", sourceReference: transaction.referenceNo || null };
    return { ...transaction, ...counterparty, ...cashMovementPresentation(transaction) };
  });
}

function snapshot(row: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Date ? value.toISOString() : value,
    ]),
  );
}

function transactionNumber(id: number, date = new Date()) {
  const y = String(date.getFullYear()).slice(-2);
  const m = String(date.getMonth() + 1).padStart(2, "0");
  return `FIN-${y}${m}-${String(id).padStart(6, "0")}`;
}

function counterAccountCode(
  direction: "revenue" | "expense",
  department: string,
  transactionType: string,
) {
  // A receipt settles a customer receivable; it is not a second sale/revenue.
  // The charge remains in its originating booking/invoice journal.
  if (transactionType === "receipt_voucher") return "1200";
  if (
    transactionType === "employee_advance" ||
    transactionType === "employee_advance_repayment"
  )
    return "1300";
  if (transactionType === "payroll_settlement") return "2100";
  // Financing is a balance-sheet liability, never operating income/expense.
  if (transactionType === "company_loan_received" || transactionType === "company_loan_repayment") return "2300";
  if (direction === "expense" && transactionType === "damage_loss")
    return "5090";
  const revenue: Record<string, string> = {
    store: "4010",
    koshas: "4020",
    photography: "4030",
    audio: "4040",
    gifts: "4050",
    graduation: "4060",
  };
  const expense: Record<string, string> = {
    store: "5010",
    koshas: "5020",
    photography: "5030",
    audio: "5040",
    gifts: "5050",
    graduation: "5060",
    hr: "5070",
  };
  return direction === "revenue"
    ? (revenue[department] ?? "4000")
    : (expense[department] ?? "5000");
}

async function addAudit(
  transactionId: number | null,
  action: string,
  actor: FinancialActor,
  oldValues: Record<string, unknown> = {},
  newValues: Record<string, unknown> = {},
  reason?: string | null,
  executor: Pick<typeof db, "insert"> = db,
) {
  await executor.insert(financialAuditLogsTable).values({
    transactionId,
    action,
    actorId: actor.id,
    actorName: actor.name,
    oldValues,
    newValues,
    reason: reason?.trim() || null,
  });
}

/** Narrow trusted source path. Generic cash forms cannot select these sources.
 * Caller owns the transaction; original operation supplies every money field. */
export async function createPartnershipSourceFinancialRequest(
  executor: PartnershipExecutor,
  reference: PartnershipFinancialRequestReference,
  actor: Pick<FinancialActor, "id" | "name" | "role"> & { permissions?: readonly string[]; isActive?: boolean; allowedBranchIds?: readonly number[] },
): Promise<{id:number;approvalStatus:"pending"}> {
  const sourceActor: PartnershipActor = {id:Number(actor.id),name:actor.name,role:actor.role,permissions:actor.permissions??[],isActive:actor.isActive??true,...(actor.allowedBranchIds?{allowedBranchIds:actor.allowedBranchIds}:{})};
  authorizePartnership(sourceActor);
  const source = await preparePartnershipFinancialRequest(executor, reference, sourceActor);
  const existing = partnershipRows(await executor.execute(sql`/* vp_financial_request_replay */ SELECT id,source_type,source_id,source_event,transaction_type,transaction_date::text,direction,amount::text,approval_status,payment_method FROM financial_transactions WHERE idempotency_key=${source.idempotencyKey}`));
  if (existing.length) {
    const row = existing[0];
    if (existing.length!==1 || row.source_type!==source.sourceType || String(row.source_id)!==String(source.sourceId) || row.source_event!==source.sourceEvent || row.transaction_type!==source.transactionType || row.transaction_date!==source.transactionDate || row.direction!==source.direction || parseMoney(String(row.amount))!==parseMoney(source.amount) || row.approval_status!=="pending" || source.paymentMethod!=null&&row.payment_method!==source.paymentMethod || source.linkedFinancialTransactionId!=null&&Number(row.id)!==source.linkedFinancialTransactionId)
      throw new PartnershipRepositoryError("مرجع الطلب المالي مستخدم لبيانات أو حالة مختلفة؛ راجع المصدر",409,"CONFLICT");
    return {id:Number(row.id),approvalStatus:"pending"};
  }
  if (source.linkedFinancialTransactionId!=null)
    throw new PartnershipRepositoryError("مصدر النقل مرتبط بطلب مالي آخر؛ لا يمكن إنشاء طلب إضافي",409,"CONFLICT");
  const rows = partnershipRows(await executor.execute(sql`INSERT INTO financial_transactions (transaction_no,transaction_date,direction,amount,department,transaction_type,reference_no,description,source_type,source_id,source_event,idempotency_key,approval_status,payment_method,requested_by,requested_by_name,submitted_at) VALUES (${`FIN-TMP-${randomUUID()}`},${source.transactionDate},${source.direction},${source.amount},${source.department},${source.transactionType},${source.referenceNo},${source.description},${source.sourceType},${String(source.sourceId)},${source.sourceEvent},${source.idempotencyKey},'pending',${source.paymentMethod??"other"},${sourceActor.id},${sourceActor.name},now()) RETURNING id,approval_status`));
  const id=Number(rows[0]?.id);
  if (rows.length!==1 || !Number.isSafeInteger(id) || id<=0 || rows[0].approval_status!=="pending")
    throw new Error("Partnership financial request insert was not confirmed");
  const numbered=partnershipRows(await executor.execute(sql`UPDATE financial_transactions SET transaction_no=${transactionNumber(id)} WHERE id=${id} AND approval_status='pending' RETURNING id,approval_status`));
  if (numbered.length!==1 || Number(numbered[0].id)!==id || numbered[0].approval_status!=="pending")
    throw new Error("Partnership financial request numbering was not confirmed");
  await appendPartnershipAudit(executor,{vehicleId:source.vehicleId,partnershipId:source.partnershipId,actor:sourceActor,action:"financial_requested",reason:"طلب اعتماد مشتق من المصدر الأصلي",financialTransactionId:id,newValues:{sourceType:source.sourceType,sourceId:source.sourceId,sourceDigest:source.sourceDigest,amount:source.amount,status:"pending",...(source.sourceSnapshot?{sourceSnapshot:source.sourceSnapshot}:{})}});
  return {id,approvalStatus:"pending"};
}

export async function createFinancialTransaction(
  input: unknown,
  actor: FinancialActor,
  executor?: FinancialTransactionExecutor,
  sourceAdapter?: "equipment_rental",
): Promise<typeof financialTransactionsTable.$inferSelect> {
  assertGenericFinancialSourceInput(input);
  if (sourceAdapter !== "equipment_rental") assertGenericEquipmentRentalInput(input);
  if (!executor) await ensureMasterCashBoxTables();
  const data = financialTransactionInputSchema.parse(input);
  if (!executor && ["research_order", "graduation_order", "sales_invoice", "receipt_voucher", "installment_contract", "installment_payment"].includes(data.sourceType ?? ""))
    return db.transaction(tx => createFinancialTransaction(input, actor, tx));
  if (executor && data.direction === "revenue") { await lockGraduationPaymentSource(executor, data); await lockResearchPaymentSources(executor, data); }
  const now = new Date();
  const idempotencyKey =
    data.idempotencyKey || `manual:${actor.id ?? "system"}:${randomUUID()}`;
  const connection = executor ?? db;
  const existing = await connection.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.idempotencyKey, idempotencyKey),
  });
  if (existing) {
    assertGenericFinancialSourceInput(existing);
    if (sourceAdapter !== "equipment_rental") assertGenericEquipmentRentalInput(existing);
    return existing;
  }
  const [row] = await connection
    .insert(financialTransactionsTable)
    .values({
      transactionNo: `FIN-TMP-${randomUUID()}`,
      transactionDate: data.transactionDate ?? todayBaghdad(),
      direction: data.direction,
      amount: String(money(data.amount)),
      department: data.department,
      transactionType: data.transactionType,
      referenceNo: data.referenceNo,
      description: data.description,
      paymentMethod: data.paymentMethod === "card" ? "pos" : data.paymentMethod,
      sourceType: data.sourceType,
      sourceId: data.sourceId,
      sourceEvent: data.sourceEvent,
      idempotencyKey,
      approvalStatus: data.approvalStatus,
      requestedBy: actor.id,
      requestedByName: actor.name,
      submittedAt: data.approvalStatus === "pending" ? now : null,
      customerId: data.customerId,
      customerName: data.customerName,
      customerPhone: data.customerPhone,
      dueDate: data.dueDate,
      inventoryItemId: data.inventoryItemId,
      responsibleUserId: data.responsibleUserId,
      responsibleUserName: data.responsibleUserName,
      notes: data.notes,
      attachments: data.attachments,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const transactionNo = transactionNumber(row.id, now);
  const [saved] = await connection
    .update(financialTransactionsTable)
    .set({ transactionNo })
    .where(eq(financialTransactionsTable.id, row.id))
    .returning();
  await addAudit(
    saved.id,
    saved.approvalStatus === "pending" ? "submitted" : "created_draft",
    actor,
    {},
    snapshot(saved as any),
    undefined,
    connection,
  );
  return saved;
}

export async function updateFinancialTransaction(
  id: number,
  input: unknown,
  actor: FinancialActor,
) {
  assertGenericFinancialSourceInput(input);
  assertGenericEquipmentRentalInput(input);
  await ensureMasterCashBoxTables();
  const data = financialTransactionPatchSchema.parse(input);
  const existing = await db.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.id, id),
  });
  if (!existing) throw new Error("المعاملة غير موجودة");
  assertGenericFinancialSourceInput(existing);
  assertGenericEquipmentRentalInput(existing);
  if (!["draft", "rejected"].includes(existing.approvalStatus))
    throw new Error("لا يمكن تعديل المعاملة بعد إرسالها أو تنفيذها");
  const reason = data.reason;
  const {
    reason: _reason,
    approvalStatus: _approvalStatus,
    idempotencyKey: _key,
    ...values
  } = data;
  const update: Record<string, unknown> = { updatedAt: new Date() };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined)
      update[key] = key === "amount" ? String(money(value)) : value;
  }
  const [saved] = await db
    .update(financialTransactionsTable)
    .set(update as any)
    .where(and(
      eq(financialTransactionsTable.id, id),
      eq(financialTransactionsTable.approvalStatus, existing.approvalStatus),
    ))
    .returning();
  if (!saved) throw new Error("تغيّرت حالة المعاملة، أعد المحاولة");
  await addAudit(
    id,
    "updated",
    actor,
    snapshot(existing as any),
    snapshot(saved as any),
    reason,
  );
  return saved;
}

export async function submitFinancialTransaction(
  id: number,
  actor: FinancialActor,
) {
  await ensureMasterCashBoxTables();
  const existing = await db.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.id, id),
  });
  if (!existing) throw new Error("المعاملة غير موجودة");
  assertGenericFinancialSourceInput(existing);
  assertGenericEquipmentRentalInput(existing);
  if (!["draft", "rejected"].includes(existing.approvalStatus))
    throw new Error("المعاملة مرسلة مسبقاً");
  const [saved] = await db
    .update(financialTransactionsTable)
    .set({
      approvalStatus: "pending",
      submittedAt: new Date(),
      rejectedAt: null,
      rejectedBy: null,
      rejectedByName: "",
      rejectionReason: null,
      updatedAt: new Date(),
    })
    .where(and(
      eq(financialTransactionsTable.id, id),
      eq(financialTransactionsTable.approvalStatus, existing.approvalStatus),
    ))
    .returning();
  if (!saved) throw new Error("تغيّرت حالة المعاملة، أعد المحاولة");
  await addAudit(
    id,
    "submitted",
    actor,
    snapshot(existing as any),
    snapshot(saved as any),
  );
  return saved;
}

export async function syncSourceFinancialRequest(
  id: number,
  input: unknown,
  actor: FinancialActor,
  reason: string,
  executor?: FinancialTransactionExecutor,
): Promise<typeof financialTransactionsTable.$inferSelect> {
  assertGenericFinancialSourceInput(input);
  assertGenericEquipmentRentalInput(input);
  if (!executor) await ensureMasterCashBoxTables();
  const data = financialTransactionInputSchema.parse({
    ...(input as Record<string, unknown>),
    approvalStatus: "pending",
  });
  const connection = executor ?? db;
  let existing = await connection.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.id, id),
  });
  if (!existing) throw new Error("المعاملة المالية المرتبطة غير موجودة");
  assertGenericFinancialSourceInput(existing);
  assertGenericEquipmentRentalInput(existing);
  if (!executor && ["research_order", "graduation_order", "sales_invoice", "receipt_voucher", "installment_contract", "installment_payment"].includes(existing.sourceType ?? ""))
    return db.transaction(tx => syncSourceFinancialRequest(id, input, actor, reason, tx));
  if (executor) {
    const initial = existing;
    await lockGraduationPaymentSource(executor, initial, {requireActive:data.direction === "revenue"});
    await lockResearchPaymentSources(executor, initial, data.direction === "revenue");
    [existing] = await executor.select().from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id,id)).limit(1).for("update");
    if (!existing || existing.sourceType !== initial.sourceType || existing.sourceId !== initial.sourceId)
      throw new Error("تغيّرت هوية المعاملة؛ حدّث الصفحة وأعد المحاولة");
  }
  if (existing.approvalStatus === "executed")
    throw new Error(
      "تم تنفيذ المعاملة المالية؛ أنشئ حركة تصحيح بدلاً من تعديلها",
    );
  const [saved] = await connection
    .update(financialTransactionsTable)
    .set({
      transactionDate: data.transactionDate ?? existing.transactionDate,
      direction: data.direction,
      amount: String(money(data.amount)),
      department: data.department,
      transactionType: data.transactionType,
      description: data.description,
      paymentMethod: data.paymentMethod === "card" ? "pos" : data.paymentMethod,
      customerId: data.customerId,
      customerName: data.customerName,
      customerPhone: data.customerPhone,
      dueDate: data.dueDate,
      inventoryItemId: data.inventoryItemId,
      responsibleUserId: data.responsibleUserId,
      responsibleUserName: data.responsibleUserName,
      notes: data.notes,
      attachments: data.attachments,
      approvalStatus: "pending",
      submittedAt: new Date(),
      rejectedBy: null,
      rejectedByName: "",
      rejectedAt: null,
      rejectionReason: null,
      updatedAt: new Date(),
    })
    .where(and(
      eq(financialTransactionsTable.id, id),
      eq(financialTransactionsTable.approvalStatus, existing.approvalStatus),
    ))
    .returning();
  if (!saved) throw new Error("تغيّرت حالة المعاملة، أعد المحاولة");
  await addAudit(
    id,
    "source_synced",
    actor,
    snapshot(existing as any),
    snapshot(saved as any),
    reason,
    connection,
  );
  return saved;
}

export async function cancelFinancialTransactionRequest(
  id: number,
  actor: FinancialActor,
  reason: string,
  executor?: FinancialTransactionExecutor,
) {
  if (!executor) await ensureMasterCashBoxTables();
  const apply = async (tx: FinancialTransactionExecutor) => {
    const initial = await tx.query.financialTransactionsTable.findFirst({where:eq(financialTransactionsTable.id,id)});
    if (!initial) return null;
    if (isEquipmentRentalFinancial(initial)) return rejectEquipmentRentalFinancial(tx, initial, actor, reason);
    if (String(initial.sourceType ?? "").startsWith("vehicle_partnership_")) {
      try {
        await rejectPartnershipFinancialTransaction(tx, initial, {
          id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
        }, reason, "cancel");
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message, cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
      const [saved] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,id)).limit(1);
      if (!saved || saved.approvalStatus!=="rejected") throw new FinancialApprovalError("تعذر تأكيد إلغاء طلب الشراكة");
      return saved;
    }
    if (initial.sourceType === "vehicle_expense") await lockPartnershipOriginalVehicleExpense(tx, initial, "cancel");
    await lockGraduationPaymentSource(tx, initial, {requireActive:false});
    await lockResearchPaymentSources(tx, initial, false);
    const [existing] = await tx.select().from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id,id)).limit(1).for("update");
    if (!existing) return null;
    if (existing.sourceType !== initial.sourceType || existing.sourceId !== initial.sourceId)
      throw new Error("تغيّرت هوية المعاملة؛ حدّث الصفحة وأعد المحاولة");
    if (existing.approvalStatus === "executed")
      throw new Error("لا يمكن حذف أو إلغاء حركة مالية منفذة");
    const [row] = await tx
      .update(financialTransactionsTable)
      .set({
        approvalStatus: "rejected",
        rejectedBy: actor.id,
        rejectedByName: actor.name,
        rejectedAt: new Date(),
        rejectionReason: reason,
        updatedAt: new Date(),
      })
      .where(and(
        eq(financialTransactionsTable.id, id),
        eq(financialTransactionsTable.approvalStatus, existing.approvalStatus),
      ))
      .returning();
    if (!row) throw new FinancialApprovalError("تغيّرت حالة المعاملة، أعد المحاولة");
    // Some sources (orders, service bookings) project a payment onto the
    // document before approval. A cancelled request must not leave it paid:
    // rebuild the snapshot from approved money, exactly as approval does.
    if (isPaymentStateSourceType(existing.sourceType))
      await reconcilePaymentState(tx, { sourceType: existing.sourceType, sourceId: existing.sourceId });
    // A cancelled loan (or repayment) request leaves «بانتظار الموافقة» too.
    const loanSourceId = Number(existing.sourceId);
    if (existing.sourceType === "company_loan" && Number.isInteger(loanSourceId))
      await tx.execute(sql`UPDATE company_loans SET status = 'cancelled', updated_at = now() WHERE id = ${loanSourceId} AND status = 'pending'`);
    if (existing.sourceType === "company_loan_repayment" && Number.isInteger(loanSourceId))
      await tx.execute(sql`UPDATE company_loan_repayments SET status = 'rejected', updated_at = now() WHERE id = ${loanSourceId} AND status = 'pending'`);
    await addAudit(
    id,
    "cancelled_by_source",
    actor,
    snapshot(existing as any),
    snapshot(row as any),
    reason,
    tx,
  );
    return row;
  };
  return executor ? apply(executor) : db.transaction(apply);
}

/** Roles that may perform the final, official Main Cash Box posting. */
export function isMainFinancialAdministrator(actor: FinancialActor) {
  // In AJN, `admin` is the canonical "مدير رئيسي" role. Financial approvals
  // are deliberately not delegable: this is the only server-side authority
  // allowed to post, reject, or reverse a Main Cash Box movement.
  return String(actor.role ?? "").toLowerCase() === "admin";
}

export function canApproveFinancialTransactions(actor: FinancialActor) {
  return isMainFinancialAdministrator(actor);
}

/** @deprecated Use the canonical reconciliation engine for all approved money. */
export async function recalculateSalesInvoicePaymentFromAllocations(tx: any, invoiceId: number) {
  return reconcilePaymentState(tx, { sourceType: "sales_invoice", sourceId: invoiceId });
}

/** Applies a full or partial receipt reversal to its allocation ledger. */
async function reverseReceiptVoucherAllocations(
  tx: any,
  voucherId: number,
  amount: number,
  actor: FinancialActor,
  reason: string,
  reversalTransactionId: number,
  scope?: { sourceType?: string; sourceId?: string | number },
) {
  const scopeFilter = scope?.sourceType && scope?.sourceId != null
    ? sql`AND source_type = ${scope.sourceType} AND source_id = ${Number(scope.sourceId)}`
    : sql``;
  const rowsResult: any = await tx.execute(sql`
    SELECT id, source_type, source_id, amount::numeric AS amount,
      coalesce(reversed_amount::numeric, 0) AS reversed_amount
    FROM receipt_voucher_allocations
    WHERE receipt_voucher_id = ${voucherId} AND posted_at IS NOT NULL
      AND reversed_at IS NULL
      AND amount::numeric - coalesce(reversed_amount::numeric, 0) > 0.005
      ${scopeFilter}
    ORDER BY id DESC
    FOR UPDATE
  `);
  let remaining = money(amount);
  const sourcesToReconcile = new Map<string, { sourceType: string; sourceId: number }>();
  for (const row of rowsResult.rows ?? []) {
    if (remaining <= 0.005) break;
    const available = money(money(row.amount) - money(row.reversed_amount));
    const reversed = money(Math.min(available, remaining));
    if (reversed <= 0) continue;
    await tx.execute(sql`
      UPDATE receipt_voucher_allocations
      SET reversed_amount = coalesce(reversed_amount::numeric, 0) + ${reversed},
          reversed_at = CASE WHEN coalesce(reversed_amount::numeric, 0) + ${reversed} >= amount::numeric - 0.005 THEN now() ELSE reversed_at END,
          reversed_by = ${actor.id}, reversal_reason = ${reason},
          reversal_transaction_id = ${reversalTransactionId}
      WHERE id = ${Number(row.id)}
    `);
    if (row.source_id && isPaymentStateSourceType(row.source_type))
      sourcesToReconcile.set(`${row.source_type}:${row.source_id}`, { sourceType: row.source_type, sourceId: Number(row.source_id) });
    remaining = money(remaining - reversed);
  }
  if (remaining > 0.005)
    throw new Error("مبلغ عكس سند القبض أكبر من التخصيصات الصالحة المتبقية.");
  for (const source of sourcesToReconcile.values())
    await reconcilePaymentState(tx, source);
}

const COLLECTION_DOCUMENT_LABEL: Record<string, string> = {
  sales_invoice: "فاتورة المبيعات", kosha_booking: "حجز الكوشة",
  order: "طلب المتجر", service_order: "طلب الخدمة", graduation_order: "طلب التخرج",
  photography_order: "طلب التصوير", rental_order: "طلب الإيجار", research_order: "طلب البحث",
};

/**
 * Approved money on a document may never exceed its total. The canonical snapshot caps "paid" at the
 * total, so an excess would vanish from the document while the cash box counted it: the same payment
 * recorded twice (a cashier payment approved after a receipt voucher already paid the invoice). Throwing
 * here rolls back the whole approval: cash box, journal and allocations. Refunds and reversals reduce
 * money and are never blocked; supplier documents and sources without the canonical figure (research,
 * partnership) are skipped.
 */
function assertNotOverCollected(
  state: { sourceType: string; sourceId: number; totalAmount: string; collectedAmount?: string } | null,
  direction: string | null | undefined,
) {
  if (!state || state.collectedAmount == null) return;
  // Customer collections only: supplier payments keep their existing behaviour.
  if (direction !== "revenue" || paymentCollectionDirection(state.sourceType) !== "revenue") return;
  const collected = money(state.collectedAmount);
  const total = money(state.totalAmount);
  if (collected <= total + 0.005) return;
  const label = COLLECTION_DOCUMENT_LABEL[state.sourceType] ?? "السجل";
  throw new FinancialApprovalError(
    `لا يمكن اعتماد هذا المبلغ: مجموع المقبوض على ${label} رقم ${state.sourceId} سيصبح ${iqd(collected)} وإجماليه ${iqd(total)}. ` +
      "على الأغلب المبلغ مسجّل مسبقاً (بدفعة أو بسند قبض)؛ ارفض الطلب، أو اجعل الزيادة رصيداً للعميل.",
    409,
  );
}

/** Posts the receipt plan inside the same transaction as cashbox and journal. */
async function postReceiptVoucherAllocations(tx: any, voucherId: number, amount: number) {
  const result = await tx.execute(sql`
    SELECT id, customer_id, source_type, source_id, amount::numeric AS amount
    FROM receipt_voucher_allocations
    WHERE receipt_voucher_id = ${voucherId} AND posted_at IS NULL
    ORDER BY id FOR UPDATE
  `);
  const allocations = (result.rows ?? []) as Array<{ id: number; customer_id: number; source_type: string; source_id: number | null; amount: string }>;
  if (!allocations.length)
    throw new Error("لا توجد توزيعات لسند القبض. اربط السند بمعاملة أو احفظه كرصيد للعميل.");
  const allocated = money(allocations.reduce((sum, row) => sum + money(row.amount), 0));
  if (Math.abs(allocated - amount) >= 0.01)
    throw new Error("إجمالي توزيعات سند القبض لا يساوي المبلغ المستلم.");

  const sourcesToReconcile = new Map<string, { sourceType: string; sourceId: number }>();
  for (const allocation of allocations) {
    const value = money(allocation.amount);
    if (allocation.source_type === "customer_credit") continue;
    if (!allocation.source_id) throw new Error("مرجع التوزيع غير صحيح.");
    await lockGraduationPaymentSource(tx, { sourceType: allocation.source_type, sourceId: allocation.source_id });
    let updated: any;
    if (allocation.source_type === "kosha_booking") {
      updated = await tx.execute(sql`
        UPDATE kosha_bookings
        SET paid_amount = paid_amount::numeric + ${value},
            remaining_amount = greatest(total_amount::numeric - paid_amount::numeric - ${value}, 0),
            payment_status = CASE
              WHEN total_amount::numeric - paid_amount::numeric - ${value} <= 0 THEN 'paid'
              WHEN paid_amount::numeric + ${value} > 0 THEN 'partial'
              ELSE 'unpaid' END,
            updated_at = now()
        WHERE id = ${allocation.source_id} AND customer_id = ${allocation.customer_id}
          AND remaining_amount::numeric >= ${value}
        RETURNING id
      `);
    } else if (allocation.source_type === "sales_invoice") {
      // The authoritative values are rebuilt after posting, never incremented from client data.
      updated = await tx.execute(sql`SELECT id FROM sales_invoices WHERE id = ${allocation.source_id} AND customer_id = ${allocation.customer_id} FOR UPDATE`);
      sourcesToReconcile.set(`${allocation.source_type}:${allocation.source_id}`, { sourceType: allocation.source_type, sourceId: Number(allocation.source_id) });
    } else if (allocation.source_type === "order") {
      updated = await tx.execute(sql`
        UPDATE orders SET deposit_amount = deposit_amount::numeric + ${value},
          remaining_amount = greatest(total::numeric - deposit_amount::numeric - ${value}, 0),
          payment_status = CASE WHEN total::numeric - deposit_amount::numeric - ${value} <= 0 THEN 'paid' ELSE 'partial' END,
          updated_at = now()
        WHERE id = ${allocation.source_id} AND customer_id = ${allocation.customer_id}
          AND remaining_amount::numeric >= ${value} RETURNING id
      `);
    } else if (allocation.source_type === "service_order") {
      updated = await tx.execute(sql`
        UPDATE service_orders SET deposit_amount = deposit_amount::numeric + ${value},
          remaining_amount = greatest(total_amount::numeric - deposit_amount::numeric - ${value}, 0),
          payment_status = CASE WHEN total_amount::numeric - deposit_amount::numeric - ${value} <= 0 THEN 'paid' ELSE 'partial' END
        WHERE id = ${allocation.source_id} AND remaining_amount::numeric >= ${value}
          AND EXISTS (SELECT 1 FROM customers c WHERE c.id = ${allocation.customer_id}
            AND regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') = regexp_replace(coalesce(service_orders.phone, ''), '[^0-9]', '', 'g'))
        RETURNING id
      `);
    } else if (allocation.source_type === "graduation_order") {
      updated = await tx.execute(sql`
        UPDATE graduation_orders SET paid_amount = paid_amount::numeric + ${value},
          remaining_amount = greatest(total_amount::numeric - paid_amount::numeric - ${value}, 0),
          payment_status = CASE WHEN total_amount::numeric - paid_amount::numeric - ${value} <= 0 THEN 'paid' ELSE 'partial' END,
          updated_at = now()
        WHERE id = ${allocation.source_id} AND customer_id = ${allocation.customer_id}
          AND remaining_amount::numeric >= ${value} RETURNING id
      `);
    } else if (allocation.source_type === "photography_order") {
      updated = await tx.execute(sql`
        UPDATE photography_orders SET paid_amount = paid_amount::numeric + ${value},
          remaining_amount = greatest(total_amount::numeric - paid_amount::numeric - ${value}, 0),
          payment_status = CASE WHEN total_amount::numeric - paid_amount::numeric - ${value} <= 0 THEN 'paid' ELSE 'partial' END,
          updated_at = now()
        WHERE id = ${allocation.source_id} AND remaining_amount::numeric >= ${value}
          AND EXISTS (SELECT 1 FROM customers c WHERE c.id = ${allocation.customer_id}
            AND right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 10) = right(regexp_replace(coalesce(photography_orders.phone, ''), '[^0-9]', '', 'g'), 10))
        RETURNING id
      `);
    } else if (allocation.source_type === "rental_order") {
      updated = await tx.execute(sql`
        UPDATE rental_orders SET paid_amount = paid_amount::numeric + ${value},
          remaining_amount = greatest(total_amount::numeric - paid_amount::numeric - ${value}, 0),
          payment_status = CASE WHEN total_amount::numeric - paid_amount::numeric - ${value} <= 0 THEN 'paid' ELSE 'partial' END,
          updated_at = now()
        WHERE id = ${allocation.source_id} AND remaining_amount::numeric >= ${value}
          AND (coalesce(to_jsonb(rental_orders)->>'rental_kind','product') <> 'equipment' OR status NOT IN ('draft','pending_approval','cancelled','canceled'))
          AND (customer_id = ${allocation.customer_id} OR EXISTS (SELECT 1 FROM customers c WHERE c.id = ${allocation.customer_id}
            AND right(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), 10) = right(regexp_replace(coalesce(rental_orders.phone, ''), '[^0-9]', '', 'g'), 10)))
        RETURNING id
      `);
    } else if (allocation.source_type === "research_order") {
      updated = await tx.execute(sql`SELECT id FROM research_orders WHERE id=${allocation.source_id} AND customer_id=${allocation.customer_id} FOR UPDATE`);
    } else {
      throw new Error("نوع توزيع سند القبض غير مدعوم.");
    }
    if (!(updated.rows ?? []).length)
      throw new Error("لا يمكن توزيع المبلغ لأن الرصيد المتبقي تغيّر أو أن السجل لا يتبع للعميل.");
    if (isPaymentStateSourceType(allocation.source_type))
      sourcesToReconcile.set(`${allocation.source_type}:${allocation.source_id}`, { sourceType: allocation.source_type, sourceId: Number(allocation.source_id) });
  }
  await tx.execute(sql`UPDATE receipt_voucher_allocations SET posted_at = now() WHERE receipt_voucher_id = ${voucherId} AND posted_at IS NULL`);
  // A receipt always adds money; sales invoices had no remaining-amount check above.
  for (const source of sourcesToReconcile.values())
    assertNotOverCollected(await reconcilePaymentState(tx, source), paymentCollectionDirection(source.sourceType));
  return allocations;
}

type FinancialTransactionExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function executePendingFinancialTransaction(
  tx: FinancialTransactionExecutor,
  id: number,
  actor: FinancialActor,
  note?: string | null,
) {
    const [initial] = await tx
      .select()
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id, id))
      .limit(1);
    if (!initial) throw new FinancialApprovalError("المعاملة غير موجودة", 404);
    if (isEquipmentRentalFinancial(initial)) return executeEquipmentRentalFinancial(tx, initial, actor, note);
    let partnershipCash: DistributionExecution | DriverPaymentExecution | AdvancePaymentExecution | null = null;
    if (String(initial.sourceType ?? "").startsWith("vehicle_partnership_")) {
      try {
        if (initial.sourceType === "vehicle_partnership_settlement" || initial.sourceType === "vehicle_partnership_driver") {
          const prepareCash = initial.sourceType === "vehicle_partnership_driver" ? prepareDriverPaymentExecution : initial.transactionType === "vp_partner_advance_repayment" ? prepareAdvancePaymentExecution : prepareDistributionExecution;
          partnershipCash = await prepareCash(tx, initial, {
            id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
          });
          if (partnershipCash.alreadyExecuted) {
            const [saved] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,id)).limit(1);
            if (!saved || saved.approvalStatus!=="executed") throw new FinancialApprovalError("تعذر تأكيد صرف المستحق المنفذ");
            return saved;
          }
        } else {
          await executePartnershipFinancialTransaction(tx, initial, {
            id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
          }, note);
        }
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message, cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
      if (!partnershipCash) {
        const [saved] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,id)).limit(1);
        if (!saved || saved.approvalStatus!=="executed")
          throw new FinancialApprovalError("تعذر تأكيد اعتماد طلب الشراكة");
        return saved;
      }
    }
    if (initial.approvalStatus === "executed") return initial;
    if (initial.sourceType === "vehicle_expense") await lockPartnershipOriginalVehicleExpense(tx, initial, "execute");
    if (!partnershipCash) {
      await lockGraduationPaymentSource(tx, initial, {requireActive:initial.direction === "revenue"});
      await lockResearchPaymentSources(tx, initial, initial.direction === "revenue");
      await lockEquipmentRentalReceiptSources(tx, initial, {requireActive:initial.direction === "revenue"});
    }
    // Source writers acquire the original order before changing their pending
    // request. Re-read under the financial row lock AFTER acquiring that source
    // lock; otherwise approval can post an old amount while marking a newer
    // request executed. Never lock financial first and invert that ordering.
    const [transaction] = await tx.select().from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id, id)).limit(1).for("update");
    if (!transaction) throw new FinancialApprovalError("المعاملة غير موجودة", 404);
    if (transaction.approvalStatus === "executed") return transaction;
    if (transaction.sourceType !== initial.sourceType || transaction.sourceId !== initial.sourceId || transaction.direction !== initial.direction)
      throw new FinancialApprovalError("تغيّرت هوية المعاملة أثناء الاعتماد؛ حدّث الصفحة وأعد المحاولة");
    if (transaction.approvalStatus !== "pending")
      throw new FinancialApprovalError("يجب إرسال المعاملة للموافقة أولاً");

    // Validate the original research receivable before cash or journal writes.
    // This covers its mirror invoice and both receipt-allocation identities.
    try { await guardResearchFinancialApproval(tx, transaction); }
    catch (cause) {
      if (cause instanceof ResearchFinanceError) throw new FinancialApprovalError(cause.message, cause.status === 404 ? 404 : cause.status === 403 ? 403 : 409);
      throw cause;
    }

    const locked = await tx.execute(
      sql`SELECT * FROM master_cash_box WHERE code = 'MASTER' FOR UPDATE`,
    );
    const cashRaw = (locked.rows?.[0] ?? {}) as any;
    if (!cashRaw.id) throw new FinancialApprovalError("الصندوق الرئيسي غير مهيأ");
    let exactCash: ReturnType<typeof calculatePartnershipCashPosting> | null = null;
    if (partnershipCash) {
      try {
        const effect = resolvePartnershipFinancialEffect({...transaction,sourceEvent:transaction.sourceEvent??"",direction:transaction.direction??""});
        if (transaction.id !== partnershipCash.financialId || transaction.sourceType !== partnershipCash.sourceType || transaction.amount !== partnershipCash.amount || transaction.transactionType !== partnershipCash.transactionType || !effect || effect.reversal || effect.cash!=="out" || effect.operating!=="none" || effect.debit!==partnershipCash.counterCode || effect.credit!=="1000")
          throw new FinancialApprovalError("طلب صرف المستحق تغير بعد فحص مصدره");
        exactCash = calculatePartnershipCashPosting({amount:partnershipCash.amount,currentBalance:cashRaw.current_balance,totalRevenue:cashRaw.total_revenue,totalExpenses:cashRaw.total_expenses,netProfit:cashRaw.net_profit});
      } catch (cause) {
        if (cause instanceof PartnershipValidationError || cause instanceof PartnershipRepositoryError) throw new FinancialApprovalError(cause.message,409);
        throw cause;
      }
    }
    // Legacy source formulas remain unchanged. Partnership money never passes
    // through their floating-point formatter, including the persisted balance.
    const amount = exactCash ? 0 : money(transaction.amount);
    const before = exactCash ? 0 : money(cashRaw.current_balance);
    const after = exactCash ? 0 : money(
      transaction.direction === "revenue" ? before + amount : before - amount,
    );
    if (transaction.direction === "expense" && after < 0)
      throw new FinancialApprovalError(`رصيد الصندوق غير كافٍ لتنفيذ المصروف: الرصيد الحالي ${iqd(before)} والمطلوب ${iqd(amount)}`);

    const [cashAccount] = await tx
      .select()
      .from(financialAccountsTable)
      .where(eq(financialAccountsTable.code, "1000"))
      .limit(1);
    const counterCode = partnershipCash?.counterCode ?? counterAccountCode(
      transaction.direction as "revenue" | "expense",
      transaction.department,
      transaction.transactionType,
    );
    const [counterAccount] = await tx
      .select()
      .from(financialAccountsTable)
      .where(eq(financialAccountsTable.code, counterCode))
      .limit(1);
    if (!cashAccount || !counterAccount)
      throw new FinancialApprovalError("دليل الحسابات غير مكتمل");
    if (partnershipCash && (cashAccount.accountType!=="asset" || cashAccount.isActive!==true || counterAccount.accountType!=="liability" || counterAccount.isActive!==true))
      throw new FinancialApprovalError("تصنيف أو حالة حسابات صرف المستحق غير مطابق");

    const now = new Date();
    const [saved] = await tx
      .update(financialTransactionsTable)
      .set({
        approvalStatus: "executed",
        approvedBy: actor.id,
        approvedByName: actor.name,
        approvedAt: now,
        executedBy: actor.id,
        executedByName: actor.name,
        executedAt: now,
        balanceBefore: exactCash?.before ?? String(before),
        balanceAfter: exactCash?.after ?? String(after),
        notes: note?.trim()
          ? [transaction.notes, note.trim()].filter(Boolean).join("\n")
          : transaction.notes,
        updatedAt: now,
      })
      .where(
        and(
          eq(financialTransactionsTable.id, id),
          eq(financialTransactionsTable.approvalStatus, "pending"),
        ),
      )
      .returning();
    if (!saved) {
      const [current] = await tx
        .select()
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.id, id))
        .limit(1);
      if (current?.approvalStatus === "executed") return current;
      throw new FinancialApprovalError("تغيّرت حالة المعاملة، أعد المحاولة");
    }

    await tx
      .insert(financialLedgerEntriesTable)
      .values(
        transaction.direction === "revenue"
          ? [
              {
                transactionId: id,
                accountId: cashAccount.id,
                entrySide: "debit",
                amount: exactCash?.amount ?? String(amount),
                description: transaction.description,
              },
              {
                transactionId: id,
                accountId: counterAccount.id,
                entrySide: "credit",
                amount: exactCash?.amount ?? String(amount),
                description: transaction.description,
              },
            ]
          : [
              {
                transactionId: id,
                accountId: counterAccount.id,
                entrySide: "debit",
                amount: exactCash?.amount ?? String(amount),
                description: transaction.description,
              },
              {
                transactionId: id,
                accountId: cashAccount.id,
                entrySide: "credit",
                amount: exactCash?.amount ?? String(amount),
                description: transaction.description,
              },
            ],
      )
      .onConflictDoNothing();

    const isReversal = transaction.transactionType.endsWith("_reversal");
    // Loans and employee advances move value between cash and a balance-sheet
    // account. They never inflate operating revenue, expenses, or profit.
    const balanceSheetTransfer = isBalanceSheetTransfer(transaction);
    const nextRevenue = exactCash ? 0 : money(
      Math.max(
        0,
        money(cashRaw.total_revenue) +
          (transaction.direction === "revenue" && !isReversal && !balanceSheetTransfer ? amount : 0) -
          (transaction.direction === "expense" && isReversal && !balanceSheetTransfer ? amount : 0),
      ),
    );
    const nextExpenses = exactCash ? 0 : money(
      Math.max(
        0,
        money(cashRaw.total_expenses) +
          (transaction.direction === "expense" && !isReversal && !balanceSheetTransfer ? amount : 0) -
          (transaction.direction === "revenue" && isReversal && !balanceSheetTransfer ? amount : 0),
      ),
    );
    await tx
      .update(masterCashBoxTable)
      .set({
        currentBalance: exactCash?.after ?? String(after),
        availableBalance: exactCash?.after ?? String(after),
        totalRevenue: exactCash?.totalRevenue ?? String(nextRevenue),
        totalExpenses: exactCash?.totalExpenses ?? String(nextExpenses),
        netProfit: exactCash?.netProfit ?? String(money(nextRevenue - nextExpenses)),
        version: Number(cashRaw.version ?? 0) + 1,
        updatedBy: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      })
      .where(eq(masterCashBoxTable.id, Number(cashRaw.id)));

    const sourceId = Number(transaction.sourceId);
    let receiptAllocations: any[] = [];
    if (Number.isInteger(sourceId) && sourceId > 0) {
      if (transaction.sourceType === "installment_payment") {
        await postApprovedInstallmentPayment(tx, id, sourceId, amount, actor);
      } else if (transaction.sourceType === "installment_contract" && ["payment", "reconciliation"].includes(transaction.sourceEvent)) {
        await reconcileLegacyInstallmentInvoice(tx, sourceId, transaction.sourceEvent, amount);
      } else if (transaction.sourceType === "expense") {
        await tx.execute(
          sql`UPDATE expenses SET approval_status = 'executed', updated_at = now() WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
        );
      } else if (transaction.sourceType === "vehicle_expense") {
        const [vehicleExpense] = await tx
          .update(vehicleExpensesTable)
          .set({ status: "executed", updatedAt: now })
          .where(and(
            eq(vehicleExpensesTable.id, sourceId),
            eq(vehicleExpensesTable.financialTransactionId, id),
          ))
          .returning();
        if (!vehicleExpense)
          throw new FinancialApprovalError("مصروف السيارة المرتبط بالطلب المالي غير موجود");
        await tx.insert(financialAuditLogsTable).values({
          transactionId: id,
          action: "vehicle_expense_posted",
          actorId: actor.id,
          actorName: actor.name,
          oldValues: { status: "pending", vehicleId: vehicleExpense.vehicleId },
          newValues: { status: "executed", amount, vehicleId: vehicleExpense.vehicleId },
          reason: "تم اعتماد مصروف السيارة من الصندوق الرئيسي",
        });
      } else if (transaction.sourceType === "sales_invoice") {
        // A sales document may be created before its collection is approved.
        // Only the approval transaction is allowed to make the payment official.
        const posted = await tx.execute(sql`
          UPDATE sales_invoices
          SET paid_amount = least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}),
              remaining_amount = greatest(total::numeric - least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}), 0),
              payment_status = CASE
                WHEN least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}) <= 0 THEN 'unpaid'
                WHEN least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}) >= total::numeric THEN 'paid'
                ELSE 'partial'
              END,
              updated_at = now()
          WHERE id = ${sourceId}
          RETURNING id
        `);
        if (!(posted.rows ?? []).length)
          throw new FinancialApprovalError("فاتورة المبيعات المرتبطة بالطلب المالي غير موجودة");
      } else if (transaction.sourceType === "purchase_invoice") {
        // Purchases can be recorded operationally before cash is approved.
        // The approved request is the single place that settles supplier debt.
        const posted = await tx.execute(sql`
          UPDATE purchase_invoices
          SET paid_amount = least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}),
              remaining_amount = greatest(total::numeric - least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}), 0),
              payment_status = CASE
                WHEN least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}) <= 0 THEN 'unpaid'
                WHEN least(total::numeric, coalesce(paid_amount::numeric, 0) + ${amount}) >= total::numeric THEN 'paid'
                ELSE 'partial'
              END,
              updated_at = now()
          WHERE id = ${sourceId} AND status = 'active'
          RETURNING supplier_id
        `);
        const supplierId = Number((posted.rows?.[0] as any)?.supplier_id);
        if (!(posted.rows ?? []).length)
          throw new FinancialApprovalError("فاتورة الشراء المرتبطة بالطلب المالي غير موجودة أو غير نشطة");
        if (Number.isInteger(supplierId) && supplierId > 0) {
          await tx.execute(sql`
            UPDATE suppliers
            SET balance = (
              SELECT coalesce(sum(remaining_amount::numeric), 0)
              FROM purchase_invoices
              WHERE supplier_id = ${supplierId} AND status = 'active'
            )::text,
            updated_at = now()
            WHERE id = ${supplierId}
          `);
        }
      } else if (transaction.sourceType === "research_order") {
        // Canonical reconciliation below projects original and mirror state.
        const linked = await tx.execute(sql`SELECT id FROM research_orders WHERE id=${sourceId}`);
        if (!(linked.rows ?? []).length) throw new FinancialApprovalError("طلب البحث المرتبط غير موجود");
      } else if (transaction.sourceType === "receipt_voucher") {
        await tx.execute(
          sql`UPDATE receipt_vouchers SET approval_status = 'executed' WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
        );
        receiptAllocations = await postReceiptVoucherAllocations(tx, sourceId, amount);
        // Field collections create a normal receipt voucher first.  The
        // booking request is only marked approved here, after its voucher,
        // allocation, ledger entry, and master-cash movement all succeeded in
        // this same transaction.
        await tx.execute(sql`
          UPDATE kosha_payment_requests SET
            status = 'approved', reviewed_by_staff_id = ${actor.id},
            reviewed_by_name = ${actor.name}, reviewed_at = now(),
            rejection_reason = NULL
          WHERE financial_transaction_id = ${id}
            AND status IN ('pending', 'pending_manager_approval', 'processing')
        `);
      } else if (transaction.sourceType === "payment_voucher") {
        await tx.execute(
          sql`UPDATE payment_vouchers SET approval_status = 'executed' WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
        );
      } else if (transaction.sourceType === "company_loan") {
        await tx
          .update(companyLoansTable)
          .set({ status: "active", updatedAt: now })
          .where(eq(companyLoansTable.id, sourceId));
      } else if (transaction.sourceType === "company_loan_repayment") {
        const [repayment] = await tx
          .update(companyLoanRepaymentsTable)
          .set({ status: "executed", updatedAt: now })
          .where(eq(companyLoanRepaymentsTable.id, sourceId))
          .returning();
        if (!repayment) throw new FinancialApprovalError("دفعة سداد القرض المرتبطة غير موجودة");
        await tx.execute(sql`
          UPDATE company_loans
          SET total_repaid = least(original_amount::numeric, total_repaid::numeric + ${amount}),
              remaining_amount = greatest(original_amount::numeric - least(original_amount::numeric, total_repaid::numeric + ${amount}), 0),
              status = CASE
                WHEN greatest(original_amount::numeric - least(original_amount::numeric, total_repaid::numeric + ${amount}), 0) = 0 THEN 'fully_repaid'
                ELSE 'partially_repaid'
              END,
              updated_at = now()
          WHERE id = ${repayment.loanId}
        `);
      }
      // The source-module branches above preserve their existing validation
      // and side effects. The final financial snapshot is always rebuilt from
      // approved records, never from an incremented client/request value.
      if (isPaymentStateSourceType(transaction.sourceType))
        assertNotOverCollected(
          await reconcilePaymentState(tx, { sourceType: transaction.sourceType, sourceId }),
          transaction.direction,
        );
    }

    if (partnershipCash) {
      try {
        const sourceActor = {id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true};
        if (partnershipCash.sourceType === "vehicle_partnership_driver") await finishDriverPaymentExecution(tx,partnershipCash,sourceActor);
        else if (partnershipCash.transactionType === "vp_partner_advance_repayment") await finishAdvancePaymentExecution(tx,partnershipCash,sourceActor);
        else await finishDistributionExecution(tx,partnershipCash,sourceActor);
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message,cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
    }
    await tx.insert(financialAuditLogsTable).values([
      {
        transactionId: id,
        action: "approved",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: { approvalStatus: transaction.approvalStatus },
        newValues: { approvalStatus: "approved" },
        reason: note?.trim() || null,
      },
      {
        transactionId: id,
        action: "executed",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: { balance: exactCash?.before ?? before },
        newValues: { balance: exactCash?.after ?? after, debit: exactCash?.amount ?? amount, credit: exactCash?.amount ?? amount },
        reason: note?.trim() || null,
      },
      ...(receiptAllocations.length ? [{
        transactionId: id,
        action: "receipt_allocations_posted",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: {},
        newValues: { voucherId: sourceId, allocations: receiptAllocations.map((row) => ({ sourceType: row.source_type, sourceId: row.source_id, amount: money(row.amount) })) },
        reason: null,
      }] : []),
    ]);
    return saved;
}

type PhotographyPaymentApproval = {
  orderId: number;
  orderNo: string;
  staffId: number | null;
  amount: string;
};

export async function approveAndExecuteFinancialTransaction(
  id: number,
  actor: FinancialActor,
  note?: string | null,
  onPhotographyApproved?: (approval: PhotographyPaymentApproval) => void,
) {
  await ensureMasterCashBoxTables();
  if (!canApproveFinancialTransactions(actor))
    throw new FinancialApprovalError("اعتماد المعاملات المالية متاح للمدير الرئيسي فقط", 403);
  const pending = await db.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.id, id),
  });
  if (!pending) throw new FinancialApprovalError("المعاملة غير موجودة", 404);
  // The sole authorised role is the principal administrator. They may also
  // approve their own request, because no delegated role can post cash.
  const { transaction, photography } = await db.transaction(async (tx) => {
    const transaction = await executePendingFinancialTransaction(tx, id, actor, note);
    const photography = transaction.sourceType === "photography_order"
      ? await approveLinkedPhotographyPayment(tx, transaction.id, transaction.amount, actor, note)
      : null;
    return { transaction, photography };
  });
  if (photography) onPhotographyApproved?.(photography);
  return transaction;
}

async function approveLinkedPhotographyPayment(
  tx: FinancialTransactionExecutor,
  transactionId: number,
  amount: string,
  actor: FinancialActor,
  note?: string | null,
): Promise<PhotographyPaymentApproval | null> {
  // Cash execution already reconciled the order using approved movements and allocations.
  const [request] = await tx
    .update(photographyPaymentRequestsTable)
    .set({ status: "approved", reviewedByStaffId: actor.id, reviewedByName: actor.name, reviewedAt: new Date() })
    .where(and(
      eq(photographyPaymentRequestsTable.financialTransactionId, transactionId),
      eq(photographyPaymentRequestsTable.status, "pending"),
    ))
    .returning({ orderId: photographyPaymentRequestsTable.orderId, staffId: photographyPaymentRequestsTable.staffId });
  if (!request) return null;
  const [order] = await tx
    .select({ orderNo: photographyOrdersTable.orderNo, status: photographyOrdersTable.status })
    .from(photographyOrdersTable)
    .where(eq(photographyOrdersTable.id, request.orderId));
  if (!order) throw new Error("طلب التصوير المرتبط بالدفعة غير موجود");
  await tx.insert(photographyOrderEventsTable).values({
    orderId: request.orderId,
    staffId: actor.id,
    staffName: actor.name,
    type: "payment_approved",
    fromStatus: order.status,
    toStatus: order.status,
    note: note ?? null,
  });
  return { ...request, orderNo: order.orderNo, amount };
}

/**
 * Central Financial Approval Gate.
 *
 * Every source module creates its durable financial request here.  It never
 * touches the master cash box, journal, or official ledgers.  Those writes are
 * performed only by approveAndExecuteFinancialTransaction after a separately
 * authorized reviewer approves the pending request.
 *
 * The historic exported name is intentionally retained for compatibility with
 * existing source modules while its behaviour is now approval-first.
 */
export async function createAndExecuteSourceFinancialTransaction(
  tx: FinancialTransactionExecutor,
  input: Omit<
    z.input<typeof financialTransactionInputSchema>,
    "approvalStatus"
  > & { idempotencyKey: string },
  actor: FinancialActor,
) {
  assertGenericFinancialSourceInput(input);
  assertGenericEquipmentRentalInput(input);
  const data = financialTransactionInputSchema.parse({
    ...input,
    approvalStatus: "pending",
  });
  if (data.direction === "revenue") { await lockGraduationPaymentSource(tx, data); await lockResearchPaymentSources(tx, data); }
  const idempotencyKey = input.idempotencyKey;
  const [existing] = await tx
    .select()
    .from(financialTransactionsTable)
    .where(eq(financialTransactionsTable.idempotencyKey, idempotencyKey))
    .limit(1);
  if (existing) {
    if (
      existing.sourceType !== data.sourceType ||
      existing.sourceId !== String(data.sourceId) ||
      money(existing.amount) !== money(data.amount)
    )
      throw new Error("تعارض مفتاح التكرار مع حركة مالية مختلفة");
    if (existing.approvalStatus === "executed") {
      const ledger = await tx
        .select({ id: financialLedgerEntriesTable.id })
        .from(financialLedgerEntriesTable)
        .where(eq(financialLedgerEntriesTable.transactionId, existing.id));
      if (ledger.length < 2)
        throw new Error("الحركة المالية المنفذة لا تحتوي قيداً محاسبياً مكتملاً");
      return existing;
    }
    if (existing.approvalStatus !== "pending")
      throw new Error("الحركة المالية المرتبطة ليست معلقة لاعتماد جديد");
    return existing;
  }

  const now = new Date();
  const [created] = await tx
    .insert(financialTransactionsTable)
    .values({
      transactionNo: `FIN-TMP-${randomUUID()}`,
      transactionDate: data.transactionDate ?? todayBaghdad(),
      direction: data.direction,
      amount: String(money(data.amount)),
      department: data.department,
      transactionType: data.transactionType,
      referenceNo: data.referenceNo,
      description: data.description,
      paymentMethod: data.paymentMethod === "card" ? "pos" : data.paymentMethod,
      sourceType: data.sourceType,
      sourceId: data.sourceId == null ? null : String(data.sourceId),
      sourceEvent: data.sourceEvent,
      idempotencyKey,
      approvalStatus: "pending",
      requestedBy: actor.id,
      requestedByName: actor.name,
      submittedAt: now,
      customerId: data.customerId,
      customerName: data.customerName,
      customerPhone: data.customerPhone,
      dueDate: data.dueDate,
      notes: data.notes,
      attachments: data.attachments,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const [numbered] = await tx
    .update(financialTransactionsTable)
    .set({ transactionNo: transactionNumber(created.id, now) })
    .where(eq(financialTransactionsTable.id, created.id))
    .returning();
  await tx.insert(financialAuditLogsTable).values({
    transactionId: numbered.id,
    action: "submitted",
    actorId: actor.id,
    actorName: actor.name,
    oldValues: {},
    newValues: snapshot(numbered as any),
    reason: "طلب مالي من المصدر بانتظار اعتماد المدير الرئيسي",
  });
  return numbered;
}

export async function rejectFinancialTransaction(
  id: number,
  actor: FinancialActor,
  reason: string,
) {
  await ensureMasterCashBoxTables();
  if (!canApproveFinancialTransactions(actor))
    throw new Error("رفض المعاملات متاح للمدير فقط");
  const cleanReason = reason.trim();
  if (cleanReason.length < 3) throw new Error("سبب الرفض مطلوب");
  return db.transaction(async (tx) => {
  const [initial] = await tx.select().from(financialTransactionsTable)
    .where(eq(financialTransactionsTable.id, id)).limit(1);
  if (!initial) throw new Error("المعاملة غير موجودة");
  if (isEquipmentRentalFinancial(initial)) return rejectEquipmentRentalFinancial(tx, initial, actor, cleanReason);
  if (String(initial.sourceType ?? "").startsWith("vehicle_partnership_")) {
    try {
      await rejectPartnershipFinancialTransaction(tx, initial, {
        id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
      }, cleanReason);
    } catch (cause) {
      if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
        throw new FinancialApprovalError(cause.message, cause.status===403?403:cause.status===404?404:409);
      throw cause;
    }
    const [saved] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,id)).limit(1);
    if (!saved || saved.approvalStatus!=="rejected") throw new FinancialApprovalError("تعذر تأكيد رفض طلب الشراكة");
    return saved;
  }
  if (initial.sourceType === "vehicle_expense") await lockPartnershipOriginalVehicleExpense(tx, initial, "reject");
  await lockGraduationPaymentSource(tx, initial, {requireActive:false});
  await lockResearchPaymentSources(tx, initial, false);
  const [existing] = await tx.select().from(financialTransactionsTable)
    .where(eq(financialTransactionsTable.id, id)).limit(1).for("update");
  if (!existing) throw new Error("المعاملة غير موجودة");
  if (existing.sourceType !== initial.sourceType || existing.sourceId !== initial.sourceId)
    throw new Error("تغيّرت هوية المعاملة؛ حدّث الصفحة وأعد المحاولة");
  if (existing.approvalStatus !== "pending")
    throw new Error("يمكن رفض المعاملات المعلّقة فقط");
  const [saved] = await tx
    .update(financialTransactionsTable)
    .set({
      approvalStatus: "rejected",
      rejectedBy: actor.id,
      rejectedByName: actor.name,
      rejectedAt: new Date(),
      rejectionReason: cleanReason,
      updatedAt: new Date(),
    })
    .where(and(
      eq(financialTransactionsTable.id, id),
      eq(financialTransactionsTable.approvalStatus, "pending"),
    ))
    .returning();
  if (!saved) throw new Error("تغيّرت حالة المعاملة، أعد المحاولة");
  const sourceId = Number(existing.sourceId);
  if (Number.isInteger(sourceId) && sourceId > 0) {
    if (existing.sourceType === "installment_payment") {
      await rejectPendingInstallmentPayment(tx, id, sourceId, actor, cleanReason);
    } else if (existing.sourceType === "expense") {
      await tx.execute(
        sql`UPDATE expenses SET approval_status = 'rejected', updated_at = now() WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
      );
    } else if (existing.sourceType === "vehicle_expense") {
      await tx.execute(
        sql`UPDATE vehicle_expenses SET status = 'rejected', updated_at = now() WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
      );
    } else if (existing.sourceType === "receipt_voucher") {
      await tx.execute(
        sql`UPDATE receipt_vouchers SET approval_status = 'rejected' WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
      );
      await tx.execute(sql`
        UPDATE kosha_payment_requests SET
          status = 'rejected', rejection_reason = ${cleanReason},
          reviewed_by_staff_id = ${actor.id}, reviewed_by_name = ${actor.name}, reviewed_at = now()
        WHERE financial_transaction_id = ${id}
          AND status IN ('pending', 'pending_manager_approval', 'processing')
      `);
    } else if (existing.sourceType === "payment_voucher") {
      await tx.execute(
        sql`UPDATE payment_vouchers SET approval_status = 'rejected' WHERE id = ${sourceId} AND financial_transaction_id = ${id}`,
      );
    } else if (existing.sourceType === "company_loan") {
      // A rejected loan request never becomes a liability: the loan leaves «بانتظار الموافقة».
      await tx.execute(
        sql`UPDATE company_loans SET status = 'rejected', updated_at = now() WHERE id = ${sourceId} AND status = 'pending'`,
      );
    } else if (existing.sourceType === "company_loan_repayment") {
      await tx.execute(
        sql`UPDATE company_loan_repayments SET status = 'rejected', updated_at = now() WHERE id = ${sourceId} AND status = 'pending'`,
      );
    }
  }
  // A rejected payment never stays on the document as paid (see cancel above).
  if (isPaymentStateSourceType(existing.sourceType))
    await reconcilePaymentState(tx, { sourceType: existing.sourceType, sourceId: existing.sourceId });
  await tx.insert(financialAuditLogsTable).values({
    transactionId: id, action: "rejected", actorId: actor.id, actorName: actor.name,
    oldValues: snapshot(existing as any), newValues: snapshot(saved as any), reason: cleanReason,
  });
  return saved;
  });
}

/**
 * Reverse (void) an executed transaction by creating an opposite adjustment entry.
 * Never deletes. Net effect = 0. Admin/Manager only. Cannot reverse twice.
 */
export async function reverseFinancialTransaction(
  id: number,
  actor: FinancialActor,
  reason: string,
  withinTransaction?: (
    tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
    result: { original: typeof financialTransactionsTable.$inferSelect; reverse: typeof financialTransactionsTable.$inferSelect },
  ) => Promise<void>,
  existingTransaction?: Parameters<Parameters<typeof db.transaction>[0]>[0],
  options?: {
    amount?: number;
    idempotencyKey?: string;
    sourceType?: string;
    sourceId?: string | number;
    sourceEvent?: string;
    description?: string;
    expectedVersion?: number;
    expectedDigest?: string;
  },
) {
  if (!existingTransaction) await ensureMasterCashBoxTables();
  if (!canApproveFinancialTransactions(actor))
    throw new FinancialApprovalError("عكس الحركة المالية متاح للمدير فقط",403);
  const cleanReason = String(reason ?? "").trim();
  if (cleanReason.length < 3) throw new FinancialApprovalError("سبب العكس مطلوب");

  const reverseInsideTransaction = async (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => {
    const [initial] = await tx.select().from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id, id)).limit(1);
    if (!initial) throw new FinancialApprovalError("المعاملة غير موجودة",404);
    if (isEquipmentRentalFinancial(initial)) {
      const result = await reverseEquipmentRentalFinancial(tx, initial, actor, cleanReason, options);
      if (withinTransaction && !result.alreadyReversed) await withinTransaction(tx, result);
      return result;
    }
    if ((options?.expectedVersion !== undefined || options?.expectedDigest !== undefined) && (initial.sourceType !== "vehicle_partnership_closing" || initial.sourceEvent !== "monthly_result"))
      throw new FinancialApprovalError("نسخة الإغلاق وبصمته متاحتان لسند الإغلاق الشهري الأصلي فقط",409);
    let partnershipReversal: PartnershipCashReversalPlan | null = null;
    if (initial.sourceType === "vehicle_partnership_settlement" || initial.sourceType === "vehicle_partnership_driver") {
      try {
        partnershipReversal = await preparePartnershipCashReversal(tx, initial, {
          id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
        }, cleanReason, options??{});
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message,cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
      if (partnershipReversal.alreadyReversed) {
        const [original] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,id)).limit(1);
        const [reverse] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,partnershipReversal.reverseId!)).limit(1);
        if (!original || !reverse || reverse.approvalStatus!=="executed") throw new FinancialApprovalError("تعذر تأكيد عكس الصرف الأصلي");
        return {original,reverse,alreadyReversed:true};
      }
    } else if (String(initial.sourceType ?? "").startsWith("vehicle_partnership_")) {
      let result;
      try {
        result = await reversePartnershipFinancialTransaction(tx, initial, {
          id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
        }, cleanReason, options??{}, transactionNumber);
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message, cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
      const [original] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,result.originalId)).limit(1);
      const [reverse] = await tx.select().from(financialTransactionsTable).where(eq(financialTransactionsTable.id,result.reverseId)).limit(1);
      if (!original || !reverse || reverse.approvalStatus!=="executed") throw new FinancialApprovalError("تعذر تأكيد عكس طلب الشراكة");
      if (withinTransaction && !result.alreadyReversed) await withinTransaction(tx,{original,reverse});
      return {original,reverse,alreadyReversed:result.alreadyReversed};
    }
    if (initial.sourceType === "vehicle_expense") await lockPartnershipOriginalVehicleExpense(tx, initial, "reverse");
    if (!partnershipReversal) {
      await lockGraduationPaymentSource(tx, initial, {requireActive:false});
      await lockResearchPaymentSources(tx, initial, false);
      await lockEquipmentRentalReceiptSources(tx, initial, {requireActive:false});
    }
    const [original] = await tx
      .select()
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.id, id))
      .limit(1)
      .for("update");
    if (!original) throw new FinancialApprovalError("المعاملة غير موجودة",404);
    if (original.sourceType !== initial.sourceType || original.sourceId !== initial.sourceId)
      throw new FinancialApprovalError("تغيّرت هوية المعاملة؛ حدّث الصفحة وأعد المحاولة");
    if (original.approvalStatus !== "executed")
      throw new FinancialApprovalError("يمكن عكس الحركات المنفّذة فقط");
    if (original.transactionType.endsWith("_reversal"))
      throw new FinancialApprovalError("لا يمكن عكس حركة عكسية");
    if (!partnershipReversal && options?.idempotencyKey) {
      const [existingReverse] = await tx
        .select()
        .from(financialTransactionsTable)
        .where(eq(financialTransactionsTable.idempotencyKey, options.idempotencyKey))
        .limit(1);
      if (existingReverse)
        return { original, reverse: existingReverse, alreadyReversed: true };
    }
    if (original.reversedAt || original.reversalTxnId)
      throw new FinancialApprovalError("تم عكس هذه الحركة مسبقًا");

    // Keep source and financial locks ahead of MASTER, and read prior
    // reversals after any earlier cash writer commits.
    const lock = await tx.execute(
      sql`SELECT * FROM master_cash_box WHERE code = 'MASTER' FOR UPDATE`,
    );
    const cashRaw = (lock.rows?.[0] ?? {}) as any;
    if (!cashRaw.id) throw new FinancialApprovalError("الصندوق الرئيسي غير مهيأ");

    const [priorReversal] = partnershipReversal ? [] : await tx
      .select({
        amount: sql<number>`coalesce(sum(${financialTransactionsTable.amount}::numeric), 0)::float`,
      })
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.reversedTransactionId, original.id),
          eq(financialTransactionsTable.approvalStatus, "executed"),
        ),
      );
    // Feature cash stays exact; zero sentinels are never persisted or posted.
    const originalAmount = partnershipReversal ? 0 : money(original.amount);
    const alreadyReversedAmount = partnershipReversal ? 0 : money(priorReversal?.amount);
    const remainingReversible = partnershipReversal ? 0 : money(Math.max(originalAmount - alreadyReversedAmount, 0));
    const requestedAmount = partnershipReversal ? 0 : options?.amount == null ? remainingReversible : money(options.amount);
    if (original.sourceType === "installment_payment" &&
      (Math.abs(requestedAmount-originalAmount)>.005 ||
        (options?.sourceType != null && options.sourceType !== original.sourceType) ||
        (options?.sourceId != null && String(options.sourceId) !== original.sourceId)))
      throw new FinancialApprovalError("العكس الجزئي أو تغيير مصدر دفعة القسط غير مدعوم؛ استخدم العكس الكامل");
    if (original.sourceType === "installment_contract")
      throw new FinancialApprovalError("عكس مصالحة أقساط قديمة يتطلب مراجعة توزيع الدفعات؛ لم يتم تعديل السجل");
    if (!partnershipReversal && (requestedAmount <= 0 || requestedAmount - remainingReversible > 0.005))
      throw new FinancialApprovalError("مبلغ العكس يتجاوز المبلغ المتبقي القابل للعكس");

    let exactReversal: ReturnType<typeof calculatePartnershipCashReversal> | null = null;
    if (partnershipReversal) {
      const effect = resolvePartnershipFinancialEffect({...original,sourceEvent:original.sourceEvent??""});
      if (original.id!==partnershipReversal.originalId || original.amount!==partnershipReversal.amount || original.sourceType!==partnershipReversal.sourceType || original.sourceId!==partnershipReversal.sourceId || original.transactionType!==partnershipReversal.transactionType || !effect || effect.cash!=="out" || effect.operating!=="none" || effect.reversal || effect.debit!==partnershipReversal.counterCode || effect.credit!=="1000")
        throw new FinancialApprovalError("مصدر الصرف أو قيمته تغيرت بعد فحص العكس");
      try {
        exactReversal=calculatePartnershipCashReversal({amount:partnershipReversal.amount,currentBalance:cashRaw.current_balance,totalRevenue:cashRaw.total_revenue,totalExpenses:cashRaw.total_expenses,netProfit:cashRaw.net_profit});
      } catch (cause) {
        if (cause instanceof PartnershipValidationError) throw new FinancialApprovalError(cause.message,409);
        throw cause;
      }
    }

    const reverseDir: "revenue" | "expense" =
      original.direction === "revenue" ? "expense" : "revenue";
    const amount = requestedAmount;
    const completesOriginal = partnershipReversal ? true : alreadyReversedAmount + amount >= originalAmount - 0.005;
    const assetSale = original.sourceType === "asset_sale" || original.transactionType === "asset_sale";
    const now = new Date();

    const originalLedgerEntries = partnershipReversal ? [] : await tx
      .select()
      .from(financialLedgerEntriesTable)
      .where(eq(financialLedgerEntriesTable.transactionId, original.id));
    if (assetSale && !originalLedgerEntries.length)
      throw new FinancialApprovalError("القيد الأصلي لبيع الأصل مفقود؛ راجع المحاسبة قبل إعادة محاولة العكس");

    const scaledLedgerEntries = originalLedgerEntries.map((entry) => ({
      accountId: entry.accountId,
      entrySide: entry.entrySide === "debit" ? "credit" : "debit",
      amount: assetSale && amount === originalAmount
        ? entry.amount
        : String(money(money(entry.amount) * (originalAmount > 0 ? amount / originalAmount : 1))),
    }));

    const [cashAccount] = await tx
      .select()
      .from(financialAccountsTable)
      .where(eq(financialAccountsTable.code, "1000"))
      .limit(1);
    const counterCode = partnershipReversal?.counterCode ?? counterAccountCode(
      reverseDir,
      original.department,
      original.transactionType,
    );
    const [counterAccount] = await tx
      .select()
      .from(financialAccountsTable)
      .where(eq(financialAccountsTable.code, counterCode))
      .limit(1);
    if (!cashAccount || !counterAccount)
      throw new FinancialApprovalError("دليل الحسابات غير مكتمل");
    if (partnershipReversal && (cashAccount.accountType!=="asset" || cashAccount.isActive!==true || counterAccount.accountType!=="liability" || counterAccount.isActive!==true))
      throw new FinancialApprovalError("حسابات عكس صرف الشراكة غير مكتملة أو غير مصنفة بصورة صحيحة");

    // The asset sale amount includes noncash proceeds. Use the same
    // signed cash legs that will be written to the reversal journal.
    const assetCashLegs = assetSale
      ? scaledLedgerEntries.filter((entry) => entry.accountId === cashAccount.id)
      : [];
    const assetCashDebit = assetCashLegs.find((entry) => entry.entrySide === "debit")?.amount ?? "0";
    const assetCashCredit = assetCashLegs.find((entry) => entry.entrySide === "credit")?.amount ?? "0";
    const cashBefore = String(cashRaw.current_balance);
    const balanceBefore = exactReversal?.before ?? (assetSale ? cashBefore : String(money(cashBefore)));
    const nominalCashDelta = reverseDir === "revenue" ? amount : -amount;
    const balanceAfter = exactReversal?.after ?? (assetSale
      ? sql`${cashBefore}::numeric + ${assetCashDebit}::numeric - ${assetCashCredit}::numeric`
      : String(money(Number(balanceBefore) + nominalCashDelta)));

    // 1) Create the reverse (adjustment) entry — executed immediately.
    const [insertedRaw] = await tx
      .insert(financialTransactionsTable)
      .values({
        transactionNo: `FIN-TMP-${randomUUID()}`,
        transactionDate: todayBaghdad(),
        direction: reverseDir,
        amount: exactReversal?.amount ?? String(amount),
        department: original.department,
        transactionType: partnershipReversal ? `${partnershipReversal.transactionType}_reversal` : "manual_reversal",
        description:
          partnershipReversal?.description ?? options?.description ??
          `عكس الحركة ${original.transactionNo}: ${cleanReason}`,
        paymentMethod: original.paymentMethod,
        sourceType: assetSale ? "asset_sale" : options?.sourceType ?? original.sourceType,
        sourceId: options?.sourceId == null ? original.sourceId : String(options.sourceId),
        sourceEvent: options?.sourceEvent ?? "reversal",
        idempotencyKey: partnershipReversal?.idempotencyKey ?? options?.idempotencyKey ?? `reversal:${original.id}`,
        approvalStatus: "executed",
        requestedBy: actor.id,
        requestedByName: actor.name,
        approvedBy: actor.id,
        approvedByName: actor.name,
        approvedAt: now,
        executedBy: actor.id,
        executedByName: actor.name,
        executedAt: now,
        balanceBefore,
        balanceAfter,
        reversedTransactionId: original.id,
        reversalReason: cleanReason,
        reversedBy: actor.id,
        reversedByName: actor.name,
        reversedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    const [reverse] = await tx
      .update(financialTransactionsTable)
      .set({ transactionNo: transactionNumber(insertedRaw.id, now) })
      .where(eq(financialTransactionsTable.id, insertedRaw.id))
      .returning();

    // 2) Double-entry ledger (flipped sides).
    await tx
      .insert(financialLedgerEntriesTable)
      .values(
        exactReversal
          ? [{transactionId:reverse.id,accountId:cashAccount.id,entrySide:"debit",amount:exactReversal.amount,description:reverse.description},
             {transactionId:reverse.id,accountId:counterAccount.id,entrySide:"credit",amount:exactReversal.amount,description:reverse.description}]
          : scaledLedgerEntries.length
          ? scaledLedgerEntries.map((entry) => ({
              ...entry,
              transactionId: reverse.id,
              description: reverse.description,
            }))
          : reverseDir === "revenue"
          ? [
              {
                transactionId: reverse.id,
                accountId: cashAccount.id,
                entrySide: "debit",
                amount: String(amount),
                description: reverse.description,
              },
              {
                transactionId: reverse.id,
                accountId: counterAccount.id,
                entrySide: "credit",
                amount: String(amount),
                description: reverse.description,
              },
            ]
          : [
              {
                transactionId: reverse.id,
                accountId: counterAccount.id,
                entrySide: "debit",
                amount: String(amount),
                description: reverse.description,
              },
              {
                transactionId: reverse.id,
                accountId: cashAccount.id,
                entrySide: "credit",
                amount: String(amount),
                description: reverse.description,
              },
            ],
      )
      .onConflictDoNothing();

    // 3) Flag the original only after all allocated portions have been reversed.
    if (completesOriginal) {
      await tx
        .update(financialTransactionsTable)
        .set({
          reversalTxnId: reverse.id,
          reversalReason: cleanReason,
          reversedBy: actor.id,
          reversedByName: actor.name,
          reversedAt: now,
          updatedAt: now,
        })
        .where(eq(financialTransactionsTable.id, original.id));
    }

    // Cash, journal, allocation ledger, and invoice payment state are one unit.
    // A partial reversal reduces only the still-valid allocation balance.
    const receiptVoucherId = Number(original.sourceId);
    if (original.sourceType === "installment_payment" && Number.isInteger(receiptVoucherId) && receiptVoucherId > 0)
      await reversePostedInstallmentPayment(tx, original.id, receiptVoucherId, amount, actor, cleanReason);
    if (original.sourceType === "receipt_voucher" && Number.isInteger(receiptVoucherId) && receiptVoucherId > 0) {
      await reverseReceiptVoucherAllocations(
        tx,
        receiptVoucherId,
        amount,
        actor,
        cleanReason,
        reverse.id,
        options?.sourceType && options.sourceType !== "receipt_voucher"
          ? { sourceType: options.sourceType, sourceId: options.sourceId }
          : undefined,
      );
    }
    if (!partnershipReversal && Number.isInteger(receiptVoucherId) && receiptVoucherId > 0 && isPaymentStateSourceType(original.sourceType))
      await reconcilePaymentState(tx, { sourceType: original.sourceType, sourceId: receiptVoucherId });

    // A reversed loan repayment must restore the liability, not create income.
    // Rebuild from the net executed repayment history so partial reversals stay exact.
    if (original.sourceType === "company_loan_repayment" && Number.isInteger(receiptVoucherId) && receiptVoucherId > 0) {
      const [repayment] = await tx
        .update(companyLoanRepaymentsTable)
        .set({ status: completesOriginal ? "reversed" : "partially_reversed", updatedAt: now })
        .where(eq(companyLoanRepaymentsTable.id, receiptVoucherId))
        .returning();
      if (!repayment) throw new FinancialApprovalError("دفعة سداد القرض المرتبطة غير موجودة");
      await tx.execute(sql`
        WITH net_repaid AS (
          SELECT coalesce(sum(greatest(ft.amount::numeric - coalesce((
            SELECT sum(rev.amount::numeric)
            FROM financial_transactions rev
            WHERE rev.reversed_transaction_id = ft.id AND rev.approval_status = 'executed'
          ), 0), 0)), 0) AS total
          FROM company_loan_repayments r
          JOIN financial_transactions ft ON ft.id = r.financial_transaction_id
          WHERE r.loan_id = ${repayment.loanId} AND ft.approval_status = 'executed'
        )
        UPDATE company_loans loan
        SET total_repaid = least(loan.original_amount::numeric, net_repaid.total),
            remaining_amount = greatest(loan.original_amount::numeric - least(loan.original_amount::numeric, net_repaid.total), 0),
            status = CASE
              WHEN greatest(loan.original_amount::numeric - least(loan.original_amount::numeric, net_repaid.total), 0) = 0 THEN 'fully_repaid'
              WHEN net_repaid.total > 0 THEN 'partially_repaid'
              ELSE 'active'
            END,
            updated_at = now()
        FROM net_repaid WHERE loan.id = ${repayment.loanId}
      `);
      await tx.insert(financialAuditLogsTable).values({
        transactionId: original.id, action: "company_loan_repayment_reversed",
        actorId: actor.id, actorName: actor.name,
        oldValues: { repaymentStatus: "executed" },
        newValues: { repaymentStatus: completesOriginal ? "reversed" : "partially_reversed", reversedAmount: amount },
        reason: cleanReason,
      });
    }
    if (original.sourceType === "vehicle_expense" && Number.isInteger(receiptVoucherId) && receiptVoucherId > 0) {
      const [vehicleExpense] = await tx
        .update(vehicleExpensesTable)
        .set({
          status: completesOriginal ? "reversed" : "partially_reversed",
          reversedAt: now,
          reversalReason: cleanReason,
          updatedAt: now,
        })
        .where(and(
          eq(vehicleExpensesTable.id, receiptVoucherId),
          eq(vehicleExpensesTable.financialTransactionId, original.id),
        ))
        .returning();
      if (!vehicleExpense)
        throw new FinancialApprovalError("مصروف السيارة المرتبط بالحركة المعكوسة غير موجود");
      await tx.insert(financialAuditLogsTable).values({
        transactionId: original.id,
        action: "vehicle_expense_reversed",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: { status: "executed", vehicleId: vehicleExpense.vehicleId },
        newValues: { status: vehicleExpense.status, reversedAmount: amount, vehicleId: vehicleExpense.vehicleId },
        reason: cleanReason,
      });
    }

    // 4) Recompute the MASTER balance and operating totals after the reversal.
    const [tot] = exactReversal ? [] : await tx
      .select({
        cashNet: sql<string>`coalesce(sum(${masterCashSignedAmountSql()}), 0)::text`,
        revenue: sql<string>`coalesce(sum(case
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='revenue' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='expense' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric
        else 0 end),0)::text`,
        expenses: sql<string>`coalesce(sum(case
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='expense' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='revenue' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric
        else 0 end),0)::text`,
      })
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.approvalStatus, "executed"));
    const rebuilt = exactReversal ?? {
      after: sql`${masterCashBoxTable.openingBalance} + ${tot.cashNet}::numeric`,
      totalRevenue: tot.revenue,
      totalExpenses: tot.expenses,
      netProfit: sql`${tot.revenue}::numeric - ${tot.expenses}::numeric`,
    };
    await tx
      .update(masterCashBoxTable)
      .set({
        currentBalance: rebuilt.after,
        availableBalance: rebuilt.after,
        totalRevenue: rebuilt.totalRevenue,
        totalExpenses: rebuilt.totalExpenses,
        netProfit: rebuilt.netProfit,
        version: Number(cashRaw.version ?? 0) + 1,
        updatedBy: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      })
      .where(eq(masterCashBoxTable.id, Number(cashRaw.id)));

    // 5) Flag the linked source (order / service order / sales invoice / kosha) — never deleted, excluded from net.
    const sid = Number(original.sourceId);
    let sourceFlagged: { type: string; id: number } | null = null;
    if (completesOriginal && Number.isInteger(sid) && sid > 0) {
      if (original.sourceType === "kosha_booking") {
        await tx.execute(
          sql`UPDATE kosha_bookings SET booking_details = jsonb_set(coalesce(booking_details, '{}'::jsonb), '{financiallyReversed}', 'true'::jsonb, true), updated_at = now() WHERE id = ${sid}`,
        );
        sourceFlagged = { type: "kosha_booking", id: sid };
      } else if (original.sourceType === "order") {
        await tx.execute(
          sql`UPDATE orders SET financially_reversed = true, updated_at = now() WHERE id = ${sid}`,
        );
        sourceFlagged = { type: "order", id: sid };
      } else if (original.sourceType === "service_order") {
        await tx.execute(
          sql`UPDATE service_orders SET financially_reversed = true WHERE id = ${sid}`,
        );
        sourceFlagged = { type: "service_order", id: sid };
      } else if (original.sourceType === "sales_invoice") {
        // Reversing one research collection restores its receivable; it never
        // voids the original research invoice or hides it from statements.
        if (!(await researchOrderForInvoice(tx, sid))) {
          await tx.execute(
            sql`UPDATE sales_invoices SET financially_reversed = true WHERE id = ${sid}`,
          );
          sourceFlagged = { type: "sales_invoice", id: sid };
        }
      } else if (original.sourceType === "photography_order") {
        // Restore the photography order so it can be cancelled once its collection is reversed:
        // mark the linked approved payment request as reversed, then recompute paid/remaining from
        // whatever approved requests remain. Without this the order keeps paid_amount > 0 forever
        // and "إلغاء الطلب" stays blocked even after the manager reverses the cash entry.
        await tx.execute(
          sql`UPDATE photography_payment_requests SET status = 'reversed', reviewed_at = now() WHERE financial_transaction_id = ${original.id} AND status = 'approved'`,
        );
        await tx.execute(sql`
          UPDATE photography_orders o SET
            paid_amount = sub.paid,
            remaining_amount = GREATEST(o.total_amount::numeric - sub.paid, 0),
            payment_status = CASE WHEN sub.paid <= 0 THEN 'unpaid' WHEN sub.paid >= o.total_amount::numeric THEN 'paid' ELSE 'partial' END,
            updated_at = now()
          FROM (SELECT COALESCE(SUM(amount::numeric), 0) AS paid FROM photography_payment_requests WHERE order_id = ${sid} AND status = 'approved') sub
          WHERE o.id = ${sid}`);
        sourceFlagged = { type: "photography_order", id: sid };
      }
    }

    // 6) Audit on both records (+ a dedicated entry for the flagged source).
    const auditRows: Array<typeof financialAuditLogsTable.$inferInsert> = [
      {
        transactionId: original.id,
        action: completesOriginal ? "reversed" : "partially_reversed",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: snapshot(original as any),
        newValues: {
          reversalTxnId: completesOriginal ? reverse.id : null,
          reversedAt: now.toISOString(),
          reversedAmount: exactReversal?.amount ?? amount,
          totalReversedAmount: exactReversal?.amount ?? money(alreadyReversedAmount + amount),
          partial: !completesOriginal,
          sourceFlagged,
        },
        reason: cleanReason,
      },
      {
        transactionId: reverse.id,
        action: "reversal_created",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: { reversedTransactionId: original.id },
        newValues: snapshot(reverse as any),
        reason: cleanReason,
      },
    ];
    if (sourceFlagged) {
      auditRows.push({
        transactionId: original.id,
        action: "source_financially_reversed",
        actorId: actor.id,
        actorName: actor.name,
        oldValues: {},
        newValues: { source: sourceFlagged },
        reason: cleanReason,
      });
    }
    await tx.insert(financialAuditLogsTable).values(auditRows);

    if (partnershipReversal) {
      try {
        await finishPartnershipCashReversal(tx,partnershipReversal,reverse.id,{
          id:Number(actor.id),name:actor.name,role:String(actor.role).toLowerCase(),permissions:actor.permissions??[],isActive:true,
        });
      } catch (cause) {
        if (cause instanceof PartnershipRepositoryError || cause instanceof PartnershipValidationError)
          throw new FinancialApprovalError(cause.message,cause.status===403?403:cause.status===404?404:409);
        throw cause;
      }
    }
    if (withinTransaction) await withinTransaction(tx, { original, reverse });
    return { original, reverse };
  };
  return existingTransaction
    ? reverseInsideTransaction(existingTransaction)
    : db.transaction(reverseInsideTransaction);
}

export async function listFinancialTransactions(input: unknown) {
  await ensureMasterCashBoxTables();
  const filters = financialTransactionListSchema.parse(input);
  const conditions: any[] = [];
  if (filters.from)
    conditions.push(
      gte(financialTransactionsTable.transactionDate, filters.from),
    );
  if (filters.to)
    conditions.push(
      lte(financialTransactionsTable.transactionDate, filters.to),
    );
  if (filters.status)
    conditions.push(
      eq(financialTransactionsTable.approvalStatus, filters.status),
    );
  if (filters.direction)
    conditions.push(
      eq(financialTransactionsTable.direction, filters.direction),
    );
  if (filters.department)
    conditions.push(
      eq(financialTransactionsTable.department, filters.department),
    );
  if (filters.voucherType)
    conditions.push(
      eq(financialTransactionsTable.transactionType, filters.voucherType),
    );
  if (filters.requestedBy)
    conditions.push(
      ilike(financialTransactionsTable.requestedByName, `%${filters.requestedBy}%`),
    );
  if (filters.bookingSource && filters.bookingId)
    conditions.push(await bookingTransactionCondition(db, bookingEntityType(filters.bookingSource)!, filters.bookingId));
  if (filters.search) {
    const value = `%${filters.search}%`;
    conditions.push(
      or(
        ilike(financialTransactionsTable.transactionNo, value),
        ilike(financialTransactionsTable.description, value),
        ilike(financialTransactionsTable.customerName, value),
        ilike(financialTransactionsTable.referenceNo, value),
        ilike(financialTransactionsTable.sourceId, value),
        ilike(financialTransactionsTable.requestedByName, value),
      ),
    );
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const offset = (filters.page - 1) * filters.limit;
  const [rows, [totals]] = await Promise.all([
    db
      .select()
      .from(financialTransactionsTable)
      .where(where)
      .orderBy(
        desc(financialTransactionsTable.transactionDate),
        desc(financialTransactionsTable.id),
      )
      .limit(filters.limit)
      .offset(offset),
    db
      .select({
        count: sql<number>`count(*)::int`,
        revenue: sql<number>`coalesce(sum(case when ${financialTransactionsTable.direction} = 'revenue' and ${financialTransactionsTable.approvalStatus} = 'executed' and not ${balanceSheetTransferSql()} and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric when ${financialTransactionsTable.direction} = 'expense' and ${financialTransactionsTable.approvalStatus} = 'executed' and not ${balanceSheetTransferSql()} and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric else 0 end),0)::float`,
        expenses: sql<number>`coalesce(sum(case when ${financialTransactionsTable.direction} = 'expense' and ${financialTransactionsTable.approvalStatus} = 'executed' and not ${balanceSheetTransferSql()} and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric when ${financialTransactionsTable.direction} = 'revenue' and ${financialTransactionsTable.approvalStatus} = 'executed' and not ${balanceSheetTransferSql()} and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric else 0 end),0)::float`,
        pending: sql<number>`coalesce(sum(case when ${financialTransactionsTable.approvalStatus} = 'pending' then ${financialTransactionsTable.amount}::numeric else 0 end),0)::float`,
        sumAmount: sql<number>`coalesce(sum(${financialTransactionsTable.amount}::numeric),0)::float`,
      })
      .from(financialTransactionsTable)
      .where(where),
  ]);
  return {
    data: await attachBookingLinks(db, await attachFinancialCounterparties(rows)),
    page: filters.page,
    limit: filters.limit,
    total: totals.count,
    totals: {
      revenue: money(totals.revenue),
      expenses: money(totals.expenses),
      net: money(money(totals.revenue) - money(totals.expenses)),
      pending: money(totals.pending),
      sumAmount: money(totals.sumAmount),
    },
  };
}

export async function getFinancialTransaction(id: number) {
  await ensureMasterCashBoxTables();
  const transaction = await db.query.financialTransactionsTable.findFirst({
    where: eq(financialTransactionsTable.id, id),
  });
  if (!transaction) return null;
  const [entries, audits] = await Promise.all([
    db
      .select({
        id: financialLedgerEntriesTable.id,
        side: financialLedgerEntriesTable.entrySide,
        amount: financialLedgerEntriesTable.amount,
        description: financialLedgerEntriesTable.description,
        accountCode: financialAccountsTable.code,
        accountName: financialAccountsTable.nameAr,
      })
      .from(financialLedgerEntriesTable)
      .innerJoin(
        financialAccountsTable,
        eq(financialLedgerEntriesTable.accountId, financialAccountsTable.id),
      )
      .where(eq(financialLedgerEntriesTable.transactionId, id))
      .orderBy(asc(financialLedgerEntriesTable.id)),
    db
      .select()
      .from(financialAuditLogsTable)
      .where(eq(financialAuditLogsTable.transactionId, id))
      .orderBy(desc(financialAuditLogsTable.createdAt)),
  ]);
  const [enriched] = await attachBookingLinks(db, await attachFinancialCounterparties([transaction]));
  const closingReopen=await readClosingReopenDetail(db,transaction);
  return { ...enriched, entries, audits, ...(closingReopen?{closingReopen}:{}) };

}

export async function recalculateMasterCashBox(actor?: FinancialActor) {
  await ensureMasterCashBoxTables();
  return db.transaction(async (tx) => {
    const [cashBox] = await tx
      .select({ id: masterCashBoxTable.id })
      .from(masterCashBoxTable)
      .where(eq(masterCashBoxTable.code, "MASTER"))
      .limit(1)
      .for("update");
    if (!cashBox) throw new Error("الصندوق الرئيسي غير مهيأ");

    const [totals] = await tx
      .select({
        cashNet: sql<string>`coalesce(sum(${masterCashSignedAmountSql()}), 0)::text`,
        revenue: sql<string>`coalesce(sum(case
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'revenue' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'expense' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}
        else 0 end), 0)::text`,
        expenses: sql<string>`coalesce(sum(case
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'expense' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}
        when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'revenue' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}
        else 0 end), 0)::text`,
      })
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.approvalStatus, "executed"));
    const current = sql`${masterCashBoxTable.openingBalance} + ${totals.cashNet}::numeric`;
    const [saved] = await tx
      .update(masterCashBoxTable)
      .set({
        currentBalance: current,
        availableBalance: current,
        totalRevenue: totals.revenue,
        totalExpenses: totals.expenses,
        netProfit: sql`${totals.revenue}::numeric - ${totals.expenses}::numeric`,
        updatedBy: actor?.id ?? null,
        updatedByName: actor?.name ?? "النظام",
        updatedAt: new Date(),
      })
      .where(eq(masterCashBoxTable.id, cashBox.id))
      .returning();
    return saved;
  });
}

export async function getMasterCashDashboard() {
  await ensureMasterCashBoxTables();
  const today = todayBaghdad();
  const monthStart = `${today.slice(0, 7)}-01`;
  const [cashBox] = await db
    .select()
    .from(masterCashBoxTable)
    .where(eq(masterCashBoxTable.code, "MASTER"))
    .limit(1);
  if (!cashBox) throw new Error("الصندوق الرئيسي غير مهيأ");
  const [operatingTotals] = await db
    .select({
      revenue: sql<number>`coalesce(sum(case when ${financialTransactionsTable.approvalStatus}='executed' and not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='revenue' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric when ${financialTransactionsTable.approvalStatus}='executed' and not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='expense' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric else 0 end),0)::float`,
      expenses: sql<number>`coalesce(sum(case when ${financialTransactionsTable.approvalStatus}='executed' and not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='expense' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric when ${financialTransactionsTable.approvalStatus}='executed' and not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction}='revenue' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric else 0 end),0)::float`,
    })
    .from(financialTransactionsTable);
  const executedOperatingTotals = {
    revenue: sql<number>`coalesce(sum(case
      when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'revenue' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric
      when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'expense' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric
      else 0 end), 0)::float`,
    expenses: sql<number>`coalesce(sum(case
      when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'expense' and NOT ${operatingReversalSql()} then ${financialTransactionsTable.amount}::numeric
      when not ${balanceSheetTransferSql()} and ${financialTransactionsTable.direction} = 'revenue' and ${operatingReversalSql()} then -${financialTransactionsTable.amount}::numeric
      else 0 end), 0)::float`,
  };
  const [
    todayTotals,
    pending,
    outstanding,
    overdue,
    damage,
    departmentRows,
    trendRows,
    activity,
  ] = await Promise.all([
    db
      .select(executedOperatingTotals)
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.approvalStatus, "executed"),
          eq(financialTransactionsTable.transactionDate, today),
        ),
      ),
    db
      .select({
        count: sql<number>`count(*)::int`,
        amount: sql<number>`coalesce(sum(${financialTransactionsTable.amount}::numeric),0)::float`,
      })
      .from(financialTransactionsTable)
      .where(eq(financialTransactionsTable.approvalStatus, "pending")),
    db.execute(sql`
      SELECT COALESCE(SUM(remaining),0)::float AS total FROM (
        SELECT remaining_amount::numeric AS remaining FROM orders WHERE archived_at IS NULL AND status <> 'cancelled' AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM service_orders WHERE archived_at IS NULL AND status <> 'cancelled' AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM sales_invoices WHERE status = 'active' AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM kosha_bookings WHERE status <> 'cancelled' AND remaining_amount::numeric > 0
      ) balances
    `),
    db.execute(sql`
      SELECT COALESCE(SUM(remaining),0)::float AS total FROM (
        SELECT remaining_amount::numeric AS remaining FROM orders WHERE archived_at IS NULL AND status <> 'cancelled' AND due_date < ${today} AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM service_orders WHERE archived_at IS NULL AND status <> 'cancelled' AND due_date < ${today} AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM sales_invoices WHERE status = 'active' AND due_date < ${today} AND remaining_amount::numeric > 0
        UNION ALL SELECT remaining_amount::numeric FROM kosha_bookings WHERE status <> 'cancelled' AND due_date < ${today} AND remaining_amount::numeric > 0
      ) balances
    `),
    db
      .select({
        total: sql<number>`coalesce(sum(${financialTransactionsTable.amount}::numeric),0)::float`,
      })
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.approvalStatus, "executed"),
          eq(financialTransactionsTable.transactionType, "damage_loss"),
          gte(financialTransactionsTable.transactionDate, monthStart),
        ),
      ),
    db
      .select({
        department: financialTransactionsTable.department,
        ...executedOperatingTotals,
      })
      .from(financialTransactionsTable)
      .where(
        and(
          eq(financialTransactionsTable.approvalStatus, "executed"),
          gte(financialTransactionsTable.transactionDate, monthStart),
        ),
      )
      .groupBy(financialTransactionsTable.department),
    db.execute(sql`
      SELECT to_char(transaction_date, 'YYYY-MM') AS month,
        COALESCE(SUM(CASE WHEN coalesce(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance') AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment') AND direction='revenue' AND NOT ${operatingReversalSql()} THEN amount::numeric WHEN coalesce(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance') AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment') AND direction='expense' AND ${operatingReversalSql()} THEN -amount::numeric ELSE 0 END),0)::float AS revenue,
        COALESCE(SUM(CASE WHEN coalesce(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance') AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment') AND direction='expense' AND NOT ${operatingReversalSql()} THEN amount::numeric WHEN coalesce(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance') AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment') AND direction='revenue' AND ${operatingReversalSql()} THEN -amount::numeric ELSE 0 END),0)::float AS expenses
      FROM financial_transactions
      WHERE approval_status='executed' AND NOT ${balanceSheetTransferSql()} AND transaction_date >= (${today}::date - interval '11 months')
      GROUP BY to_char(transaction_date, 'YYYY-MM') ORDER BY month
    `),
    db.execute<{
      last_posted: { id: number; transactionNo: string; transactionDate: string; amount: string } | null;
      last_closing: { reportDate: string; closedByName: string } | null;
    }>(sql`
      SELECT (
        SELECT json_build_object('id', id, 'transactionNo', transaction_no,
          'transactionDate', transaction_date, 'amount', amount::text)
        FROM financial_transactions
        WHERE approval_status = 'executed'
        ORDER BY coalesce(executed_at, transaction_time) DESC, id DESC
        LIMIT 1
      ) AS last_posted, (
        SELECT json_build_object('reportDate', report_date, 'closedByName', closed_by_name)
        FROM daily_cash_reports
        WHERE status = 'closed'
        ORDER BY closed_at DESC NULLS LAST, report_date DESC
        LIMIT 1
      ) AS last_closing
    `),
  ]);

  const todayRevenue = money(todayTotals[0]?.revenue);
  const todayExpenses = money(todayTotals[0]?.expenses);
  return {
    cashBox: {
      ...cashBox,
      openingBalance: money(cashBox.openingBalance),
      currentBalance: money(cashBox.currentBalance),
      totalRevenue: money(operatingTotals?.revenue),
      totalExpenses: money(operatingTotals?.expenses),
      netProfit: money(money(operatingTotals?.revenue) - money(operatingTotals?.expenses)),
      availableBalance: money(cashBox.availableBalance),
    },
    today: {
      revenue: todayRevenue,
      expenses: todayExpenses,
      net: money(todayRevenue - todayExpenses),
    },
    pending: {
      count: pending[0]?.count ?? 0,
      amount: money(pending[0]?.amount),
    },
    outstanding: money((outstanding.rows?.[0] as any)?.total),
    overdue: money((overdue.rows?.[0] as any)?.total),
    damageLosses: money(damage[0]?.total),
    lastPosted: activity.rows[0].last_posted,
    lastClosing: activity.rows[0].last_closing,
    departments: departmentRows
      .map((row) => ({
        department: row.department,
        revenue: money(row.revenue),
        expenses: money(row.expenses),
        profit: money(row.revenue - row.expenses),
      }))
      .sort((a, b) => b.profit - a.profit),
    trend: ((trendRows.rows ?? []) as any[]).map((row) => ({
      month: row.month,
      revenue: money(row.revenue),
      expenses: money(row.expenses),
    })),
  };
}

export async function createSourceFinancialRequest(
  input: Omit<
    z.input<typeof financialTransactionInputSchema>,
    "approvalStatus" | "idempotencyKey"
  > & { idempotencyKey: string },
  actor: FinancialActor,
  executor?: FinancialTransactionExecutor,
  sourceAdapter?: "equipment_rental",
) {
  return createFinancialTransaction(
    { ...input, approvalStatus: "pending" },
    actor,
    executor,
    sourceAdapter,
  );
}

export async function syncSourcePaymentTarget(
  input: {
    sourceType: string;
    sourceId: string | number;
    sourceEvent?: string;
    targetAmount: number;
    normalDirection: "revenue" | "expense";
    transactionDate?: string;
    department: string;
    transactionType: string;
    description: string;
    paymentMethod?: "cash" | "transfer" | "card" | "pos" | "other";
    customerId?: number | null;
    customerName?: string | null;
    customerPhone?: string | null;
    dueDate?: string | null;
    notes?: string | null;
    attachments?: string[];
  },
  actor: FinancialActor,
  executor?: FinancialTransactionExecutor,
): Promise<typeof financialTransactionsTable.$inferSelect | null> {
  if (!executor) await ensureMasterCashBoxTables();
  if (!executor && ["research_order", "graduation_order", "sales_invoice", "receipt_voucher", "installment_contract", "installment_payment"].includes(input.sourceType))
    return db.transaction(tx => syncSourcePaymentTarget(input, actor, tx));
  if (executor && input.normalDirection === "revenue" && input.targetAmount > 0) {
    await lockGraduationPaymentSource(executor, input);
    await lockResearchPaymentSources(executor, input);
  }
  const sourceId = String(input.sourceId);
  const sourceEvent = input.sourceEvent ?? "payment";
  const connection = executor ?? db;
  const rows = await connection
    .select()
    .from(financialTransactionsTable)
    .where(
      and(
        eq(financialTransactionsTable.sourceType, input.sourceType),
        eq(financialTransactionsTable.sourceId, sourceId),
        eq(financialTransactionsTable.sourceEvent, sourceEvent),
      ),
    )
    .orderBy(desc(financialTransactionsTable.id));
  let executedSigned = rows
    .filter((row) => row.approvalStatus === "executed")
    .reduce(
      (sum, row) =>
        sum +
        (row.direction === "revenue" ? money(row.amount) : -money(row.amount)),
      0,
    );
  // A manual reversal from the cash box is written under its own event ("reversal"), so the rows
  // above miss it. Count every executed reversal chained to them, or the next edit of the record
  // books the same refund again (service order 52 lost 150,000 this way, 2026-09-03 and 2026-11-25).
  if (rows.some((row) => row.approvalStatus === "executed")) {
    const chained = await connection.execute(sql`
      WITH RECURSIVE chain AS (
        SELECT id FROM financial_transactions
        WHERE source_type = ${input.sourceType} AND source_id = ${sourceId} AND source_event = ${sourceEvent}
        UNION
        SELECT f.id FROM financial_transactions f JOIN chain c ON f.reversed_transaction_id = c.id
      )
      SELECT f.direction, f.amount::text AS amount
      FROM financial_transactions f JOIN chain ON chain.id = f.id
      WHERE f.approval_status = 'executed'
        AND NOT (f.source_type = ${input.sourceType} AND f.source_id = ${sourceId}
          AND f.source_event IS NOT DISTINCT FROM ${sourceEvent})
    `);
    for (const row of (chained.rows ?? []) as Array<{ direction?: string; amount?: string }>)
      executedSigned += row.direction === "revenue" ? money(row.amount) : -money(row.amount);
    executedSigned = money(executedSigned);
  }
  const desiredSigned =
    money(Math.max(0, input.targetAmount)) *
    (input.normalDirection === "revenue" ? 1 : -1);
  const delta = money(desiredSigned - executedSigned);
  const pending = rows.find((row) =>
    ["draft", "pending", "rejected"].includes(row.approvalStatus),
  );

  if (Math.abs(delta) < 0.005) {
    if (pending)
      await cancelFinancialTransactionRequest(
        pending.id,
        actor,
        "لا يوجد فرق مالي متبقٍ بعد مزامنة المصدر",
        executor,
      );
    return rows.find((row) => row.approvalStatus === "executed") ?? null;
  }

  const direction: "revenue" | "expense" = delta > 0 ? "revenue" : "expense";
  const payload = {
    transactionDate: input.transactionDate,
    direction,
    amount: Math.abs(delta),
    department: input.department,
    transactionType:
      direction === input.normalDirection
        ? input.transactionType
        : `${input.transactionType}_reversal`,
    description:
      direction === input.normalDirection
        ? input.description
        : `تصحيح: ${input.description}`,
    paymentMethod: input.paymentMethod ?? "cash",
    sourceType: input.sourceType,
    sourceId,
    sourceEvent,
    idempotencyKey: `${input.sourceType}:${sourceId}:${sourceEvent}:v${rows.length + 1}:${direction}:${Math.abs(delta)}`,
    customerId: input.customerId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    dueDate: input.dueDate,
    notes: input.notes,
    attachments: input.attachments ?? [],
  };
  if (pending)
    return syncSourceFinancialRequest(
      pending.id,
      payload,
      actor,
      "مزامنة المبلغ المدفوع مع المصدر",
      executor,
    );
  return createSourceFinancialRequest(payload, actor, executor);
}
