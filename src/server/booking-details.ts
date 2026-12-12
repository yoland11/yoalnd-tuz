/**
 * Smart booking details: components, kosha templates, design specifications,
 * versioned PDF agreements with customer approval, and execution documentation.
 *
 * Served under /api/admin/booking-operations/:source/:id/{components|design|
 * agreements|execution} and /api/admin/booking-templates. The booking itself,
 * its reservations, preparation and money stay in the existing modules:
 * - asset reservation goes through the existing booking asset action (date-aware,
 *   transactional, quantity is set — not added — so a retry never double-books);
 * - the preparation checklist goes through the existing token-protected
 *   preparation items;
 * - agreement money is read from the booking's canonical totals at snapshot
 *   time; this module never writes invoices, payments or booking totals.
 */
import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { shortBookingNumber } from "@/lib/booking-number";
import { customerProductLine } from "@/lib/booking-product-lines";
import { bookingEventTypeLabel, readBookingEventType } from "@/lib/booking-event-types";
import {
  AGREEMENT_DOC_TYPES,
  DESIGN_IMAGE_KINDS,
  DESIGN_SPEC_FIELDS,
  amount,
  cents,
  componentTotals,
  customerComponents,
  isAgreementDocType,
  isServiceGroup,
  type AgreementDocType,
  type ComponentSnapshot,
} from "@/lib/booking-details";
import { safeServerError } from "@/server/safe-server-log";
import { createApiErrorPayload, makeRequestId, mapWriteError, type ApiErrorCode } from "@/server/write-safety";

type Row = Record<string, any>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;
const rows = <T = Row>(result: any): T[] => (result?.rows ?? []) as T[];
const first = <T = Row>(result: any): T | undefined => rows<T>(result)[0];

export type BookingDetailsUser = { id: number; name: string };
export type BookingDetailsReference = {
  source: "kosha" | "service";
  entityType: string;
  id: number;
  row: Row;
  details: Row;
  operations: Row;
  eventDate: string | null;
};
export type BookingDetailsDeps = {
  can: (...permissions: string[]) => boolean;
  /** Existing booking asset action in "reserve" mode; returns the HTTP outcome. */
  reserveAsset: (productId: number, quantity: number) => Promise<{ ok: boolean; status: number; message: string }>;
  /** Existing token-protected preparation items, appended under the booking row lock. */
  appendPreparation: (token: string, items: Array<{ name: string; quantity: number; note: string | null; department: string }>) => Promise<{ added: boolean }>;
  /** Date-aware availability for products in this booking's period (existing catalog logic). */
  availability: (productIds: number[]) => Promise<Map<number, { available: number; reserved: number; isAsset: boolean; trackingMode: string }>>;
  /** Existing asset rows of the booking (prepared, checked out, returned…). */
  operationalAssets: () => Promise<Row[]>;
  /** Lines of the booking's products tab (catalog and manual), with their notes. */
  bookingProducts?: () => Promise<Row[]>;
  timeline: (type: string, title: string, body?: string, metadata?: Record<string, unknown>) => Promise<unknown>;
};

export class BookingDetailsError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: ApiErrorCode, readonly fieldErrors?: Record<string, string>) {
    super(message);
  }
}

const text = (value: unknown, max = 1000) => {
  const clean = String(value ?? "").trim();
  return clean ? clean.slice(0, max) : null;
};
const positiveId = (value: unknown) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};
const money = (value: unknown, field: string) => {
  const value_ = cents(value);
  if (value_ < 0 || value_ > 99_999_999_999) throw new BookingDetailsError("مبلغ غير صالح", 422, "VALIDATION_ERROR", { [field]: "مبلغ غير صالح" });
  return amount(value_);
};
const quantityOf = (value: unknown) => {
  const number = Math.round(Number(value) * 100) / 100;
  if (!(number > 0 && number <= 100000)) throw new BookingDetailsError("العدد يجب أن يكون أكبر من صفر", 422, "VALIDATION_ERROR", { quantity: "أكبر من صفر" });
  return number;
};
const safeUrl = (value: unknown) => {
  const url = String(value ?? "").trim();
  return /^(https?:\/\/|\/)/i.test(url) && url.length <= 2000 ? url : null;
};
/** A product's first image through the public media route (stored values can be data URLs or private-bucket paths). */
const productImageRoute = (productId: unknown, stored: unknown, updatedAt: unknown) => {
  if (typeof stored !== "string" || !stored.trim()) return null;
  const version = updatedAt instanceof Date ? String(updatedAt.getTime()) : String(updatedAt ?? "").replace(/[^0-9a-z]/gi, "").slice(0, 24);
  return `/api/media/product/${Number(productId)}/0${version ? `?v=${encodeURIComponent(version)}` : ""}`;
};
const urlList = (value: unknown, max = 30) => (Array.isArray(value) ? value.map(safeUrl).filter((url): url is string => Boolean(url)).slice(0, max) : []);
const isUndefinedTable = (error: unknown) => {
  const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return value?.code === "42P01" || value?.cause?.code === "42P01";
};

// ------------------------------------------------------------------ booking

/** The booking as printed on documents, from its canonical row (never the browser). */
async function bookingInfo(reference: BookingDetailsReference) {
  const row = reference.row;
  const kosha = reference.source === "kosha";
  const details = (kosha ? row.bookingDetails : row.customFields) ?? {};
  const pricing = (details.pricing ?? {}) as Row;
  const staffId = kosha ? row.assignedStaffId : details.assignedStaffId ?? reference.operations?.staffAssignment?.staffId;
  const staff = staffId ? first(await db.execute(sql`SELECT COALESCE(NULLIF(full_name, ''), username) AS name FROM staff WHERE id = ${Number(staffId)}`)) : undefined;
  const total = cents(kosha ? row.totalAmount : row.totalAmount);
  const discount = cents(pricing.discountAmount ?? row.discountAmount ?? 0);
  const eventType = readBookingEventType(reference.source, row);
  return {
    source: reference.source,
    id: reference.id,
    number: shortBookingNumber(reference.source, reference.id, row.trackingCode) || `${kosha ? "KB" : "B"}-${reference.id}`,
    contractNumber: text(details.contractNumber, 80),
    customerName: String(row.customerName ?? ""),
    phone: String(row.phone ?? ""),
    eventType: eventType ? bookingEventTypeLabel(eventType, eventType) : null,
    eventDate: row.eventDate ? String(row.eventDate).slice(0, 10) : null,
    eventTime: kosha ? row.eventTime ?? null : details.eventTime ?? null,
    venue: kosha ? row.hallLocation || [row.province, row.area].filter(Boolean).join(" / ") || null : details.hallName ?? row.eventLocation ?? null,
    bookingDate: row.createdAt ? new Date(row.createdAt).toISOString().slice(0, 10) : null,
    responsibleEmployee: staff?.name ?? null,
    finance: {
      // The booking's own reconciled totals: approved payments only.
      subtotal: amount(total + discount),
      additionalServices: amount(kosha ? cents(row.productsTotal) : 0),
      discount: amount(discount),
      finalPrice: amount(total),
      confirmedPayments: amount(cents(kosha ? row.paidAmount : row.depositAmount)),
      remaining: amount(cents(row.remainingAmount)),
    },
  };
}

// --------------------------------------------------------------- components

function serializeComponent(row: Row, withCosts: boolean) {
  const base: ComponentSnapshot & { id: number; templateId: number | null; attachments: unknown[]; sortOrder: number; createdByName: string | null; createdAt: string } = {
    id: Number(row.id),
    serviceGroup: String(row.service_group),
    kind: row.kind === "catalog" ? "catalog" : "manual",
    productId: row.product_id == null ? null : Number(row.product_id),
    templateId: row.template_id == null ? null : Number(row.template_id),
    name: String(row.name),
    code: row.code ?? null,
    imageUrl: row.image_url ?? null,
    category: row.category ?? null,
    color: row.color ?? null,
    size: row.size ?? null,
    quantity: Number(row.quantity),
    unitPrice: amount(cents(row.unit_price)),
    specs: row.specs ?? null,
    customerNote: row.customer_note ?? null,
    internalNote: row.internal_note ?? null,
    attachments: Array.isArray(row.attachments) ? row.attachments : [],
    showInCustomerPdf: row.show_in_customer_pdf !== false,
    showPriceInPdf: row.show_price_in_pdf === true,
    sortOrder: Number(row.sort_order ?? 0),
    createdByName: row.created_by_name ?? null,
    createdAt: row.created_at,
  };
  return withCosts ? { ...base, unitCost: amount(cents(row.unit_cost)) } : base;
}

