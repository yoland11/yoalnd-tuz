import type { Pool } from "pg";
import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "التاريخ غير صالح").refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith("0000");
}, "التاريخ غير صالح");

export const parseBookFilters = z.object({
  view: z.enum(["overview", "trial", "journal", "ledger"]).default("overview"),
  from: day, to: day,
  department: z.string().trim().min(1).max(40).optional(),
  account: z.coerce.number().int().positive().max(2147483647).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  issue: z.enum(["missing-journal", "unbalanced", "missing-source", "duplicate-source"]).optional(),
}).superRefine(({ from, to, view, account }, ctx) => {
  if (from > to) ctx.addIssue({ code: "custom", path: ["to"], message: "تاريخ النهاية يسبق البداية" });
  if (view === "ledger" && !account) ctx.addIssue({ code: "custom", path: ["account"], message: "اختر حساباً" });
});

type BookFilters = z.infer<typeof parseBookFilters>;
type GroupTotals = { key: string; revenue: string; expenses: string; result: string; cashMovement: string };
type Source = { sourceType: string | null; sourceId: string | null; referenceNo: string | null };
type JournalRow = Source & {
  id: number; number: string; date: string; description: string; department: string; reversedId: number | null;
  debit: string; credit: string; issue: string | null;
  lines: { id: number; code: string; name: string; side: string; amount: string }[];
};
type TrialRow = { id: number; code: string; name: string; type: string; accountDepartment: string | null; active: boolean; opening: string; debit: string; credit: string; closing: string };
type LedgerRow = Source & { id: number; number: string; date: string; description: string; department: string; debit: string; credit: string; balance: string };
export type AccountingBooks = {
  overview?: {
    assets: string; liabilities: string; equity: string; revenue: string; expenses: string; result: string;
    cashMovement: string; currentCash: string | null; cashDifference: string | null;
    receivables: string; purchaseInvoicePayables: string; advances: string; pending: number; missingJournal: number; unbalanced: number; missingSource: number; duplicateSource: number;
    previousRevenue: string; previousExpenses: string; previousResult: string; firstPosted: string | null;
    departments: string[]; departmentResults: GroupTotals[]; months: GroupTotals[];
  };
  trial?: { rows: TrialRow[]; totals: { opening: string; debit: string; credit: string; difference: string; closing: string } };
  journal?: { rows: JournalRow[]; total: number };
  ledger?: { rows: LedgerRow[]; total: number; opening: string; closing: string; account: { code: string; name: string } | null };
};

// Canonical reversals remain executed and the original remains executed. Both
// legs must be read as posted, even if the original carries a reversal link.
const posted = `t.approval_status = 'executed'`;
const department = `($3::text is null or t.department = $3)`;
const selected = `t.transaction_date between $1::date and $2::date and ${department}`;
const debit = `coalesce(sum(e.amount) filter (where e.entry_side = 'debit'), 0.00)`;
const credit = `coalesce(sum(e.amount) filter (where e.entry_side = 'credit'), 0.00)`;
const signed = `case e.entry_side when 'debit' then e.amount when 'credit' then -e.amount else 0.00 end`;
const duplicateSource = `(t.source_type is not null and nullif(btrim(t.source_id), '') is not null and t.reversed_transaction_id is null and count(*) over (
  partition by t.source_type,t.source_id,t.source_event,t.direction,t.amount,t.department,t.reversed_transaction_id
) > 1)`;
const checkRows = (scope: "period_transactions" | "review_scope") => `
  SELECT t.id, ${debit} debit, ${credit} credit, count(e.id) legs,
    count(e.id) filter (where e.entry_side not in ('debit','credit') or e.amount <= 0) invalid
  FROM ${scope} t LEFT JOIN financial_ledger_entries e ON e.transaction_id=t.id
  GROUP BY t.id`;
const badJournal = `c.legs > 0 and (c.legs < 2 or c.invalid > 0 or c.debit <> c.credit)`;
const missingSource = `(nullif(btrim(t.source_type), '') is null or nullif(btrim(t.source_id), '') is null)`;
const sourceFields = `t.source_type "sourceType", t.source_id "sourceId", t.reference_no "referenceNo"`;

