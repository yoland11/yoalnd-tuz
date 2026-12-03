import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { z } from "zod/v4";
import {
  adminActivityLogsTable,
  dailyCashReconciliationsTable,
  dailyCashReportsTable,
  db,
} from "@workspace/db";
import { ensureMasterCashBoxTables } from "@/server/master-cash-box";
import { partnershipOperatingPredicate } from "./vehicle-partnership/financial-classification";
import { equipmentRentalOperatingPredicate, equipmentRentalCashPredicate } from "./equipment-rental-classification";

export type DailyCashActor = {
  id: number | null;
  name: string;
  /** المدير/الأدمن مخوّلان بإعادة فتح اليوم واعتماد الفرق. */
  canOverride?: boolean;
};

type DailyCashTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DailyCashReader = Pick<typeof db, "execute" | "query">;

export type DailyCashReportStatus = "open" | "closed";
export type DailyCashApprovalStatus = "none" | "pending" | "approved";

export type DailyCashStatus = "balanced" | "surplus" | "shortage";

export type DailyCashBreakdown = {
  rentalDepositsNet: number;
  invoiceSales: number;
  productOrderSales: number;
  serviceOrderSales: number;
  otherRevenue: number;
  invoiceCount: number;
  productOrderCount: number;
  serviceOrderCount: number;
};

type PaymentMovement = { received: string; paid: string };

export type DailyCashPaymentMovements = {
  cash: PaymentMovement;
  card: PaymentMovement;
  transfer: PaymentMovement;
  unspecified: PaymentMovement;
  missingLedgerCount: number;
};

export type DailyCashRow = {
  reportDate: string;
  openingBalance: number;
  totalSales: number;
  totalExpenses: number;
  closingBalance: number;
  expectedCashBalance: number;
  actualCashInDrawer: number | null;
  difference: number | null;
  status: DailyCashStatus | "not_reconciled";
  notes: string;
  reconciliationNotes: string;
  createdByName: string;
  updatedByName: string;
  updatedAt: string | null;
  reconciliationUpdatedAt: string | null;
  hasManualOpeningBalance: boolean;
  reportStatus: DailyCashReportStatus;
  closedByName: string;
  closedAt: string | null;
  approvalStatus: DailyCashApprovalStatus;
  approvedByName: string;
  approvalNote: string;
  approvedAt: string | null;
  breakdown: DailyCashBreakdown;
};

const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "صيغة التاريخ غير صحيحة");

export const dailyCashListQuerySchema = z.object({
  from: dateStringSchema.optional(),
  to: dateStringSchema.optional(),
  search: z.string().trim().max(120).optional().default(""),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(5).max(100).optional().default(20),
});