async function componentRows(executor: Executor, reference: BookingDetailsReference) {
  return rows(await executor.execute(sql`
    SELECT * FROM booking_components WHERE booking_source = ${reference.source} AND booking_id = ${reference.id}
    ORDER BY service_group, sort_order, id
  `));
}

type ComponentInput = ReturnType<typeof parseComponent>;
function parseComponent(raw: Row, partial = false) {
  const fieldErrors: Record<string, string> = {};
  const name = text(raw.name, 300);
  // A catalog piece takes its name from the product; a manual piece needs one.
  if (!partial && !name && !positiveId(raw.productId)) fieldErrors.name = "اسم القطعة مطلوب";
  const serviceGroup = raw.serviceGroup === undefined ? null : String(raw.serviceGroup);
  if (serviceGroup !== null && !isServiceGroup(serviceGroup)) fieldErrors.serviceGroup = "اختر الخدمة";
  if (Object.keys(fieldErrors).length) throw new BookingDetailsError("تحقق من بيانات القطعة", 422, "VALIDATION_ERROR", fieldErrors);
  return {
    serviceGroup: serviceGroup as ComponentSnapshot["serviceGroup"] | null,
    productId: raw.productId === undefined ? undefined : positiveId(raw.productId),
    name,
    code: raw.code === undefined ? undefined : text(raw.code, 80),
    imageUrl: raw.imageUrl === undefined ? undefined : safeUrl(raw.imageUrl),
    category: raw.category === undefined ? undefined : text(raw.category, 120),
    color: raw.color === undefined ? undefined : text(raw.color, 120),
    size: raw.size === undefined ? undefined : text(raw.size, 120),
    quantity: raw.quantity === undefined ? undefined : quantityOf(raw.quantity),
    unitPrice: raw.unitPrice === undefined ? undefined : money(raw.unitPrice, "unitPrice"),
    unitCost: raw.unitCost === undefined ? undefined : money(raw.unitCost, "unitCost"),
    specs: raw.specs === undefined ? undefined : text(raw.specs, 2000),
    customerNote: raw.customerNote === undefined ? undefined : text(raw.customerNote, 2000),
    internalNote: raw.internalNote === undefined ? undefined : text(raw.internalNote, 2000),
    attachments: raw.attachments === undefined ? undefined : urlList(raw.attachments, 10).map((url) => ({ url })),
    showInCustomerPdf: typeof raw.showInCustomerPdf === "boolean" ? raw.showInCustomerPdf : undefined,
    showPriceInPdf: typeof raw.showPriceInPdf === "boolean" ? raw.showPriceInPdf : undefined,
  };
}

/** Catalog pieces take their name, code, image and category from the product itself. */
async function productSnapshot(executor: Executor, productId: number) {
  const product = first(await executor.execute(sql`
    SELECT id, COALESCE(NULLIF(name_ar, ''), name) AS name, barcode, category, images, colors, price, cost_price, updated_at FROM products WHERE id = ${productId}
  `));
  if (!product) throw new BookingDetailsError("القطعة غير موجودة في المخزون", 404, "NOT_FOUND", { productId: "غير موجودة" });
  const images = Array.isArray(product.images) ? product.images : [];
  const colors = Array.isArray(product.colors) ? product.colors.map((color: any) => (typeof color === "string" ? color : color?.name)).filter(Boolean) : [];
  return { name: String(product.name), code: product.barcode ?? null, imageUrl: productImageRoute(product.id, images[0], product.updated_at), category: product.category ?? null, color: colors[0] ?? null, unitPrice: amount(cents(product.price)), unitCost: amount(cents(product.cost_price)) };
}

async function insertComponent(tx: Tx, reference: BookingDetailsReference, user: BookingDetailsUser, input: ComponentInput & { templateId?: number | null; requestKey?: string | null }, sortOrder: number) {
  const fromProduct = input.productId ? await productSnapshot(tx, input.productId) : null;
  const row = first(await tx.execute(sql`
    INSERT INTO booking_components (
      booking_source, booking_id, service_group, kind, product_id, template_id, name, code, image_url, category, color, size,
      quantity, unit_price, unit_cost, specs, customer_note, internal_note, attachments, show_in_customer_pdf, show_price_in_pdf,
      sort_order, request_key, created_by, created_by_name
    ) VALUES (
      ${reference.source}, ${reference.id}, ${input.serviceGroup ?? "kosha"}, ${input.productId ? "catalog" : "manual"}, ${input.productId ?? null}, ${input.templateId ?? null},
      ${input.name ?? fromProduct?.name ?? "قطعة"}, ${input.code ?? fromProduct?.code ?? null}, ${input.imageUrl ?? fromProduct?.imageUrl ?? null},
      ${input.category ?? fromProduct?.category ?? null}, ${input.color ?? fromProduct?.color ?? null}, ${input.size ?? null},
      ${input.quantity ?? 1}, ${input.unitPrice ?? fromProduct?.unitPrice ?? "0.00"}, ${input.unitCost ?? fromProduct?.unitCost ?? "0.00"},
      ${input.specs ?? null}, ${input.customerNote ?? null}, ${input.internalNote ?? null}, ${JSON.stringify(input.attachments ?? [])}::jsonb,
      ${input.showInCustomerPdf ?? true}, ${input.showPriceInPdf ?? false}, ${sortOrder}, ${input.requestKey ?? null}, ${user.id}, ${user.name}
    ) RETURNING id
  `));
  return Number(row!.id);
}

async function lockBooking(tx: Tx, reference: BookingDetailsReference) {
  const locked = first(await tx.execute(reference.source === "kosha"
    ? sql`SELECT id FROM kosha_bookings WHERE id = ${reference.id} AND archived_at IS NULL FOR UPDATE`
    : sql`SELECT id FROM service_orders WHERE id = ${reference.id} AND archived_at IS NULL FOR UPDATE`));
  if (!locked) throw new BookingDetailsError("الحجز غير موجود", 404, "NOT_FOUND");
}

const componentKeyOf = (row: { product_id?: unknown; productId?: unknown; name?: unknown; code?: unknown; service_group?: unknown; serviceGroup?: unknown }) => {
  const productId = row.product_id ?? row.productId;
  return productId ? `p:${productId}` : `m:${row.service_group ?? row.serviceGroup}:${String(row.name ?? "").trim().toLowerCase()}:${String(row.code ?? "").trim().toLowerCase()}`;
};

/**
 * Adds several components in one transaction. A retried request (same key)
 * creates nothing new; with `skipDuplicates` a piece already in the booking
 * (same product, or same name + code) is reported instead of added twice.
 */
async function addComponents(reference: BookingDetailsReference, user: BookingDetailsUser, items: Array<ComponentInput & { templateId?: number | null }>, options: { requestKey: string; skipDuplicates: boolean; replaceTemplate?: boolean }) {
  return db.transaction(async (tx) => {
    await lockBooking(tx, reference);
    const already = first(await tx.execute(sql`SELECT count(*)::int AS n FROM booking_components WHERE request_key LIKE ${`${options.requestKey}:%`}`));
    if (Number(already?.n ?? 0) > 0) return { added: 0, skipped: [] as string[], duplicate: true, removed: 0 };
    let removed = 0;
    if (options.replaceTemplate) {
      const result = await tx.execute(sql`DELETE FROM booking_components WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} AND template_id IS NOT NULL RETURNING id`);
      removed = rows(result).length;
    }
    const existing = await componentRows(tx, reference);
    const keys = new Set(existing.map(componentKeyOf));
    const order = new Map<string, number>();
    for (const row of existing) order.set(row.service_group, Math.max(order.get(row.service_group) ?? 0, Number(row.sort_order)));
    const skipped: string[] = [];
    let added = 0;
    for (const [index, item] of items.entries()) {
      const key = componentKeyOf({ productId: item.productId, name: item.name, code: item.code, serviceGroup: item.serviceGroup ?? "kosha" });
      if (options.skipDuplicates && keys.has(key)) {
        skipped.push(item.name ?? `#${index + 1}`);
        continue;
      }
      const group = item.serviceGroup ?? "kosha";
      const next = (order.get(group) ?? 0) + 10;
      order.set(group, next);
      await insertComponent(tx, reference, user, { ...item, requestKey: `${options.requestKey}:${index}` }, next);
      keys.add(key);
      added += 1;
    }
    return { added, skipped, duplicate: false, removed };
  });
}

