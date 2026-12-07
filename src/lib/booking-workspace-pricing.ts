/** Replace only the workspace product charge inside the current net booking total. */
export function bookingTotalWithProductCharge(total: number, previous: number, next: number) {
  const cents = Math.round(total * 100) - Math.round(previous * 100) + Math.round(next * 100);
  return Math.max(0, cents) / 100;
}

export function workspaceProductLineAmount(line: { quantity: number; unitPrice: number; discount: number }) {
  const mills = Math.round(line.quantity * 1000);
  const price = BigInt(Math.round(line.unitPrice * 100));
  const discount = BigInt(Math.round(line.discount * 100));
  const total = (price * BigInt(mills) + 500n) / 1000n - discount;
  return total > 0n ? Number(total) / 100 : 0;
}

/** Zero is a recorded charge. Missing/invalid legacy values carry no pricing evidence. */
export function recordedWorkspaceProductCharge(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : null;
}
