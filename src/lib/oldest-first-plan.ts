/**
 * First-in-first-out settlement: the oldest open document is paid first, until the amount runs out.
 * Shared by the server (customer credit application) and the customer statement receipt dialog.
 */
export type OldestFirstDocument = {
  sourceType: string;
  sourceId: number;
  date: string | null;
  /** What the document may still take now (remaining minus money waiting for approval). */
  available: number;
  supported: boolean;
};

const cents = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

export function planOldestFirst<T extends OldestFirstDocument>(amount: number, documents: T[]): Array<T & { amount: number }> {
  let left = cents(amount);
  const ordered = documents
    .filter((doc) => doc.supported && doc.available > 0.005)
    .sort((a, b) => String(a.date ?? "").localeCompare(String(b.date ?? "")) || a.sourceId - b.sourceId);
  const plan: Array<T & { amount: number }> = [];
  for (const doc of ordered) {
    if (left <= 0.005) break;
    const take = cents(Math.min(doc.available, left));
    if (take <= 0) continue;
    plan.push({ ...doc, amount: take });
    left = cents(left - take);
  }
  return plan;
}
