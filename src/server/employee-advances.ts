import { and, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod/v4";
import {
  db,
  employeeAdvanceRepaymentsTable,
  employeeAdvancesTable,
  employeeAdvanceSettingsTable,
  financialTransactionsTable,
  staffTable,
} from "@workspace/db";
import {
  approveAndExecuteFinancialTransaction,
  createFinancialTransaction,
  ensureMasterCashBoxTables,
  type FinancialActor,
} from "@/server/master-cash-box";

export type AdvanceActor = FinancialActor;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["pending", "approved", "rejected", "cancelled", "paid", "completed"] as const;
const TYPES = ["salary_advance", "cash_withdrawal", "emergency_loan"] as const;
const METHODS = ["cash", "bank", "transfer", "main_cashbox", "payroll"] as const;

const amount = z.coerce.number().positive().max(999_999_999_999);
const optionalDate = z.string().regex(DATE).optional().nullable();

export const createAdvanceSchema = z.object({
  employeeId: z.coerce.number().int().positive(),
  requestDate: z.string().regex(DATE).optional(),
  advanceType: z.enum(TYPES).default("salary_advance"),
  amount,
  monthlyDeduction: z.coerce.number().min(0).default(0),
  reason: z.string().trim().min(3).max(2000),
  notes: z.string().trim().max(4000).optional().default(""),
  attachmentUrl: z.string().trim().max(2000).optional().nullable(),
  dueDate: optionalDate,
});

export const updateAdvanceSchema = createAdvanceSchema
  .omit({ employeeId: true })
  .partial()
  .extend({ status: z.enum(STATUSES).optional() });

export const repaymentSchema = z.object({
  amount,
  paymentDate: z.string().regex(DATE).optional(),
  method: z.enum(METHODS).default("cash"),
  notes: z.string().trim().max(4000).optional().default(""),
  payrollReference: z.string().trim().max(80).optional().nullable(),
});

export const settingsSchema = z.object({
  maxAdvanceAmount: z.coerce.number().min(0).default(0),
  maxSalaryPercentage: z.coerce.number().min(0).max(100).default(100),
  maxActiveAdvances: z.coerce.number().int().min(1).max(20).default(1),
  minimumEmploymentDays: z.coerce.number().int().min(0).max(36500).default(0),
  managerApprovalAmount: z.coerce.number().min(0).default(0),
});

export const advanceFilterSchema = z.object({
  employeeId: z.coerce.number().int().positive().optional(),
  department: z.string().trim().max(60).optional(),
  status: z.enum(STATUSES).optional(),
  from: optionalDate,
  to: optionalDate,
  q: z.string().trim().max(100).optional(),
  minAmount: z.coerce.number().min(0).optional(),
  maxAmount: z.coerce.number().min(0).optional(),
  outstandingOnly: z.enum(["true", "false"]).optional(),
});

function dateInBaghdad() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baghdad",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function asNumber(value: unknown) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
}

function toPlain<T extends Record<string, any>>(row: T) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Date ? value.toISOString() : value,
    ]),
  ) as T;
}

function advanceNumber(id: number) {
  const date = dateInBaghdad().replaceAll("-", "");
  return `ADV-${date}-${String(id).padStart(5, "0")}`;
}

function canManage(actor: AdvanceActor) {
  return actor.role === "admin" || actor.role === "manager" || actor.role === "accountant";
}

type DatabaseError = Error & { code?: string; constraint?: string; detail?: string; table?: string };