async function listComponents(reference: BookingDetailsReference, deps: BookingDetailsDeps) {
  const withCosts = deps.can("booking_costs_view", "booking_finance_view");
  const list = (await componentRows(db, reference)).map((row) => serializeComponent(row, withCosts));
  const productIds = [...new Set(list.map((component) => component.productId).filter((id): id is number => Boolean(id)))];
  const availability = productIds.length ? await deps.availability(productIds) : new Map();
  const requested = new Map<number, number>();
  for (const component of list) if (component.productId) requested.set(component.productId, (requested.get(component.productId) ?? 0) + component.quantity);
  const reservedAssets = new Map((await deps.operationalAssets()).map((asset) => [Number(asset.productId), Number(asset.quantity ?? 0)]));
  return {
    components: list.map((component) => {
      if (!component.productId) return { ...component, stock: null };
      const info = availability.get(component.productId);
      const need = requested.get(component.productId) ?? component.quantity;
      const reservedHere = reservedAssets.get(component.productId) ?? 0;
      // "available" already excludes this booking; what is reserved here counts towards the need.
      const status = !info ? "unknown" : info.available + reservedHere >= need ? (reservedHere >= need ? "reserved" : "available") : "short";
      return { ...component, stock: info ? { available: info.available, reservedHere, isAsset: info.isAsset, trackingMode: info.trackingMode, status } : null };
    }),
    totals: { ...componentTotals(list.map((component) => ({ quantity: component.quantity, unitPrice: component.unitPrice, unitCost: (component as Row).unitCost }))), ...(withCosts ? {} : { cost: undefined, margin: undefined }) },
    canSeeCosts: withCosts,
    canEdit: deps.can("booking_components_manage", "booking_products_manage"),
  };
}

// ------------------------------------------------------------------- design

async function readDesign(reference: BookingDetailsReference) {
  const row = first(await db.execute(sql`SELECT * FROM booking_design_specs WHERE booking_source = ${reference.source} AND booking_id = ${reference.id}`));
  return {
    specs: (row?.specs ?? {}) as Record<string, string>,
    images: (row?.images ?? {}) as Record<string, string[]>,
    updatedByName: row?.updated_by_name ?? null,
    updatedAt: row?.updated_at ?? null,
  };
}

function parseDesign(raw: Row) {
  const specs: Record<string, string> = {};
  for (const field of DESIGN_SPEC_FIELDS) {
    const value = text(raw?.specs?.[field.key], field.kind === "textarea" ? 3000 : 200);
    if (value) specs[field.key] = value;
  }
  const images: Record<string, string[]> = {};
  for (const kind of DESIGN_IMAGE_KINDS) images[kind.key] = urlList(raw?.images?.[kind.key], kind.key === "main" ? 6 : 30);
  return { specs, images };
}

// --------------------------------------------------------------- agreements

const DEFAULT_TERMS = [
  "تُعتمد التفاصيل والمواصفات والكميات الواردة في هذه النسخة فقط، وأي تعديل بعد الاعتماد يحتاج نسخة جديدة وموافقة جديدة.",
  "الصور المرجعية للاستئناس، والتصميم المعتمد هو المرجع في التنفيذ.",
  "يُلتزم بموعد التركيب والتسليم المذكور، ويتحمل الزبون أي تأخير ناتج عن عدم جاهزية القاعة.",
  "الدفعات المؤكدة هي المسجلة والمعتمدة في حسابات المجموعة.",
];
export const AGREEMENT_DEFAULT_TERMS = DEFAULT_TERMS;

/**
 * What the customer's comprehensive booking invoice prints, read-only: the components shown to
 * the customer (no costs, no internal notes, prices only where allowed), the approved design
 * without the internal installation instructions, and the terms of the latest approved customer
 * agreement (the default terms otherwise). Money never comes from here.
 */
export async function bookingInvoiceDetails(source: "kosha" | "service", id: number) {
  const reference = { source, id } as BookingDetailsReference;
  const all = (await componentRows(db, reference)).map((row) => serializeComponent(row, false));
  const components = customerComponents(all as ComponentSnapshot[]).map((component) => ({
    serviceGroup: component.serviceGroup,
    name: component.name,
    code: component.code ?? null,
    category: component.category ?? null,
    color: component.color ?? null,
    size: component.size ?? null,
    quantity: Number(component.quantity) || 0,
    unitPrice: component.unitPrice || null,
    specs: component.specs ?? null,
    customerNote: component.customerNote ?? null,
  }));
  const design = await readDesign(reference);
  const designSpecs = DESIGN_SPEC_FIELDS.filter((field) => field.key !== "installationInstructions" && String(design.specs[field.key] ?? "").trim())
    .map((field) => ({ key: field.key, label: field.label, kind: field.kind, value: String(design.specs[field.key]).trim() }));
  const agreement = first(await db.execute(sql`
    SELECT snapshot->'terms' AS terms FROM booking_agreements
    WHERE booking_source = ${source} AND booking_id = ${id} AND doc_type = 'customer' AND status = 'approved'
    ORDER BY version_no DESC LIMIT 1
  `));
  const approvedTerms = Array.isArray(agreement?.terms) ? agreement.terms.map((term: unknown) => String(term ?? "").trim()).filter(Boolean) : [];
  return { components, designSpecs, terms: approvedTerms.length ? approvedTerms : [...DEFAULT_TERMS] };
}

/**
 * A stable fingerprint of what the customer agrees to (no costs, no internal notes).
 * Version 2 also covers the products tab. Versions saved before it are compared
 * with the version-1 view, so an approval made then is not reported as changed.
 */
const FINGERPRINT_VERSION = 2;
function customerFingerprint(snapshot: Row, version: number = FINGERPRINT_VERSION) {
  const view = {
    components: (snapshot.components ?? []).map((component: Row) => [component.productId, component.name, component.code, component.color, component.size, Number(component.quantity), component.specs, component.customerNote, component.unitPrice]),
    specs: snapshot.design?.specs ?? {},
    mainImages: snapshot.design?.images?.main ?? [],
    finance: snapshot.booking?.finance ? [snapshot.booking.finance.finalPrice, snapshot.booking.finance.discount] : [],
  };
  const versioned = version >= 2
    ? { ...view, products: (snapshot.products ?? []).map((product: Row) => [product.name, product.variant, Number(product.quantity), product.customerNote, Boolean(product.manual)]) }
    : view;
  return createHash("sha256").update(JSON.stringify(versioned)).digest("hex");
}

/** Does the live booking still match what this customer version showed? */
function matchesCustomerVersion(current: Row, saved: Row | null | undefined) {
  if (!saved?.fingerprint) return false;
  return customerFingerprint(current, Number(saved.fingerprintVersion) >= 2 ? 2 : 1) === saved.fingerprint;
}

/** The products tab as agreement rows: customer copies never carry internal notes. */
async function agreementProducts(deps: BookingDetailsDeps, docType: AgreementDocType) {
  const lines = deps.bookingProducts ? await deps.bookingProducts() : [];
  return lines.filter((line) => line?.status !== "released").map((line) => {
    const view = customerProductLine(line as any);
    return docType === "customer" ? view : { ...view, internalNote: line.internalNote ?? null, code: line.barcode ?? null };
  });
}