const overviewSql = `
  WITH period_transactions AS (
    SELECT t.*, ${duplicateSource} repeated FROM financial_transactions t WHERE ${posted} AND ${selected}
  ), checks AS (${checkRows("period_transactions")}),
  postings AS (
    SELECT t.transaction_date, t.department, a.account_type, a.code, ${signed} value
    FROM financial_transactions t JOIN financial_ledger_entries e ON e.transaction_id=t.id
    JOIN financial_accounts a ON a.id=e.account_id
    WHERE ${posted} AND ${department} AND t.transaction_date <= $2::date
  ), slices AS (
    SELECT case when grouping(department)=0 then 'department' else 'month' end dimension,
      coalesce(department,to_char(date_trunc('month',transaction_date),'YYYY-MM')) key,
      coalesce(-sum(value) filter (where account_type='revenue'),0.00) revenue,
      coalesce(sum(value) filter (where account_type='expense'),0.00) expenses,
      coalesce(sum(value) filter (where code='1000'),0.00) cash
    FROM postings WHERE transaction_date >= $1::date
    GROUP BY GROUPING SETS ((department),(date_trunc('month',transaction_date)))
  ), totals AS (
    SELECT coalesce(sum(value) filter (where account_type='asset'),0.00) assets,
      coalesce(-sum(value) filter (where account_type='liability'),0.00) liabilities,
      coalesce(-sum(value) filter (where account_type='equity'),0.00) equity,
      coalesce(sum(value) filter (where code='1200'),0.00) receivables,
      coalesce(sum(value) filter (where code='1300'),0.00) advances,
      coalesce(-sum(value) filter (where account_type='revenue' and transaction_date >= $1::date),0.00) revenue,
      coalesce(sum(value) filter (where account_type='expense' and transaction_date >= $1::date),0.00) expenses,
      coalesce(sum(value) filter (where code='1000' and transaction_date >= $1::date),0.00) cash,
      coalesce(-sum(value) filter (where account_type='revenue' and transaction_date < $1::date and transaction_date >= $1::date - ($2::date - $1::date + 1)),0.00) prior_revenue,
      coalesce(sum(value) filter (where account_type='expense' and transaction_date < $1::date and transaction_date >= $1::date - ($2::date - $1::date + 1)),0.00) prior_expenses
    FROM postings
  ), control AS (
    SELECT count(*) filter (where c.legs=0)::int "missingJournal", count(*) filter (where ${badJournal})::int unbalanced,
      count(*) filter (where ${missingSource})::int "missingSource", count(*) filter (where t.repeated)::int "duplicateSource"
    FROM period_transactions t JOIN checks c ON c.id=t.id
  ), cash_check AS (
    SELECT b.current_balance::text "currentCash",
      (b.current_balance-b.opening_balance-(
        SELECT coalesce(sum(${signed}),0.00) FROM financial_ledger_entries e
        JOIN financial_accounts a ON a.id=e.account_id AND a.code='1000'
        JOIN financial_transactions t ON t.id=e.transaction_id AND ${posted}
      ))::text "cashDifference" FROM master_cash_box b WHERE b.code='MASTER'
  )
  SELECT assets::text,liabilities::text,equity::text,receivables::text,advances::text,revenue::text,expenses::text,
    (revenue-expenses)::text result,cash::text "cashMovement",
    prior_revenue::text "previousRevenue", prior_expenses::text "previousExpenses",(prior_revenue-prior_expenses)::text "previousResult",
    cash_check.*,control.*,
    (SELECT coalesce(sum(remaining_amount) filter (where remaining_amount > 0),0.00)::text FROM purchase_invoices WHERE status='active' AND supplier_id IS NOT NULL) "purchaseInvoicePayables",
    (SELECT count(*)::int FROM financial_transactions t WHERE t.approval_status='pending' AND ${selected}) pending,
    (SELECT min(t.transaction_date)::text FROM financial_transactions t WHERE ${posted}) "firstPosted",
    ARRAY(SELECT DISTINCT department FROM financial_transactions ORDER BY department) departments,
    coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'revenue',revenue::text,'expenses',expenses::text,'result',(revenue-expenses)::text,'cashMovement',cash::text) ORDER BY key) FROM slices WHERE dimension='department'),'[]') "departmentResults",
    coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'revenue',revenue::text,'expenses',expenses::text,'result',(revenue-expenses)::text,'cashMovement',cash::text) ORDER BY key) FROM slices WHERE dimension='month'),'[]') months
  FROM totals CROSS JOIN control LEFT JOIN cash_check ON true`;

const trialSql = `
  WITH balances AS (
    SELECT e.account_id, coalesce(sum(${signed}) filter (where t.transaction_date < $1::date),0.00) opening,
      coalesce(sum(e.amount) filter (where e.entry_side='debit' and t.transaction_date >= $1::date),0.00) debit,
      coalesce(sum(e.amount) filter (where e.entry_side='credit' and t.transaction_date >= $1::date),0.00) credit
    FROM financial_transactions t JOIN financial_ledger_entries e ON e.transaction_id=t.id
    WHERE ${posted} AND ${department} AND t.transaction_date <= $2::date GROUP BY e.account_id
  ), books AS (
    SELECT a.id,a.code,a.name_ar name,a.account_type type,a.department "accountDepartment",a.is_active active,
      coalesce(b.opening,0.00) opening,coalesce(b.debit,0.00) debit,coalesce(b.credit,0.00) credit,
      coalesce(b.opening+b.debit-b.credit,0.00) closing
    FROM financial_accounts a LEFT JOIN balances b ON b.account_id=a.id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'code',code,'name',name,'type',type,'accountDepartment',"accountDepartment",'active',active,
      'opening',opening::text,'debit',debit::text,'credit',credit::text,'closing',closing::text) ORDER BY code),'[]') rows,
    jsonb_build_object('opening',coalesce(sum(opening),0.00)::text,'debit',coalesce(sum(debit),0.00)::text,'credit',coalesce(sum(credit),0.00)::text,
      'difference',coalesce(sum(debit-credit),0.00)::text,'closing',coalesce(sum(closing),0.00)::text) totals
  FROM books`;