export function employeeAdvanceErrorMessage(error: unknown): string {
  const dbError = error as DatabaseError;
  if (dbError.code === "23503") {
    if (dbError.constraint === "employee_advances_employee_id_fkey") return "الموظف المحدد لم يعد موجوداً. حدّث قائمة الموظفين ثم اختر موظفاً فعّالاً.";
    if (dbError.constraint === "employee_advances_requested_by_fkey") return "جلسة مقدم الطلب غير صالحة. سجّل الدخول مرة أخرى ثم أعد المحاولة.";
    return "تعذر ربط السلفة بسجل موجود. حدّث الصفحة وتحقق من الموظف ثم أعد المحاولة.";
  }
  if (dbError.code === "23505") return "تعذر إنشاء رقم سلفة فريد. أعد المحاولة.";
  if (dbError.code === "23502") return "تعذر حفظ السلفة لأن بعض البيانات المطلوبة غير مكتملة.";
  if (dbError.code === "22P02" || dbError.code === "22007") return "يوجد رقم أو تاريخ بصيغة غير صحيحة. تحقق من البيانات المدخلة.";
  return "تعذر حفظ طلب السلفة. راجع البيانات ثم أعد المحاولة.";
}

function logAdvanceDatabaseError(action: string, error: unknown, context: Record<string, unknown>) {
  const dbError = error as DatabaseError;
  console.error("employee advance database failure", {
    action,
    code: dbError.code ?? "unknown",
    constraint: dbError.constraint ?? null,
    detail: dbError.detail ?? null,
    table: dbError.table ?? null,
    message: dbError.message,
    ...context,
  });
}

export async function ensureEmployeeAdvanceTables() {
  await ensureMasterCashBoxTables();
  await db.execute(sql`select 1`);
  try {
    await db.execute(sql`select 1`);
  } catch {
    // Preserve historical financial records if legacy duplicate deductions exist.
    // The idempotency guard in recordEmployeeAdvanceRepayment still prevents new duplicates.
  }
}

export async function getAdvanceSettings() {
  await ensureEmployeeAdvanceTables();
  const row = await db.query.employeeAdvanceSettingsTable.findFirst({
    where: eq(employeeAdvanceSettingsTable.id, 1),
  });
  return row ?? { id: 1, maxAdvanceAmount: "0", maxSalaryPercentage: "100", maxActiveAdvances: 1, minimumEmploymentDays: 0, managerApprovalAmount: "0" };
}

export async function saveAdvanceSettings(input: unknown, actor: AdvanceActor) {
  const data = settingsSchema.parse(input);
  await ensureEmployeeAdvanceTables();
  const values = {
    maxAdvanceAmount: String(data.maxAdvanceAmount),
    maxSalaryPercentage: String(data.maxSalaryPercentage),
    maxActiveAdvances: data.maxActiveAdvances,
    minimumEmploymentDays: data.minimumEmploymentDays,
    managerApprovalAmount: String(data.managerApprovalAmount),
    updatedBy: actor.id,
    updatedAt: new Date(),
  };
  const [saved] = await db
    .insert(employeeAdvanceSettingsTable)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: employeeAdvanceSettingsTable.id, set: values })
    .returning();
  return saved;
}

async function enforceLimits(employeeId: number, requestedAmount: number) {
  const [employee, settings, active] = await Promise.all([
    db.query.staffTable.findFirst({ where: eq(staffTable.id, employeeId) }),
    getAdvanceSettings(),
    db.query.employeeAdvancesTable.findMany({
      where: and(eq(employeeAdvancesTable.employeeId, employeeId), sql`${employeeAdvancesTable.status} IN ('approved', 'paid')`),
    }),
  ]);
  if (!employee || !employee.isActive) throw new Error("الموظف غير موجود أو غير فعّال");
  if (active.length >= Number(settings.maxActiveAdvances)) throw new Error("تم بلوغ الحد الأقصى للسلف النشطة لهذا الموظف");
  if (asNumber(settings.maxAdvanceAmount) > 0 && requestedAmount > asNumber(settings.maxAdvanceAmount)) throw new Error("المبلغ يتجاوز الحد الأقصى المسموح للسلفة");
  const salary = asNumber(employee.baseSalary);
  const percentage = asNumber(settings.maxSalaryPercentage);
  if (salary > 0 && percentage > 0 && requestedAmount > salary * percentage / 100) throw new Error("المبلغ يتجاوز النسبة المسموح بها من الراتب");
  const hired = employee.hiredAt ? new Date(String(employee.hiredAt)) : null;
  const days = hired ? Math.floor((Date.now() - hired.getTime()) / 86_400_000) : 0;
  if (days < Number(settings.minimumEmploymentDays)) throw new Error("الموظف لم يكمل مدة الخدمة المطلوبة");
  return { employee, settings };
}