async function buildSnapshot(reference: BookingDetailsReference, docType: AgreementDocType, deps: BookingDetailsDeps, options: { terms: string[]; installationDetails: string | null }) {
  const booking = await bookingInfo(reference);
  const design = await readDesign(reference);
  const all = (await componentRows(db, reference)).map((row) => serializeComponent(row, true));
  const canSeeCosts = deps.can("booking_costs_view", "booking_finance_view");
  const products = await agreementProducts(deps, docType);
  if (docType === "customer") {
    const components = customerComponents(all as ComponentSnapshot[]);
    const snapshot = {
      docType, booking, components, products, terms: options.terms, installationDetails: options.installationDetails,
      design: { specs: design.specs, images: { main: design.images.main ?? [], references: design.images.references ?? [] } },
      totals: { quantity: componentTotals(components).quantity },
      generatedAt: new Date().toISOString(),
    };
    return { ...snapshot, fingerprintVersion: FINGERPRINT_VERSION, fingerprint: customerFingerprint(snapshot) };
  }
  const assets = await deps.operationalAssets();
  const byProduct = new Map(assets.map((asset) => [Number(asset.productId), asset]));
  const transport = reference.source === "kosha"
    ? first(await db.execute(sql`
        SELECT v.name AS vehicle, v.plate_number AS plate, COALESCE(NULLIF(d.full_name, ''), d.username) AS driver
        FROM kosha_bookings b LEFT JOIN fleet_vehicles v ON v.id = b.transportation_vehicle_id LEFT JOIN staff d ON d.id = b.transportation_driver_id
        WHERE b.id = ${reference.id}`).catch(() => ({ rows: [] })))
    : undefined;
  const crew = reference.operations?.staffAssignment ?? reference.operations?.assignedStaff ?? null;
  const components = all.map((component) => {
    const asset = component.productId ? byProduct.get(component.productId) : undefined;
    return {
      ...component,
      ...(canSeeCosts ? {} : { unitCost: undefined, unitPrice: "" }),
      operational: asset ? {
        prepared: Number(asset.prepared ?? 0), loaded: Number(asset.checkedOutTotal ?? 0), returned: Number(asset.returnedTotal ?? asset.returned ?? 0),
        damaged: Number(asset.damaged ?? 0), missing: Number(asset.missing ?? 0),
      } : null,
    };
  });
  return {
    docType, booking: canSeeCosts ? booking : { ...booking, finance: undefined }, components, products, design,
    installationDetails: options.installationDetails,
    transport: transport ? { vehicle: [transport.vehicle, transport.plate].filter(Boolean).join(" · ") || null, driver: transport.driver ?? null } : null,
    crew,
    totals: { quantity: componentTotals(components).quantity },
    generatedAt: new Date().toISOString(),
  };
}

function serializeAgreement(row: Row, canSeeSignature: boolean) {
  return {
    id: Number(row.id), docType: String(row.doc_type), versionNo: Number(row.version_no), status: String(row.status), reason: row.reason ?? null,
    fileUrl: row.file_url ?? null, fileName: row.file_name ?? null, fileChecksum: row.file_checksum ?? null, fileSize: row.file_size == null ? null : Number(row.file_size),
    signedFileUrl: row.signed_file_url ?? null, signedChecksum: row.signed_checksum ?? null,
    signerName: row.signer_name ?? null, signatureUrl: canSeeSignature ? row.signature_url ?? null : null,
    approvedAt: row.approved_at ?? null, approvedByName: row.approved_by_name ?? null,
    createdByName: row.created_by_name ?? null, createdAt: row.created_at,
  };
}

async function listAgreements(reference: BookingDetailsReference, deps: BookingDetailsDeps) {
  const all = rows(await db.execute(sql`SELECT * FROM booking_agreements WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} ORDER BY doc_type, version_no DESC`));
  const canSeeSignature = deps.can("booking_signatures_view", "booking_agreements_approve");
  // Has anything the customer agreed to changed since the last approval?
  const approved = all.find((row) => row.doc_type === "customer" && row.status === "approved");
  let changedSinceApproval = false;
  if (approved) {
    const current = await buildSnapshot(reference, "customer", deps, { terms: [], installationDetails: null });
    changedSinceApproval = !matchesCustomerVersion(current as Row, approved.snapshot);
  }
  return {
    agreements: all.map((row) => serializeAgreement(row, canSeeSignature)),
    changedSinceApproval,
    defaultTerms: DEFAULT_TERMS,
    can: {
      generate: deps.can("booking_agreements_manage"),
      approve: deps.can("booking_agreements_approve"),
      seeSignatures: canSeeSignature,
      seeCosts: deps.can("booking_costs_view", "booking_finance_view"),
    },
  };
}

async function createAgreement(reference: BookingDetailsReference, user: BookingDetailsUser, raw: Row, deps: BookingDetailsDeps) {
  if (!deps.can("booking_agreements_manage")) throw new BookingDetailsError("لا تملك صلاحية إنشاء ملفات الاتفاق", 403, "PERMISSION_DENIED");
  const docType = raw.docType;
  if (!isAgreementDocType(docType)) throw new BookingDetailsError("نوع الملف غير معروف", 422, "VALIDATION_ERROR");
  const terms = Array.isArray(raw.terms) ? raw.terms.map((term: unknown) => text(term, 600)).filter(Boolean).slice(0, 20) as string[] : DEFAULT_TERMS;
  const snapshot = await buildSnapshot(reference, docType, deps, { terms, installationDetails: text(raw.installationDetails, 2000) });
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(84211, hashtext(${`${reference.source}:${reference.id}:${docType}`}))`);
    const last = first(await tx.execute(sql`SELECT max(version_no)::int AS n FROM booking_agreements WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} AND doc_type = ${docType}`));
    const versionNo = Number(last?.n ?? 0) + 1;
    const status = docType === "customer" ? "awaiting_approval" : "issued";
    // Only the newest customer version can be signed; older pending ones step aside (approved ones stay as history).
    if (docType === "customer")
      await tx.execute(sql`UPDATE booking_agreements SET status = 'superseded' WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} AND doc_type = 'customer' AND status IN ('awaiting_approval', 'draft')`);
    const row = first(await tx.execute(sql`
      INSERT INTO booking_agreements (booking_source, booking_id, doc_type, version_no, status, reason, snapshot, created_by, created_by_name)
      VALUES (${reference.source}, ${reference.id}, ${docType}, ${versionNo}, ${status}, ${text(raw.reason, 500)}, ${JSON.stringify(snapshot)}::jsonb, ${user.id}, ${user.name})
      RETURNING *
    `));
    return row!;
  });
  await deps.timeline("booking_agreement_created", `إنشاء ${AGREEMENT_DOC_TYPES.find((type) => type.key === docType)?.label} V${String(result.version_no).padStart(2, "0")}`, text(raw.reason, 500) ?? undefined, { agreementId: Number(result.id), docType });
  return { agreement: serializeAgreement(result, false), snapshot };
}

async function readAgreement(reference: BookingDetailsReference, agreementId: number) {
  const row = first(await db.execute(sql`SELECT * FROM booking_agreements WHERE id = ${agreementId} AND booking_source = ${reference.source} AND booking_id = ${reference.id}`));
  if (!row) throw new BookingDetailsError("النسخة غير موجودة", 404, "NOT_FOUND");
  return row;
}

/** The PDF file of a version is written once; an existing file is never replaced. */
async function attachFile(reference: BookingDetailsReference, agreementId: number, raw: Row, deps: BookingDetailsDeps, signed = false) {
  if (!deps.can("booking_agreements_manage", "booking_agreements_approve")) throw new BookingDetailsError("لا تملك صلاحية حفظ ملفات الاتفاق", 403, "PERMISSION_DENIED");
  const fileUrl = safeUrl(raw.fileUrl);
  const checksum = text(raw.checksum, 128);
  if (!fileUrl || !checksum || !/^[a-f0-9]{32,128}$/i.test(checksum)) throw new BookingDetailsError("ملف PDF أو بصمته غير صالحة", 422, "VALIDATION_ERROR");
  const size = Number(raw.size);
  const updated = first(await db.execute(signed
    ? sql`UPDATE booking_agreements SET signed_file_url = ${fileUrl}, signed_checksum = ${checksum} WHERE id = ${agreementId} AND booking_source = ${reference.source} AND booking_id = ${reference.id} AND status = 'approved' AND signed_file_url IS NULL RETURNING *`
    : sql`UPDATE booking_agreements SET file_url = ${fileUrl}, file_name = ${text(raw.fileName, 200)}, file_checksum = ${checksum}, file_size = ${Number.isFinite(size) ? Math.round(size) : null} WHERE id = ${agreementId} AND booking_source = ${reference.source} AND booking_id = ${reference.id} AND file_url IS NULL RETURNING *`));
  if (!updated) {
    const row = await readAgreement(reference, agreementId);
    const same = signed ? row.signed_checksum === checksum : row.file_checksum === checksum;
    if (same) return row; // the same upload retried
    throw new BookingDetailsError("هذه النسخة محفوظة مسبقاً ولا يمكن استبدال ملفها؛ أنشئ نسخة جديدة", 409, "CONFLICT");
  }
  return updated;
}

async function approveAgreement(reference: BookingDetailsReference, agreementId: number, user: BookingDetailsUser, raw: Row, deps: BookingDetailsDeps) {
  if (!deps.can("booking_agreements_approve")) throw new BookingDetailsError("لا تملك صلاحية اعتماد الاتفاق", 403, "PERMISSION_DENIED");
  if (raw.confirm !== true) throw new BookingDetailsError("يجب تأكيد موافقة الزبون صراحة", 422, "VALIDATION_ERROR", { confirm: "مطلوب" });
  const signerName = text(raw.signerName, 200);
  const signatureUrl = safeUrl(raw.signatureUrl);
  if (!signerName) throw new BookingDetailsError("اكتب اسم الزبون الموقّع", 422, "VALIDATION_ERROR", { signerName: "مطلوب" });
  if (!signatureUrl) throw new BookingDetailsError("التوقيع مطلوب", 422, "VALIDATION_ERROR", { signature: "مطلوب" });
  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(84211, hashtext(${`${reference.source}:${reference.id}:customer`}))`);
    const target = first(await tx.execute(sql`SELECT * FROM booking_agreements WHERE id = ${agreementId} AND booking_source = ${reference.source} AND booking_id = ${reference.id} FOR UPDATE`));
    if (!target) throw new BookingDetailsError("النسخة غير موجودة", 404, "NOT_FOUND");
    if (target.doc_type !== "customer") throw new BookingDetailsError("الاعتماد لنسخة الزبون فقط", 409, "CONFLICT");
    if (target.status === "approved") throw new BookingDetailsError("هذه النسخة معتمدة مسبقاً", 409, "DUPLICATE");
    if (target.status !== "awaiting_approval") throw new BookingDetailsError("هذه نسخة سابقة؛ لا يُعتمد إلا أحدث نسخة", 409, "STALE_DATA");
    if (!target.file_url) throw new BookingDetailsError("احفظ ملف PDF لهذه النسخة قبل الاعتماد", 409, "CONFLICT");
    // A signature approves only what it saw: refuse if the booking changed after this version was made.
    const current = await buildSnapshot(reference, "customer", deps, { terms: [], installationDetails: null });
    if (!matchesCustomerVersion(current as Row, target.snapshot))
      throw new BookingDetailsError("تغيّرت تفاصيل الحجز بعد إنشاء هذه النسخة؛ أنشئ نسخة جديدة ليوقّع عليها الزبون", 409, "STALE_DATA");
    return first(await tx.execute(sql`
      UPDATE booking_agreements SET status = 'approved', signer_name = ${signerName}, signature_url = ${signatureUrl},
        approved_at = now(), approved_by = ${user.id}, approved_by_name = ${user.name}
      WHERE id = ${agreementId} RETURNING *
    `))!;
  });
  await deps.timeline("booking_agreement_approved", `اعتماد الاتفاق V${String(row.version_no).padStart(2, "0")}`, `وقّع ${signerName} بحضور ${user.name}`, { agreementId, signerName });
  return row;
}

