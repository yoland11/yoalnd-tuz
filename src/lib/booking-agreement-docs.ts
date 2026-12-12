/**
 * The three booking documents as HTML blocks (pure; rendered to PDF by
 * block-pdf.ts). Every value comes from the server snapshot of one agreement
 * version, so a historical PDF can be rebuilt exactly and never reads live
 * catalog prices, names or images.
 *
 * - customer: agreed design, components, money summary, terms, signature, QR.
 * - crew: installation view — design, quantities, instructions, checklists.
 * - warehouse: quantities through prepare / load / return, barcodes, signatures.
 */
import { DESIGN_SPEC_FIELDS, PRESET_COLORS, serviceGroupLabel, type AgreementDocType } from "@/lib/booking-details";

const NAVY = "#1B2A4A";
const GOLD = "#C9A227";
const INK = "#1d1d1f";
const MUTED = "#5b6170";
const LINE = "#dfe3ea";
const SOFT = "#f6f7fa";

export type AgreementSnapshot = {
  docType: AgreementDocType;
  booking: {
    number: string; contractNumber?: string | null; customerName: string; phone: string; eventType: string | null; eventDate: string | null; eventTime: string | null;
    venue: string | null; bookingDate: string | null; responsibleEmployee: string | null;
    finance?: { subtotal: string; additionalServices: string; discount: string; finalPrice: string; confirmedPayments: string; remaining: string };
  };
  components: Array<{
    serviceGroup: string; name: string; code: string | null; imageUrl: string | null; color: string | null; size: string | null; quantity: number;
    unitPrice?: string; specs: string | null; customerNote: string | null; internalNote?: string | null; showPriceInPdf?: boolean;
    operational?: { prepared: number; loaded: number; returned: number; damaged: number; missing: number } | null;
  }>;
  /** Lines of the booking's products tab. Customer copies never carry `internalNote`. */
  products?: Array<{ name: string; variant: string | null; quantity: number; customerNote: string | null; internalNote?: string | null; imageUrl: string | null; manual: boolean; code?: string | null }>;
  design?: { specs?: Record<string, string>; images?: Record<string, string[]> };
  terms?: string[];
  installationDetails?: string | null;
  transport?: { vehicle: string | null; driver: string | null } | null;
  crew?: unknown;
  generatedAt?: string;
};