export async function createEmployeeAdvance(input: unknown, actor: AdvanceActor) {
  const data = createAdvanceSchema.parse(input);
  await ensureEmployeeAdvanceTables();
  const { employee } = await enforceLimits(data.employeeId, data.amount);
  const requesterId = Number(actor.id);
  if (!Number.isInteger(requesterId) || requesterId <= 0) throw new Error("جلسة مقدم الطلب غير صالحة. سجّل الدخول مرة أخرى ثم أعد المحاولة.");
  const requester = await db.query.staffTable.findFirst({ where: eq(staffTable.id, requesterId) });
  if (!requester || !requester.isActive) throw new Error("جلسة مقدم الطلب غير صالحة. سجّل الدخول مرة أخرى ثم أعد المحاولة.");
  const now = new Date();
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx.insert(employeeAdvancesTable).values({
        advanceNo: `ADV-TMP-${crypto.randomUUID()}`,
        employeeId: employee.id,
        requestDate: data.requestDate ?? dateInBaghdad(),
        advanceType: data.advanceType,
        amount: String(data.amount),
        repaidAmount: "0",
        remainingAmount: String(data.amount),
        monthlyDeduction: String(data.monthlyDeduction),
        reason: data.reason,
        notes: data.notes || null,
        attachmentUrl: data.attachmentUrl || null,
        status: "pending",
        dueDate: data.dueDate || null,
        requestedBy: requesterId,
        requestedByName: actor.name,
        createdAt: now,
        updatedAt: now,
      }).returning();
      const [saved] = await tx.update(employeeAdvancesTable).set({ advanceNo: advanceNumber(created.id), updatedAt: new Date() }).where(eq(employeeAdvancesTable.id, created.id)).returning();
      return saved;
    });
  } catch (error) {
    logAdvanceDatabaseError("create", error, { employeeId: data.employeeId, requesterId, amount: data.amount, advanceType: data.advanceType });
    throw new Error(employeeAdvanceErrorMessage(error));
  }
}

export async function listEmployeeAdvances(input: unknown = {}) {
  const filters = advanceFilterSchema.parse(input);
  await ensureEmployeeAdvanceTables();
  const clauses: any[] = [];
  if (filters.employeeId) clauses.push(eq(employeeAdvancesTable.employeeId, filters.employeeId));
  if (filters.status) clauses.push(eq(employeeAdvancesTable.status, filters.status));
  if (filters.from) clauses.push(gte(employeeAdvancesTable.requestDate, filters.from));
  if (filters.to) clauses.push(lte(employeeAdvancesTable.requestDate, filters.to));
  if (filters.minAmount !== undefined) clauses.push(gte(employeeAdvancesTable.amount, String(filters.minAmount)));
  if (filters.maxAmount !== undefined) clauses.push(lte(employeeAdvancesTable.amount, String(filters.maxAmount)));
  if (filters.department) clauses.push(eq(staffTable.department, filters.department));
  if (filters.outstandingOnly === "true") clauses.push(sql`${employeeAdvancesTable.remainingAmount} > 0`);
  if (filters.q) {
    const term = `%${filters.q}%`;
    clauses.push(or(ilike(staffTable.fullName, term), ilike(staffTable.username, term), ilike(employeeAdvancesTable.advanceNo, term)));
  }
  const rows = await db.select({ advance: employeeAdvancesTable, employeeName: staffTable.fullName, employeeUsername: staffTable.username, department: staffTable.department, baseSalary: staffTable.baseSalary }).from(employeeAdvancesTable).innerJoin(staffTable, eq(employeeAdvancesTable.employeeId, staffTable.id)).where(clauses.length ? and(...clauses) : undefined).orderBy(desc(employeeAdvancesTable.createdAt));
  return rows.map((row) => ({ ...toPlain(row.advance), amount: asNumber(row.advance.amount), repaidAmount: asNumber(row.advance.repaidAmount), remainingAmount: asNumber(row.advance.remainingAmount), monthlyDeduction: asNumber(row.advance.monthlyDeduction), employeeName: row.employeeName || row.employeeUsername, employeeUsername: row.employeeUsername, department: row.department, baseSalary: asNumber(row.baseSalary) }));
}

