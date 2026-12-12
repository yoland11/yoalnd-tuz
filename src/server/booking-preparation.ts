import { sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { db } from "@workspace/db";
import {normalizeQuantityLine} from "../lib/quantity-assets";
import { productLineKey, storedProductLines } from "../lib/booking-product-lines";
import type { PreparationDraftItem } from "./preparation-requests";

/**
 * قائمة التجهيز — the ONE read-only preparation view over EXISTING data. It never
 * creates a parallel booking/inventory/product system: preparation items ARE the
 * booking's live `stock_reservations` (materials) plus its linked assets, all on
 * the SAME booking id. Availability is always REAL:
 *   available = product.stock − reserved-by-OTHER-bookings   (never total stock).
 *
 * Per-item preparation state (prep status / assignee / priority / deadline / note)
 * is stored additively inside the existing `bookingOperations.productMeta[key].prep`
 * jsonb — no new table, no migration. This module only READS; writes happen through
 * the guarded endpoints in a later phase.
 */

export type PreparationSource = "service" | "kosha";
export const preparationItemsHash = (items: PreparationDraftItem[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

/** Pure operation used under a booking-row lock; retry tokens prevent duplicate checklist lines. */
export function appendManualPreparationItems(
  operations: Record<string, unknown>, token: string, items: PreparationDraftItem[], actorId: number,
  tokenItems: PreparationDraftItem[] = items,
): { operations: Record<string, unknown>; added: boolean } {
  const hash = preparationItemsHash(tokenItems);
  const tokens = operations.preparationRequestTokens && typeof operations.preparationRequestTokens === "object" && !Array.isArray(operations.preparationRequestTokens)
    ? operations.preparationRequestTokens as Record<string, string> : {};
  if (tokens[token]) {
    if (tokens[token] !== hash) throw new Error("رمز الطلب مستخدم لبيانات مختلفة");
    return { operations, added: false };
  }
  const existing = Array.isArray(operations.manualPrepItems) ? operations.manualPrepItems : [];
  const now = new Date().toISOString();
  return {
    operations: {
      ...operations,
      manualPrepItems: [...existing, ...items.map((item) => ({
        id: randomUUID(), name: item.name, department: item.department, quantity: item.quantity,
        source: item.source, productId: item.productId ?? null, sku: item.sku ?? null,
        infoOnly: Boolean(item.infoOnly), note: item.note ?? null, createdBy: actorId, createdAt: now,
      }))],
      preparationRequestTokens: { ...tokens, [token]: hash },
    },
    added: true,
  };
}
const entityOf = (source: PreparationSource) => (source === "kosha" ? "kosha_booking" : "service_order");

export type PreparationStatus =
  | "ready" // جاهز
  | "preparing" // قيد التجهيز
  | "shortage" // ناقص
  | "needs_purchase" // يحتاج شراء
  | "reserved_elsewhere" // محجوز لحجز آخر
  | "damaged" // تالف
  | "lost" // مفقود
  | "unavailable" // غير متوفر
  | "note" // للعلم فقط (عنصر يدوي للتنبيه)
  | "completed"; // مكتمل

export type PreparationPriority = "normal" | "important" | "urgent";

export type PreparationItem = {
  key: string; // productId:variantId
  reservationId: number | null;
  kind: "product" | "asset" | "manual";
  /** true for items added manually (custom / product-ref / asset-ref) to this list. */
  manual?: boolean;
  /** بس للعلم — a note item that is not counted toward preparation progress. */
  infoOnly?: boolean;
  productId: number | null;
  name: string;
  sku: string | null;
  department: string;
  required: number;
  totalStock: number;
  reservedByOthers: number;
  available: number;
  /** Present only when a catalog reference has a verified read-only stock figure. */
  availabilityKnown?: boolean;
  shortfall: number;
  status: PreparationStatus;
  /** Explicit checklist/physical evidence, NOT inferred stock availability. */
  preparationState?: string | null;
  stockIssued?: boolean;
  assigneeId: number | null;
  assigneeName: string | null;
  priority: PreparationPriority;
  deadline: string | null;
  note: string | null;
  /** Notes typed on the booking's product lines (preparation is internal: both are shown). */
  customerNote?: string | null;
  internalNote?: string | null;
  /** A manual product line of the booking: no stock, no reservation («غير مرتبط بالمخزون»). */
  unlinked?: boolean;
  /** Manual booking products only: the picture saved on the booking line. */
  imageUrl?: string | null;
  purchaseRequested: boolean;
  evidenceCount: number;
};

export type PreparationRollup = {
  total: number;
  ready: number;
  preparing: number;
  shortage: number;
  needsPurchase: number;
  completed: number;
  progress: number; // % of items ready/completed
};

export type PreparationSummary = {
  source: PreparationSource;
  id: number;
  items: PreparationItem[];
  rollup: PreparationRollup;
};

type Executor = { execute: (query: any) => Promise<any> };
function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function round2(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
}

/** Keyword → department classification (reuses the SERVICE_META vocabulary). */
const DEPARTMENT_HINTS: Array<[string, string[]]> = [
  ["kosha", ["كوش", "kosha", "خلفية", "ستيج", "stage"]],
  ["lighting", ["إضاء", "اضاء", "light", "led", "سبوت"]],
  ["sound", ["صوت", "sound", "سماع", "speaker", "مكبر", "audio", "مايك", "mic"]],
  ["photography", ["تصوير", "camera", "كاميرا", "photo", "عدسة", "lens", "درون", "drone"]],
  ["flowers", ["ورد", "زهور", "flower", "بوكيه", "bouquet"]],
  ["gifts", ["هدية", "هدايا", "توزيع", "gift"]],
  ["graduation", ["تخرج", "graduation", "قبعة"]],
  ["invitations", ["دعو", "invitation", "كارت"]],
  ["transport", ["نقل", "transport", "شاحنة", "سيارة"]],
];
export function classifyDepartment(...text: Array<string | null | undefined>): string {
  const value = text.filter(Boolean).join(" ").toLocaleLowerCase("ar");
  for (const [dept, hints] of DEPARTMENT_HINTS) if (hints.some((hint) => value.includes(hint))) return dept;
  return "other";
}

export const PREPARATION_DEPARTMENT_LABELS: Record<string, string> = {
  kosha: "الكوشات",
  lighting: "الإضاءة",
  sound: "الصوتيات",
  photography: "التصوير",
  flowers: "الزهور",
  gifts: "الهدايا والتوزيعات",
  graduation: "تجهيزات التخرج",
  invitations: "الدعوات",
  transport: "النقل",
  equipment: "المعدات",
  other: "أخرى",
};

function computeStatus(input: {
  required: number;
  available: number;
  totalStock: number;
  reservationStatus: string | null;
  prepStatus: string | null;
}): PreparationStatus {
  const { required, available, totalStock, reservationStatus, prepStatus } = input;
  // Manual/lifecycle overrides win.
  if (prepStatus === "damaged") return "damaged";
  if (prepStatus === "lost") return "lost";
  if (prepStatus === "completed" || reservationStatus === "consumed") return "completed";
  if (prepStatus === "ready") return "ready";
  if (prepStatus === "preparing") return "preparing";
  if (required <= 0) return "ready";
  if (available >= required) return "ready";
  if (available <= 0) return totalStock <= 0 ? "needs_purchase" : "reserved_elsewhere";
  return "shortage";
}

function readPrep(meta: Record<string, any>, key: string) {
  const prep = (meta?.[key]?.prep ?? {}) as Record<string, any>;
  return {
    prepStatus: prep.status ? String(prep.status) : null,
    assigneeId: prep.assigneeId != null ? Number(prep.assigneeId) : null,
    assigneeName: prep.assigneeName ? String(prep.assigneeName) : null,
    priority: (["normal", "important", "urgent"].includes(prep.priority) ? prep.priority : "normal") as PreparationPriority,
    deadline: prep.deadline ? String(prep.deadline) : null,
    note: prep.note ? String(prep.note) : null,
    purchaseRequested: Boolean(prep.purchaseRequested),
  };
}

function rollupOf(items: PreparationItem[]): PreparationRollup {
  const total = items.length;
  const ready = items.filter((i) => i.status === "ready").length;
  const preparing = items.filter((i) => i.status === "preparing").length;
  const shortage = items.filter((i) => i.status === "shortage").length;
  const needsPurchase = items.filter((i) => i.status === "needs_purchase").length;
  const completed = items.filter((i) => i.status === "completed").length;
  const done = ready + completed;
  return { total, ready, preparing, shortage, needsPurchase, completed, progress: total ? Math.round((done / total) * 100) : 0 };
}

/** The authoritative, read-only preparation summary for ONE booking. */
export async function getBookingPreparationSummary(
  source: PreparationSource,
  id: number,
  executor: Executor = db,
): Promise<PreparationSummary | null> {
  const entity = entityOf(source);
  const bookingRow = (
    await executor.execute(
      source === "kosha"
        ? sql`SELECT booking_details AS details FROM kosha_bookings WHERE id = ${id} AND archived_at IS NULL`
        : sql`SELECT custom_fields AS details FROM service_orders WHERE id = ${id} AND archived_at IS NULL`,
    )
  ).rows?.[0] as any;
  if (!bookingRow) return null;
  const ops = ((bookingRow.details ?? {}).bookingOperations ?? {}) as Record<string, any>;
  const productMeta = (ops.productMeta ?? {}) as Record<string, any>;
  // Product lines carry their own notes; several lines of one product share one reservation.
  const productLines = (storedProductLines(ops) ?? []).filter((line) => line.status !== "released");
  const lineNotes = (key: string) => {
    const lines = productLines.filter((line) => line.kind === "catalog" && productLineKey(Number(line.productId), line.variantId) === key);
    const join = (values: Array<string | null>) => values.filter(Boolean).join("\n") || null;
    return { customerNote: join(lines.map((line) => line.customerNote)), internalNote: join(lines.map((line) => line.internalNote)) };
  };

  const rows = (
    await executor.execute(sql`
      SELECT r.id AS reservation_id, r.product_id, r.variant_id, r.quantity::text AS quantity, r.status AS reservation_status,
             coalesce(p.name_ar, p.name) AS name, p.barcode, p.category, p.stock::text AS stock,
             coalesce((SELECT sum(o.quantity::numeric) FROM stock_reservations o
                       WHERE o.product_id = r.product_id AND o.status <> 'released'
                         AND NOT (o.source_type = ${entity} AND o.source_id = ${id})), 0)::text AS reserved_others
      FROM stock_reservations r
      JOIN products p ON p.id = r.product_id
      WHERE r.source_type = ${entity} AND r.source_id = ${id} AND r.status <> 'released'
      ORDER BY r.id DESC
    `)
  ).rows as any[];

  const items: PreparationItem[] = rows.map((row) => {
    const productId = Number(row.product_id);
    const variantId = row.variant_id == null ? 0 : Number(row.variant_id);
    const key = `${productId}:${variantId}`;
    const required = num(row.quantity);
    const totalStock = num(row.stock);
    const reservedByOthers = round2(num(row.reserved_others));
    const available = Math.max(0, round2(totalStock - reservedByOthers));
    const prep = readPrep(productMeta, key);
    const status = computeStatus({ required, available, totalStock, reservationStatus: String(row.reservation_status ?? ""), prepStatus: prep.prepStatus });
    return {
      key,
      reservationId: Number(row.reservation_id),
      kind: "product",
      productId,
      name: String(row.name ?? `#${productId}`),
      sku: row.barcode ? String(row.barcode) : null,
      department: classifyDepartment(row.category, row.name),
      required,
      totalStock,
      reservedByOthers,
      available,
      shortfall: Math.max(0, round2(required - available)),
      status,
      preparationState:["damaged","lost"].includes(prep.prepStatus??"")?prep.prepStatus:row.reservation_status==="consumed"?"completed":prep.prepStatus,
      stockIssued:row.reservation_status==="consumed",
      assigneeId: prep.assigneeId,
      assigneeName: prep.assigneeName,
      priority: prep.priority,
      deadline: prep.deadline,
      note: prep.note,
      ...lineNotes(key),
      purchaseRequested: prep.purchaseRequested,
      evidenceCount: Array.isArray(productMeta?.[key]?.prep?.evidence) ? productMeta[key].prep.evidence.length : 0,
    };
  });

  // Manual product lines (إضافة يدوية): prepared like any product, never reserved.
  for (const line of productLines) {
    if (line.kind !== "manual") continue;
    const key = `line:${line.lineId}`;
    const prep = readPrep(productMeta, key);
    items.push({
      key,
      reservationId: null,
      kind: "product",
      unlinked: true,
      productId: null,
      name: String(line.name ?? "منتج يدوي"),
      sku: null,
      department: classifyDepartment(line.category, line.name),
      required: Math.max(1, num(line.quantity)),
      totalStock: 0,
      reservedByOthers: 0,
      available: 0,
      shortfall: 0,
      status: (["ready", "preparing", "completed", "damaged", "lost"].includes(String(prep.prepStatus)) ? prep.prepStatus : "preparing") as PreparationStatus,
      preparationState: prep.prepStatus,
      assigneeId: prep.assigneeId,
      assigneeName: prep.assigneeName,
      priority: prep.priority,
      deadline: prep.deadline,
      note: prep.note,
      customerNote: line.customerNote,
      internalNote: line.internalNote,
      imageUrl: line.imageUrl,
      purchaseRequested: prep.purchaseRequested,
      evidenceCount: Array.isArray(productMeta?.[key]?.prep?.evidence) ? productMeta[key].prep.evidence.length : 0,
    });
  }

  // Linked assets (equipment) become preparation items too — availability is the
  // asset itself; status follows its lifecycle stage.
  const assets = Array.isArray(ops.assets) ? ops.assets : [];
  // Booking asset lines store only the product id; show the real asset name and
  // its AJN code (the same code printed on the asset QR label).
  const assetIds = [
    ...new Set(
      assets
        .map((asset: any) => Number(asset?.productId))
        .filter((value: number) => Number.isSafeInteger(value) && value > 0),
    ),
  ] as number[];
  const assetNames = new Map<number, string>();
  if (assetIds.length) {
    const nameRows = (
      await executor.execute(
        sql`SELECT id, coalesce(nullif(name_ar, ''), name) AS name FROM products WHERE id IN (${sql.join(assetIds.map((value) => sql`${value}`), sql`, `)})`,
      )
    ).rows as any[];
    for (const row of nameRows) if (row?.name) assetNames.set(Number(row.id), String(row.name));
  }
  for (const asset of assets) {
    const physical=normalizeQuantityLine(asset);
    const productId = asset?.productId != null ? Number(asset.productId) : null;
    const key = `asset:${productId ?? asset?.id ?? Math.random().toString(36).slice(2)}`;
    const stage = String(asset?.stage ?? "linked");
    const prep = readPrep(productMeta, key);
    const status: PreparationStatus =
      prep.prepStatus === "damaged" || asset?.problem === "damaged" || physical.returnedDamagedQty > 0
        ? "damaged"
        : prep.prepStatus === "lost" || asset?.problem === "missing" || physical.missingQty > 0
          ? "lost"
          : ["out", "returned", "inspection", "completed"].includes(stage)
            ? "completed"
            : stage === "picked"
              ? "preparing"
              : "ready";
    items.push({
      key,
      reservationId: null,
      kind: "asset",
      productId,
      name: String(
        asset?.name ??
          asset?.productName ??
          (productId ? (assetNames.get(productId) ?? `أصل #${productId}`) : "أصل"),
      ),
      sku: asset?.assetCode
        ? String(asset.assetCode)
        : productId
          ? `AJN-A${String(productId).padStart(6, "0")}`
          : null,
      department: "equipment",
      required: Math.max(1, num(asset?.quantity ?? 1)),
      totalStock: 1,
      reservedByOthers: 0,
      available: 1,
      shortfall: 0,
      status,
      preparationState:["damaged","lost"].includes(status)?status:physical.requiredQty>0&&physical.preparedQty>=physical.requiredQty?(["out","returned","inspection","completed"].includes(stage)?"completed":"ready"):prep.prepStatus==="preparing"?"preparing":null,
      assigneeId: prep.assigneeId,
      assigneeName: prep.assigneeName,
      priority: prep.priority,
      deadline: prep.deadline,
      note: prep.note,
      purchaseRequested: prep.purchaseRequested,
      evidenceCount: 0,
    });
  }

  // Manually-added items live additively on the same booking jsonb. They never
  // reserve stock or touch inventory — they are checklist entries the team adds
  // from a product, an asset, a custom name, or just as a note (بس للعلم).
  const manualItems = Array.isArray(ops.manualPrepItems) ? ops.manualPrepItems : [];
  for (const m of manualItems) {
    const manualId = String(m?.id ?? "").trim();
    if (!manualId) continue;
    const key = `manual:${manualId}`;
    const prep = readPrep(productMeta, key);
    const infoOnly = Boolean(m?.infoOnly);
    const kind: PreparationItem["kind"] = m?.source === "product" ? "product" : m?.source === "asset" ? "asset" : "manual";
    const status: PreparationStatus = infoOnly
      ? "note"
      : ((["ready", "preparing", "completed", "damaged", "lost"].includes(String(prep.prepStatus)) ? prep.prepStatus : "preparing") as PreparationStatus);
    items.push({
      key,
      reservationId: null,
      kind,
      manual: true,
      infoOnly,
      productId: m?.productId != null ? Number(m.productId) : null,
      name: String(m?.name ?? "عنصر"),
      sku: m?.sku ? String(m.sku) : null,
      department: String(m?.department || "other"),
      required: Math.max(1, num(m?.quantity ?? 1)),
      totalStock: 0,
      reservedByOthers: 0,
      available: 0,
      shortfall: 0,
      status,
      preparationState:prep.prepStatus,
      assigneeId: prep.assigneeId,
      assigneeName: prep.assigneeName,
      priority: prep.priority,
      deadline: prep.deadline,
      note: prep.note ?? (m?.note ? String(m.note) : null),
      purchaseRequested: false,
      evidenceCount: 0,
    });
  }

  // Info-only items are notes; they never drag preparation progress up or down.
  return { source, id, items, rollup: rollupOf(items.filter((i) => !i.infoOnly)) };
}

export type PreparationCard = {
  source: PreparationSource;
  id: number;
  number: string;
  customerName: string;
  eventDate: string | null;
  location: string | null;
  departments: string[];
  rollup: PreparationRollup;
};

export type BookingCenterPreparationRow = {
  source: PreparationSource | "store" | "graduation" | "photography" | "rental";
  id: number;
  number: string;
  customerName: string;
  eventDate: string | null;
  hall: string | null;
  departments: string[];
  detailHref: string;
  status: string | null;
};

export type PreparationCenterCard = Omit<PreparationCard, "source"> & {
  source: BookingCenterPreparationRow["source"];
  detailHref: string;
  bookingStatus: string | null;
  supportsPreparation: boolean;
};

const emptyRollup = (): PreparationRollup => ({
  total: 0, ready: 0, preparing: 0, shortage: 0, needsPurchase: 0, completed: 0, progress: 0,
});

/** Show precisely the Booking Center catalogue; attach existing preparation state where supported. */
export function mergeBookingCenterPreparationCards(
  bookings: BookingCenterPreparationRow[],
  preparationCards: PreparationCard[],
): PreparationCenterCard[] {
  const preparationByKey = new Map(preparationCards.map((card) => [`${card.source}:${card.id}`, card]));
  return bookings.map((booking) => {
    const preparation = preparationByKey.get(`${booking.source}:${booking.id}`);
    return {
      source: booking.source,
      id: booking.id,
      number: booking.number,
      customerName: booking.customerName,
      eventDate: booking.eventDate || null,
      location: booking.hall || null,
      departments: booking.departments,
      rollup: preparation?.rollup ?? emptyRollup(),
      detailHref: booking.detailHref,
      bookingStatus: booking.status,
      supportsPreparation: booking.source === "service" || booking.source === "kosha",
    };
  });
}

/**
 * Lightweight per-booking rollup for the main page cards, computed in batch
 * reads (all live reservations + the bookings) so availability stays real without
 * a query per booking. Every non-cancelled, non-archived Kosha booking gets a
 * card even before stock is assigned. Assets are counted in the detail view.
 */
export async function listPreparationCards(executor: Executor = db): Promise<PreparationCard[]> {
  const reservations = (
    await executor.execute(sql`
      SELECT r.source_type, r.source_id, r.product_id, r.variant_id, r.quantity::text AS quantity, r.status AS reservation_status,
             coalesce(p.name_ar, p.name) AS name, p.category, p.stock::text AS stock
      FROM stock_reservations r
      JOIN products p ON p.id = r.product_id
      WHERE r.status <> 'released' AND r.source_type IN ('service_order', 'kosha_booking')
    `)
  ).rows as any[];

  // Total live reserved per product (across all bookings) for the availability math.
  const totalReservedByProduct = new Map<number, number>();
  const stockByProduct = new Map<number, number>();
  for (const row of reservations) {
    const pid = Number(row.product_id);
    totalReservedByProduct.set(pid, (totalReservedByProduct.get(pid) ?? 0) + num(row.quantity));
    stockByProduct.set(pid, num(row.stock));
  }

  const byBooking = new Map<string, PreparationItem[]>();
  const departmentsByBooking = new Map<string, Set<string>>();
  for (const row of reservations) {
    const source = row.source_type === "kosha_booking" ? "kosha" : "service";
    const bookingKey = `${source}:${Number(row.source_id)}`;
    const pid = Number(row.product_id);
    const required = num(row.quantity);
    const totalStock = stockByProduct.get(pid) ?? 0;
    const reservedByOthers = round2((totalReservedByProduct.get(pid) ?? 0) - required);
    const available = Math.max(0, round2(totalStock - reservedByOthers));
    const status = computeStatus({ required, available, totalStock, reservationStatus: String(row.reservation_status ?? ""), prepStatus: null });
    const dept = classifyDepartment(row.category, row.name);
    if (!byBooking.has(bookingKey)) byBooking.set(bookingKey, []);
    byBooking.get(bookingKey)!.push({ status } as PreparationItem);
    if (!departmentsByBooking.has(bookingKey)) departmentsByBooking.set(bookingKey, new Set());
    departmentsByBooking.get(bookingKey)!.add(dept);
  }

  const serviceIds: number[] = [];
  for (const key of byBooking.keys()) {
    const [source, idStr] = key.split(":");
    if (source === "service") serviceIds.push(Number(idStr));
  }
  const serviceReservationFilter = serviceIds.length
    ? sql`id IN (${sql.join(serviceIds.map((i) => sql`${i}`), sql`,`)})`
    : sql`false`;
  const [serviceRows, koshaRows] = await Promise.all([
    executor.execute(sql`
      SELECT id, coalesce(tracking_code, 'SRV-'||id) AS number, customer_name, event_date, event_location,
             status, archived_at, custom_fields AS details
      FROM service_orders
      WHERE archived_at IS NULL AND coalesce(status, '') NOT IN ('cancelled', 'canceled', 'ملغي', 'ملغى')
        AND (${serviceReservationFilter} OR CASE
          WHEN jsonb_typeof(custom_fields->'bookingOperations'->'manualPrepItems') = 'array'
          THEN jsonb_array_length(custom_fields->'bookingOperations'->'manualPrepItems') > 0
          ELSE false END)
    `),
    executor.execute(sql`
      SELECT id, coalesce(tracking_code, 'KOSHA-'||id) AS number, customer_name, event_date, status, archived_at,
             booking_details AS details
      FROM kosha_bookings
      WHERE archived_at IS NULL AND coalesce(status, '') NOT IN ('cancelled', 'canceled', 'ملغي', 'ملغى')
    `),
  ]);
  const infoByKey = new Map<string, any>();
  for (const row of (serviceRows.rows ?? []) as any[]) {
    if (row.archived_at || ["cancelled", "canceled", "ملغي", "ملغى"].includes(String(row.status ?? ""))) continue;
    const key = `service:${Number(row.id)}`;
    infoByKey.set(key, row);
    if (!byBooking.has(key)) byBooking.set(key, []);
    if (!departmentsByBooking.has(key)) departmentsByBooking.set(key, new Set());
  }
  for (const row of (koshaRows.rows ?? []) as any[]) {
    if (row.archived_at || ["cancelled", "canceled", "ملغي", "ملغى"].includes(String(row.status ?? ""))) continue;
    const key = `kosha:${Number(row.id)}`;
    infoByKey.set(key, row);
    if (!byBooking.has(key)) byBooking.set(key, []);
    if (!departmentsByBooking.has(key)) departmentsByBooking.set(key, new Set());
    departmentsByBooking.get(key)!.add("kosha");
  }

  for (const [key, row] of infoByKey) {
    const operations = row.details?.bookingOperations ?? {};
    const manualItems = Array.isArray(operations.manualPrepItems) ? operations.manualPrepItems : [];
    for (const item of manualItems) {
      const department = String(item?.department || "other");
      departmentsByBooking.get(key)!.add(department);
      if (item?.infoOnly) continue;
      const saved = operations.productMeta?.[`manual:${String(item?.id ?? "")}`]?.prep?.status;
      const status = ["ready", "completed", "shortage", "needs_purchase"].includes(String(saved)) ? String(saved) : "preparing";
      byBooking.get(key)!.push({ status } as PreparationItem);
    }
  }

  const cards: PreparationCard[] = [];
  for (const [key, items] of byBooking) {
    const [source, idStr] = key.split(":");
    const info = infoByKey.get(key);
    if (!info) continue;
    cards.push({
      source: source as PreparationSource,
      id: Number(idStr),
      number: String(info.number ?? ""),
      customerName: String(info.customer_name ?? ""),
      eventDate: info.event_date ? String(info.event_date) : null,
      location: info.event_location ? String(info.event_location) : null,
      departments: [...(departmentsByBooking.get(key) ?? [])],
      rollup: rollupOf(items),
    });
  }
  cards.sort((a, b) => String(a.eventDate ?? "9999").localeCompare(String(b.eventDate ?? "9999")));
  return cards;
}
