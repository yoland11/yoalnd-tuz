import type { Pool } from "pg";
import { z } from "zod";

const reference = z.object({
  kind: z.enum(["month", "year"]),
  year: z.coerce.number().int().min(1900).max(9998),
  month: z.coerce.number().int().min(1).max(12).optional(),
});

type PeriodReference = z.infer<typeof reference>;
function validateReference(value: PeriodReference, context: z.RefinementCtx) {
  if ((value.kind === "month") !== (value.month !== undefined)) {
    context.addIssue({ code: "custom", path: ["month"], message: "اختر شهر الفترة الشهرية فقط" });
  }
}

export const parseAccountingPeriod = reference.superRefine(validateReference);
export const parseAccountingPeriodChange = reference.extend({
  action: z.enum(["close", "reopen"]),
  expectedVersion: z.number().int().min(0).max(2147483646),
  reason: z.string().trim().min(5).max(500),
  confirmed: z.boolean().optional(),
}).superRefine((value, context) => {
  validateReference(value, context);
  if (value.action === "close" && value.confirmed !== true) {
    context.addIssue({ code: "custom", path: ["confirmed"], message: "أكّد مطابقة أرصدة الفترة والمستندات قبل الإقفال" });
  }
});

type Checks = { posted: number; invalidJournals: number; pending: number; unsettledPayroll: number };
type PeriodState = { closed: boolean; version: number; changedAt: string | null };
export type AccountingPeriodReport = {
  period: PeriodState;
  annualClosed: boolean;
  closedMonths: number;
  ended: boolean;
  from: string;
  until: string;
  checklist: Checks;
  history: { action: string; actorName: string; reason: string; at: string }[];
};

export class AccountingPeriodConflict extends Error {}

function periodBounds(value: PeriodReference) {
  const month = value.kind === "year" ? 0 : value.month!;
  const from = `${value.year}-${String(month || 1).padStart(2, "0")}-01`;
  const until = month > 0 && month < 12
    ? `${value.year}-${String(month + 1).padStart(2, "0")}-01`
    : `${value.year + 1}-01-01`;
  return { month, from, until, key: month ? from.slice(0, 7) : String(value.year) };
}

function baghdadToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit",
  }).format();
}

export async function readAccountingPeriod(database: Pick<Pool, "query">, input: PeriodReference): Promise<AccountingPeriodReport> {
  const { month, from, until, key } = periodBounds(input);
  const result = await database.query<{
    period: PeriodState | null; annualClosed: boolean; closedMonths: number;
    checklist: Checks; history: AccountingPeriodReport["history"];
  }>(`
    WITH scoped AS (
      SELECT id, approval_status, source_type, source_id FROM financial_transactions
      WHERE transaction_date >= $1::date AND transaction_date < $2::date
    ), journals AS (
      SELECT t.id, count(e.id) legs,
        count(e.id) FILTER (WHERE e.entry_side IS NULL OR e.entry_side NOT IN ('debit','credit') OR e.amount IS NULL OR e.amount <= 0) invalid,
        sum(e.amount) FILTER (WHERE e.entry_side = 'debit') debit,
        sum(e.amount) FILTER (WHERE e.entry_side = 'credit') credit
      FROM scoped t LEFT JOIN financial_ledger_entries e ON e.transaction_id = t.id
      WHERE t.approval_status = 'executed' GROUP BY t.id
    )
    SELECT
      (SELECT jsonb_build_object('closed',closed,'version',version,'changedAt',changed_at) FROM accounting_periods WHERE period_year=$3 AND period_month=$4) period,
      EXISTS(SELECT 1 FROM accounting_periods WHERE period_year=$3 AND period_month=0 AND closed) "annualClosed",
      (SELECT count(*)::int FROM accounting_periods WHERE period_year=$3 AND period_month>0 AND closed) "closedMonths",
      jsonb_build_object(
        'posted', (SELECT count(*) FROM journals),
        'invalidJournals', (SELECT count(*) FROM journals WHERE legs<2 OR invalid>0 OR debit IS DISTINCT FROM credit),
        'pending', (SELECT count(*) FROM scoped WHERE approval_status='pending'),
        'unsettledPayroll', (SELECT count(*) FROM scoped t LEFT JOIN payroll_runs p ON p.id::text=t.source_id
          WHERE t.source_type='payroll_run' AND t.approval_status='executed'
            AND coalesce(p.status,'missing') NOT IN ('paid','closed','reversed'))
      ) checklist,
      coalesce((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.at DESC) FROM (
        SELECT action,actor_name "actorName",reason,created_at at FROM financial_audit_logs
        WHERE action IN ('accounting_period_closed','accounting_period_reopened') AND new_values->>'periodKey'=$5
        ORDER BY created_at DESC LIMIT 100
      ) h),'[]'::jsonb) history
  `, [from, until, input.year, month, key]);
  const row = result.rows[0];
  return { ...row, period: row.period ?? { closed: false, version: 0, changedAt: null }, ended: until <= baghdadToday(), from, until };
}

export async function changeAccountingPeriod(
  database: Pick<Pool, "connect">,
  input: z.infer<typeof parseAccountingPeriodChange>,
  actor: { id: number; name: string },
) {
  const { month, key } = periodBounds(input);
  const client = await database.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SELECT pg_advisory_xact_lock(614122, $1)", [input.year]);
    const report = await readAccountingPeriod(client, input);
    if (report.period.version !== input.expectedVersion) throw new AccountingPeriodConflict("تغيّرت حالة الفترة. حدّث الشاشة وأعد المحاولة.");
    const closing = input.action === "close";
    if (report.period.closed === closing) throw new AccountingPeriodConflict(closing ? "الفترة مغلقة مسبقاً" : "الفترة مفتوحة مسبقاً");
    if (month && report.annualClosed) throw new AccountingPeriodConflict("أعد فتح السنة المحاسبية أولاً");
    if (closing) {
      if (!report.ended) throw new AccountingPeriodConflict("الفترة ما زالت جارية");
      if (month === 0 && report.closedMonths !== 12) throw new AccountingPeriodConflict("أغلق أشهر السنة الاثني عشر أولاً");
      const checks = report.checklist;
      if (checks.pending || checks.invalidJournals || checks.unsettledPayroll) {
        throw new AccountingPeriodConflict("أكمل فحص القيود والموافقات والرواتب المعلقة قبل الإقفال");
      }
    }
    const version = report.period.version + 1;
    await client.query(`INSERT INTO accounting_periods(period_year,period_month,closed,version) VALUES($1,$2,$3,$4)
      ON CONFLICT (period_year,period_month) DO UPDATE SET closed=EXCLUDED.closed,version=EXCLUDED.version,changed_at=now()`,
      [input.year, month, closing, version]);
    await client.query(`INSERT INTO financial_audit_logs(action,actor_id,actor_name,old_values,new_values,reason)
      VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)`, [
      closing ? "accounting_period_closed" : "accounting_period_reopened", actor.id, actor.name,
      JSON.stringify(report.period),
      JSON.stringify({ periodKey: key, closed: closing, version, checklist: report.checklist, confirmed: input.confirmed === true }), input.reason,
    ]);
    const updated = await readAccountingPeriod(client, input);
    await client.query("COMMIT");
    return updated;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