export async function getEmployeeAdvance(id: number) {
  const rows = await listEmployeeAdvances({});
  const advance = rows.find((row) => row.id === id);
  if (!advance) return null;
  const repayments = await db.query.employeeAdvanceRepaymentsTable.findMany({ where: eq(employeeAdvanceRepaymentsTable.advanceId, id), orderBy: [desc(employeeAdvanceRepaymentsTable.paymentDate), desc(employeeAdvanceRepaymentsTable.id)] });
  return { ...advance, repayments: repayments.map((r) => ({ ...toPlain(r), amount: asNumber(r.amount) })) };
}

export async function updateEmployeeAdvance(id: number, input: unknown, actor: AdvanceActor) {
  const data = updateAdvanceSchema.parse(input);
  const existing = await db.query.employeeAdvancesTable.findFirst({ where: eq(employeeAdvancesTable.id, id) });
  if (!existing) throw new Error("السلفة غير موجودة");
  if (!["pending", "rejected"].includes(existing.status)) throw new Error("لا يمكن تعديل سلفة بعد صرفها");
  const [saved] = await db.update(employeeAdvancesTable).set({
    ...(data.requestDate ? { requestDate: data.requestDate } : {}),
    ...(data.advanceType ? { advanceType: data.advanceType } : {}),
    ...(data.amount !== undefined ? { amount: String(data.amount), remainingAmount: String(data.amount) } : {}),
    ...(data.monthlyDeduction !== undefined ? { monthlyDeduction: String(data.monthlyDeduction) } : {}),
    ...(data.reason !== undefined ? { reason: data.reason } : {}),
    ...(data.notes !== undefined ? { notes: data.notes || null } : {}),
    ...(data.attachmentUrl !== undefined ? { attachmentUrl: data.attachmentUrl || null } : {}),
    ...(data.dueDate !== undefined ? { dueDate: data.dueDate || null } : {}),
    updatedAt: new Date(),
  }).where(eq(employeeAdvancesTable.id, id)).returning();
  return { before: existing, saved, actor };
}