// ---------------------------------------------------------------- execution

async function readExecution(reference: BookingDetailsReference) {
  const row = first(await db.execute(sql`SELECT * FROM booking_execution_reports WHERE booking_source = ${reference.source} AND booking_id = ${reference.id}`));
  return row ? {
    status: String(row.status), photos: Array.isArray(row.photos) ? row.photos : [], missingComponents: Array.isArray(row.missing_components) ? row.missing_components : [],
    replacements: row.replacements ?? null, notes: row.notes ?? null, completedAt: row.completed_at ?? null,
    submittedByName: row.submitted_by_name ?? null, submittedAt: row.submitted_at ?? null,
    reviewedByName: row.reviewed_by_name ?? null, reviewedAt: row.reviewed_at ?? null, reviewNote: row.review_note ?? null,
  } : { status: "draft", photos: [], missingComponents: [], replacements: null, notes: null, completedAt: null, submittedByName: null, submittedAt: null, reviewedByName: null, reviewedAt: null, reviewNote: null };
}

async function saveExecution(reference: BookingDetailsReference, user: BookingDetailsUser, raw: Row, deps: BookingDetailsDeps, submit: boolean) {
  if (!deps.can("booking_components_manage", "preparation_manage")) throw new BookingDetailsError("لا تملك صلاحية توثيق التنفيذ", 403, "PERMISSION_DENIED");
  const photos = urlList(raw.photos, 60).map((url, index) => ({ url, caption: text(raw.captions?.[index], 200) }));
  const missing = Array.isArray(raw.missingComponents) ? raw.missingComponents.slice(0, 100).flatMap((item: Row) => {
    const name = text(item?.name, 300);
    const quantity = Number(item?.quantity);
    return name && quantity > 0 ? [{ componentId: positiveId(item?.componentId), name, quantity: Math.round(quantity * 100) / 100 }] : [];
  }) : [];
  const completedAt = raw.completedAt ? new Date(String(raw.completedAt)) : null;
  if (completedAt && !Number.isFinite(completedAt.getTime())) throw new BookingDetailsError("وقت إكمال التركيب غير صالح", 422, "VALIDATION_ERROR", { completedAt: "غير صالح" });
  if (submit && !photos.length) throw new BookingDetailsError("ارفع صور التنفيذ النهائية قبل الإرسال", 422, "VALIDATION_ERROR", { photos: "مطلوب" });
  await db.transaction(async (tx) => {
    const current = first(await tx.execute(sql`SELECT status FROM booking_execution_reports WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} FOR UPDATE`));
    if (current?.status === "approved") throw new BookingDetailsError("اعتُمد التنفيذ؛ لا يمكن تعديله", 409, "CONFLICT");
    if (current?.status === "submitted" && !submit) throw new BookingDetailsError("التوثيق بانتظار مراجعة الإدارة", 409, "CONFLICT");
    await tx.execute(sql`
      INSERT INTO booking_execution_reports (booking_source, booking_id, status, photos, missing_components, replacements, notes, completed_at, submitted_by, submitted_by_name, submitted_at)
      VALUES (${reference.source}, ${reference.id}, ${submit ? "submitted" : "draft"}, ${JSON.stringify(photos)}::jsonb, ${JSON.stringify(missing)}::jsonb,
        ${text(raw.replacements, 2000)}, ${text(raw.notes, 2000)}, ${completedAt}, ${submit ? user.id : null}, ${submit ? user.name : null}, ${submit ? new Date() : null})
      ON CONFLICT (booking_source, booking_id) DO UPDATE SET
        status = EXCLUDED.status, photos = EXCLUDED.photos, missing_components = EXCLUDED.missing_components, replacements = EXCLUDED.replacements,
        notes = EXCLUDED.notes, completed_at = EXCLUDED.completed_at,
        submitted_by = COALESCE(EXCLUDED.submitted_by, booking_execution_reports.submitted_by),
        submitted_by_name = COALESCE(EXCLUDED.submitted_by_name, booking_execution_reports.submitted_by_name),
        submitted_at = COALESCE(EXCLUDED.submitted_at, booking_execution_reports.submitted_at),
        updated_at = now()
    `);
  });
  if (submit) await deps.timeline("booking_execution_submitted", "إرسال توثيق تنفيذ الكوشة للمراجعة", `${photos.length} صورة${missing.length ? ` · ${missing.length} قطعة ناقصة` : ""}`);
}

async function reviewExecution(reference: BookingDetailsReference, user: BookingDetailsUser, raw: Row, deps: BookingDetailsDeps) {
  if (!deps.can("booking_execution_review")) throw new BookingDetailsError("لا تملك صلاحية اعتماد التنفيذ", 403, "PERMISSION_DENIED");
  const decision = raw.decision === "approve" ? "approved" : raw.decision === "reject" ? "rejected" : null;
  if (!decision) throw new BookingDetailsError("اختر القرار", 422, "VALIDATION_ERROR");
  const note = text(raw.note, 1000);
  if (decision === "rejected" && !note) throw new BookingDetailsError("اكتب سبب الإرجاع", 422, "VALIDATION_ERROR", { note: "مطلوب" });
  const updated = first(await db.execute(sql`
    UPDATE booking_execution_reports SET status = ${decision}, reviewed_by = ${user.id}, reviewed_by_name = ${user.name}, reviewed_at = now(), review_note = ${note}, updated_at = now()
    WHERE booking_source = ${reference.source} AND booking_id = ${reference.id} AND status = 'submitted' RETURNING id
  `));
  if (!updated) throw new BookingDetailsError("لا يوجد توثيق بانتظار المراجعة", 409, "CONFLICT");
  await deps.timeline(decision === "approved" ? "booking_execution_approved" : "booking_execution_rejected", decision === "approved" ? "اعتماد تنفيذ الكوشة" : "إرجاع توثيق التنفيذ للتعديل", note ?? undefined);
}

