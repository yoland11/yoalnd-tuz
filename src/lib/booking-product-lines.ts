/**
 * Booking product lines (تبويب منتجات الحجز).
 *
 * A booking line is either a catalog product (reserved from stock) or a manual
 * product/service typed in for this booking only (no inventory link, never
 * reserves or deducts stock). Lines live in the booking JSON at
 * `bookingOperations.productLines`; the stock side stays the existing
 * `stock_reservations` rows, ONE per product:variant. Several lines of the same
 * product (each with its own notes) are summed into that one reservation, so a
 * booking never holds the same stock twice.
 *
 * Notes belong to the line, never to the catalog product:
 * - customerNote: may appear on customer documents (agreement, invoice, sticker on request);
 * - internalNote: staff only (workspace, preparation, warehouse) — never customer-facing.
 *
 * Pure module: no database, safe for the server, the client and tests.
 */
import { workspaceProductLineAmount } from "./booking-workspace-pricing";

export type BookingProductLineKind = "catalog" | "manual";

export type BookingProductLineRecord = {
  lineId: string;
  kind: BookingProductLineKind;
  productId: number | null;
  variantId: number | null;
  /** Manual lines only: the typed product/service details. */
  name: string | null;
  imageUrl: string | null;
  category: string | null;
  color: string | null;
  size: string | null;
  quantity: number;
  unitPrice: number;
  discount: number;
  warehouseId: number | null;
  customerNote: string | null;
  internalNote: string | null;
  /** The customer note may be printed on this line's sticker. */
  noteOnSticker: boolean;
  /** Catalog product created from this manual line («حفظ المنتج في كتالوج المتجر»); still unlinked from stock. */
  savedProductId: number | null;
  /** Only "released" is stored; live status comes from the reservation (catalog) or "manual". */
  status?: "released";
};

export type BookingProductLineInput = {
  lineId?: string | null;
  kind?: BookingProductLineKind | null;
  productId?: number | null;
  variantId?: number | null;
  name?: string | null;
  imageUrl?: string | null;
  category?: string | null;
  color?: string | null;
  size?: string | null;
  quantity: number;
  unitPrice?: number | null;
  discount?: number | null;
  warehouseId?: number | null;
  /** Legacy single note: kept staff-only so it can never leak onto a customer document. */
  note?: string | null;
  customerNote?: string | null;
  internalNote?: string | null;
  noteOnSticker?: boolean | null;
  savedProductId?: number | null;
};

/** A line the booking cannot accept (HTTP 422). */
export class BookingProductLineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookingProductLineError";
  }
}

const LINE_ID = /^[A-Za-z0-9:_-]{1,64}$/;
const text = (value: unknown, max: number) => {
  const next = typeof value === "string" ? value.trim() : "";
  return next ? next.slice(0, max) : null;
};
/** Multiline Arabic is kept as typed; only outer blank space and runaway blank lines go. */
export function normalizeProductLineNote(value: unknown) {
  const next = typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "";
  return next ? next.slice(0, 2000) : null;
}
const note = normalizeProductLineNote;
const positiveId = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const amount = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
};

export const productLineKey = (productId: number, variantId: number | null | undefined) => `${productId}:${variantId ?? 0}`;
/** Stable id of a line that predates product lines (one per reservation key). */
export const legacyProductLineId = (productId: number, variantId: number | null | undefined) => `k${productId}-${variantId ?? 0}`;

export function productLineAmount(line: { quantity: number; unitPrice: number; discount: number }) {
  return workspaceProductLineAmount(line);
}

/**
 * Validates and normalises the lines of one save. Missing or repeated line ids
 * get a fresh id; `newId` is injected so tests stay deterministic.
 */