export type AgreementDocOptions = {
  version: number;
  statusLabel?: string;
  fontFamily?: string;
  logoUrl?: string | null;
  qrDataUrl?: string | null;
  /** Code128 SVG per component code (warehouse copy). */
  barcodes?: Record<string, string>;
  signature?: { imageUrl: string; signerName: string; approvedAt: string; approvedByName: string | null } | null;
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
const safeImage = (value: unknown) => {
  const url = String(value ?? "").trim();
  return /^(https?:\/\/|\/|data:image\/(png|jpe?g|webp|gif);base64,)/i.test(url) ? url : "";
};
const img = (url: unknown, style: string, alt = "") => {
  const src = safeImage(url);
  return src ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" crossorigin="anonymous" style="${style}" />` : "";
};
const money = (value: unknown) => `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(Number(value) || 0)} د.ع`;
const num = (value: unknown) => `<bdi dir="ltr" style="font-variant-numeric:tabular-nums">${escapeHtml(value)}</bdi>`;
const isHex = (value: string) => /^#[0-9a-f]{3,8}$/i.test(value.trim());
/** A colour as chip + text; a hex code is isolated left-to-right so «#FFFFFF» never prints as «FFFFFF#». */
const swatch = (value: string | null | undefined) => {
  if (!value) return "—";
  const hex = value.match(/#[0-9a-f]{3,8}/i)?.[0] ?? PRESET_COLORS.find((color) => color.name === value.trim())?.hex;
  const label = isHex(value) ? `<bdi dir="ltr">${escapeHtml(value.toUpperCase())}</bdi>` : escapeHtml(value);
  return `${hex ? `<span style="display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid #0002;background:${hex};vertical-align:-2px;margin-inline-end:5px"></span>` : ""}${label}`;
};

const DOC_TITLES: Record<AgreementDocType, string> = {
  customer: "ملف تفاصيل الحجز والاتفاق",
  crew: "ملف التجهيز والتركيب — كادر الكوشات",
  warehouse: "ملف المخزن والنقل",
};

function shell(font: string, inner: string) {
  return `<div dir="rtl" style="box-sizing:border-box;width:100%;background:#fff;color:${INK};font-family:${escapeHtml(font)};line-height:1.65;font-size:12px">${inner}</div>`;
}

function headerBlock(snapshot: AgreementSnapshot, options: AgreementDocOptions, font: string) {
  const logo = img(options.logoUrl, "width:58px;height:58px;object-fit:contain;border-radius:8px;background:#fff", "AJN");
  return shell(font, `
    <div style="background:${NAVY};color:#fff;border-radius:12px;padding:14px 18px;display:flex;align-items:center;gap:14px">
      ${logo ? logo.replace("<img", '<img data-optional="1"') : ""}
      <div style="flex:1;min-width:0">
        <div style="font-family:Georgia,'Times New Roman',serif;letter-spacing:4px;color:${GOLD};font-size:18px;font-weight:700" dir="ltr">AJN GROUP</div>
        <div style="font-size:15px;font-weight:800">مجموعة علي جان نهاد لتنظيم المناسبات</div>
        <div style="font-size:11px;color:#e9dcb0">تصوير • كوشات • هدايا</div>
      </div>
      <div style="text-align:left;font-size:11px;line-height:1.7">
        <div style="font-size:13px;font-weight:800;color:#fff">${escapeHtml(DOC_TITLES[snapshot.docType])}</div>
        <div>رقم الحجز ${num(snapshot.booking.number)}</div>
        <div>النسخة ${num(`V${String(options.version).padStart(2, "0")}`)}${options.statusLabel ? ` · ${escapeHtml(options.statusLabel)}` : ""}</div>
        <div>${num(new Date(snapshot.generatedAt ?? Date.now()).toLocaleDateString("en-CA"))}</div>
      </div>
    </div>
    <div style="height:3px;background:${GOLD};border-radius:2px;margin:6px 4px 0"></div>`);
}

function sectionTitle(title: string) {
  return `<div style="display:flex;align-items:center;gap:8px;margin:2px 0 8px"><span style="width:4px;height:16px;background:${GOLD};border-radius:2px"></span><span style="font-size:14px;font-weight:800;color:${NAVY}">${escapeHtml(title)}</span></div>`;
}

function infoGrid(items: Array<[string, string | null | undefined]>) {
  const cells = items.filter(([, value]) => value !== null && value !== undefined && value !== "");
  return `<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 18px">${cells.map(([label, value]) => `<div style="display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid ${LINE};padding:4px 0"><span style="color:${MUTED}">${escapeHtml(label)}</span><b style="text-align:left">${value}</b></div>`).join("")}</div>`;
}

function bookingInfoBlock(snapshot: AgreementSnapshot, font: string, title = "معلومات الحجز") {
  const b = snapshot.booking;
  return shell(font, `${sectionTitle(title)}${infoGrid([
    ["رقم الحجز", num(b.number)], ["رقم العقد", b.contractNumber ? num(b.contractNumber) : null], ["اسم الزبون", escapeHtml(b.customerName)], ["رقم الهاتف", num(b.phone)],
    ["نوع المناسبة", b.eventType ? escapeHtml(b.eventType) : null], ["تاريخ المناسبة", b.eventDate ? num(b.eventDate) : null], ["وقت المناسبة", b.eventTime ? num(b.eventTime) : null],
    ["مكان المناسبة", b.venue ? escapeHtml(b.venue) : null], ["تاريخ الحجز", b.bookingDate ? num(b.bookingDate) : null], ["الموظف المسؤول", b.responsibleEmployee ? escapeHtml(b.responsibleEmployee) : null],
  ])}`);
}

function designBlock(snapshot: AgreementSnapshot, font: string, withNotes: boolean) {
  const specs = snapshot.design?.specs ?? {};
  const main = snapshot.design?.images?.main ?? [];
  const extra = [...(snapshot.design?.images?.references ?? [])].slice(0, 6);
  // Colours are shown once, as the palette chips above the specification grid.
  const rows = DESIGN_SPEC_FIELDS.filter((field) => specs[field.key] && field.kind !== "color" && (withNotes || field.key !== "installationInstructions"))
    .map((field) => [field.label, field.kind === "color" ? swatch(specs[field.key]) : escapeHtml(specs[field.key]).replace(/\n/g, "<br>")] as [string, string]);
  if (!main.length && !rows.length && !extra.length) return null;
  const palette = DESIGN_SPEC_FIELDS.filter((field) => field.kind === "color" && specs[field.key]).map((field) => `<span style="display:inline-flex;align-items:center;gap:5px;border:1px solid ${LINE};border-radius:999px;padding:2px 9px;margin:0 0 4px 6px">${swatch(specs[field.key])}<small style="color:${MUTED}">${escapeHtml(field.label)}</small></span>`).join("");
  return shell(font, `${sectionTitle("التصميم المتفق عليه")}
    ${main.length ? `<div style="text-align:center;background:${SOFT};border-radius:10px;padding:6px">${img(main[0], "max-width:100%;max-height:330px;border-radius:8px", "التصميم المعتمد")}<div style="font-size:10px;color:${MUTED};margin-top:3px">التصميم المعتمد — المرجع في التنفيذ</div></div>` : ""}
    ${main.length > 1 ? `<div style="display:flex;gap:6px;margin-top:6px">${main.slice(1, 4).map((url) => `<div style="flex:1;text-align:center">${img(url, "max-width:100%;max-height:120px;border-radius:6px")}</div>`).join("")}</div>` : ""}
    ${palette ? `<div style="margin-top:8px">${palette}</div>` : ""}
    ${rows.length ? `<div style="margin-top:6px">${infoGrid(rows)}</div>` : ""}
    ${extra.length ? `<div style="margin-top:8px;font-size:10px;color:${MUTED}">صور مرجعية للاستئناس (ليست التصميم المعتمد):</div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">${extra.map((url) => img(url, "width:104px;height:78px;object-fit:cover;border-radius:6px")).join("")}</div>` : ""}`);
}

type Column = { head: string; width?: string; cell: (component: AgreementSnapshot["components"][number], index: number) => string };

/** A long component table as several blocks, each repeating the header row. */
function componentTableBlocks(snapshot: AgreementSnapshot, font: string, columns: Column[], rowsPerBlock: number, title: string) {
  const blocks: string[] = [];
  const list = snapshot.components;
  if (!list.length) return [shell(font, `${sectionTitle(title)}<div style="padding:10px;border:1px dashed ${LINE};border-radius:8px;color:${MUTED}">لا توجد قطع مسجلة في هذا الحجز.</div>`)];
  for (let start = 0; start < list.length; start += rowsPerBlock) {
    const chunk = list.slice(start, start + rowsPerBlock);
    const head = `<tr style="background:${NAVY};color:#fff">${columns.map((column) => `<th style="padding:6px;font-weight:700;text-align:right;${column.width ? `width:${column.width};` : ""}border:1px solid ${NAVY}">${escapeHtml(column.head)}</th>`).join("")}</tr>`;
    const body = chunk.map((component, offset) => `<tr style="background:${(start + offset) % 2 ? SOFT : "#fff"}">${columns.map((column) => `<td style="padding:5px 6px;border:1px solid ${LINE};vertical-align:middle">${column.cell(component, start + offset)}</td>`).join("")}</tr>`).join("");
    blocks.push(shell(font, `${start === 0 ? sectionTitle(title) : `<div style="font-size:10px;color:${MUTED};margin-bottom:4px">${escapeHtml(title)} — تابع</div>`}<table style="width:100%;border-collapse:collapse;font-size:11px">${head}${body}</table>`));
  }
  return blocks;
}

type ProductRow = NonNullable<AgreementSnapshot["products"]>[number];
type ProductColumn = { head: string; width?: string; cell: (product: ProductRow) => string };

/** The products tab (store and manual lines). Older snapshots have none: no section. */
function productTableBlocks(snapshot: AgreementSnapshot, font: string, columns: ProductColumn[], rowsPerBlock: number, title: string) {
  const list = snapshot.products ?? [];
  const blocks: string[] = [];
  for (let start = 0; start < list.length; start += rowsPerBlock) {
    const chunk = list.slice(start, start + rowsPerBlock);
    const head = `<tr style="background:${NAVY};color:#fff">${columns.map((column) => `<th style="padding:6px;font-weight:700;text-align:right;${column.width ? `width:${column.width};` : ""}border:1px solid ${NAVY}">${escapeHtml(column.head)}</th>`).join("")}</tr>`;
    const body = chunk.map((product, offset) => `<tr style="background:${(start + offset) % 2 ? SOFT : "#fff"}">${columns.map((column) => `<td style="padding:5px 6px;border:1px solid ${LINE};vertical-align:middle">${column.cell(product)}</td>`).join("")}</tr>`).join("");
    blocks.push(shell(font, `${start === 0 ? sectionTitle(title) : `<div style="font-size:10px;color:${MUTED};margin-bottom:4px">${escapeHtml(title)} — تابع</div>`}<table style="width:100%;border-collapse:collapse;font-size:11px">${head}${body}</table>`));
  }
  return blocks;
}
const productThumb = (product: ProductRow, size = 44) =>
  img(product.imageUrl, `width:${size}px;height:${size}px;object-fit:cover;border-radius:6px;display:block`, product.name) || `<div style="width:${size}px;height:${size}px;border-radius:6px;background:${SOFT};border:1px dashed ${LINE}"></div>`;
const noteLines = (...values: Array<string | null | undefined>) => values.filter(Boolean).map((value) => `<div style="white-space:pre-wrap">${escapeHtml(value)}</div>`).join("") || "—";

const thumb = (component: AgreementSnapshot["components"][number], size = 48) =>
  img(component.imageUrl, `width:${size}px;height:${size}px;object-fit:cover;border-radius:6px;display:block`, component.name) || `<div style="width:${size}px;height:${size}px;border-radius:6px;background:${SOFT};border:1px dashed ${LINE}"></div>`;
const nameCell = (component: AgreementSnapshot["components"][number]) =>
  `<b>${escapeHtml(component.name)}</b><div style="font-size:9.5px;color:${MUTED}">${escapeHtml(serviceGroupLabel(component.serviceGroup))}${component.code ? ` · ${num(component.code)}` : ""}</div>`;

function financeBlock(snapshot: AgreementSnapshot, font: string) {
  const f = snapshot.booking.finance;
  if (!f) return null;
  const row = (label: string, value: string, strong = false, color = INK) => `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid ${LINE}"><span style="color:${MUTED}">${label}</span><span style="font-weight:${strong ? 800 : 600};color:${color}">${num(money(value))}</span></div>`;
  return shell(font, `${sectionTitle("الملخص المالي")}<div style="border:1.5px solid ${GOLD};border-radius:10px;padding:8px 14px;background:#fffdf6">
    ${row("إجمالي الحجز", f.subtotal)}${Number(f.additionalServices) ? row("خدمات إضافية", f.additionalServices) : ""}${Number(f.discount) ? row("الخصم", f.discount) : ""}
    ${row("السعر النهائي المتفق عليه", f.finalPrice, true, NAVY)}${row("الدفعات المؤكدة", f.confirmedPayments)}${row("المبلغ المتبقي", f.remaining, true, Number(f.remaining) > 0 ? "#9a1b1b" : "#1f7a3a")}
    <div style="font-size:9.5px;color:${MUTED};margin-top:4px">المبالغ من سجلات الحسابات المعتمدة للحجز بتاريخ إنشاء هذه النسخة.</div></div>`);
}

function termsBlock(snapshot: AgreementSnapshot, font: string) {
  const terms = snapshot.terms ?? [];
  if (!terms.length && !snapshot.installationDetails) return null;
  return shell(font, `${sectionTitle("شروط الاتفاق")}${terms.length ? `<ol style="margin:0;padding-inline-start:18px">${terms.map((term) => `<li style="margin-bottom:3px">${escapeHtml(term)}</li>`).join("")}</ol>` : ""}
    ${snapshot.installationDetails ? `<div style="margin-top:8px;padding:8px 10px;background:${SOFT};border-radius:8px"><b>تفاصيل التركيب والتسليم المتفق عليها:</b><div style="white-space:pre-wrap">${escapeHtml(snapshot.installationDetails)}</div></div>` : ""}`);
}

function signatureBlock(snapshot: AgreementSnapshot, options: AgreementDocOptions, font: string) {
  const sig = options.signature;
  const qr = img(options.qrDataUrl, "width:92px;height:92px", "QR");
  return shell(font, `${sectionTitle("موافقة الزبون واعتماد الاتفاق")}
    <div style="display:flex;gap:14px;align-items:stretch">
      <div style="flex:1;border:1px solid ${LINE};border-radius:10px;padding:8px;min-height:120px">
        <div style="color:${MUTED};font-size:11px">توقيع الزبون</div>
        ${sig ? `${img(sig.imageUrl, "max-width:100%;height:70px;object-fit:contain;display:block;margin:4px auto", "توقيع الزبون")}<div style="font-size:11px"><b>${escapeHtml(sig.signerName)}</b> · ${num(new Date(sig.approvedAt).toLocaleString("en-GB", { hour12: false }))}</div>` : `<div style="height:70px"></div><div style="border-top:1px dotted #999;font-size:10px;color:${MUTED};padding-top:2px">الاسم والتوقيع</div>`}
      </div>
      <div style="flex:1;border:1px solid ${LINE};border-radius:10px;padding:8px;min-height:120px">
        <div style="color:${MUTED};font-size:11px">توقيع الإدارة</div>
        ${sig?.approvedByName ? `<div style="height:70px;display:flex;align-items:center;justify-content:center;font-weight:800;color:${NAVY}">${escapeHtml(sig.approvedByName)}</div><div style="font-size:11px">تاريخ الاعتماد ${num(new Date(sig.approvedAt).toLocaleDateString("en-CA"))}</div>` : `<div style="height:70px"></div><div style="border-top:1px dotted #999;font-size:10px;color:${MUTED};padding-top:2px">الختم والتوقيع</div>`}
      </div>
      ${qr ? `<div style="width:110px;text-align:center;border:1px solid ${LINE};border-radius:10px;padding:8px">${qr}<div style="font-size:9px;color:${MUTED}">رمز الحجز</div></div>` : ""}
    </div>
    ${sig ? "" : `<div style="font-size:10px;color:${MUTED};margin-top:6px">بتوقيعه يؤكد الزبون اطّلاعه على تفاصيل هذه النسخة وموافقته عليها.</div>`}`);
}

function crewNames(crew: unknown) {
  if (!crew) return null;
  const list = Array.isArray(crew) ? crew : [crew];
  const names = list.map((item: any) => (typeof item === "string" ? item : item?.staffName ?? item?.name ?? item?.fullName)).filter(Boolean);
  return names.length ? names.join("، ") : null;
}

function checklistBlock(title: string, items: string[], font: string) {
  return shell(font, `${sectionTitle(title)}<div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 18px">${items.map((item) => `<div style="display:flex;gap:8px;align-items:center;border-bottom:1px solid ${LINE};padding:4px 0"><span style="width:13px;height:13px;border:1.5px solid ${NAVY};border-radius:3px;flex:none"></span>${escapeHtml(item)}</div>`).join("")}</div>`);
}

const box = `<span style="display:inline-block;width:13px;height:13px;border:1.5px solid ${NAVY};border-radius:3px"></span>`;

/** Builds the document for one snapshot. */
export function agreementBlocks(snapshot: AgreementSnapshot, options: AgreementDocOptions): string[] {
  const font = options.fontFamily || "Cairo, Tahoma, Arial, sans-serif";
  const blocks: Array<string | null> = [headerBlock(snapshot, options, font)];
  if (snapshot.docType === "customer") {
    blocks.push(bookingInfoBlock(snapshot, font), designBlock(snapshot, font, false));
    blocks.push(...componentTableBlocks(snapshot, font, [
      { head: "الصورة", width: "62px", cell: (component) => thumb(component) },
      { head: "اسم القطعة", cell: nameCell },
      { head: "اللون", width: "82px", cell: (component) => swatch(component.color) },
      { head: "القياس", width: "64px", cell: (component) => (component.size ? num(component.size) : "—") },
      { head: "العدد", width: "44px", cell: (component) => num(component.quantity) },
      { head: "المواصفات والملاحظات", cell: (component) => [component.specs, component.customerNote].filter(Boolean).map((value) => escapeHtml(value)).join("<br>") || "—" },
      ...(snapshot.components.some((component) => component.showPriceInPdf && Number(component.unitPrice)) ? [{ head: "السعر", width: "78px", cell: (component: AgreementSnapshot["components"][number]) => (component.showPriceInPdf && Number(component.unitPrice) ? num(money(Number(component.unitPrice) * component.quantity)) : "—") }] : []),
    ], 9, "مكونات وتجهيزات الحجز"));
    blocks.push(...productTableBlocks(snapshot, font, [
      { head: "الصورة", width: "56px", cell: (product) => productThumb(product) },
      { head: "المنتج", cell: (product) => `<b>${escapeHtml(product.name)}</b>` },
      { head: "اللون / القياس", width: "96px", cell: (product) => (product.variant ? escapeHtml(product.variant) : "—") },
      { head: "العدد", width: "44px", cell: (product) => num(product.quantity) },
      { head: "ملاحظات", cell: (product) => noteLines(product.customerNote) },
    ], 10, "منتجات الحجز"));
    blocks.push(financeBlock(snapshot, font), termsBlock(snapshot, font), signatureBlock(snapshot, options, font));
  } else if (snapshot.docType === "crew") {
    const specs = snapshot.design?.specs ?? {};
    blocks.push(shell(font, `${sectionTitle("معلومات التركيب")}${infoGrid([
      ["رقم الحجز", num(snapshot.booking.number)], ["الزبون", escapeHtml(snapshot.booking.customerName)], ["نوع المناسبة", snapshot.booking.eventType ? escapeHtml(snapshot.booking.eventType) : null],
      ["التاريخ", snapshot.booking.eventDate ? num(snapshot.booking.eventDate) : null], ["الوقت", snapshot.booking.eventTime ? num(snapshot.booking.eventTime) : null],
      ["المكان", snapshot.booking.venue ? escapeHtml(snapshot.booking.venue) : null], ["الكادر المكلف", escapeHtml(crewNames(snapshot.crew) ?? snapshot.booking.responsibleEmployee ?? "—")],
    ])}`));
    blocks.push(designBlock(snapshot, font, true));
    blocks.push(...componentTableBlocks(snapshot, font, [
      { head: "الصورة", width: "56px", cell: (component) => thumb(component, 44) },
      { head: "القطعة", cell: nameCell },
      { head: "اللون / القياس", width: "96px", cell: (component) => `${swatch(component.color)}${component.size ? `<br>${num(component.size)}` : ""}` },
      { head: "العدد", width: "42px", cell: (component) => num(component.quantity) },
      { head: "تعليمات وملاحظات الكادر", cell: (component) => [component.specs, component.internalNote].filter(Boolean).map((value) => escapeHtml(value)).join("<br>") || "—" },
      { head: "جُهّز", width: "38px", cell: () => box },
      { head: "رُكّب", width: "38px", cell: () => box },
    ], 10, "قائمة القطع المطلوبة"));
    blocks.push(...productTableBlocks(snapshot, font, [
      { head: "الصورة", width: "50px", cell: (product) => productThumb(product, 40) },
      { head: "المنتج", cell: (product) => `<b>${escapeHtml(product.name)}</b>${product.manual ? `<div style="font-size:9.5px;color:${MUTED}">إضافة يدوية · غير مرتبط بالمخزون</div>` : ""}` },
      { head: "اللون / القياس", width: "90px", cell: (product) => (product.variant ? escapeHtml(product.variant) : "—") },
      { head: "العدد", width: "42px", cell: (product) => num(product.quantity) },
      { head: "ملاحظات الزبون والكادر", cell: (product) => noteLines(product.customerNote, product.internalNote) },
      { head: "جُهّز", width: "38px", cell: () => box },
    ], 10, "منتجات الحجز"));
    const instructions = [specs.installationInstructions, snapshot.installationDetails].filter(Boolean).join("\n");
    if (instructions) blocks.push(shell(font, `${sectionTitle("تعليمات التركيب")}<div style="white-space:pre-wrap;padding:8px 10px;background:${SOFT};border-radius:8px">${escapeHtml(instructions)}</div>`));
    blocks.push(checklistBlock("قائمة التجهيز", ["مطابقة القطع مع القائمة", "فحص الإضاءة والكهرباء", "تحميل القطع وتثبيتها بالسيارة", "تجهيز أدوات التركيب", "تصوير القطع قبل التحميل", "استلام مفتاح القاعة / التنسيق مع المسؤول"], font));
    blocks.push(checklistBlock("قائمة إكمال التركيب", ["مطابقة التنفيذ مع التصميم المعتمد", "تثبيت الإضاءة وتجربتها", "تنظيف المكان بعد التركيب", "تصوير الكوشة من عدة زوايا", "تسجيل أي نقص أو استبدال", "تسليم الكوشة لمسؤول القاعة"], font));
    if (snapshot.booking.finance) blocks.push(financeBlock(snapshot, font));
  } else {
    blocks.push(shell(font, `${sectionTitle("معلومات النقل")}${infoGrid([
      ["رقم الحجز", num(snapshot.booking.number)], ["تاريخ المناسبة", snapshot.booking.eventDate ? num(snapshot.booking.eventDate) : null], ["الوقت", snapshot.booking.eventTime ? num(snapshot.booking.eventTime) : null],
      ["المكان", snapshot.booking.venue ? escapeHtml(snapshot.booking.venue) : null], ["السيارة", escapeHtml(snapshot.transport?.vehicle ?? "—")], ["السائق", escapeHtml(snapshot.transport?.driver ?? "—")],
      ["موظف المخزن", "........................"],
    ])}`));
    const op = (component: AgreementSnapshot["components"][number], key: "prepared" | "loaded" | "returned" | "damaged" | "missing") => (component.operational ? num(component.operational[key]) : `<span style="color:${MUTED}">....</span>`);
    blocks.push(...componentTableBlocks(snapshot, font, [
      { head: "الصورة", width: "50px", cell: (component) => thumb(component, 40) },
      { head: "القطعة", cell: nameCell },
      { head: "المطلوب", width: "46px", cell: (component) => num(component.quantity) },
      { head: "المجهز", width: "44px", cell: (component) => op(component, "prepared") },
      { head: "المحمّل", width: "44px", cell: (component) => op(component, "loaded") },
      { head: "المُرجع", width: "44px", cell: (component) => op(component, "returned") },
      { head: "التالف", width: "40px", cell: (component) => op(component, "damaged") },
      { head: "المفقود", width: "40px", cell: (component) => op(component, "missing") },
      { head: "الرمز", width: "112px", cell: (component) => (component.code && options.barcodes?.[component.code] ? `<div style="height:26px;overflow:hidden">${options.barcodes[component.code]}</div>${num(component.code)}` : component.code ? num(component.code) : "—") },
    ], 11, "القطع والكميات"));
    blocks.push(...productTableBlocks(snapshot, font, [
      { head: "المنتج", cell: (product) => `<b>${escapeHtml(product.name)}</b>${product.variant ? `<div style="font-size:9.5px;color:${MUTED}">${escapeHtml(product.variant)}</div>` : ""}${product.manual ? `<div style="font-size:9.5px;color:${MUTED}">إضافة يدوية · غير مرتبط بالمخزون</div>` : ""}` },
      { head: "المطلوب", width: "46px", cell: (product) => num(product.quantity) },
      { head: "الرمز", width: "100px", cell: (product) => (product.code ? num(product.code) : "—") },
      { head: "ملاحظات", cell: (product) => noteLines(product.customerNote, product.internalNote) },
      { head: "جُهّز", width: "38px", cell: () => box },
      { head: "حُمّل", width: "38px", cell: () => box },
    ], 11, "منتجات الحجز"));
    blocks.push(shell(font, `${sectionTitle("التواقيع")}<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">${["موظف المخزن — التحميل", "السائق — الاستلام", "موظف المخزن — الإرجاع", "مسؤول الكوشات — المطابقة"].map((label) => `<div style="border:1px solid ${LINE};border-radius:8px;padding:8px;min-height:74px"><div style="font-size:10px;color:${MUTED}">${escapeHtml(label)}</div><div style="height:38px"></div><div style="border-top:1px dotted #999;font-size:9px;color:${MUTED}">الاسم / التوقيع / الوقت</div></div>`).join("")}</div>`));
  }
  return blocks.filter((block): block is string => Boolean(block));
}