const journalSql = `
  WITH period_transactions AS (
    SELECT t.*, ${duplicateSource} repeated FROM financial_transactions t WHERE ${posted} AND ${selected}
  ), first_page AS (
    SELECT * FROM period_transactions WHERE $4::text IS NULL
    ORDER BY transaction_date DESC,id DESC LIMIT $5 OFFSET $6
  ), review_scope AS (
    SELECT * FROM first_page
    UNION ALL SELECT * FROM period_transactions WHERE $4::text IS NOT NULL
  ), checks AS (${checkRows("review_scope")}),
  filtered AS (
    SELECT t.id,t.transaction_no number,t.transaction_date::text date,t.description,t.department,${sourceFields},t.reversed_transaction_id "reversedId",
      c.debit::text,c.credit::text,
      case when c.legs=0 then 'missing-journal' when ${badJournal} then 'unbalanced' when ${missingSource} then 'missing-source' when t.repeated then 'duplicate-source' end issue
    FROM review_scope t JOIN checks c ON c.id=t.id
    WHERE $4::text IS NULL OR CASE $4 WHEN 'missing-journal' THEN c.legs=0 WHEN 'unbalanced' THEN ${badJournal}
      WHEN 'missing-source' THEN ${missingSource} WHEN 'duplicate-source' THEN t.repeated ELSE false END
  ), page AS (
    SELECT * FROM filtered ORDER BY date DESC,id DESC LIMIT $5 OFFSET CASE WHEN $4::text IS NULL THEN 0 ELSE $6 END
  ), details AS (
    SELECT page.*, coalesce((SELECT jsonb_agg(jsonb_build_object('id',e.id,'code',a.code,'name',a.name_ar,'side',e.entry_side,'amount',e.amount::text) ORDER BY e.id)
      FROM financial_ledger_entries e JOIN financial_accounts a ON a.id=e.account_id WHERE e.transaction_id=page.id),'[]') lines
    FROM page
  )
  SELECT coalesce((SELECT jsonb_agg(to_jsonb(details) ORDER BY date DESC,id DESC) FROM details),'[]') rows,
    CASE WHEN $4::text IS NULL THEN (SELECT count(*)::int FROM period_transactions) ELSE (SELECT count(*)::int FROM filtered) END total`;

const ledgerSql = `
  WITH entries AS (
    SELECT e.id,t.id journal_id,t.transaction_no number,t.transaction_date date,t.description,t.department,${sourceFields},
      case when e.entry_side='debit' then e.amount else 0.00 end debit,case when e.entry_side='credit' then e.amount else 0.00 end credit,${signed} value
    FROM financial_ledger_entries e JOIN financial_transactions t ON t.id=e.transaction_id
    WHERE e.account_id=$4 AND ${posted} AND ${department} AND t.transaction_date <= $2::date
  ), totals AS (
    SELECT coalesce(sum(value) filter (where date < $1::date),0.00) opening,coalesce(sum(value),0.00) closing,
      count(*) filter (where date >= $1::date)::int total FROM entries
  ), running AS (
    SELECT entries.*, totals.opening + sum(value) over (order by date,journal_id,id rows unbounded preceding) balance
    FROM entries CROSS JOIN totals WHERE date >= $1::date
  ), page AS (
    SELECT id,journal_id,number,date::text,description,department,"sourceType","sourceId","referenceNo",debit::text,credit::text,balance::text
    FROM running ORDER BY date DESC,journal_id DESC,id DESC LIMIT $5 OFFSET $6
  )
  SELECT total,opening::text,closing::text,coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY date DESC,journal_id DESC,id DESC) FROM page),'[]') rows,
    (SELECT jsonb_build_object('code',code,'name',name_ar) FROM financial_accounts WHERE id=$4) account FROM totals`;

export async function readAccountingBooks(filters: BookFilters, database: Pick<Pool, "query">): Promise<AccountingBooks> {
  const params = [filters.from, filters.to, filters.department ?? null];
  const offset = (filters.page - 1) * filters.limit;
  switch (filters.view) {
    case "trial": return { trial: (await database.query<NonNullable<AccountingBooks["trial"]>>(trialSql, params)).rows[0] };
    case "journal": return { journal: (await database.query<NonNullable<AccountingBooks["journal"]>>(journalSql, [...params, filters.issue ?? null, filters.limit, offset])).rows[0] };
    case "ledger": return { ledger: (await database.query<NonNullable<AccountingBooks["ledger"]>>(ledgerSql, [...params, filters.account, filters.limit, offset])).rows[0] };
    default: return { overview: (await database.query<NonNullable<AccountingBooks["overview"]>>(overviewSql, params)).rows[0] };
  }
}