export function normalizeBookingProductLines(inputs: BookingProductLineInput[], newId: () => string): BookingProductLineRecord[] {
  const seen = new Set<string>();
  return inputs.map((input, index) => {
    const productId = positiveId(input.productId);
    const kind: BookingProductLineKind = input.kind === "manual" || (input.kind == null && productId == null) ? "manual" : "catalog";
    const quantity = Number(input.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new BookingProductLineError(`الكمية في السطر ${index + 1} يجب أن تكون أكبر من صفر`);
    let lineId = typeof input.lineId === "string" && LINE_ID.test(input.lineId) ? input.lineId : "";
    if (!lineId || seen.has(lineId)) lineId = newId();
    seen.add(lineId);
    const internalNote = note(input.internalNote) ?? note(input.note);
    const base = {
      lineId,
      kind,
      quantity: Math.round(quantity * 1000) / 1000,
      unitPrice: amount(input.unitPrice),
      discount: amount(input.discount),
      customerNote: note(input.customerNote),
      internalNote,
      noteOnSticker: input.noteOnSticker === true,
    };
    if (kind === "catalog") {
      if (productId == null) throw new BookingProductLineError(`اختر منتجاً من المتجر للسطر ${index + 1}`);
      return {
        ...base, productId, variantId: positiveId(input.variantId), name: null, imageUrl: null,
        category: null, color: null, size: null, warehouseId: positiveId(input.warehouseId), savedProductId: null,
      };
    }
    const name = text(input.name, 200);
    if (!name) throw new BookingProductLineError(`اكتب اسم المنتج أو الخدمة في السطر ${index + 1}`);
    const imageUrl = text(input.imageUrl, 1000);
    return {
      ...base, productId: null, variantId: null, name,
      imageUrl: imageUrl && /^(https?:\/\/|\/)/i.test(imageUrl) ? imageUrl : null,
      category: text(input.category, 120), color: text(input.color, 120), size: text(input.size, 120),
      // A manual line holds no stock, so it has no warehouse.
      warehouseId: null, savedProductId: positiveId(input.savedProductId),
    };
  });
}

export type ProductReservationItem = { productId: number; variantId: number | null; quantity: number; warehouseId: number | null; unitPrice: number; discount: number };

/**
 * Catalog lines summed into ONE reservation per product:variant. Manual lines
 * never reach stock. Lines of one product must draw on one warehouse.
 */
export function reservationItemsFromLines(lines: BookingProductLineRecord[]) {
  const byKey = new Map<string, ProductReservationItem & { lines: number }>();
  for (const line of lines) {
    if (line.kind !== "catalog" || line.productId == null) continue;
    const key = productLineKey(line.productId, line.variantId);
    const previous = byKey.get(key);
    if (previous) {
      if ((previous.warehouseId ?? null) !== (line.warehouseId ?? null))
        throw new BookingProductLineError("أسطر المنتج نفسه يجب أن تُحجز من مخزن واحد؛ وحّد المخزن ثم احفظ");
      previous.quantity = Math.round((previous.quantity + line.quantity) * 1000) / 1000;
      previous.unitPrice = Math.round((previous.unitPrice + line.unitPrice * line.quantity) * 100) / 100;
      previous.discount = Math.round((previous.discount + line.discount) * 100) / 100;
      previous.lines += 1;
    } else {
      byKey.set(key, {
        productId: line.productId, variantId: line.variantId, quantity: line.quantity, warehouseId: line.warehouseId,
        // Accumulates Σ price×quantity until the end, then becomes the average unit price.
        unitPrice: line.unitPrice * line.quantity, discount: line.discount, lines: 1,
      });
    }
  }
  return [...byKey.entries()].map(([key, item]) => {
    const { lines: _lines, ...rest } = item;
    return { key, ...rest, unitPrice: rest.quantity > 0 ? Math.round((rest.unitPrice / rest.quantity) * 100) / 100 : 0 };
  });
}

/** Σ of every line's amount — catalog and manual — the booking's product charge. */
export function productLinesCharge(lines: Array<{ quantity: number; unitPrice: number; discount: number }>) {
  return Math.round(lines.reduce((sum, line) => sum + Math.round(productLineAmount(line) * 100), 0)) / 100;
}

/** Stored lines, tolerant of missing or damaged JSON (legacy bookings have none). */
export function storedProductLines(operations: Record<string, any> | null | undefined): BookingProductLineRecord[] | null {
  const raw = operations?.productLines;
  if (!Array.isArray(raw)) return null;
  const lines: BookingProductLineRecord[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || typeof entry.lineId !== "string") continue;
    const productId = positiveId(entry.productId);
    const kind: BookingProductLineKind = entry.kind === "manual" ? "manual" : "catalog";
    if (kind === "catalog" && productId == null) continue;
    lines.push({
      lineId: entry.lineId,
      kind,
      productId: kind === "catalog" ? productId : null,
      variantId: kind === "catalog" ? positiveId(entry.variantId) : null,
      name: text(entry.name, 200),
      imageUrl: text(entry.imageUrl, 1000),
      category: text(entry.category, 120),
      color: text(entry.color, 120),
      size: text(entry.size, 120),
      quantity: Number(entry.quantity) > 0 ? Number(entry.quantity) : 1,
      unitPrice: amount(entry.unitPrice),
      discount: amount(entry.discount),
      warehouseId: positiveId(entry.warehouseId),
      customerNote: note(entry.customerNote),
      internalNote: note(entry.internalNote),
      noteOnSticker: entry.noteOnSticker === true,
      savedProductId: positiveId(entry.savedProductId),
      ...(entry.status === "released" ? { status: "released" as const } : {}),
    });
  }
  return lines;
}

/** Customer-facing view of a line: never carries the internal note or stock data. */
export function customerProductLine(line: { productName?: string | null; name?: string | null; variantLabel?: string | null; color?: string | null; size?: string | null; quantity: number; customerNote?: string | null; imageUrl?: string | null; kind?: string | null }) {
  return {
    name: String(line.productName ?? line.name ?? "منتج").trim() || "منتج",
    variant: [line.variantLabel || line.color, line.size].filter(Boolean).join(" / ") || null,
    quantity: Number(line.quantity) || 0,
    customerNote: line.customerNote ? String(line.customerNote) : null,
    imageUrl: line.imageUrl ?? null,
    manual: line.kind === "manual",
  };
}