export async function approveEmployeeAdvance(id: number, actor: AdvanceActor, note?: string) {
  if (!canManage(actor)) throw new Error("اعتماد السلف متاح للمدير أو المحاسب فقط");
  await ensureEmployeeAdvanceTables();
  const advance = await db.query.employeeAdvancesTable.findFirst({ where: eq(employeeAdvancesTable.id, id) });
  if (!advance) throw new Error("السلفة غير موجودة");
  if (advance.status === "paid") return { advance, transaction: null };
  if (advance.status !== "pending") throw new Error("يمكن اعتماد الطلبات المعلّقة فقط");
  const employee = await db.query.staffTable.findFirst({ where: eq(staffTable.id, advance.employeeId) });
  if (!employee) throw new Error("الموظف غير موجود");
  const transaction = await createFinancialTransaction({
    transactionDate: advance.requestDate,
    direction: "expense",
    amount: asNumber(advance.amount),
    department: "hr",
    transactionType: "employee_advance",
    description: `سلفة موظف: ${employee.fullName || employee.username} (${advance.advanceNo})`,
    paymentMethod: "cash",
    sourceType: "employee_advance",
    sourceId: String(advance.id),
    sourceEvent: "advance_paid",
    idempotencyKey: `employee-advance:${advance.id}:payment`,
    approvalStatus: "pending",
    responsibleUserId: employee.id,
    responsibleUserName: employee.fullName || employee.username,
    dueDate: advance.dueDate,
    notes: [advance.notes, note].filter(Boolean).join("\n"),
    attachments: advance.attachmentUrl ? [advance.attachmentUrl] : [],
  }, actor);
  const executed = await approveAndExecuteFinancialTransaction(transaction.id, actor, note);
  const now = new Date();
  const [saved] = await db.update(employeeAdvancesTable).set({ status: "paid", financialTransactionId: executed.id, approvedBy: actor.id, approvedByName: actor.name, approvedAt: now, paidAt: now, updatedAt: now }).where(eq(employeeAdvancesTable.id, id)).returning();
  return { advance: saved, transaction: executed };
}

export async function rejectEmployeeAdvance(id: number, actor: AdvanceActor, reason: string) {
  if (!canManage(actor)) throw new Error("رفض السلف متاح للمدير أو المحاسب فقط");
  const clean = reason.trim();
  if (clean.length < 3) throw new Error("سبب الرفض مطلوب");
  const existing = await db.query.employeeAdvancesTable.findFirst({ where: eq(employeeAdvancesTable.id, id) });
  if (!existing) throw new Error("السلفة غير موجودة");
  if (existing.status !== "pending") throw new Error("يمكن رفض الطلبات المعلّقة فقط");
  const [saved] = await db.update(employeeAdvancesTable).set({ status: "rejected", rejectedBy: actor.id, rejectedByName: actor.name, rejectedAt: new Date(), rejectionReason: clean, updatedAt: new Date() }).where(eq(employeeAdvancesTable.id, id)).returning();
  return { before: existing, saved };
}

export async function cancelEmployeeAdvance(id: number, actor: AdvanceActor, reason?: string) {
  const existing = await db.query.employeeAdvancesTable.findFirst({ where: eq(employeeAdvancesTable.id, id) });
  if (!existing) throw new Error("السلفة غير موجودة");
  if (!canManage(actor) && existing.requestedBy !== actor.id) throw new Error("ليس لديك صلاحية إلغاء هذا الطلب");
  if (!["pending", "rejected"].includes(existing.status)) throw new Error("لا يمكن إلغاء سلفة تم صرفها");
  const [saved] = await db.update(employeeAdvancesTable).set({ status: "cancelled", notes: [existing.notes, reason?.trim() ? `إلغاء: ${reason.trim()}` : ""].filter(Boolean).join("\n"), updatedAt: new Date() }).where(eq(employeeAdvancesTable.id, id)).returning();
  return { before: existing, saved };
}