export const upsertDailyCashReportSchema = z.object({
  reportDate: dateStringSchema,
  openingBalance: z.coerce.number().min(0, "رصيد الافتتاح لا يمكن أن يكون سالباً").default(0),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const upsertDailyCashReconciliationSchema = z.object({
  reportDate: dateStringSchema,
  openingBalance: z.coerce.number().min(0, "رصيد الافتتاح لا يمكن أن يكون سالباً").optional(),
  actualCashInDrawer: z.coerce.number().min(0, "النقد الفعلي لا يمكن أن يكون سالباً"),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const reopenDailyCashReasonSchema = z.string().trim()
  .min(3, "سبب إعادة فتح اليوم مطلوب")
  .max(500, "سبب إعادة الفتح يجب ألا يتجاوز ٥٠٠ حرف");

let dailyCashTablesReady: Promise<void> | null = null;

export async function ensureDailyCashTables() {
  if (!dailyCashTablesReady) {
    dailyCashTablesReady = db.execute(sql`select 1`).then(() => undefined).catch((err) => {
      dailyCashTablesReady = null;
      throw err;
    });
  }
  await dailyCashTablesReady;
}

function toNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function todayBaghdad(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baghdad",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDays(day: string, amount: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function normalizeRange(from?: string, to?: string) {
  const today = todayBaghdad();
  const end = to && dateStringSchema.safeParse(to).success ? to : today;
  const start = from && dateStringSchema.safeParse(from).success ? from : addDays(end, -29);
  const normalizedFrom = start <= end ? start : end;
  const normalizedTo = start <= end ? end : start;
  const maxDays = 370;
  const fromDate = new Date(`${normalizedFrom}T00:00:00.000Z`);
  const toDate = new Date(`${normalizedTo}T00:00:00.000Z`);
  const diff = Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000);
  return {
    from: diff > maxDays ? addDays(normalizedTo, -maxDays) : normalizedFrom,
    to: normalizedTo,
  };
}

function dateRangeDesc(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = to; day >= from; day = addDays(day, -1)) {
    days.push(day);
    if (days.length > 371) break;
  }
  return days;
}

function money(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function cashClosingBalance(openingBalance: number, totalSales: number, totalExpenses: number, rentalDepositsNet = 0) {
  return money(openingBalance + totalSales - totalExpenses + rentalDepositsNet);
}

function reconciliationStatus(difference: number): DailyCashStatus {
  if (Math.abs(difference) < 0.005) return "balanced";
  return difference > 0 ? "surplus" : "shortage";
}

async function aggregateDailyCash(from: string, to: string, reader: DailyCashReader = db) {
  await ensureMasterCashBoxTables();
  const queries = [
    sql`
      SELECT day, COALESCE(SUM(total),0)::float AS total, COALESCE(SUM(count),0)::int AS count FROM (
        SELECT date::text AS day, COALESCE(SUM(total::numeric),0) AS total, COUNT(*)::int AS count
        FROM sales_invoices invoice
        WHERE status='active' AND date >= ${from} AND date <= ${to}
          AND NOT EXISTS (SELECT 1 FROM financial_transactions ft WHERE ft.source_type='sales_invoice' AND ft.source_id=invoice.id::text)
        GROUP BY date
        UNION ALL
        SELECT transaction_date::text AS day,
          COALESCE(SUM(CASE WHEN direction='revenue' THEN amount::numeric ELSE -amount::numeric END),0) AS total,
          COUNT(*)::int AS count
        FROM financial_transactions
        WHERE approval_status='executed' AND source_type='sales_invoice' AND transaction_date >= ${from} AND transaction_date <= ${to}
        GROUP BY transaction_date
      ) rows GROUP BY day
    `,
    sql`
      SELECT day, COALESCE(SUM(total),0)::float AS total, COALESCE(SUM(count),0)::int AS count FROM (
        SELECT DATE(created_at)::text AS day, COALESCE(SUM(total::numeric - COALESCE(delivery_fee::numeric,0)),0) AS total, COUNT(*)::int AS count
        FROM orders order_row
        WHERE archived_at IS NULL AND status IN ('completed','delivered')
          AND created_at >= ${from}::date AND created_at < (${to}::date + interval '1 day')
          AND NOT EXISTS (SELECT 1 FROM financial_transactions ft WHERE ft.source_type='order' AND ft.source_id=order_row.id::text)
        GROUP BY DATE(created_at)
        UNION ALL
        SELECT transaction_date::text AS day,
          COALESCE(SUM(CASE WHEN direction='revenue' THEN amount::numeric ELSE -amount::numeric END),0) AS total,
          COUNT(*)::int AS count
        FROM financial_transactions
        WHERE approval_status='executed' AND source_type='order' AND transaction_date >= ${from} AND transaction_date <= ${to}
        GROUP BY transaction_date
      ) rows GROUP BY day
    `,
    sql`
      SELECT day, COALESCE(SUM(total),0)::float AS total, COALESCE(SUM(count),0)::int AS count FROM (
        SELECT DATE(created_at)::text AS day, COALESCE(SUM(total_amount::numeric),0) AS total, COUNT(*)::int AS count
        FROM service_orders service_row
        WHERE archived_at IS NULL AND status IN ('completed','delivered')
          AND created_at >= ${from}::date AND created_at < (${to}::date + interval '1 day')
          AND NOT EXISTS (SELECT 1 FROM financial_transactions ft WHERE ft.source_type='service_order' AND ft.source_id=service_row.id::text)
        GROUP BY DATE(created_at)
        UNION ALL
        SELECT transaction_date::text AS day,
          COALESCE(SUM(CASE WHEN direction='revenue' THEN amount::numeric ELSE -amount::numeric END),0) AS total,
          COUNT(*)::int AS count
        FROM financial_transactions
        WHERE approval_status='executed' AND source_type IN ('service_order','kosha_booking') AND transaction_date >= ${from} AND transaction_date <= ${to}
        GROUP BY transaction_date
      ) rows GROUP BY day
    `,
    sql`
      SELECT transaction_date::text AS day,
        COALESCE(SUM(CASE WHEN direction='revenue' AND NOT (CASE WHEN transaction_type='er_rent_refund' THEN true WHEN transaction_type='er_rent_refund_reversal' THEN false ELSE transaction_type LIKE '%_reversal' END) THEN amount::numeric WHEN direction='expense' AND (CASE WHEN transaction_type='er_rent_refund' THEN true WHEN transaction_type='er_rent_refund_reversal' THEN false ELSE transaction_type LIKE '%_reversal' END) THEN -amount::numeric ELSE 0 END),0)::float AS total
      FROM financial_transactions
      WHERE approval_status='executed'
        AND COALESCE(source_type,'') NOT IN ('sales_invoice','order','service_order','kosha_booking')
        AND COALESCE(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance')
        AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment')
        AND ${partnershipOperatingPredicate({sourceType:sql`source_type`,transactionType:sql`transaction_type`})}
        AND ${equipmentRentalOperatingPredicate({sourceType:sql`source_type`,transactionType:sql`transaction_type`})}
        AND transaction_date >= ${from} AND transaction_date <= ${to}
      GROUP BY transaction_date
    `,
    sql`
      SELECT day, COALESCE(SUM(total),0)::float AS total FROM (
        SELECT date::text AS day, COALESCE(SUM(amount::numeric),0) AS total
        FROM expenses
        WHERE date >= ${from} AND date <= ${to} AND deleted_at IS NULL
          AND COALESCE(approval_status,'executed')='executed' AND financial_transaction_id IS NULL
        GROUP BY date
        UNION ALL
        SELECT transaction_date::text AS day,
          COALESCE(SUM(CASE WHEN direction='expense' AND NOT (CASE WHEN transaction_type='er_rent_refund' THEN true WHEN transaction_type='er_rent_refund_reversal' THEN false ELSE transaction_type LIKE '%_reversal' END) THEN amount::numeric WHEN direction='revenue' AND (CASE WHEN transaction_type='er_rent_refund' THEN true WHEN transaction_type='er_rent_refund_reversal' THEN false ELSE transaction_type LIKE '%_reversal' END) THEN -amount::numeric ELSE 0 END),0) AS total
      FROM financial_transactions
        WHERE approval_status='executed'
          AND COALESCE(source_type,'') NOT IN ('company_loan','company_loan_repayment','employee_advance')
          AND transaction_type NOT IN ('company_loan_received','company_loan_repayment','employee_advance','employee_advance_repayment')
          AND ${partnershipOperatingPredicate({sourceType:sql`source_type`,transactionType:sql`transaction_type`})}
          AND ${equipmentRentalOperatingPredicate({sourceType:sql`source_type`,transactionType:sql`transaction_type`})}
          AND transaction_date >= ${from} AND transaction_date <= ${to}
        GROUP BY transaction_date
      ) rows GROUP BY day
    `,
    sql`SELECT transaction_date::text AS day,
      coalesce(sum(CASE WHEN direction='revenue' THEN amount::numeric ELSE -amount::numeric END),0)::float AS total
      FROM financial_transactions WHERE approval_status='executed' AND source_type='equipment_rental_deposit'
        AND ${equipmentRentalCashPredicate({sourceType:sql`source_type`,transactionType:sql`transaction_type`})}
        AND transaction_date >= ${from} AND transaction_date <= ${to} GROUP BY transaction_date`,
  ];
  const results: Awaited<ReturnType<DailyCashReader["execute"]>>[] = [];
  if (reader === db) {
    results.push(...await Promise.all(queries.map((query) => reader.execute(query))));
  } else {
    for (const query of queries) results.push(await reader.execute(query));
  }
  const [invoiceRows, productOrderRows, serviceOrderRows, otherRevenueRows, expenseRows, rentalDepositRows] = results;

  const map = new Map<string, {
    rentalDepositsNet: number;
    invoiceSales: number;
    productOrderSales: number;
    serviceOrderSales: number;
    otherRevenue: number;
    totalExpenses: number;
    invoiceCount: number;
    productOrderCount: number;
    serviceOrderCount: number;
  }>();
  const ensure = (day: string) => {
    const existing = map.get(day);
    if (existing) return existing;
    const next = {
      rentalDepositsNet: 0,
      invoiceSales: 0,
      productOrderSales: 0,
      serviceOrderSales: 0,
      otherRevenue: 0,
      totalExpenses: 0,
      invoiceCount: 0,
      productOrderCount: 0,
      serviceOrderCount: 0,
    };
    map.set(day, next);
    return next;
  };
  for (const row of (invoiceRows.rows ?? []) as any[]) {
    const item = ensure(String(row.day));
    item.invoiceSales = toNumber(row.total);
    item.invoiceCount = Number(row.count ?? 0);
  }
  for (const row of (productOrderRows.rows ?? []) as any[]) {
    const item = ensure(String(row.day));
    item.productOrderSales = toNumber(row.total);
    item.productOrderCount = Number(row.count ?? 0);
  }
  for (const row of (serviceOrderRows.rows ?? []) as any[]) {
    const item = ensure(String(row.day));
    item.serviceOrderSales = toNumber(row.total);
    item.serviceOrderCount = Number(row.count ?? 0);
  }
  for (const row of (otherRevenueRows.rows ?? []) as any[]) {
    ensure(String(row.day)).otherRevenue = toNumber(row.total);
  }
  for (const row of (expenseRows.rows ?? []) as any[]) {
    ensure(String(row.day)).totalExpenses = toNumber(row.total);
  }
  for (const row of (rentalDepositRows.rows ?? []) as any[]) ensure(String(row.day)).rentalDepositsNet = toNumber(row.total);
  return map;
}

function buildCashRow(
  reportDate: string,
  aggregate: Awaited<ReturnType<typeof aggregateDailyCash>>,
  report: any | undefined,
  reconciliation: any | undefined,
): DailyCashRow {
  const day = aggregate.get(reportDate);
  const invoiceSales = money(day?.invoiceSales ?? 0);
  const productOrderSales = money(day?.productOrderSales ?? 0);
  const serviceOrderSales = money(day?.serviceOrderSales ?? 0);
  const otherRevenue = money(day?.otherRevenue ?? 0);
  const closed = report?.status === "closed";
  const totalSales = closed ? toNumber(report.totalSales) : money(invoiceSales + productOrderSales + serviceOrderSales + otherRevenue);
  const totalExpenses = closed ? toNumber(report.totalExpenses) : money(day?.totalExpenses ?? 0);
  const openingBalance = money(toNumber(report?.openingBalance ?? reconciliation?.openingBalance ?? 0));
  const savedClosingBalance = toNumber(report?.closingBalance);
  // The stored closing balance captures deposits without a separate snapshot column.
  const rentalDepositsNet = closed
    ? cashDifference(savedClosingBalance, cashClosingBalance(openingBalance, totalSales, totalExpenses))
    : money(day?.rentalDepositsNet ?? 0);
  const closingBalance = closed
    ? savedClosingBalance
    : cashClosingBalance(openingBalance, totalSales, totalExpenses, rentalDepositsNet);
  const actualCashInDrawer = reconciliation ? money(toNumber(reconciliation.actualCashInDrawer)) : null;
  const difference = reconciliation ? money(toNumber(reconciliation.difference)) : null;
  return {
    reportDate,
    openingBalance,
    totalSales,
    totalExpenses,
    closingBalance,
    expectedCashBalance: closingBalance,
    actualCashInDrawer,
    difference,
    status: reconciliation ? (reconciliation.status as DailyCashStatus) : "not_reconciled",
    notes: String(report?.notes ?? ""),
    reconciliationNotes: String(reconciliation?.notes ?? ""),
    createdByName: String(report?.createdByName ?? reconciliation?.createdByName ?? ""),
    updatedByName: String(report?.updatedByName ?? reconciliation?.updatedByName ?? ""),
    updatedAt: report?.updatedAt ? new Date(report.updatedAt).toISOString() : null,
    reconciliationUpdatedAt: reconciliation?.updatedAt ? new Date(reconciliation.updatedAt).toISOString() : null,
    hasManualOpeningBalance: Boolean(report),
    reportStatus: closed ? "closed" : "open",
    closedByName: String(report?.closedByName ?? ""),
    closedAt: report?.closedAt ? new Date(report.closedAt).toISOString() : null,
    approvalStatus: ((reconciliation?.approvalStatus as DailyCashApprovalStatus) ?? "none"),
    approvedByName: String(reconciliation?.approvedByName ?? ""),
    approvalNote: String(reconciliation?.approvalNote ?? ""),
    approvedAt: reconciliation?.approvedAt ? new Date(reconciliation.approvedAt).toISOString() : null,
    breakdown: {
      rentalDepositsNet,
      invoiceSales,
      productOrderSales,
      serviceOrderSales,
      otherRevenue,
      invoiceCount: Number(day?.invoiceCount ?? 0),
      productOrderCount: Number(day?.productOrderCount ?? 0),
      serviceOrderCount: Number(day?.serviceOrderCount ?? 0),
    },
  };
}

async function summarizePaymentMovements(
  range: { from: string; to: string },
  matchingDays?: string[],
): Promise<DailyCashPaymentMovements> {
  const empty = { received: "0.00", paid: "0.00" };
  const movements: DailyCashPaymentMovements = {
    cash: empty,
    card: empty,
    transfer: empty,
    unspecified: empty,
    missingLedgerCount: 0,
  };
  if (matchingDays?.length === 0) return movements;
  const dayFilter = matchingDays
    ? sql`AND ft.transaction_date IN (${sql.join(matchingDays.map((day) => sql`${day}::date`), sql`, `)})`
    : sql``;
  const result = await db.execute<{
    method: "cash" | "card" | "transfer" | "unspecified" | "missing";
    received: string;
    paid: string;
    count: number;
  }>(sql`
    WITH movements AS (
      SELECT CASE
        WHEN entry.id IS NULL THEN 'missing'
        WHEN account.code = '1010' OR account.account_type = 'bank' THEN 'transfer'
        WHEN ft.source_type = 'asset_sale' AND account.code <> '1000' AND EXISTS (
          SELECT 1 FROM asset_sales sale
          WHERE sale.financial_account_id = account.id
            AND sale.financial_transaction_id = COALESCE(ft.reversed_transaction_id, ft.id)
            AND COALESCE(sale.collection_method, sale.payment_method) = 'bank_transfer'
        ) THEN 'transfer'
        WHEN account.code <> '1000' THEN NULL
        -- Partial asset sales mark the transaction "other" even when this leg was paid in cash.
        WHEN ft.source_type = 'asset_sale' OR ft.transaction_type = 'asset_sale' THEN 'cash'
        WHEN ft.payment_method = 'cash' THEN 'cash'
        WHEN ft.payment_method IN ('pos', 'card') THEN 'card'
        WHEN ft.payment_method = 'transfer' THEN 'transfer'
        ELSE 'unspecified'
      END AS method, entry.entry_side, entry.amount
      FROM financial_transactions ft
      LEFT JOIN financial_ledger_entries entry ON entry.transaction_id = ft.id
      LEFT JOIN financial_accounts account ON account.id = entry.account_id
      WHERE ft.approval_status = 'executed'
        AND ft.transaction_date BETWEEN ${range.from}::date AND ${range.to}::date
        ${dayFilter}
    )
    SELECT method,
      COALESCE(SUM(amount) FILTER (WHERE entry_side = 'debit'), 0.00)::text AS received,
      COALESCE(SUM(amount) FILTER (WHERE entry_side = 'credit'), 0.00)::text AS paid,
      COUNT(*)::int AS count
    FROM movements
    WHERE method IS NOT NULL
    GROUP BY method
  `);
  for (const row of result.rows) {
    if (row.method === "missing") movements.missingLedgerCount = row.count;
    else movements[row.method] = { received: row.received, paid: row.paid };
  }
  return movements;
}

export async function listDailyCashRows(input: unknown) {
  await ensureDailyCashTables();
  const parsed = dailyCashListQuerySchema.parse(input);
  const range = normalizeRange(parsed.from, parsed.to);
  const aggregate = await aggregateDailyCash(range.from, range.to);
  const [reports, reconciliations] = await Promise.all([
    db
      .select()
      .from(dailyCashReportsTable)
      .where(and(gte(dailyCashReportsTable.reportDate, range.from), lte(dailyCashReportsTable.reportDate, range.to)))
      .orderBy(desc(dailyCashReportsTable.reportDate)),
    db
      .select()
      .from(dailyCashReconciliationsTable)
      .where(and(gte(dailyCashReconciliationsTable.reportDate, range.from), lte(dailyCashReconciliationsTable.reportDate, range.to)))
      .orderBy(desc(dailyCashReconciliationsTable.reportDate)),
  ]);
  const reportMap = new Map(reports.map((row) => [row.reportDate, row]));
  const reconciliationMap = new Map(reconciliations.map((row) => [row.reportDate, row]));
  let rows = dateRangeDesc(range.from, range.to).map((day) => buildCashRow(day, aggregate, reportMap.get(day), reconciliationMap.get(day)));
  const search = parsed.search.toLowerCase();
  if (search) {
    rows = rows.filter((row) => [
      row.reportDate,
      row.notes,
      row.reconciliationNotes,
      row.createdByName,
      row.updatedByName,
      row.status,
    ].some((value) => String(value ?? "").toLowerCase().includes(search)));
  }
  const paymentMovements = await summarizePaymentMovements(range, search ? rows.map((row) => row.reportDate) : undefined);
  const total = rows.length;
  const offset = (parsed.page - 1) * parsed.limit;
  const pageRows = rows.slice(offset, offset + parsed.limit);
  const totals = rows.reduce((acc, row) => {
    acc.openingBalance += row.openingBalance;
    acc.totalSales += row.totalSales;
    acc.totalExpenses += row.totalExpenses;
    acc.closingBalance += row.closingBalance;
    acc.actualCashInDrawer += row.actualCashInDrawer ?? 0;
    acc.difference += row.difference ?? 0;
    return acc;
  }, {
    openingBalance: 0,
    totalSales: 0,
    totalExpenses: 0,
    closingBalance: 0,
    actualCashInDrawer: 0,
    difference: 0,
  });
  return {
    data: pageRows,
    paymentMovements,
    chart: rows.slice().reverse().map((row) => ({
      date: row.reportDate,
      sales: row.totalSales,
      expenses: row.totalExpenses,
      closing: row.closingBalance,
      difference: row.difference ?? 0,
    })),
    totals: {
      openingBalance: money(totals.openingBalance),
      totalSales: money(totals.totalSales),
      totalExpenses: money(totals.totalExpenses),
      closingBalance: money(totals.closingBalance),
      actualCashInDrawer: money(totals.actualCashInDrawer),
      difference: money(totals.difference),
    },
    page: parsed.page,
    limit: parsed.limit,
    total,
    from: range.from,
    to: range.to,
  };
}

async function readDailyCashRow(reportDate: string, reader: DailyCashReader) {
  const report = await reader.query.dailyCashReportsTable.findFirst({ where: eq(dailyCashReportsTable.reportDate, reportDate) });
  const reconciliation = await reader.query.dailyCashReconciliationsTable.findFirst({ where: eq(dailyCashReconciliationsTable.reportDate, reportDate) });
  const aggregate = await aggregateDailyCash(reportDate, reportDate, reader);
  return buildCashRow(reportDate, aggregate, report, reconciliation);
}

export async function getDailyCashRow(reportDate: string) {
  await ensureDailyCashTables();
  return readDailyCashRow(dateStringSchema.parse(reportDate), db);
}

async function withDailyCashDay<T>(reportDate: string, action: (tx: DailyCashTransaction) => Promise<T>) {
  await ensureDailyCashTables();
  await ensureMasterCashBoxTables();
  return db.transaction(async (tx) => {
    // The date lock also serializes first writes, when there is no report row to lock.
    await tx.execute(sql`select pg_advisory_xact_lock(20212001, ${reportDate}::date - date '2000-01-01')`);
    return action(tx);
  });
}

function assertDayEditable(row: DailyCashRow) {
  if (row.reportStatus === "closed") {
    throw new Error("هذا اليوم مقفل. أعد فتحه بصلاحية المدير قبل التعديل");
  }
}

export async function upsertDailyCashReport(input: unknown, actor: DailyCashActor) {
  const parsed = upsertDailyCashReportSchema.parse(input);
  return withDailyCashDay(parsed.reportDate, async (tx) => {
    const current = await readDailyCashRow(parsed.reportDate, tx);
    assertDayEditable(current);
    const openingBalance = money(parsed.openingBalance);
    const notes = parsed.notes?.trim() || null;
    const snapshot = await saveDailyCashReport(tx, current, openingBalance, actor, notes);
    if (current.actualCashInDrawer !== null) {
      await saveDailyCashReconciliation(tx, current, snapshot, current.actualCashInDrawer, current.reconciliationNotes || null, actor);
    }
    return readDailyCashRow(parsed.reportDate, tx);
  });
}

function cashDifference(left: number, right: number) {
  return (Math.round(left * 100) - Math.round(right * 100)) / 100;
}

async function saveDailyCashReport(
  tx: DailyCashTransaction,
  current: DailyCashRow,
  openingBalance: number,
  actor: DailyCashActor,
  notes?: string | null,
) {
  const now = new Date();
  const totals = {
    openingBalance: String(openingBalance),
    totalSales: String(current.totalSales),
    totalExpenses: String(current.totalExpenses),
    closingBalance: String(cashClosingBalance(openingBalance, current.totalSales, current.totalExpenses, current.breakdown.rentalDepositsNet)),
  };
  const updates = { ...totals, notes, updatedBy: actor.id, updatedByName: actor.name, updatedAt: now };
  await tx
    .insert(dailyCashReportsTable)
    .values({
      ...updates,
      reportDate: current.reportDate,
      createdBy: actor.id,
      createdByName: actor.name,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: dailyCashReportsTable.reportDate,
      set: updates,
    });
  return totals;
}

async function saveDailyCashReconciliation(
  tx: DailyCashTransaction,
  current: DailyCashRow,
  totals: Awaited<ReturnType<typeof saveDailyCashReport>>,
  actualCashInDrawer: number,
  notes: string | null,
  actor: DailyCashActor,
) {
  const { closingBalance, ...movements } = totals;
  const existing = await tx.query.dailyCashReconciliationsTable.findFirst({
    where: eq(dailyCashReconciliationsTable.reportDate, current.reportDate),
  });
  const difference = cashDifference(actualCashInDrawer, Number(closingBalance));
  const status = reconciliationStatus(difference);
  const hasSameCount = existing && Number(existing.actualCashInDrawer) === actualCashInDrawer &&
    Number(existing.openingBalance) === Number(movements.openingBalance) &&
    Number(existing.totalSales) === Number(movements.totalSales) &&
    Number(existing.totalExpenses) === Number(movements.totalExpenses) &&
    Number(existing.expectedCashBalance) === Number(closingBalance) && (existing.notes || null) === notes;
  const now = new Date();
  const updates = {
    ...movements,
    expectedCashBalance: closingBalance,
    actualCashInDrawer: String(actualCashInDrawer),
    difference: String(difference),
    status,
    notes,
    updatedBy: actor.id,
    updatedByName: actor.name,
    updatedAt: now,
    ...(hasSameCount ? {} : {
      approvalStatus: status === "balanced" ? "none" : "pending",
      approvedBy: null,
      approvedByName: "",
      approvedAt: null,
      approvalNote: null,
    }),
  };
  await tx
    .insert(dailyCashReconciliationsTable)
    .values({
      ...updates,
      reportDate: current.reportDate,
      createdBy: actor.id,
      createdByName: actor.name,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: dailyCashReconciliationsTable.reportDate,
      set: updates,
    });
}

export async function upsertDailyCashReconciliation(input: unknown, actor: DailyCashActor) {
  const parsed = upsertDailyCashReconciliationSchema.parse(input);
  return withDailyCashDay(parsed.reportDate, async (tx) => {
    const current = await readDailyCashRow(parsed.reportDate, tx);
    assertDayEditable(current);
    const openingBalance = money(parsed.openingBalance ?? current.openingBalance);
    const totals = await saveDailyCashReport(tx, current, openingBalance, actor);
    await saveDailyCashReconciliation(tx, current, totals, money(parsed.actualCashInDrawer), parsed.notes?.trim() || null, actor);
    return readDailyCashRow(parsed.reportDate, tx);
  });
}

export async function getDailyCashDashboardSummary(reportDate = todayBaghdad()) {
  const row = await getDailyCashRow(reportDate);
  return {
    reportDate: row.reportDate,
    totalSales: row.totalSales,
    totalExpenses: row.totalExpenses,
    expectedCashBalance: row.expectedCashBalance,
    actualCashInDrawer: row.actualCashInDrawer,
    difference: row.difference,
    status: row.status,
  };
}

/** الرصيد الافتتاحي المقترَح = رصيد إغلاق اليوم السابق (ترحيل تلقائي). */
export async function suggestOpeningBalance(reportDate: string): Promise<number> {
  await ensureDailyCashTables();
  const parsedDate = dateStringSchema.parse(reportDate);
  const previousRow = await getDailyCashRow(addDays(parsedDate, -1));
  return money(previousRow.closingBalance);
}

/** إقفال نهاية اليوم: يثبّت التقرير ويقفله، ويرحّل رصيد الإغلاق لافتتاح الغد ضمنياً. */
export async function closeDailyCashDay(reportDate: string, actor: DailyCashActor) {
  const parsedDate = dateStringSchema.parse(reportDate);
  return withDailyCashDay(parsedDate, async (tx) => {
    const current = await readDailyCashRow(parsedDate, tx);
    if (current.reportStatus === "closed") return current;
    const openingBalance = current.hasManualOpeningBalance
      ? current.openingBalance
      : (await readDailyCashRow(addDays(parsedDate, -1), tx)).closingBalance;
    const snapshot = await saveDailyCashReport(tx, current, openingBalance, actor);
    if (current.actualCashInDrawer !== null && current.difference !== cashDifference(current.actualCashInDrawer, Number(snapshot.closingBalance))) {
      throw new Error("تغيّر الرصيد المتوقع. احفظ جرد النقد من جديد قبل إغلاق اليوم");
    }
    const now = new Date();
    await tx.update(dailyCashReportsTable)
      .set({
        status: "closed",
        closedBy: actor.id,
        closedByName: actor.name,
        closedAt: now,
        updatedBy: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      })
      .where(eq(dailyCashReportsTable.reportDate, parsedDate));
    return readDailyCashRow(parsedDate, tx);
  });
}

/** إعادة فتح يوم مقفل (تتطلب صلاحية مدير). */
export async function reopenDailyCashDay(
  reportDate: string,
  actor: DailyCashActor,
  reason: string,
  requestContext?: { ipAddress?: string | null; userAgent?: string | null },
) {
  if (!actor.canOverride) throw new Error("إعادة فتح اليوم تتطلب صلاحية مدير");
  const parsedDate = dateStringSchema.parse(reportDate);
  const cleanReason = reopenDailyCashReasonSchema.parse(reason);
  return withDailyCashDay(parsedDate, async (tx) => {
    const [reopened] = await tx.update(dailyCashReportsTable)
      .set({ status: "open", closedBy: null, closedByName: "", closedAt: null, updatedBy: actor.id, updatedByName: actor.name, updatedAt: new Date() })
      .where(and(eq(dailyCashReportsTable.reportDate, parsedDate), eq(dailyCashReportsTable.status, "closed")))
      .returning({ id: dailyCashReportsTable.id, closingBalance: dailyCashReportsTable.closingBalance });
    if (reopened) {
      await tx.insert(adminActivityLogsTable).values({
        staffId: actor.id,
        userName: actor.name,
        action: "daily_cash_day_reopened",
        entityType: "daily_cash_report",
        entityId: reopened.id,
        metadata: { reportDate: parsedDate, reason: cleanReason, previousClosingBalance: reopened.closingBalance },
        ipAddress: requestContext?.ipAddress?.slice(0, 80),
        userAgent: requestContext?.userAgent?.slice(0, 500),
      });
    }
    return readDailyCashRow(parsedDate, tx);
  });
}

/** موافقة المدير على فرق الصندوق. */
export async function approveDailyCashReconciliation(reportDate: string, note: string, actor: DailyCashActor) {
  if (!actor.canOverride) throw new Error("اعتماد فرق الصندوق يتطلب صلاحية مدير");
  const parsedDate = dateStringSchema.parse(reportDate);
  return withDailyCashDay(parsedDate, async (tx) => {
    const current = await readDailyCashRow(parsedDate, tx);
    if (current.actualCashInDrawer === null) throw new Error("لا يوجد جرد لهذا اليوم بعد");
    if (current.difference !== cashDifference(current.actualCashInDrawer, current.expectedCashBalance)) {
      throw new Error("تغيّر الرصيد المتوقع. احفظ جرد النقد من جديد قبل الاعتماد");
    }
    if (current.approvalStatus === "approved") return current;
    const now = new Date();
    await tx.update(dailyCashReconciliationsTable)
      .set({
        approvalStatus: "approved",
        approvedBy: actor.id,
        approvedByName: actor.name,
        approvalNote: note.trim() || null,
        approvedAt: now,
        updatedBy: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      })
      .where(eq(dailyCashReconciliationsTable.reportDate, parsedDate));
    return readDailyCashRow(parsedDate, tx);
  });
}

/** لوحة الإدارة المالية: كروت اليوم + الترحيل المقترَح. */
export async function getFinanceDashboard(reportDate = todayBaghdad()) {
  await ensureDailyCashTables();
  const parsedDate = dateStringSchema.parse(reportDate);
  const [row, suggestedOpening] = await Promise.all([
    getDailyCashRow(parsedDate),
    suggestOpeningBalance(parsedDate),
  ]);
  const netProfit = money(row.totalSales - row.totalExpenses);
  const totalOrders = row.breakdown.productOrderCount + row.breakdown.serviceOrderCount;
  return {
    reportDate: row.reportDate,
    suggestedOpeningBalance: suggestedOpening,
    cards: {
      todaySales: row.totalSales,
      todayExpenses: row.totalExpenses,
      openingBalance: row.openingBalance,
      closingBalance: row.closingBalance,
      cashDifference: row.difference,
      netProfit,
      totalOrders,
      totalInvoices: row.breakdown.invoiceCount,
    },
    reportStatus: row.reportStatus,
    reconciliationStatus: row.status,
    approvalStatus: row.approvalStatus,
    needsApproval: row.difference != null && Math.abs(row.difference) >= 0.005 && row.approvalStatus !== "approved",
    actualCashInDrawer: row.actualCashInDrawer,
    breakdown: row.breakdown,
  };
}
