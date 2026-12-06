import type { Pool, PoolClient } from "pg";
import { z } from "zod";

const accountId = z.number({ invalid_type_error: "اختر حساباً صالحاً" }).int().min(1).max(2147483647);
const accountType = z.enum(["asset", "liability", "equity", "revenue", "expense"], { errorMap: () => ({ message: "نوع الحساب غير صالح" }) });

export const parseChartAccountCreate = z.object({
  code: z.string().trim().min(1, "رمز الحساب مطلوب").max(30, "رمز الحساب طويل جداً")
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "استخدم حروفاً إنجليزية وأرقاماً في رمز الحساب"),
  name: z.string().trim().min(1, "اسم الحساب مطلوب").max(150, "اسم الحساب طويل جداً"),
  type: accountType,
  parentId: accountId.nullable().default(null),
});

export const parseChartParentUpdate = z.object({
  accountId,
  parentId: accountId.nullable(),
}).refine(({ accountId: id, parentId }) => id !== parentId, {
  path: ["parentId"],
  message: "يتعذّر اختيار الحساب نفسه كحساب أب",
});

export type ChartAccount = {
  id: number;
  code: string;
  name: string;
  type: string;
  parentId: number | null;
  active: boolean;
  system: boolean;
};

type ChartActor = { id: number; name: string };

export class AccountingChartError extends Error {
  constructor(readonly status: 404 | 409 | 503, message: string) {
    super(message);
    this.name = "AccountingChartError";
  }
}

const chartFields = `id, code, name_ar AS name, account_type AS type,
  parent_account_id AS "parentId", is_active AS active, is_system AS system`;

function requireChartSchema(cause: unknown): never {
  if (cause instanceof Error && "code" in cause && cause.code === "42703" && cause.message.includes("parent_account_id")) {
    throw new AccountingChartError(503, "تبويب الحسابات الهرمي يحتاج ترحيل قاعدة البيانات الخاص بدليل الحسابات.");
  }
  throw cause;
}

export async function readAccountingChart(pool: Pick<Pool, "query">) {
  try {
    const { rows } = await pool.query<ChartAccount>(`SELECT ${chartFields} FROM financial_accounts ORDER BY code, id`);
    return { accounts: rows };
  } catch (cause) {
    requireChartSchema(cause);
  }
}

async function withChartWrite<T>(pool: Pick<Pool, "connect">, write: (transaction: PoolClient) => Promise<T>): Promise<T> {
  const transaction = await pool.connect();
  let discard = false;
  try {
    await transaction.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    // Acquire before reading topology so a concurrent manager sees the committed tree.
    await transaction.query("SELECT pg_advisory_xact_lock(428217, 1)");
    const result = await write(transaction);
    await transaction.query("COMMIT");
    return result;
  } catch (cause) {
    try {
      await transaction.query("ROLLBACK");
    } catch {
      discard = true;
    }
    requireChartSchema(cause);
  } finally {
    transaction.release(discard);
  }
}

async function accountById(transaction: PoolClient, id: number) {
  const { rows } = await transaction.query<ChartAccount>(`SELECT ${chartFields} FROM financial_accounts WHERE id = $1`, [id]);
  return rows[0];
}

async function validateParent(transaction: PoolClient, parentId: number | null, type: string, childId: number | null) {
  if (parentId === null) return;
  const parent = await accountById(transaction, parentId);
  if (!parent) throw new AccountingChartError(404, "الحساب الأب غير موجود.");
  if (!parent.active) throw new AccountingChartError(409, "اختر حساباً أباً نشطاً.");
  if (parent.type !== type) throw new AccountingChartError(409, "يجب أن يتطابق نوع الحساب مع نوع الحساب الأب.");
  const { rows: [lineage] } = await transaction.query<{ reachesChild: boolean; reachesRoot: boolean }>(`
    WITH RECURSIVE ancestors AS (
      SELECT id, parent_account_id FROM financial_accounts WHERE id = $1
      UNION
      SELECT a.id, a.parent_account_id FROM financial_accounts a
      JOIN ancestors n ON a.id = n.parent_account_id
    )
    SELECT coalesce(bool_or(id = $2), false) AS "reachesChild",
      coalesce(bool_or(parent_account_id IS NULL), false) AS "reachesRoot"
    FROM ancestors
  `, [parentId, childId]);
  if (lineage.reachesChild || !lineage.reachesRoot) {
    throw new AccountingChartError(409, "الربط يكوّن دورة في دليل الحسابات. اختر حساباً أباً آخر.");
  }
}

async function auditChartWrite(transaction: PoolClient, action: string, actor: ChartActor, previous: ChartAccount | null, account: ChartAccount) {
  await transaction.query(`
    INSERT INTO financial_audit_logs (action, actor_id, actor_name, old_values, new_values, reason)
    VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
  `, [action, actor.id, actor.name, JSON.stringify(previous ?? {}), JSON.stringify(account), "إدارة دليل الحسابات"]);
}

export async function createChartAccount(pool: Pick<Pool, "connect">, input: z.infer<typeof parseChartAccountCreate>, actor: ChartActor) {
  return withChartWrite(pool, async (transaction) => {
    await validateParent(transaction, input.parentId, input.type, null);
    const { rows: [account] } = await transaction.query<ChartAccount>(`
      INSERT INTO financial_accounts (code, name_ar, account_type, parent_account_id, is_system, is_active)
      SELECT $1::text, $2, $3, $4, false, true
      WHERE NOT EXISTS (SELECT 1 FROM financial_accounts WHERE lower(code) = lower($1::text))
      ON CONFLICT (code) DO NOTHING
      RETURNING ${chartFields}
    `, [input.code, input.name, input.type, input.parentId]);
    if (!account) throw new AccountingChartError(409, "رمز الحساب مستخدم بالفعل.");
    await auditChartWrite(transaction, "chart_account_created", actor, null, account);
    return { account };
  });
}

export async function updateChartAccountParent(pool: Pick<Pool, "connect">, input: z.infer<typeof parseChartParentUpdate>, actor: ChartActor) {
  return withChartWrite(pool, async (transaction) => {
    const previous = await accountById(transaction, input.accountId);
    if (!previous) throw new AccountingChartError(404, "الحساب غير موجود.");
    if (input.parentId === previous.parentId) return { account: previous };
    await validateParent(transaction, input.parentId, previous.type, previous.id);
    const { rows: [account] } = await transaction.query<ChartAccount>(`
      UPDATE financial_accounts SET parent_account_id = $1, updated_at = now()
      WHERE id = $2 RETURNING ${chartFields}
    `, [input.parentId, previous.id]);
    await auditChartWrite(transaction, "chart_account_parent_changed", actor, previous, account);
    return { account };
  });
}
