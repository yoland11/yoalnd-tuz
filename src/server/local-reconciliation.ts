export type ReconciliationSnapshot = {
  identity: string;
  tableCounts: Record<string, number>;
  sequences: Record<string, number>;
  orphanCounts: Record<string, number>;
  customerBalance: number;
  supplierBalance: number;
  invoiceGross: number;
  invoicePaid: number;
  invoiceRemaining: number;
  ledgerDebit: number;
  ledgerCredit: number;
  cashBoxBalance: number;
  inventoryQuantity: number;
  approvalCounts: Record<string, number>;
  duplicateIdempotencyKeys: string[];
  fileReferences: string[];
};

export type ReconciliationCheck = {
  key: string;
  ok: boolean;
  source: unknown;
  target: unknown;
  message: string;
};

export type ReconciliationReport = {
  ok: boolean;
  sourceIdentity: string;
  targetIdentity: string;
  generatedAt: string;
  checks: ReconciliationCheck[];
};

export function reconcileSnapshots(
  source: ReconciliationSnapshot,
  target: ReconciliationSnapshot,
  migratedFiles: ReadonlySet<string>,
): ReconciliationReport {
  const checks: ReconciliationCheck[] = [];
  const exact = (key: string, a: unknown, b: unknown, message: string) =>
    checks.push({ key, ok: stable(a) === stable(b), source: a, target: b, message });
  exact("table-counts", source.tableCounts, target.tableCounts, "Record counts must match for every table");
  exact("sequences", source.sequences, target.sequences, "Sequences must preserve the next safe identifiers");
  exact("orphans", source.orphanCounts, target.orphanCounts, "Orphan counts must not change");
  exact("customer-balance", source.customerBalance, target.customerBalance, "Customer balances must match");
  exact("supplier-balance", source.supplierBalance, target.supplierBalance, "Supplier balances must match");
  exact("invoice-gross", source.invoiceGross, target.invoiceGross, "Invoice gross totals must match");
  exact("invoice-paid", source.invoicePaid, target.invoicePaid, "Approved paid totals must match");
  exact("invoice-remaining", source.invoiceRemaining, target.invoiceRemaining, "Remaining totals must match");
  const ledgerOk = source.ledgerDebit === target.ledgerDebit && source.ledgerCredit === target.ledgerCredit
    && target.ledgerDebit === target.ledgerCredit;
  checks.push({ key: "ledger-balance", ok: ledgerOk, source: { debit: source.ledgerDebit, credit: source.ledgerCredit }, target: { debit: target.ledgerDebit, credit: target.ledgerCredit }, message: "Ledger totals must match and remain balanced" });
  exact("cash-box", source.cashBoxBalance, target.cashBoxBalance, "Cash Box balance must match");
  exact("inventory", source.inventoryQuantity, target.inventoryQuantity, "Inventory quantity totals must match");
  exact("approvals", source.approvalCounts, target.approvalCounts, "Approval states must match");
  checks.push({ key: "idempotency", ok: source.duplicateIdempotencyKeys.length === 0 && target.duplicateIdempotencyKeys.length === 0, source: source.duplicateIdempotencyKeys, target: target.duplicateIdempotencyKeys, message: "No duplicate durable idempotency keys are allowed" });
  const missingFiles = [...new Set(target.fileReferences)].filter((reference) => !migratedFiles.has(reference)).sort();
  checks.push({ key: "file-references", ok: missingFiles.length === 0 && stable(source.fileReferences) === stable(target.fileReferences), source: source.fileReferences, target: { references: target.fileReferences, missing: missingFiles }, message: "Every historical file reference must be preserved and present" });
  return {
    ok: checks.every((check) => check.ok), sourceIdentity: source.identity,
    targetIdentity: target.identity, generatedAt: new Date().toISOString(), checks,
  };
}

function stable(value: unknown) {
  if (Array.isArray(value)) return JSON.stringify([...value].sort());
  if (value && typeof value === "object") return JSON.stringify(Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))));
  return JSON.stringify(value);
}