// --------------------------------------------------------------- templates

function serializeTemplate(row: Row, withCosts: boolean) {
  return {
    id: Number(row.id), name: String(row.name), category: row.category ?? null, description: row.description ?? null,
    mainImage: row.main_image ?? null, images: Array.isArray(row.images) ? row.images : [], palette: Array.isArray(row.palette) ? row.palette : [],
    components: (Array.isArray(row.components) ? row.components : []).map((component: Row) => (withCosts ? component : { ...component, unitCost: undefined })),
    specs: row.specs ?? {}, defaultPrice: amount(cents(row.default_price)), ...(withCosts ? { estimatedCost: amount(cents(row.estimated_cost)) } : {}),
    installationNotes: row.installation_notes ?? null, sourceBooking: row.source_booking ?? null, isActive: row.is_active !== false, createdByName: row.created_by_name ?? null, updatedAt: row.updated_at,
  };
}

function parseTemplateComponents(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 300).flatMap((raw: Row) => {
    const name = text(raw?.name, 300);
    if (!name) return [];
    return [{
      serviceGroup: isServiceGroup(raw?.serviceGroup) ? raw.serviceGroup : "kosha",
      productId: positiveId(raw?.productId), name, code: text(raw?.code, 80), imageUrl: safeUrl(raw?.imageUrl), category: text(raw?.category, 120),
      color: text(raw?.color, 120), size: text(raw?.size, 120), quantity: Math.max(0.01, Math.round(Number(raw?.quantity || 1) * 100) / 100),
      unitPrice: amount(Math.max(0, cents(raw?.unitPrice))), unitCost: amount(Math.max(0, cents(raw?.unitCost))), specs: text(raw?.specs, 2000), customerNote: text(raw?.customerNote, 2000),
    }];
  });
}

export async function handleBookingTemplates(req: NextRequest, parts: string[], user: BookingDetailsUser, can: (...permissions: string[]) => boolean) {
  const requestId = makeRequestId(req.headers.get("x-request-id"));
  const respond = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "x-request-id": requestId, "Cache-Control": "private, no-store" } });
  const fail = (message: string, status = 400, code?: ApiErrorCode, fieldErrors?: Record<string, string>) => respond(createApiErrorPayload({ requestId, status, code, message, fieldErrors }), status);
  const withCosts = can("booking_costs_view", "booking_finance_view");
  const id = positiveId(parts[2]);
  try {
    if (req.method === "GET" && !parts[2]) {
      const all = req.nextUrl.searchParams.get("all") === "1" && can("booking_templates_manage");
      const list = rows(await db.execute(sql`SELECT * FROM booking_templates WHERE ${all ? sql`TRUE` : sql`is_active = true`} ORDER BY name`));
      return respond({ templates: list.map((row) => serializeTemplate(row, withCosts)), canManage: can("booking_templates_manage") });
    }
    if (req.method === "GET" && id) {
      const row = first(await db.execute(sql`SELECT * FROM booking_templates WHERE id = ${id}`));
      return row ? respond({ template: serializeTemplate(row, withCosts) }) : fail("القالب غير موجود", 404, "NOT_FOUND");
    }
    if (!can("booking_templates_manage")) return fail("لا تملك صلاحية إدارة قوالب الكوشات", 403, "PERMISSION_DENIED");
    const raw = await req.json().catch(() => null) as Row | null;
    if (!raw || typeof raw !== "object") return fail("بيانات غير صالحة", 400, "VALIDATION_ERROR");
    const values = {
      name: text(raw.name, 160), category: text(raw.category, 120), description: text(raw.description, 3000), mainImage: safeUrl(raw.mainImage),
      images: urlList(raw.images, 20), palette: Array.isArray(raw.palette) ? raw.palette.map((color: unknown) => text(color, 40)).filter(Boolean).slice(0, 12) : [],
      components: parseTemplateComponents(raw.components), specs: parseDesign({ specs: raw.specs }).specs,
      defaultPrice: raw.defaultPrice === undefined ? "0.00" : money(raw.defaultPrice, "defaultPrice"), estimatedCost: raw.estimatedCost === undefined ? null : money(raw.estimatedCost, "estimatedCost"),
      installationNotes: text(raw.installationNotes, 3000),
    };
    const estimated = values.estimatedCost ?? componentTotals(values.components).cost;
    if (req.method === "POST" && !id) {
      if (!values.name) return fail("اسم القالب مطلوب", 422, "VALIDATION_ERROR", { name: "مطلوب" });
      const row = first(await db.execute(sql`
        INSERT INTO booking_templates (name, category, description, main_image, images, palette, components, specs, default_price, estimated_cost, installation_notes, source_booking, created_by, created_by_name)
        VALUES (${values.name}, ${values.category}, ${values.description}, ${values.mainImage}, ${JSON.stringify(values.images)}::jsonb, ${JSON.stringify(values.palette)}::jsonb,
          ${JSON.stringify(values.components)}::jsonb, ${JSON.stringify(values.specs)}::jsonb, ${values.defaultPrice}, ${estimated}, ${values.installationNotes}, ${text(raw.sourceBooking, 40)}, ${user.id}, ${user.name})
        RETURNING *
      `));
      return respond({ template: serializeTemplate(row!, withCosts) }, 201);
    }
    if (req.method === "PATCH" && id) {
      const row = first(await db.execute(sql`
        UPDATE booking_templates SET
          name = COALESCE(${values.name}, name), category = ${raw.category === undefined ? sql`category` : sql`${values.category}`},
          description = ${raw.description === undefined ? sql`description` : sql`${values.description}`}, main_image = ${raw.mainImage === undefined ? sql`main_image` : sql`${values.mainImage}`},
          images = ${raw.images === undefined ? sql`images` : sql`${JSON.stringify(values.images)}::jsonb`}, palette = ${raw.palette === undefined ? sql`palette` : sql`${JSON.stringify(values.palette)}::jsonb`},
          components = ${raw.components === undefined ? sql`components` : sql`${JSON.stringify(values.components)}::jsonb`}, specs = ${raw.specs === undefined ? sql`specs` : sql`${JSON.stringify(values.specs)}::jsonb`},
          default_price = ${raw.defaultPrice === undefined ? sql`default_price` : sql`${values.defaultPrice}`}, estimated_cost = ${raw.estimatedCost === undefined && raw.components === undefined ? sql`estimated_cost` : sql`${estimated}`},
          installation_notes = ${raw.installationNotes === undefined ? sql`installation_notes` : sql`${values.installationNotes}`},
          is_active = ${typeof raw.isActive === "boolean" ? raw.isActive : sql`is_active`}, updated_at = now()
        WHERE id = ${id} RETURNING *
      `));
      return row ? respond({ template: serializeTemplate(row, withCosts) }) : fail("القالب غير موجود", 404, "NOT_FOUND");
    }
    return fail("المسار غير موجود", 404, "NOT_FOUND");
  } catch (error) {
    return handleError(error, respond, fail, requestId, "booking-templates", user.id);
  }
}

function handleError(error: unknown, respond: (data: unknown, status?: number) => NextResponse, fail: (message: string, status?: number, code?: ApiErrorCode, fieldErrors?: Record<string, string>) => NextResponse, requestId: string, path: string, userId: number) {
  if (error instanceof BookingDetailsError) return fail(error.message, error.status, error.code, error.fieldErrors);
  if (isUndefinedTable(error)) return fail("تفاصيل الحجز تحتاج تطبيق ترحيل قاعدة البيانات 0142_booking_details_agreements", 503, "DATABASE_ERROR");
  const code = (error as Row)?.code ?? (error as Row)?.cause?.code;
  if (code === "23505") return fail("السجل موجود مسبقاً", 409, "DUPLICATE");
  const mapped = mapWriteError(error);
  console.error("booking details request failed", { requestId, path, userId, error: safeServerError(error) });
  return respond(createApiErrorPayload({ requestId, status: mapped.status, code: mapped.code, message: mapped.message }), mapped.status);
}

