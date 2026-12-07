import { and, asc, eq, notInArray } from "drizzle-orm";
import { financialTransactionsTable } from "@workspace/db";
import { bookingRowShares, bookingTransactionCondition, type BookingEntityType } from "./booking-cash-link";

type Executor = { execute: (query: any) => Promise<any>; query: { financialTransactionsTable: { findMany: (args: any) => Promise<any[]> } } };

export type BookingInvoicePayment = {
  id: number;
  date: string | null;
  number: string;
  paymentMethod: string | null;
  description: string | null;
  receivedBy: string | null;
  /** Signed: a refund or reversal is negative. For a shared voucher or invoice, only this booking's share. */
  amount: number;
};

const amountOf = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * The approved cash movements printed on a booking's invoice: the same rows the booking's cash
 * log lists (bookingTransactionCondition), executed only, without penalties and group photos
 * (separate money that never counts towards the booking's total). A receipt voucher or a sales
 * invoice movement shared with other documents prints only this booking's share. Read-only;
 * the invoice's paid/remaining figures still come from the booking's reconciled totals.
 */
export async function bookingInvoicePayments(executor: Executor, entityType: BookingEntityType, id: number, total: number): Promise<BookingInvoicePayment[]> {
  const table = financialTransactionsTable;
  const condition = await bookingTransactionCondition(executor, entityType, id);
  const rows = await executor.query.financialTransactionsTable.findMany({
    where: and(condition, eq(table.approvalStatus, "executed"), notInArray(table.sourceType, ["booking_penalty", "group_photo"])),
    orderBy: [asc(table.transactionTime), asc(table.id)],
    limit: 300,
  });
  const shares = await bookingRowShares(executor, entityType, id, total);
  const payments: BookingInvoicePayment[] = [];
  for (const row of rows) {
    const direct = row.sourceType === entityType;
    const part = direct ? null : shares.shareOf(row);
    if (!direct && !part) continue;
    const value = direct ? amountOf(row.amount) : amountOf(part!.share);
    if (!value) continue;
    payments.push({
      id: Number(row.id),
      date: row.transactionDate ? String(row.transactionDate).slice(0, 10) : null,
      number: String(row.referenceNo || row.transactionNo || ""),
      paymentMethod: row.paymentMethod ?? null,
      description: row.description ?? null,
      receivedBy: row.executedByName || row.responsibleUserName || row.requestedByName || null,
      amount: row.direction === "expense" ? -value : value,
    });
  }
  return payments;
}