export async function recordEmployeeAdvanceRepayment(id: number, input: unknown, actor: AdvanceActor, kind: "manual" | "payroll" = "manual") {
  if (!canManage(actor)) throw new Error("تسديد السلف متاح للمدير أو المحاسب فقط");
  const data = repaymentSchema.parse(input);
  const advance = await db.query.employeeAdvancesTable.findFirst({ where: eq(employeeAdvancesTable.id, id) });
  if (!advance) throw new Error("السلفة غير موجودة");
  if (!["approved", "paid"].includes(advance.status) || asNumber(advance.remainingAmount) <= 0) throw new Error("هذه السلفة غير قابلة للتسديد");
  if (kind === "payroll" && data.payrollReference) {
    const existingRepayment = await db.query.employeeAdvanceRepaymentsTable.findFirst({
      where: and(
        eq(employeeAdvanceRepaymentsTable.advanceId, advance.id),
        eq(employeeAdvanceRepaymentsTable.kind, "payroll"),
        eq(employeeAdvanceRepaymentsTable.payrollReference, data.payrollReference),
      ),
    });
    if (existingRepayment) {
      const repayments = await db.query.employeeAdvanceRepaymentsTable.findMany({
        where: eq(employeeAdvanceRepaymentsTable.advanceId, advance.id),
      });
      const reconciledRepaid = Math.min(
        asNumber(advance.amount),
        repayments.reduce((sum, item) => sum + asNumber(item.amount), 0),
      );
      const reconciledRemaining = Math.max(0, asNumber(advance.amount) - reconciledRepaid);
      const [saved] = await db
        .update(employeeAdvancesTable)
        .set({
          repaidAmount: String(reconciledRepaid),
          remainingAmount: String(reconciledRemaining),
          status: reconciledRemaining === 0 ? "completed" : "paid",
          lastDeductionAt: new Date(),
          payrollReference: data.payrollReference,
          updatedAt: new Date(),
        })
        .where(eq(employeeAdvancesTable.id, advance.id))
        .returning();
      return { before: advance, advance: saved, repayment: existingRepayment, transaction: null };
    }
  }
  const paid = Math.min(data.amount, asNumber(advance.remainingAmount));
  if (paid <= 0) throw new Error("مبلغ التسديد غير صالح");
  let transaction: any = null;
  if (kind === "manual") {
    const employee = await db.query.staffTable.findFirst({ where: eq(staffTable.id, advance.employeeId) });
    transaction = await createFinancialTransaction({
      transactionDate: data.paymentDate ?? dateInBaghdad(), direction: "revenue", amount: paid, department: "hr",
      transactionType: "employee_advance_repayment", description: `تسديد سلفة ${advance.advanceNo} — ${employee?.fullName || employee?.username || "موظف"}`,
      paymentMethod: data.method === "main_cashbox" ? "cash" : data.method === "bank" ? "transfer" : data.method,
      sourceType: "employee_advance", sourceId: String(advance.id), sourceEvent: "repayment",
      idempotencyKey: `employee-advance:${advance.id}:repayment:${crypto.randomUUID()}`, approvalStatus: "pending",
      responsibleUserId: advance.employeeId, responsibleUserName: employee?.fullName || employee?.username || "",
      notes: data.notes, attachments: [],
    }, actor);
    transaction = await approveAndExecuteFinancialTransaction(transaction.id, actor, data.notes);
  }
  const nextRepaid = asNumber(advance.repaidAmount) + paid;
  const nextRemaining = Math.max(0, asNumber(advance.remainingAmount) - paid);
  const now = new Date();
  const [repayment] = await db.insert(employeeAdvanceRepaymentsTable).values({ advanceId: advance.id, employeeId: advance.employeeId, paymentDate: data.paymentDate ?? dateInBaghdad(), amount: String(paid), method: data.method, kind, notes: data.notes || null, payrollReference: data.payrollReference || null, financialTransactionId: transaction?.id ?? null, receivedBy: actor.id, receivedByName: actor.name }).returning();
  const [saved] = await db.update(employeeAdvancesTable).set({ repaidAmount: String(nextRepaid), remainingAmount: String(nextRemaining), status: nextRemaining === 0 ? "completed" : "paid", lastDeductionAt: kind === "payroll" ? now : advance.lastDeductionAt, payrollReference: data.payrollReference || advance.payrollReference, updatedAt: now }).where(eq(employeeAdvancesTable.id, id)).returning();
  return { before: advance, advance: saved, repayment, transaction };
}