// ------------------------------------------------------------------- router


/** Service groups mapped onto the existing preparation departments. */
const PREPARATION_DEPARTMENT: Record<string, string> = {
  kosha: "kosha", photography: "photography", video: "photography", dj_sound: "sound", albums: "photography",
  henna_gifts: "gifts", gifts: "gifts", graduation: "graduation", equipment_rental: "other", extra: "other",
};

export async function handleBookingDetails(req: NextRequest, parts: string[], reference: BookingDetailsReference, user: BookingDetailsUser, deps: BookingDetailsDeps) {
  const requestId = makeRequestId(req.headers.get("x-request-id"));
  const respond = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "x-request-id": requestId, "Cache-Control": "private, no-store" } });
  const fail = (message: string, status = 400, code?: ApiErrorCode, fieldErrors?: Record<string, string>) => respond(createApiErrorPayload({ requestId, status, code, message, fieldErrors }), status);
  const [resource, sub, action] = [parts[4], parts[5], parts[6]];
  const method = req.method;
  const body = async (): Promise<Row> => {
    const parsed = await req.json().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BookingDetailsError("بيانات الطلب غير صالحة", 400, "VALIDATION_ERROR");
    return parsed;
  };
  const canEdit = () => deps.can("booking_components_manage", "booking_products_manage");
  try {
    // ── components ──
    if (resource === "components") {
      if (method === "GET" && !sub) return respond(await listComponents(reference, deps));
      if (!canEdit()) return fail("لا تملك صلاحية تعديل مكونات الحجز", 403, "PERMISSION_DENIED");
      if (method === "POST" && !sub) {
        const raw = await body();
        const requestKey = text(raw.requestKey, 120);
        if (!requestKey || requestKey.length < 8) return fail("مفتاح العملية مفقود", 422, "VALIDATION_ERROR");
        const items = (Array.isArray(raw.items) ? raw.items : [raw]).slice(0, 200).map((item: Row) => parseComponent(item));
        const result = await addComponents(reference, user, items, { requestKey: `bc:${reference.source}:${reference.id}:${requestKey}`, skipDuplicates: raw.allowDuplicates !== true });
        if (result.added) await deps.timeline("booking_components_added", `إضافة ${result.added} قطعة لتفاصيل الحجز`, items.map((item) => item.name).filter(Boolean).slice(0, 8).join("، "));
        return respond({ ...result, ...(await listComponents(reference, deps)) }, result.added ? 201 : 200);
      }
      if (method === "POST" && sub === "apply-template") {
        const raw = await body();
        const templateId = positiveId(raw.templateId);
        const requestKey = text(raw.requestKey, 120);
        if (!templateId || !requestKey) return fail("اختر القالب", 422, "VALIDATION_ERROR");
        const template = first(await db.execute(sql`SELECT * FROM booking_templates WHERE id = ${templateId} AND is_active = true`));
        if (!template) return fail("القالب غير موجود أو موقوف", 404, "NOT_FOUND");
        const items = parseTemplateComponents(template.components).map((component) => ({ ...parseComponent(component), templateId, unitCost: component.unitCost }));
        const replace = raw.mode === "replace";
        const result = await addComponents(reference, user, items, { requestKey: `bt:${reference.source}:${reference.id}:${requestKey}`, skipDuplicates: true, replaceTemplate: replace });
        // The template's specs fill only what the booking has not specified yet.
        const design = await readDesign(reference);
        const specs = { ...(template.specs ?? {}), ...design.specs };
        await db.execute(sql`
          INSERT INTO booking_design_specs (booking_source, booking_id, specs, images, updated_by, updated_by_name)
          VALUES (${reference.source}, ${reference.id}, ${JSON.stringify(specs)}::jsonb, ${JSON.stringify(design.images)}::jsonb, ${user.id}, ${user.name})
          ON CONFLICT (booking_source, booking_id) DO UPDATE SET specs = EXCLUDED.specs, updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name, updated_at = now()
        `);
        await deps.timeline("booking_template_applied", `${replace ? "استبدال القالب بـ" : "إضافة القالب"} «${template.name}»`, `أُضيفت ${result.added} قطعة${result.skipped.length ? `، وتُركت ${result.skipped.length} مكررة` : ""}`);
        return respond({ ...result, ...(await listComponents(reference, deps)) });
      }
      if (method === "POST" && sub === "copy-from") {
        const raw = await body();
        const source = raw.source === "kosha" ? "kosha" : raw.source === "service" ? "service" : null;
        const fromId = positiveId(raw.bookingId);
        const requestKey = text(raw.requestKey, 120);
        if (!source || !fromId || !requestKey) return fail("اختر الحجز السابق", 422, "VALIDATION_ERROR");
        if (source === reference.source && fromId === reference.id) return fail("لا يمكن النسخ من الحجز نفسه", 422, "VALIDATION_ERROR");
        const fromRows = rows(await db.execute(sql`SELECT * FROM booking_components WHERE booking_source = ${source} AND booking_id = ${fromId} ORDER BY service_group, sort_order, id`));
        if (!fromRows.length) return fail("الحجز السابق لا يحتوي مكونات", 404, "NOT_FOUND");
        const items = fromRows.map((row) => ({ ...parseComponent(serializeComponent(row, true) as Row), unitCost: amount(cents(row.unit_cost)) }));
        const result = await addComponents(reference, user, items, { requestKey: `bcp:${reference.source}:${reference.id}:${requestKey}`, skipDuplicates: true });
        await deps.timeline("booking_components_copied", `نسخ تفاصيل حجز سابق (${source === "kosha" ? "كوشة" : "خدمة"} #${fromId})`, `${result.added} قطعة`);
        return respond({ ...result, ...(await listComponents(reference, deps)) });
      }
      if (method === "POST" && sub === "reorder") {
        const raw = await body();
        const ids = Array.isArray(raw.ids) ? raw.ids.map(positiveId).filter((id: number | null): id is number => Boolean(id)).slice(0, 500) : [];
        await db.transaction(async (tx) => {
          await lockBooking(tx, reference);
          for (const [index, id] of ids.entries())
            await tx.execute(sql`UPDATE booking_components SET sort_order = ${(index + 1) * 10}, updated_at = now() WHERE id = ${id} AND booking_source = ${reference.source} AND booking_id = ${reference.id}`);
        });
        return respond(await listComponents(reference, deps));
      }
      if (method === "POST" && sub === "reserve") {
        if (!deps.can("asset_reserve", "booking_assets_manage")) return fail("لا تملك صلاحية حجز الأصول", 403, "PERMISSION_DENIED");
        const list = await listComponents(reference, deps);
        const need = new Map<number, { quantity: number; name: string }>();
        for (const component of list.components) {
          if (!component.productId || !(component as Row).stock?.isAsset) continue;
          const current = need.get(component.productId);
          need.set(component.productId, { quantity: (current?.quantity ?? 0) + component.quantity, name: component.name });
        }
        const results = [];
        for (const [productId, entry] of need) {
          // Reserve sets the booking's quantity for that asset; a repeat is harmless.
          const outcome = await deps.reserveAsset(productId, Math.ceil(entry.quantity));
          results.push({ productId, name: entry.name, quantity: Math.ceil(entry.quantity), ...outcome });
        }
        if (results.some((result) => result.ok)) await deps.timeline("booking_components_reserved", "حجز أصول مكونات الحجز", results.filter((result) => result.ok).map((result) => `${result.name} × ${result.quantity}`).join("، "));
        return respond({ results, ...(await listComponents(reference, deps)) });
      }
      if (method === "POST" && sub === "preparation") {
        if (!deps.can("preparation_manage", "preparation_assign", "booking_components_manage")) return fail("لا تملك صلاحية إنشاء قائمة التجهيز", 403, "PERMISSION_DENIED");
        const list = await listComponents(reference, deps);
        // Reserved assets already appear in the preparation list; send the rest.
        const items = list.components
          .filter((component) => !(component.productId && (component as Row).stock?.isAsset && (component as Row).stock?.status === "reserved"))
          .map((component) => ({
            name: [component.name, component.color, component.size].filter(Boolean).join(" · "),
            quantity: Math.max(1, Math.ceil(component.quantity)),
            note: [component.specs, component.internalNote].filter(Boolean).join(" — ") || null,
            department: PREPARATION_DEPARTMENT[component.serviceGroup] ?? "other",
          }));
        if (!items.length) return respond({ added: false, message: "كل القطع محجوزة كأصول وظاهرة في التجهيز" });
        const token = `components:${createHash("sha256").update(JSON.stringify(items)).digest("hex").slice(0, 40)}`;
        const result = await deps.appendPreparation(token, items);
        return respond({ added: result.added, count: items.length });
      }
      const componentId = positiveId(sub);
      if (componentId && method === "PATCH") {
        const input = parseComponent(await body(), true);
        if (input.unitCost !== undefined && !deps.can("booking_costs_view", "booking_finance_view")) return fail("لا تملك صلاحية تعديل التكلفة", 403, "PERMISSION_DENIED");
        const updated = first(await db.execute(sql`
          UPDATE booking_components SET
            service_group = COALESCE(${input.serviceGroup}, service_group), name = COALESCE(${input.name}, name),
            code = ${input.code === undefined ? sql`code` : sql`${input.code}`}, image_url = ${input.imageUrl === undefined ? sql`image_url` : sql`${input.imageUrl}`},
            category = ${input.category === undefined ? sql`category` : sql`${input.category}`}, color = ${input.color === undefined ? sql`color` : sql`${input.color}`},
            size = ${input.size === undefined ? sql`size` : sql`${input.size}`}, quantity = COALESCE(${input.quantity ?? null}::numeric, quantity),
            unit_price = COALESCE(${input.unitPrice ?? null}::numeric, unit_price), unit_cost = COALESCE(${input.unitCost ?? null}::numeric, unit_cost),
            specs = ${input.specs === undefined ? sql`specs` : sql`${input.specs}`}, customer_note = ${input.customerNote === undefined ? sql`customer_note` : sql`${input.customerNote}`},
            internal_note = ${input.internalNote === undefined ? sql`internal_note` : sql`${input.internalNote}`},
            attachments = ${input.attachments === undefined ? sql`attachments` : sql`${JSON.stringify(input.attachments)}::jsonb`},
            show_in_customer_pdf = COALESCE(${input.showInCustomerPdf ?? null}::boolean, show_in_customer_pdf),
            show_price_in_pdf = COALESCE(${input.showPriceInPdf ?? null}::boolean, show_price_in_pdf), updated_at = now()
          WHERE id = ${componentId} AND booking_source = ${reference.source} AND booking_id = ${reference.id} RETURNING id, name
        `));
        if (!updated) return fail("القطعة غير موجودة", 404, "NOT_FOUND");
        return respond(await listComponents(reference, deps));
      }
      if (componentId && method === "DELETE") {
        const removed = first(await db.execute(sql`DELETE FROM booking_components WHERE id = ${componentId} AND booking_source = ${reference.source} AND booking_id = ${reference.id} RETURNING name, quantity`));
        if (!removed) return fail("القطعة غير موجودة", 404, "NOT_FOUND");
        await deps.timeline("booking_component_removed", "حذف قطعة من تفاصيل الحجز", `${removed.name} × ${Number(removed.quantity)}`);
        return respond(await listComponents(reference, deps));
      }
      if (componentId && method === "POST" && action === "duplicate") {
        await db.transaction(async (tx) => {
          await lockBooking(tx, reference);
          const source = first(await tx.execute(sql`SELECT * FROM booking_components WHERE id = ${componentId} AND booking_source = ${reference.source} AND booking_id = ${reference.id}`));
          if (!source) throw new BookingDetailsError("القطعة غير موجودة", 404, "NOT_FOUND");
          await tx.execute(sql`
            INSERT INTO booking_components (booking_source, booking_id, service_group, kind, product_id, template_id, name, code, image_url, category, color, size, quantity, unit_price, unit_cost,
              specs, customer_note, internal_note, attachments, show_in_customer_pdf, show_price_in_pdf, sort_order, created_by, created_by_name)
            SELECT booking_source, booking_id, service_group, kind, product_id, template_id, name, code, image_url, category, color, size, quantity, unit_price, unit_cost,
              specs, customer_note, internal_note, attachments, show_in_customer_pdf, show_price_in_pdf, sort_order + 1, ${user.id}, ${user.name}
            FROM booking_components WHERE id = ${componentId}
          `);
        });
        return respond(await listComponents(reference, deps), 201);
      }
    }

    // ── design ──
    if (resource === "design") {
      if (method === "GET") return respond({ ...(await readDesign(reference)), canEdit: canEdit() });
      if (method === "PUT") {
        if (!canEdit()) return fail("لا تملك صلاحية تعديل التصميم", 403, "PERMISSION_DENIED");
        const design = parseDesign(await body());
        await db.execute(sql`
          INSERT INTO booking_design_specs (booking_source, booking_id, specs, images, updated_by, updated_by_name)
          VALUES (${reference.source}, ${reference.id}, ${JSON.stringify(design.specs)}::jsonb, ${JSON.stringify(design.images)}::jsonb, ${user.id}, ${user.name})
          ON CONFLICT (booking_source, booking_id) DO UPDATE SET specs = EXCLUDED.specs, images = EXCLUDED.images, updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name, updated_at = now()
        `);
        await deps.timeline("booking_design_updated", "تحديث التصميم والمواصفات", `${Object.keys(design.specs).length} مواصفة · ${(design.images.main ?? []).length} صورة معتمدة`);
        return respond({ ...(await readDesign(reference)), canEdit: true });
      }
    }

    // ── agreements ──
    if (resource === "agreements") {
      if (method === "GET" && !sub) return respond(await listAgreements(reference, deps));
      if (method === "POST" && !sub) {
        const created = await createAgreement(reference, user, await body(), deps);
        return respond(created, 201);
      }
      if (method === "GET" && sub === "preview") {
        if (!deps.can("booking_agreements_manage")) return fail("لا تملك صلاحية إنشاء ملفات الاتفاق", 403, "PERMISSION_DENIED");
        const params = req.nextUrl.searchParams;
        const docType = params.get("docType");
        if (!isAgreementDocType(docType)) return fail("نوع الملف غير معروف", 422, "VALIDATION_ERROR");
        const terms = String(params.get("terms") ?? "").split("\n").map((line) => line.trim().slice(0, 600)).filter(Boolean).slice(0, 20);
        // Nothing is saved: the same snapshot a new version would get, for an on-screen preview.
        return respond(await buildSnapshot(reference, docType, deps, { terms: terms.length ? terms : DEFAULT_TERMS, installationDetails: text(params.get("installation"), 2000) }));
      }
      const agreementId = positiveId(sub);
      if (agreementId && method === "GET") {
        const row = await readAgreement(reference, agreementId);
        const canSeeSignature = deps.can("booking_signatures_view", "booking_agreements_approve");
        // A customer copy never needs costs; internal copies already hid them at snapshot time.
        return respond({ agreement: serializeAgreement(row, canSeeSignature), snapshot: row.snapshot });
      }
      if (agreementId && method === "POST" && action === "file") return respond({ agreement: serializeAgreement(await attachFile(reference, agreementId, await body(), deps), false) });
      if (agreementId && method === "POST" && action === "signed-file") return respond({ agreement: serializeAgreement(await attachFile(reference, agreementId, await body(), deps, true), false) });
      if (agreementId && method === "POST" && action === "approve") return respond({ agreement: serializeAgreement(await approveAgreement(reference, agreementId, user, await body(), deps), true) });
    }

    // ── execution ──
    if (resource === "execution") {
      if (method === "GET") {
        const design = await readDesign(reference);
        return respond({ ...(await readExecution(reference)), agreedImages: design.images.main ?? [], canEdit: deps.can("booking_components_manage", "preparation_manage"), canReview: deps.can("booking_execution_review") });
      }
      if (method === "PUT") { await saveExecution(reference, user, await body(), deps, false); return respond(await readExecution(reference)); }
      if (method === "POST" && sub === "submit") { await saveExecution(reference, user, await body(), deps, true); return respond(await readExecution(reference)); }
      if (method === "POST" && sub === "review") { await reviewExecution(reference, user, await body(), deps); return respond(await readExecution(reference)); }
    }
    return fail("المسار غير موجود", 404, "NOT_FOUND");
  } catch (error) {
    return handleError(error, respond, fail, requestId, parts.join("/"), user.id);
  }
}
