// drizzle-orm 0.45 wraps every PostgreSQL error in DrizzleQueryError and keeps
// the driver error (SQLSTATE code, constraint name) on `cause`. A check such as
// `err?.code === "23505"` therefore never matched: a duplicate plate number in
// «إضافة سيارة» ended as the generic 500 «تعذر إكمال العملية» instead of
// «رقم اللوحة مستخدم مسبقاً». Read the error's own value first, then its cause.
type DatabaseErrorLike = { code?: unknown; constraint?: unknown; cause?: unknown } | null | undefined;

function ownOrCause(error: unknown, key: "code" | "constraint"): string | undefined {
  const own = (error as DatabaseErrorLike)?.[key];
  if (typeof own === "string" && own) return own;
  const inner = ((error as DatabaseErrorLike)?.cause as DatabaseErrorLike)?.[key];
  return typeof inner === "string" && inner ? inner : undefined;
}

export function databaseErrorCode(error: unknown): string | undefined {
  return ownOrCause(error, "code");
}

export function databaseErrorConstraint(error: unknown): string | undefined {
  return ownOrCause(error, "constraint");
}