export async function applyPayrollAdvanceDeductions(input: { employeeId: number; payrollReference: string; amount?: number }, actor: AdvanceActor) {
  const active = await listEmployeeAdvances({ employeeId: input.employeeId, outstandingOnly: "true" });
  let remainingBudget = input.amount ?? Number.MAX_SAFE_INTEGER;
  const deductions: any[] = [];
  for (const advance of active.filter((row) => row.status === "paid" || row.status === "approved")) {
    if (remainingBudget <= 0) break;
    const deduction = Math.min(advance.monthlyDeduction || advance.remainingAmount, advance.remainingAmount, remainingBudget);
    if (deduction <= 0) continue;
    deductions.push(await recordEmployeeAdvanceRepayment(advance.id, { amount: deduction, method: "payroll", payrollReference: input.payrollReference, notes: `خصم تلقائي من الراتب: ${input.payrollReference}` }, actor, "payroll"));
    remainingBudget -= deduction;
  }
  return deductions;
}

/** Restore payroll deductions once while preserving the original repayment row. */
export async function reversePayrollAdvanceDeductions(payrollReference: string, actor: AdvanceActor, reason: string) {
  await ensureEmployeeAdvanceTables();
  if (!canManage(actor)) throw new Error("عكس خصم السلفة متاح للمدير أو المحاسب فقط");
  const cleanReason = String(reason || "").trim();
  if (cleanReason.length < 3) throw new Error("سبب عكس خصم السلفة مطلوب");
  return db.transaction(async (tx) => {
    const repayments = (await tx.execute(sql`select * from employee_advance_repayments where payroll_reference=${payrollReference} and kind='payroll' for update`)).rows as any[];
    for (const repayment of repayments) {
      const advance = ((await tx.execute(sql`select * from employee_advances where id=${Number(repayment.advance_id)} for update`)).rows as any[])[0];
      if (!advance) throw new Error("تعذر العثور على السلفة المرتبطة بخصم الراتب");
      const restored = asNumber(repayment.amount);
      const nextRepaid = Math.max(0, asNumber(advance.repaid_amount) - restored);
      const nextRemaining = Math.min(asNumber(advance.amount), asNumber(advance.remaining_amount) + restored);
      await tx.execute(sql`update employee_advances set repaid_amount=${nextRepaid},remaining_amount=${nextRemaining},status=case when ${nextRemaining}::numeric > 0 then 'paid' else 'completed' end,last_deduction_at=null,updated_at=now() where id=${Number(advance.id)}`);
      await tx.execute(sql`update employee_advance_repayments set kind='reversed_payroll',notes=concat_ws(E'\n',notes,${`عكس خصم الراتب بواسطة ${actor.name}: ${cleanReason}`}::text) where id=${Number(repayment.id)} and kind='payroll'`);
    }
    return { restored: repayments.length, payrollReference };
  });
}

function isIssuedAdvance(status: string) {
  return status === "approved" || status === "paid" || status === "completed";
}

function confirmedAdvanceBalance(advance: { status: string; remainingAmount: number }) {
  return advance.status === "approved" || advance.status === "paid" ? Math.max(0, advance.remainingAmount) : 0;
}

async function getDatedAdvanceRepayments(advanceIds: number[]) {
  if (!advanceIds.length) return [];
  const reversal = alias(financialTransactionsTable, "advance_repayment_reversal");
  return db.select({
    paymentDate: employeeAdvanceRepaymentsTable.paymentDate,
    amount: employeeAdvanceRepaymentsTable.amount,
    kind: employeeAdvanceRepaymentsTable.kind,
    financialStatus: financialTransactionsTable.approvalStatus,
    reversedAmount: sql<string>`COALESCE(SUM(${reversal.amount}), 0)`,
  })
    .from(employeeAdvanceRepaymentsTable)
    .leftJoin(financialTransactionsTable, eq(financialTransactionsTable.id, employeeAdvanceRepaymentsTable.financialTransactionId))
    .leftJoin(reversal, and(
      eq(reversal.reversedTransactionId, employeeAdvanceRepaymentsTable.financialTransactionId),
      eq(reversal.approvalStatus, "executed"),
    ))
    .where(inArray(employeeAdvanceRepaymentsTable.advanceId, advanceIds))
    .groupBy(employeeAdvanceRepaymentsTable.id, financialTransactionsTable.approvalStatus);
}

export async function getEmployeeAdvanceSummary(employeeId: number) {
  const advances = await listEmployeeAdvances({ employeeId });
  const issued = advances.filter((advance) => isIssuedAdvance(advance.status));
  const totalAdvances = issued.reduce((sum, advance) => sum + advance.amount, 0);
  const outstandingBalance = issued.reduce((sum, advance) => sum + confirmedAdvanceBalance(advance), 0);
  const paidAmount = issued.reduce((sum, advance) => sum + advance.repaidAmount, 0);
  const last = advances[0] ?? null;
  return { totalAdvances, outstandingBalance, paidAmount, remainingBalance: outstandingBalance, lastAdvanceDate: last?.requestDate ?? null, history: advances };
}

export async function getEmployeeAdvanceDashboard(input: unknown = {}) {
  const rows = await listEmployeeAdvances(input);
  const active = rows.filter((row) => confirmedAdvanceBalance(row) > 0);
  const totalOutstanding = active.reduce((sum, row) => sum + confirmedAdvanceBalance(row), 0);
  const issued = rows.filter((row) => isIssuedAdvance(row.status));
  const totalRepaid = issued.reduce((sum, row) => sum + row.repaidAmount, 0);
  const repayments = await getDatedAdvanceRepayments(issued.map((row) => row.id));
  const monthly = new Map<string, { advances: number; repayments: number }>();
  for (const row of issued) {
    const key = String(row.requestDate).slice(0, 7);
    const value = monthly.get(key) ?? { advances: 0, repayments: 0 };
    value.advances += row.amount;
    monthly.set(key, value);
  }
  for (const repayment of repayments) {
    if (repayment.kind === "reversed_payroll" || (repayment.financialStatus && repayment.financialStatus !== "executed")) continue;
    const amount = asNumber(asNumber(repayment.amount) - asNumber(repayment.reversedAmount));
    if (amount <= 0) continue;
    const key = repayment.paymentDate.slice(0, 7);
    const value = monthly.get(key) ?? { advances: 0, repayments: 0 };
    value.repayments += amount;
    monthly.set(key, value);
  }
  const departments = new Map<string, { count: number; outstanding: number }>();
  for (const row of rows) {
    const value = departments.get(row.department || "general") ?? { count: 0, outstanding: 0 };
    value.count += 1; value.outstanding += confirmedAdvanceBalance(row); departments.set(row.department || "general", value);
  }
  const today = dateInBaghdad();
  return {
    cards: { totalActiveAdvances: active.length, totalOutstanding, totalRepaid, totalPendingRequests: rows.filter((r) => r.status === "pending").length, averageAdvance: issued.length ? issued.reduce((s, r) => s + r.amount, 0) / issued.length : 0, highestAdvance: issued.reduce((max, r) => Math.max(max, r.amount), 0), overdueRepayments: active.filter((row) => row.dueDate && row.dueDate < today).length },
    recentlyApproved: rows.filter((r) => r.status === "paid").slice(0, 6), recentlyPaid: issued.filter((r) => r.repaidAmount > 0).slice(0, 6),
    monthly: [...monthly.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, values]) => ({ month, ...values })),
    departments: [...departments.entries()].map(([department, values]) => ({ department, ...values })),
  };
}

export async function getEmployeeAdvanceReport(input: unknown = {}) {
  const rows = await listEmployeeAdvances(input);
  return rows.map((row) => ({ number: row.advanceNo, employee: row.employeeName, department: row.department, date: row.requestDate, type: row.advanceType, amount: row.amount, repaid: isIssuedAdvance(row.status) ? row.repaidAmount : 0, outstanding: confirmedAdvanceBalance(row), status: row.status, notes: row.notes || "" }));
}
