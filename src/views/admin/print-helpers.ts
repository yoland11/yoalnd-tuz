import { formatCurrency } from "@/lib/money";
import { localCairoFontFace } from "@/lib/local-fonts";
import { paginateWithTotals } from "@/lib/page-totals";
import { buildBrandedReceiptHtml, type BrandedReceiptDoc, type BrandedReceiptSize } from "@/lib/branded-receipt";
import { currentReceiptBrand, type ReceiptBrand } from "@/lib/receipt-brand";
import {
  buildSalesInvoiceThermalHtml,
  salesInvoiceThermalCss,
} from "@workspace/print-template";

/**
 * Single source for the AJN company-name fallback rendered on printed
 * documents when a caller does not pass an explicit `companyName`. Extracted
 * verbatim from the previously duplicated string literals in this file; the
 * printed output is byte-identical to before.
 */
const AJN_COMPANY_NAME = "مجموعة علي جان نهاد";

export type ThermalPaperSize = "58mm" | "80mm" | "a4" | "pdf";

export function thermalPageWidth(size: ThermalPaperSize) {
  return size === "58mm" ? "58mm" : size === "80mm" ? "80mm" : "A4";
}

export function thermalBaseCss(size: ThermalPaperSize, fontSize?: string) {
  const isNarrow = size === "58mm" || size === "80mm";
  const pageWidth = thermalPageWidth(size);
  const margin =
    size === "58mm" ? "2mm 3mm" : size === "80mm" ? "3mm 4mm" : "12mm";
  const bodyFontSize =
    fontSize ?? (size === "58mm" ? "8px" : isNarrow ? "9px" : "12px");

  return `
    ${localCairoFontFace()}
    @page { size: ${pageWidth} auto; margin: ${margin}; }
    * {
      box-sizing: border-box;
      color: #000 !important;
      text-shadow: none !important;
      box-shadow: none !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body {
      background: #fff !important;
      color: #000 !important;
      margin: 0;
      padding: 0;
      direction: rtl;
      font-family: Cairo, Tahoma, Arial, sans-serif;
      font-size: ${bodyFontSize};
      line-height: 1.55;
    }
    body, p, div, span, td, th, li {
      color: #000 !important;
    }
    .receipt, .qr-label {
      width: 100%;
      background: #fff !important;
    }
    .muted, .meta, .footer {
      color: #000 !important;
      opacity: 1 !important;
    }
    strong, b, .title, .company-name, .grand, .total, .section-title {
      font-weight: 700 !important;
      color: #000 !important;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      color: #000 !important;
    }
    th {
      background: #fff !important;
      color: #000 !important;
      border: 1px solid #000 !important;
      font-weight: 700 !important;
    }
    td {
      border-bottom: 1px solid #000 !important;
      color: #000 !important;
    }
    .divider {
      border: none !important;
      border-top: 1px dashed #000 !important;
      margin: 6px 0;
      opacity: 1 !important;
    }
    .qr, .qr-block {
      text-align: center;
      margin-top: 8px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    img.qr-code {
      display: block !important;
      width: 120px !important;
      height: 120px !important;
      object-fit: contain !important;
      image-rendering: pixelated;
      margin: 0 auto 4px !important;
      opacity: 1 !important;
    }
    img.logo {
      object-fit: contain !important;
      filter: none !important;
      opacity: 1 !important;
    }
    @media print {
      body { background: #fff !important; color: #000 !important; }
      * { color: #000 !important; }
    }
  `;
}

/**
 * Dedicated thermal-receipt stylesheet (58mm / 80mm ONLY).
 * Built from scratch for thermal printers — NOT a scaled A4 sheet.
 * Goals: 100% black, heavy weights, thick borders, minimal margins,
 * dynamic height (page height = content), tabular numbers, large crisp QR.
 */
export function thermalReceiptCss(size: "58mm" | "80mm") {
  const is58 = size === "58mm";
  const pad = is58 ? "1.5mm" : "2.5mm";
  const base = is58 ? "12px" : "13px";
  const qr = is58 ? 140 : 172;
  const logoH = is58 ? 34 : 46;

  return `
    ${localCairoFontFace()}
    @page { size: ${size} auto; margin: 0; }
    * {
      box-sizing: border-box;
      color: #000 !important;
      text-shadow: none !important;
      box-shadow: none !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html, body { margin: 0; padding: 0; background: #fff !important; }
    body {
      direction: rtl;
      font-family: Cairo, Tahoma, Arial, sans-serif;
      font-weight: 600;
      font-size: ${base};
      line-height: 1.3;
      color: #000 !important;
    }
    .receipt { width: 100%; padding: ${pad}; }
    .num { font-variant-numeric: tabular-nums; font-feature-settings: "tnum"; }
    .center { text-align: center; }
    /* Header */
    .r-head { text-align: center; margin-bottom: 3px; }
    .r-logo { height: ${logoH}px; width: auto; max-width: 72%; object-fit: contain; display: block; margin: 0 auto 3px; filter: grayscale(1) contrast(1.45); }
    .r-company { font-size: 1.65em; font-weight: 900; line-height: 1.12; }
    .r-sub { font-size: 0.92em; font-weight: 600; }
    /* Dividers — solid & thick for clean thermal output */
    .rule { border: 0; border-top: 1.5px solid #000; margin: 4px 0; }
    .rule.dashed { border-top: 1.5px dashed #000; }
    /* Key/value meta rows */
    .kv { display: flex; justify-content: space-between; gap: 8px; margin: 1.5px 0; font-weight: 700; }
    .kv .v { font-weight: 800; text-align: left; }
    .kv .v.big { font-size: 1.12em; }
    /* Items table */
    table.items { width: 100%; border-collapse: collapse; margin: 2px 0; }
    table.items th { font-weight: 900; border-top: 2px solid #000; border-bottom: 2px solid #000; padding: 3px 3px; text-align: center; }
    table.items th.name, table.items td.name { text-align: right; }
    table.items td { padding: 3px 3px; border-bottom: 1px solid #000; font-weight: 700; vertical-align: top; }
    table.items td.name { font-weight: 800; }
    table.items tr.ln2 td { border-bottom: 1.5px solid #000; padding-top: 0; }
    /* Totals */
    .totals { margin-top: 3px; }
    .totals .row { display: flex; justify-content: space-between; gap: 10px; font-weight: 700; margin: 2px 0; }
    .grand { display: flex; justify-content: space-between; gap: 10px; align-items: center; border: 2.5px solid #000; padding: 4px 6px; margin: 4px 0; font-size: 1.35em; font-weight: 900; }
    .payline { display: flex; justify-content: space-between; gap: 10px; font-weight: 800; font-size: 1.08em; margin: 2px 0; }
    .payline.remain { font-size: 1.2em; border: 1.5px solid #000; padding: 2px 5px; margin-top: 3px; }
    /* QR */
    .qr { text-align: center; margin-top: 6px; break-inside: avoid; page-break-inside: avoid; }
    .qr img { width: ${qr}px; height: ${qr}px; object-fit: contain; image-rendering: pixelated; display: block; margin: 0 auto 2px; }
    .qr .cap { font-weight: 700; font-size: 0.9em; }
    .thanks { text-align: center; font-weight: 800; font-size: 1.05em; margin-top: 5px; }
    @media print { * { color: #000 !important; } }
  `;
}

/**
 * Compact identification label for a booking. It deliberately excludes every
 * financial field so staff can attach it to equipment or paperwork safely.
 */
export function bookingThermalLabelCss(size: "58mm" | "80mm") {
  return `${thermalReceiptCss(size)}
    .booking-label .r-company { letter-spacing: .08em; }
    .booking-label .label-title { text-align:center; font-weight:900; font-size:1em; }
    .booking-label .kv { display:block; margin:6px 0; }
    .booking-label .kv > span:first-child { display:block; margin-bottom:1px; font-size:.88em; }
    .booking-label .kv .v { display:block; text-align:right; overflow-wrap:anywhere; }
    .booking-label .couple { font-size:1.35em; line-height:1.35; font-weight:900; }
    .booking-label .booking-no, .booking-label .event-date, .booking-label .phone { direction:ltr; text-align:right; font-weight:900; }
  `;
}

export type SalesInvoicePrintSize = "58mm" | "80mm" | "a4";

export type SalesInvoiceReceiptInput = {
  paperSize: SalesInvoicePrintSize;
  invoiceNo: string;
  issuedAt?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  employeeName?: string | null;
  items: Array<{
    productName: string;
    unit?: string | null;
    quantity: number | string;
    unitPrice: number | string;
    total: number | string;
  }>;
  subtotal?: number | string | null;
  discount?: number | string | null;
  tax?: number | string | null;
  offerDeliveryFee?: number | string | null;
  deliveryFee?: number | string | null;
  total: number | string;
  paid: number | string;
  remaining: number | string;
  notes?: string | null;
  qrDataUrl?: string | null;
  qrCaption?: string | null;
  logoUrl?: string | null;
  companyName?: string | null;
  companyPhone?: string | null;
  companyAddress?: string | null;
  footerText?: string | null;
  documentTitle?: string | null;
  showLogo?: boolean;
  showQr?: boolean;
  showCustomerPhone?: boolean;
  showEmployeeName?: boolean;
  showAddress?: boolean;
};

export type PurchaseInvoiceStatementInput = {
  invoiceNo: string;
  issuedAt?: string | null;
  supplierName?: string | null;
  supplierPhone?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  employeeName?: string | null;
  items: Array<{
    productName: string;
    variantLabel?: string | null;
    variantSku?: string | null;
    barcode?: string | null;
    quantity: number | string;
    unitPrice: number | string;
    total: number | string;
  }>;
  total: number | string;
  paid: number | string;
  remaining: number | string;
  supplierOutstanding?: number | string | null;
  notes?: string | null;
  payments?: Array<{
    date?: string | null;
    amount: number | string;
    paymentMethod?: string | null;
    employeeName?: string | null;
    notes?: string | null;
    status?: string | null;
  }>;
  logoUrl?: string | null;
  companyName?: string | null;
  companyPhone?: string | null;
  companyAddress?: string | null;
};

/** Escapes dynamic invoice content before it is written to a print-window HTML document. */
function escapePrintHtml(value: unknown) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character] ?? character,
  );
}

function thermalPaymentStatusLabel(
  status?: string | null,
  paid?: number | string,
  remaining?: number | string,
) {
  const normalized = String(status ?? "").toLowerCase();
  if (normalized === "overpaid") return "دفع أكثر من المطلوب";
  if (normalized === "paid" || (Number(remaining) <= 0 && Number(paid) > 0))
    return "مدفوع بالكامل";
  if (normalized === "partial" || Number(paid) > 0) return "مدفوع جزئياً";
  return "غير مدفوع";
}

function salesInvoiceSheetCss() {
  return `${sheetReportCss("a4")}
    @page { size: A4 portrait; margin: 12mm; }
    .sales-sheet { max-width: 186mm; margin: 0 auto; }
    .sales-sheet .r-head { text-align:center; border-bottom:2px solid #000; padding-bottom:8px; }
    .sales-sheet .r-logo { height:46px; max-width:120px; object-fit:contain; filter:grayscale(1) contrast(1.45); }
    .sales-sheet .r-company { font-size:18px; font-weight:900; }
    .sales-sheet .r-sub { font-weight:700; margin-top:2px; }
    .sales-sheet .rule { border:0; border-top:1.5px dashed #000; margin:9px 0; }
    .sales-sheet .kv-grid { display:grid; grid-template-columns:repeat(2,1fr); gap:6px 16px; }
    .sales-sheet .kv { display:flex; justify-content:space-between; gap:10px; border-bottom:1px dotted #000; padding:3px 0; font-weight:700; }
    .sales-sheet .items { width:100%; border-collapse:collapse; margin-top:10px; }
    .sales-sheet .items th,.sales-sheet .items td { border:1px solid #000; padding:6px; text-align:right; }
    .sales-sheet .items th { font-weight:900; }
    .sales-sheet .num { direction:ltr; unicode-bidi:embed; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .sales-sheet .totals { width:72mm; margin:12px 0 0 auto; }
    .sales-sheet .row,.sales-sheet .payline,.sales-sheet .grand { display:flex; justify-content:space-between; gap:12px; padding:4px 0; font-weight:700; }
    .sales-sheet .grand { border:2.5px solid #000; padding:7px; font-size:16px; font-weight:900; }
    .sales-sheet .remain { border:1.5px solid #000; padding:5px; font-weight:900; }
    .sales-sheet .qr { text-align:center; margin-top:12px; break-inside:avoid; page-break-inside:avoid; }
    .sales-sheet .qr img { width:112px; height:112px; object-fit:contain; image-rendering:pixelated; }
    .sales-sheet .thanks { text-align:center; margin-top:10px; font-weight:800; }
  `;
}

/**
 * Sales-only invoice print builder. Thermal layouts use the shared receipt CSS
 * while A4 remains an intentionally separate sheet mode.
 */
function salesInvoicePrintWindowFeatures(paperSize: SalesInvoicePrintSize) {
  const isThermal = paperSize === "58mm" || paperSize === "80mm";
  return isThermal ? "width=440,height=760" : "width=980,height=760";
}

/**
 * Open the browser print surface during the original user gesture. This keeps
 * local printing reliable on mobile after the invoice save request finishes.
 */
export function prepareSalesInvoicePrintWindow(
  paperSize: SalesInvoicePrintSize,
): Window {
  const popup = window.open(
    "",
    "_blank",
    salesInvoicePrintWindowFeatures(paperSize),
  );
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.write(
    '<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>AJN</title></head><body style="font-family:Tahoma,Arial,sans-serif;padding:24px">جارٍ حفظ الفاتورة وتجهيز الطباعة...</body></html>',
  );
  popup.document.close();
  return popup;
}

/**
 * The receipt identity (الإعدادات → «هوية الوصولات») printed on the thermal
 * sales invoice, the same one every branded receipt uses. The server sends the
 * same fields to the AJN Print Agent (src/server/remote-printing.ts).
 */
function salesThermalIdentity() {
  const brand = currentReceiptBrand();
  return {
    companyName: brand.name,
    companyPhone: brand.phones[0] ?? null,
    companyPhones: brand.phones,
    companyAddress: brand.address,
    tagline: brand.tagline,
    instagram: brand.instagram,
  };
}

/** Builds a hidden thermal receipt node for the real PDF export path. */
export function createSalesInvoiceThermalPdfElement(
  input: SalesInvoiceReceiptInput,
): HTMLDivElement {
  const documentHtml = buildSalesInvoiceThermalHtml({
    fontCss: localCairoFontFace(),
    paperSize: input.paperSize === "58mm" ? "58mm" : "80mm",
    invoiceNo: input.invoiceNo,
    issuedAt: input.issuedAt,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    paymentMethod: input.paymentMethod,
    paymentStatus: input.paymentStatus,
    employeeName: input.employeeName,
    items: input.items,
    subtotal: input.subtotal,
    discount: input.discount,
    tax: input.tax,
    offerDeliveryFee: input.offerDeliveryFee,
    deliveryFee: input.deliveryFee,
    total: input.total,
    paid: input.paid,
    remaining: input.remaining,
    notes: input.notes,
    qrImageUrl: input.qrDataUrl,
    qrCaption: input.qrCaption,
    logoUrl: input.logoUrl,
    ...salesThermalIdentity(),
    footerText: input.footerText,
    documentTitle: input.documentTitle,
    showLogo: input.showLogo,
    showQr: input.showQr,
    showCustomerPhone: input.showCustomerPhone,
    showEmployeeName: input.showEmployeeName,
    showAddress: input.showAddress,
  });
  const parsed = new DOMParser().parseFromString(documentHtml, "text/html");
  const wrapper = document.createElement("div");
  wrapper.dir = "rtl";
  wrapper.style.width = input.paperSize === "58mm" ? "58mm" : "80mm";
  wrapper.style.background = "#fff";
  wrapper.innerHTML = `<style>${parsed.head.querySelector("style")?.textContent ?? ""}</style>${parsed.body.innerHTML}`;
  return wrapper;
}

/**
 * Pure builder: the complete standalone Sales Invoice document (thermal OR A4),
 * WITHOUT any auto-print `<script>`. This is the single source of truth for the
 * sales-invoice print output; both the legacy popup path and the unified print
 * dialog render exactly this markup, so the two outputs can never drift.
 */
export function buildSalesInvoiceDocumentHtml(
  input: SalesInvoiceReceiptInput,
): string {
  const isThermal = input.paperSize === "58mm" || input.paperSize === "80mm";

  // Thermal invoice markup + number formatting live in @workspace/print-template
  // so browser printing and the AJN Print Agent stay byte-identical.
  if (isThermal) {
    return buildSalesInvoiceThermalHtml({
      fontCss: localCairoFontFace(),
      paperSize: input.paperSize as "58mm" | "80mm",
      invoiceNo: input.invoiceNo,
      issuedAt: input.issuedAt,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      paymentMethod: input.paymentMethod,
      paymentStatus: input.paymentStatus,
      employeeName: input.employeeName,
      items: input.items,
      subtotal: input.subtotal,
      discount: input.discount,
      tax: input.tax,
      offerDeliveryFee: input.offerDeliveryFee,
      deliveryFee: input.deliveryFee,
      total: input.total,
      paid: input.paid,
      remaining: input.remaining,
      notes: input.notes,
      qrImageUrl: input.qrDataUrl,
      qrCaption: input.qrCaption,
      logoUrl: input.logoUrl,
      ...salesThermalIdentity(),
      footerText: input.footerText,
      documentTitle: input.documentTitle,
      showLogo: input.showLogo,
      showQr: input.showQr,
      showCustomerPhone: input.showCustomerPhone,
      showEmployeeName: input.showEmployeeName,
      showAddress: input.showAddress,
    });
  }

  const esc = escapePrintHtml;
  const company = input.companyName?.trim() || AJN_COMPANY_NAME;
  const issuedAt = input.issuedAt ? new Date(input.issuedAt) : null;
  const dateTime =
    issuedAt && !Number.isNaN(issuedAt.getTime())
      ? new Intl.DateTimeFormat("en-CA", {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(issuedAt)
      : String(input.issuedAt ?? "");
  const kv = (label: string, value: unknown, className = "") =>
    value === undefined || value === null || String(value).trim() === ""
      ? ""
      : `<div class="kv"><span>${esc(label)}</span><span class="v ${className}">${esc(value)}</span></div>`;
  const paymentMethodLabel =
    (
      {
        cash: "نقدي",
        card: "بطاقة",
        transfer: "تحويل",
        credit: "آجل",
      } as Record<string, string>
    )[String(input.paymentMethod ?? "").toLowerCase()] ?? input.paymentMethod;
  const paymentStatus = thermalPaymentStatusLabel(
    input.paymentStatus,
    input.paid,
    input.remaining,
  );
  const amounts = {
    subtotal: Number(input.subtotal ?? 0),
    discount: Number(input.discount ?? 0),
    tax: Number(input.tax ?? 0),
    offerDelivery: Number(input.offerDeliveryFee ?? 0),
    delivery: Number(input.deliveryFee ?? 0),
  };
  const metaRows = [
    kv("رقم الفاتورة", input.invoiceNo, "num big"),
    kv("التاريخ والوقت", dateTime, "num"),
    kv("العميل", input.customerName),
    input.showCustomerPhone !== false
      ? kv("الهاتف", input.customerPhone, "num")
      : "",
    kv("نوع الدفع", paymentMethodLabel),
    kv("حالة الدفع", paymentStatus),
    input.showEmployeeName !== false ? kv("الموظف", input.employeeName) : "",
  ].join("");
  const itemRows = input.items
    .map(
      (item, index) =>
        `<tr><td class="num center">${index + 1}</td><td class="name">${esc(item.unit ? `${item.productName} (${item.unit})` : item.productName)}</td><td class="num center">${esc(item.quantity)}</td><td class="num center">${esc(formatCurrency(item.unitPrice))}</td><td class="num" style="text-align:left">${esc(formatCurrency(item.total))}</td></tr>`,
    )
    .join("");
  const itemHead =
    '<tr><th>#</th><th class="name">الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr>';
  const totals = `
    <div class="totals">
      ${amounts.subtotal ? `<div class="row"><span>المجموع الفرعي</span><span class="num">${esc(formatCurrency(amounts.subtotal))}</span></div>` : ""}
      ${amounts.discount > 0 ? `<div class="row"><span>الخصم</span><span class="num">- ${esc(formatCurrency(amounts.discount))}</span></div>` : ""}
      ${amounts.tax > 0 ? `<div class="row"><span>الضريبة</span><span class="num">${esc(formatCurrency(amounts.tax))}</span></div>` : ""}
      ${amounts.offerDelivery > 0 ? `<div class="row"><span>أجور توصيل العرض</span><span class="num">${esc(formatCurrency(amounts.offerDelivery))}</span></div>` : ""}
      ${amounts.delivery > 0 ? `<div class="row"><span>أجور التوصيل</span><span class="num">${esc(formatCurrency(amounts.delivery))}</span></div>` : ""}
      <div class="grand"><span>الإجمالي</span><span class="num">${esc(formatCurrency(input.total))}</span></div>
      <div class="payline"><span>المدفوع</span><span class="num">${esc(formatCurrency(input.paid))}</span></div>
      <div class="payline remain"><span>المتبقي</span><span class="num">${esc(formatCurrency(input.remaining))}</span></div>
    </div>`;
  const header = `<div class="r-head">
    ${input.showLogo !== false && input.logoUrl ? `<img class="r-logo" src="${esc(input.logoUrl)}" alt="" onerror="this.remove()">` : ""}
    <div class="r-company">${esc(company)}</div><div class="r-sub">لتنظيم المناسبات</div><div class="r-sub">${esc(input.documentTitle?.trim() || "فاتورة مبيعات")}</div>
  </div>`;
  const footer = `<div class="thanks">${esc(input.footerText?.trim() || "شكراً لاختياركم مجموعة علي جان نهاد")}</div>
    ${input.companyPhone ? `<div class="r-sub center num">${esc(input.companyPhone)}</div>` : ""}
    ${input.showAddress !== false && input.companyAddress ? `<div class="r-sub center">${esc(input.companyAddress)}</div>` : ""}`;
  const qr =
    input.showQr !== false && input.qrDataUrl
      ? `<div class="qr"><img src="${esc(input.qrDataUrl)}" alt="QR"><div class="cap num">${esc(input.qrCaption || input.invoiceNo)}</div></div>`
      : "";
  const body = `<main class="sales-sheet">${header}<hr class="rule"><div class="kv-grid">${metaRows}</div><table class="items"><thead>${itemHead}</thead><tbody>${itemRows}</tbody></table>${totals}${qr}${footer}</main>`;
  const css = salesInvoiceSheetCss();
  return `<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>${esc(input.invoiceNo)}</title><style>${css}</style></head><body>${body}</body></html>`;
}

/**
 * The branded A5 sales invoice (+ WhatsApp image) on the shared receipt
 * template. Same figures as the A4 invoice above; nothing is recalculated.
 * The 80mm invoice stays in @workspace/print-template (shared with the Print Agent).
 */
export function buildSalesInvoiceBrandedHtml(input: SalesInvoiceReceiptInput, brand?: ReceiptBrand): string {
  const issuedAt = input.issuedAt ? new Date(input.issuedAt) : null;
  const dateTime = issuedAt && !Number.isNaN(issuedAt.getTime())
    ? new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" }).format(issuedAt)
    : String(input.issuedAt ?? "");
  const method = ({ cash: "نقدي", card: "بطاقة", transfer: "تحويل", credit: "آجل" } as Record<string, string>)[String(input.paymentMethod ?? "").toLowerCase()] ?? input.paymentMethod;
  const amount = (value: unknown) => Number(value ?? 0);
  const optional = (label: string, value: unknown, sign = "") => (amount(value) > 0 ? [{ label, value: `${sign}${formatCurrency(amount(value))}` }] : []);
  return buildBrandedReceiptHtml({
    documentTitle: input.invoiceNo,
    title: input.documentTitle?.trim() || "فاتورة مبيعات",
    icon: "receipt",
    facts: [
      { label: "رقم الفاتورة", value: input.invoiceNo, icon: "receipt" },
      { label: "التاريخ والوقت", value: dateTime, icon: "calendar" },
      { label: "العميل", value: input.customerName, icon: "user" },
      { label: "الهاتف", value: input.showCustomerPhone !== false ? input.customerPhone : null, icon: "phone" },
      { label: "نوع الدفع", value: method, icon: "wallet" },
      { label: "حالة الدفع", value: thermalPaymentStatusLabel(input.paymentStatus, input.paid, input.remaining), icon: "layers" },
      { label: "الموظف", value: input.showEmployeeName !== false ? input.employeeName : null, icon: "id" },
    ],
    items: {
      columns: [
        { key: "i", label: "#", role: "index" },
        { key: "name", label: "الصنف", role: "name" },
        { key: "quantity", label: "الكمية", role: "number", wideOnly: true },
        { key: "unitPrice", label: "سعر الوحدة", role: "number", wideOnly: true },
        { key: "total", label: "الإجمالي", role: "total" },
      ],
      rows: input.items.map((item) => ({
        cells: { name: item.productName, quantity: item.quantity, unitPrice: formatCurrency(item.unitPrice), total: formatCurrency(item.total) },
        sub: item.unit || null,
      })),
    },
    totals: [
      ...(amount(input.subtotal) ? [{ label: "المجموع الفرعي", value: formatCurrency(amount(input.subtotal)) }] : []),
      ...optional("الخصم", input.discount, "- "),
      ...optional("الضريبة", input.tax),
      ...optional("أجور توصيل العرض", input.offerDeliveryFee),
      ...optional("أجور التوصيل", input.deliveryFee),
      { label: "الإجمالي", value: formatCurrency(input.total) },
      { label: "المدفوع", value: formatCurrency(input.paid) },
      { label: "المتبقي", value: formatCurrency(input.remaining), tone: "due" },
    ],
    notes: input.notes,
    qr: input.showQr !== false && input.qrDataUrl ? { url: "", caption: input.qrCaption || input.invoiceNo, image: input.qrDataUrl } : null,
    footNote: input.footerText?.trim() || null,
  }, "a5", brand);
}

export function openSalesInvoicePrintWindow(
  input: SalesInvoiceReceiptInput,
  existingWindow?: Window | null,
) {
  const popup =
    existingWindow && !existingWindow.closed
      ? existingWindow
      : window.open(
          "",
          "_blank",
          salesInvoicePrintWindowFeatures(input.paperSize),
        );
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  const html = buildSalesInvoiceDocumentHtml(input);
  popup.document.open();
  popup.document.write(
    html.replace("</body>", `${printWhenImagesReadyScript()}</body>`),
  );
  popup.document.close();
}

function purchasePaymentMethodLabel(value?: string | null) {
  return (
    {
      cash: "نقداً",
      card: "بطاقة",
      transfer: "تحويل",
      pos: "نقطة بيع",
      other: "أخرى",
      credit: "آجل",
    } as Record<string, string>
  )[String(value ?? "").toLowerCase()] ?? String(value ?? "—");
}

function purchasePaymentStatusLabel(value?: string | null) {
  return (
    {
      paid: "مدفوع بالكامل",
      partial: "مدفوع جزئياً",
      unpaid: "غير مدفوع",
      pending: "بانتظار الموافقة",
      approved: "معتمدة بانتظار التنفيذ",
      executed: "منفذة",
      rejected: "مرفوضة",
      reversed: "معكوسة",
    } as Record<string, string>
  )[String(value ?? "").toLowerCase()] ?? String(value ?? "غير مدفوع");
}

/**
 * Shared A4 purchase invoice statement used by both the browser printer and
 * the PDF exporter. Keeping the markup here prevents the purchase register
 * and supplier payment history from drifting into separate print designs.
 */
function purchaseInvoiceStatementMarkup(input: PurchaseInvoiceStatementInput) {
  const esc = escapePrintHtml;
  const company = input.companyName?.trim() || AJN_COMPANY_NAME;
  const invoiceDate = input.issuedAt
    ? new Intl.DateTimeFormat("en-CA", { dateStyle: "medium" }).format(
        new Date(input.issuedAt),
      )
    : "—";
  const items = input.items.length
    ? input.items
        .map(
          (item, index) =>
            `<tr><td class="num">${index + 1}</td><td>${esc(item.productName)}${item.variantLabel || item.variantSku || item.barcode ? `<small style="display:block;color:#555;margin-top:3px">${[item.variantLabel, item.variantSku ? `SKU: ${item.variantSku}` : null, item.barcode ? `باركود: ${item.barcode}` : null].filter(Boolean).map(esc).join(" · ")}</small>` : ""}</td><td class="num">${esc(item.quantity)}</td><td class="num">${esc(formatCurrency(item.unitPrice))}</td><td class="num">${esc(formatCurrency(item.total))}</td></tr>`,
        )
        .join("")
    : '<tr><td colspan="5" class="empty">لا توجد أصناف مسجلة</td></tr>';
  const payments = input.payments?.length
    ? input.payments
        .map(
          (payment, index) =>
            `<tr><td class="num">${index + 1}</td><td class="num">${esc(payment.date || "—")}</td><td class="num">${esc(formatCurrency(payment.amount))}</td><td>${esc(purchasePaymentMethodLabel(payment.paymentMethod))}</td><td>الصندوق الرئيسي</td><td>${esc(payment.employeeName || "—")}</td><td>${esc(payment.notes || "—")}</td><td>${esc(purchasePaymentStatusLabel(payment.status))}</td></tr>`,
        )
        .join("")
    : '<tr><td colspan="8" class="empty">لا توجد دفعات مسجلة</td></tr>';
  const supplierBalance = Number(input.supplierOutstanding ?? 0);

  return `<main class="report-sheet purchase-invoice-sheet">
    <header class="report-head"><div>${input.logoUrl ? `<img class="report-logo" src="${esc(input.logoUrl)}" alt="" onerror="this.remove()">` : ""}<div class="report-company">${esc(company)}</div><div class="report-meta">فاتورة مشتريات / كشف سداد مورد</div></div><div class="report-meta"><div><b>رقم الفاتورة:</b> <span class="num">${esc(input.invoiceNo)}</span></div><div><b>التاريخ:</b> <span class="num">${esc(invoiceDate)}</span></div></div></header>
    <section class="report-summary"><div class="report-stat"><span>المورد</span><strong>${esc(input.supplierName || "—")}</strong></div><div class="report-stat"><span>حالة الدفع</span><strong>${esc(purchasePaymentStatusLabel(input.paymentStatus))}</strong></div><div class="report-stat"><span>إجمالي الفاتورة</span><strong class="num">${esc(formatCurrency(input.total))}</strong></div><div class="report-stat"><span>رصيد المورد المستحق</span><strong class="num">${esc(formatCurrency(supplierBalance))}</strong></div></section>
    <section class="purchase-totals"><div><span>إجمالي المدفوع</span><b class="num">${esc(formatCurrency(input.paid))}</b></div><div><span>المبلغ المتبقي</span><b class="num">${esc(formatCurrency(input.remaining))}</b></div></section>
    <section><h2>أصناف فاتورة الشراء</h2><table class="report-table"><thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>سعر الشراء</th><th>الإجمالي</th></tr></thead><tbody>${items}</tbody></table></section>
    <section><h2>سجل الدفعات</h2><table class="report-table"><thead><tr><th>#</th><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th>الصندوق</th><th>الموظف</th><th>الملاحظة</th><th>الحالة</th></tr></thead><tbody>${payments}</tbody></table></section>
    ${input.notes ? `<section class="purchase-notes"><h2>ملاحظات</h2><p>${esc(input.notes)}</p></section>` : ""}
    <footer class="report-footer">تمت الطباعة في ${esc(new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" }).format(new Date()))}${input.companyPhone ? ` · ${esc(input.companyPhone)}` : ""}${input.companyAddress ? ` · ${esc(input.companyAddress)}` : ""}</footer>
  </main>`;
}

function purchaseInvoiceStatementCss() {
  return `${sheetReportCss("a4")}
    .purchase-invoice-sheet h2 { margin: 16px 0 7px; font-size: 14px; }
    .purchase-invoice-sheet .num { direction: ltr; unicode-bidi: embed; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .purchase-invoice-sheet .purchase-totals { display:grid; grid-template-columns:repeat(2, 1fr); gap:8px; margin:12px 0; }
    .purchase-invoice-sheet .purchase-totals > div { border:2px solid #000; padding:8px; display:flex; justify-content:space-between; gap:12px; font-weight:800; }
    .purchase-invoice-sheet .purchase-totals b { font-size:15px; }
    .purchase-invoice-sheet .empty { text-align:center; padding:12px; color:#000; }
    .purchase-invoice-sheet .purchase-notes { border:1px solid #000; padding:8px; margin-top:12px; }
    .purchase-invoice-sheet .purchase-notes h2 { margin-top:0; }
  `;
}

function purchaseInvoiceThermalMarkup(input: PurchaseInvoiceStatementInput) {
  const esc = escapePrintHtml;
  const company = input.companyName?.trim() || AJN_COMPANY_NAME;
  const issuedAt = input.issuedAt
    ? new Intl.DateTimeFormat("en-CA", { dateStyle: "medium" }).format(new Date(input.issuedAt))
    : "—";
  const items = input.items.length
    ? input.items.map((item) => `<div class="purchase-thermal-item"><strong>${esc(item.productName)}</strong>${item.variantLabel || item.variantSku || item.barcode ? `<small style="display:block;color:#444">${[item.variantLabel, item.variantSku ? `SKU: ${item.variantSku}` : null, item.barcode ? `باركود: ${item.barcode}` : null].filter(Boolean).map(esc).join(" · ")}</small>` : ""}<div><span class="num">${esc(item.quantity)} × ${esc(formatCurrency(item.unitPrice))}</span><b class="num">${esc(formatCurrency(item.total))}</b></div></div>`).join("")
    : '<p class="purchase-thermal-empty">لا توجد أصناف مسجلة</p>';

  return `<main class="purchase-thermal-receipt" data-paper-size="80mm">
    <header>${input.logoUrl ? `<img src="${esc(input.logoUrl)}" alt="" onerror="this.remove()">` : ""}<h1>${esc(company)}</h1><p>فاتورة مشتريات</p></header>
    <section class="purchase-thermal-meta"><div><span>رقم الفاتورة</span><b class="num">${esc(input.invoiceNo)}</b></div><div><span>التاريخ</span><b class="num">${esc(issuedAt)}</b></div><div><span>المورد</span><b>${esc(input.supplierName || "—")}</b></div><div><span>حالة الدفع</span><b>${esc(purchasePaymentStatusLabel(input.paymentStatus))}</b></div></section>
    <section class="purchase-thermal-items">${items}</section>
    <section class="purchase-thermal-totals"><div><span>الإجمالي</span><b class="num">${esc(formatCurrency(input.total))}</b></div><div><span>المدفوع</span><b class="num">${esc(formatCurrency(input.paid))}</b></div><div class="remaining"><span>المتبقي</span><b class="num">${esc(formatCurrency(input.remaining))}</b></div></section>
    ${input.notes ? `<section class="purchase-thermal-notes"><b>ملاحظات</b><p>${esc(input.notes)}</p></section>` : ""}
    <footer>${input.companyPhone ? `<div class="num">${esc(input.companyPhone)}</div>` : ""}<p>شكراً لكم</p></footer>
  </main>`;
}

function purchaseInvoiceThermalCss() {
  return `
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body { width: 80mm; max-width: 80mm; margin: 0 !important; padding: 0 !important; background: #fff; color: #000; direction: rtl; font-family: Tahoma, Arial, sans-serif; }
    body { display: flex; justify-content: center; }
    .purchase-thermal-receipt { width: 64mm; max-width: 64mm; padding: 4mm 0; font-size: 10px; line-height: 1.55; overflow: hidden; }
    .purchase-thermal-receipt header { text-align: center; border-bottom: 1px dashed #000; padding-bottom: 3mm; }
    .purchase-thermal-receipt header img { display: block; max-width: 30mm; max-height: 15mm; margin: 0 auto 2mm; object-fit: contain; }
    .purchase-thermal-receipt h1 { margin: 0; font-size: 16px; }
    .purchase-thermal-receipt header p, .purchase-thermal-receipt footer p { margin: 1mm 0 0; }
    .purchase-thermal-meta { padding: 2mm 0; border-bottom: 1px dashed #000; }
    .purchase-thermal-meta > div, .purchase-thermal-totals > div, .purchase-thermal-item > div { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 1mm 3mm; }
    .purchase-thermal-meta span, .purchase-thermal-meta b, .purchase-thermal-totals span, .purchase-thermal-totals b, .purchase-thermal-item span, .purchase-thermal-item b { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
    .purchase-thermal-meta b, .purchase-thermal-item b { text-align: left; }
    .purchase-thermal-items { border-bottom: 1px dashed #000; }
    .purchase-thermal-item { padding: 2mm 0; border-bottom: 1px dotted #777; break-inside: avoid; page-break-inside: avoid; }
    .purchase-thermal-item:last-child { border-bottom: 0; }
    .purchase-thermal-item > strong { display: block; margin-bottom: 1mm; overflow-wrap: anywhere; }
    .purchase-thermal-totals { padding: 2mm 0; border-bottom: 1px dashed #000; }
    .purchase-thermal-totals > div { padding: .5mm 0; }
    .purchase-thermal-totals .remaining { font-size: 12px; font-weight: 800; border-top: 1px solid #000; margin-top: 1mm; padding-top: 1.5mm; }
    .purchase-thermal-notes { padding: 2mm 0; border-bottom: 1px dashed #000; overflow-wrap: anywhere; }
    .purchase-thermal-notes p { margin: 1mm 0 0; white-space: pre-wrap; }
    .purchase-thermal-empty, .purchase-thermal-receipt footer { text-align: center; }
    .purchase-thermal-receipt footer { padding-top: 3mm; }
    .num { direction: ltr; unicode-bidi: isolate; font-variant-numeric: tabular-nums; }
    @media print { html,body { width:80mm; max-width:80mm; margin:0 !important; padding:0 !important; } body > :not(.purchase-thermal-receipt) { display:none !important; } }
  `;
}

export function createPurchaseInvoicePrintElement(
  input: PurchaseInvoiceStatementInput,
): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.dir = "rtl";
  wrapper.style.width = "794px";
  wrapper.style.background = "#fff";
  wrapper.innerHTML = `<style>${purchaseInvoiceStatementCss()}</style>${purchaseInvoiceStatementMarkup(input)}`;
  return wrapper;
}

/**
 * Opens the print surface during the original click. Fetching invoice details
 * first causes browsers to block the popup and leave the user with a blank tab.
 */
export function preparePurchaseInvoicePrintWindow(): Window {
  const popup = window.open("", "_blank", "width=980,height=860");
  if (!popup) {
    throw new Error("تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى.");
  }
  // Keep the returned window accessible until the invoice has been loaded.
  // Assigning to `opener` can throw in Chromium and leaves the new tab at
  // about:blank before the loading markup below is written.
  popup.document.open();
  popup.document.write('<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>AJN</title></head><body style="font-family:Tahoma,Arial,sans-serif;padding:24px">جارٍ تجهيز الفاتورة للطباعة…</body></html>');
  popup.document.close();
  return popup;
}

export function openPurchaseInvoicePrintWindow(
  input: PurchaseInvoiceStatementInput,
  existingWindow?: Window | null,
  paperSize: "a4" | "80mm" = "a4",
) {
  const popup = existingWindow && !existingWindow.closed
    ? existingWindow
    : preparePurchaseInvoicePrintWindow();
  popup.document.open();
  popup.document.write(buildPurchaseInvoicePrintHtml(input, paperSize));
  popup.document.close();
}

export function buildPurchaseInvoicePrintHtml(
  input: PurchaseInvoiceStatementInput,
  paperSize: "a4" | "80mm" = "a4",
) {
  const thermal = paperSize === "80mm";
  const css = thermal ? purchaseInvoiceThermalCss() : purchaseInvoiceStatementCss();
  const markup = thermal ? purchaseInvoiceThermalMarkup(input) : purchaseInvoiceStatementMarkup(input);
  const viewport = thermal ? '<meta name="viewport" content="width=device-width,initial-scale=1">' : "";
  return `<!doctype html><html dir="rtl"><head><meta charset="utf-8">${viewport}<title>${escapePrintHtml(input.invoiceNo)}</title><style>${css}</style></head><body>${markup}${printWhenImagesReadyScript()}</body></html>`;
}

export function sheetReportCss(size: "a4" | "a5" = "a4") {
  const page = size === "a5" ? "A5" : "A4";
  const margin = size === "a5" ? "10mm" : "14mm";
  const base = size === "a5" ? "11px" : "12px";
  return `
    ${localCairoFontFace()}
    @page { size: ${page} portrait; margin: ${margin}; }
    * { box-sizing: border-box; }
    html, body { margin: 0; background: #fff; color: #000; direction: rtl; font-family: Cairo, Tahoma, Arial, sans-serif; font-size: ${base}; }
    .report-sheet { width: 100%; background: #fff; color: #000; }
    .report-head { display: flex; align-items: center; justify-content: space-between; gap: 18px; border-bottom: 2px solid #000; padding-bottom: 10px; margin-bottom: 12px; }
    .report-logo { width: auto; height: ${size === "a5" ? "40px" : "52px"}; object-fit: contain; }
    .report-company { font-size: 18px; font-weight: 800; }
    .report-title { font-size: 20px; font-weight: 800; }
    .report-meta { font-size: 11px; font-weight: 600; line-height: 1.8; }
    .report-summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
    .report-stat { border: 1px solid #000; padding: 7px; }
    .report-stat strong { display: block; margin-top: 3px; font-size: 14px; }
    table.report-table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    .report-table th { background: #f2f2f2; border: 1px solid #000; padding: 6px; font-weight: 800; text-align: right; }
    .report-table td { border: 1px solid #000; padding: 6px; vertical-align: top; }
    .report-footer { margin-top: 12px; border-top: 1px solid #000; padding-top: 7px; text-align: center; font-size: 10px; }
    @media print { body { background: #fff !important; } .report-sheet { box-shadow: none !important; } }
  `;
}

/** Shared A4 landscape asset-sale report used by print and PDF export. */
export function assetSalesReportCss() {
  return `${sheetReportCss("a4")}
    @page { size: A4 landscape; margin: 9mm; }
    .asset-sales-sheet { min-height: 190mm; }
    .asset-sales-sheet .report-summary { grid-template-columns: repeat(5, 1fr); }
    .asset-sales-sheet .report-table { font-size: 8.5px; }
    .asset-sales-sheet .report-table thead { display: table-header-group; }
    .asset-sales-sheet .report-table tr { break-inside: avoid; page-break-inside: avoid; }
    .asset-sales-sheet .num { direction: ltr; white-space: nowrap; font-variant-numeric: tabular-nums; }
    .asset-sales-sheet .profit { font-weight: 800; }
    .asset-sales-sheet .filter-note { border: 1px solid #000; padding: 6px; margin: 8px 0; font-size: 9px; }
  `;
}

/** A4 employee custody statement; shared so every branch prints the same form. */
export function custodyStatementCss() {
  return `${sheetReportCss("a4")}
    .custody-statement .signatures { display:flex; justify-content:space-between; gap:40px; margin-top:42px; }
    .custody-statement .signatures div { width:42%; border-top:1px dashed #000; padding-top:8px; text-align:center; }
    .custody-statement .report-table { margin-top:14px; }
  `;
}

export type CustomerStatementPrintTransaction = {
  reference: string;
  date: string;
  serviceType: string;
  total: number;
  paid: number;
  remaining: number;
  paymentHistory?: Array<{ date: string; amount: number; reference?: string }>;
};

export type CustomerStatementPrintInput = {
  companyName?: string;
  logoUrl?: string;
  companyAddress?: string | null;
  companyPhone?: string | null;
  companyWebsite?: string | null;
  customerName: string;
  customerPhone?: string | null;
  periodFrom?: string;
  periodTo?: string;
  totalCharges: number;
  totalPayments: number;
  outstandingBalance: number;
  customerCredit?: number;
  transactions: CustomerStatementPrintTransaction[];
};

function customerStatementLocalDateKey(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function customerStatementDateInRange(value: string, from?: string, to?: string) {
  const key = customerStatementLocalDateKey(value);
  if (!key) return false;
  return (!from || key >= from) && (!to || key <= to);
}

export function filterCustomerStatementTransactions(
  transactions: CustomerStatementPrintTransaction[],
  from?: string,
  to?: string,
) {
  if (!from && !to) return transactions;
  return transactions
    .filter((transaction) => customerStatementDateInRange(transaction.date, from, to))
    .map((transaction) => {
      const paymentHistory = (transaction.paymentHistory ?? []).filter((payment) =>
        customerStatementDateInRange(payment.date, from, to),
      );
      const paid = paymentHistory.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
      return {
        ...transaction,
        paymentHistory,
        paid,
        remaining: Math.max(Number(transaction.total || 0) - paid, 0),
      };
    });
}

export function customerStatementTransactionTotals(transactions: CustomerStatementPrintTransaction[]) {
  return transactions.reduce(
    (totals, transaction) => ({
      totalCharges: totals.totalCharges + Number(transaction.total || 0),
      totalPayments: totals.totalPayments + Number(transaction.paid || 0),
      outstandingBalance: totals.outstandingBalance + Number(transaction.remaining || 0),
    }),
    { totalCharges: 0, totalPayments: 0, outstandingBalance: 0 },
  );
}

/** Shared A4 customer-account statement used by both browser print and PDF export. */
export function customerStatementSheetCss() {
  return `${sheetReportCss("a4")}
    @page { size: A4 portrait; margin: 15mm; }
    html,body { width:auto; min-width:0; min-height:0; overflow:visible; }
    body { padding:15mm; }
    .customer-statement-sheet { display:block; position:static; width:180mm; max-width:180mm; margin:0 auto; overflow:visible; transform:none; zoom:1; }
    .customer-statement-sheet .statement-head { display:grid; grid-template-columns:42mm minmax(0,1fr) 42mm; align-items:center; gap:8mm; min-height:25mm; padding-bottom:6mm; border-bottom:1.5px solid #000; }
    .customer-statement-sheet .statement-logo { display:block; width:auto; max-width:38mm; height:20mm; object-fit:contain; object-position:right center; }
    .customer-statement-sheet .statement-title { text-align:center; font-size:22px; font-weight:800; }
    .customer-statement-sheet .statement-company { min-width:0; text-align:left; font-size:12px; font-weight:800; line-height:1.55; }
    .customer-statement-sheet .statement-company-contact { display:block; font-size:8.5px; font-weight:600; overflow-wrap:anywhere; }
    .customer-statement-sheet .statement-period { margin:5mm 0; text-align:center; font-size:11px; font-weight:700; }
    .customer-statement-sheet .statement-meta { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:3mm 12mm; margin-bottom:6mm; padding:4mm; border:1px solid #000; font-size:10.5px; }
    .customer-statement-sheet .statement-meta div { display:flex; min-width:0; gap:5px; }
    .customer-statement-sheet .statement-meta strong { font-weight:800; }
    .customer-statement-sheet .statement-meta span { min-width:0; overflow-wrap:anywhere; }
    .customer-statement-sheet .statement-table { table-layout:fixed; font-size:10px; }
    .customer-statement-sheet .statement-table thead { display:table-header-group; }
    .customer-statement-sheet .statement-table th { background:#111827; color:#fff; border-color:#111827; padding:7px 5px; text-align:center; }
    .customer-statement-sheet .statement-table td { padding:7px 5px; text-align:center; }
    .customer-statement-sheet .statement-table td.description { text-align:right; }
    .customer-statement-sheet .statement-table tr { break-inside:avoid; page-break-inside:avoid; }
    .customer-statement-sheet .num,.customer-statement-sheet .reference { direction:ltr; unicode-bidi:isolate; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .customer-statement-sheet .statement-totals { display:block !important; visibility:visible !important; position:static; width:100%; margin-top:7mm; border:1px solid #000; overflow:visible; break-inside:avoid; page-break-inside:avoid; }
    .customer-statement-sheet .statement-total { display:grid !important; visibility:visible !important; grid-template-columns:1fr 1fr; min-height:10mm; align-items:center; padding:0 6mm; border-bottom:1px solid #000; }
    .customer-statement-sheet .statement-total:last-child { border-bottom:0; }
    .customer-statement-sheet .statement-total strong:last-child { text-align:left; }
    .customer-statement-sheet .statement-footer { display:block !important; visibility:visible !important; margin-top:8mm; padding-top:3mm; border-top:1px solid #000; text-align:center; font-size:9px; line-height:1.7; break-inside:avoid; page-break-inside:avoid; }
    .customer-statement-pdf-host { position:fixed; left:-10000px; top:0; width:180mm; max-width:180mm; overflow:visible; background:#fff; color:#000; }
    @media screen {
      .customer-statement-sheet { box-shadow:0 8px 28px rgba(0,0,0,.12); }
    }
    @media print {
      html,body { width:auto !important; min-width:0 !important; min-height:0 !important; margin:0 !important; padding:0 !important; overflow:visible !important; background:#fff !important; }
      aside,nav,button,[role="navigation"],.sidebar,.no-print,.filters,.search,.toaster,[data-sonner-toaster] { display:none !important; }
      .customer-statement-sheet { display:block !important; visibility:visible !important; position:static !important; width:180mm !important; max-width:180mm !important; margin:0 auto !important; overflow:visible !important; transform:none !important; zoom:1 !important; box-shadow:none !important; }
      .customer-statement-sheet .statement-head,.customer-statement-sheet .statement-period,.customer-statement-sheet .statement-meta,.customer-statement-sheet .statement-table,.customer-statement-sheet .statement-totals,.customer-statement-sheet .statement-footer { visibility:visible !important; }
      * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    }
  `;
}

// Identical output to `escapePrintHtml` (& is replaced first, so later passes
// never re-encode it). Aliased to the single canonical escaper — no behaviour
// change; the name is kept so existing call sites stay untouched.
const statementEsc = escapePrintHtml;

export function customerStatementPrintHtml(input: CustomerStatementPrintInput) {
  const transactions = [...input.transactions];
  const dates = transactions.map((transaction) => new Date(transaction.date)).filter((date) => !Number.isNaN(date.getTime())).sort((a, b) => a.getTime() - b.getTime());
  const dateText = (date: Date) => date.toLocaleDateString("ar-IQ-u-nu-latn");
  const selectedDateText = (value?: string) => value ? dateText(new Date(`${value}T00:00:00`)) : "";
  const hasSelectedPeriod = Boolean(input.periodFrom || input.periodTo);
  const periodFrom = selectedDateText(input.periodFrom) || (hasSelectedPeriod ? "بداية السجل" : dates.length ? dateText(dates[0]) : "—");
  const periodTo = selectedDateText(input.periodTo) || (hasSelectedPeriod ? "نهاية السجل" : dates.length ? dateText(dates[dates.length - 1]) : "—");
  const rows = transactions.map((transaction) => `<tr><td>${statementEsc(dateText(new Date(transaction.date)))}</td><td class="reference">${statementEsc(transaction.reference)}</td><td class="description">${statementEsc(transaction.serviceType)}</td><td class="num">${statementEsc(formatCurrency(transaction.total))}</td><td class="num">${statementEsc(formatCurrency(transaction.paid))}</td><td class="num">${statementEsc(formatCurrency(transaction.remaining))}</td></tr>`).join("") || "<tr><td colspan=\"6\" style=\"text-align:center;padding:18px\">لا توجد فواتير لهذا العميل</td></tr>";
  const logo = input.logoUrl ? `<img class="statement-logo" src="${statementEsc(input.logoUrl)}" alt="AJN" onerror="this.remove()">` : "<div></div>";
  const companyContact = [input.companyAddress, input.companyPhone, input.companyWebsite].filter(Boolean).map((value) => `<span class="statement-company-contact">${statementEsc(value)}</span>`).join("");
  const footerContact = [input.companyPhone, input.companyWebsite].filter(Boolean).map(statementEsc).join(" · ");
  return `<main class="report-sheet customer-statement-sheet"><header class="statement-head">${logo}<h1 class="statement-title">كشف حساب العميل</h1><div class="statement-company">${statementEsc(input.companyName || AJN_COMPANY_NAME)}${companyContact}</div></header><div class="statement-period">الفترة من ${statementEsc(periodFrom)} إلى ${statementEsc(periodTo)}</div><section class="statement-meta"><div><strong>اسم العميل:</strong><span>${statementEsc(input.customerName)}</span></div><div><strong>رقم الهاتف:</strong><span class="num">${statementEsc(input.customerPhone || "—")}</span></div><div><strong>تاريخ الطباعة:</strong><span>${statementEsc(dateText(new Date()))}</span></div><div><strong>فترة الكشف:</strong><span>${statementEsc(periodFrom)} — ${statementEsc(periodTo)}</span></div></section><table class="report-table statement-table"><thead><tr><th>التاريخ</th><th>رقم الفاتورة</th><th>البيان</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th></tr></thead><tbody>${rows}</tbody></table><section class="statement-totals"><div class="statement-total"><strong>إجمالي عدد الفواتير</strong><strong class="num">${statementEsc(transactions.length)}</strong></div><div class="statement-total"><strong>إجمالي المبلغ</strong><strong class="num">${statementEsc(formatCurrency(input.totalCharges))}</strong></div><div class="statement-total"><strong>إجمالي المدفوع</strong><strong class="num">${statementEsc(formatCurrency(input.totalPayments))}</strong></div><div class="statement-total"><strong>إجمالي المتبقي</strong><strong class="num">${statementEsc(formatCurrency(input.outstandingBalance))}</strong></div></section><footer class="statement-footer">${statementEsc(input.companyName || AJN_COMPANY_NAME)}${footerContact ? `<br>${footerContact}` : ""}</footer></main>`;
}

export function openCustomerStatementPrintWindow(input: CustomerStatementPrintInput) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>كشف حساب العميل</title><style>${customerStatementSheetCss()}</style></head><body>${customerStatementPrintHtml(input)}${printWhenImagesReadyScript()}</body></html>`);
  popup.document.close();
}

export type SalesInvoiceRegisterPrintRow = {
  invoiceNo: string;
  date: string;
  customerName?: string | null;
  total: string | number;
  paidAmount: string | number;
  remainingAmount: string | number;
  paymentStatus?: string | null;
  paymentMethod?: string | null;
  employeeName?: string | null;
  branchName?: string | null;
};

export type SalesInvoiceRegisterPrintInput = {
  companyName?: string | null;
  logoUrl?: string | null;
  companyPhone?: string | null;
  companyAddress?: string | null;
  companyWebsite?: string | null;
  employeeName: string;
  periodFrom?: string | null;
  periodTo?: string | null;
  filters?: string[];
  rows: SalesInvoiceRegisterPrintRow[];
  totalSales: string | number;
  totalPaid: string | number;
  totalRemaining: string | number;
};

const salesInvoiceRegisterPaymentStatusAr: Record<string, string> = {
  paid: "مدفوع بالكامل",
  partial: "مدفوع جزئياً",
  unpaid: "غير مدفوع",
  overpaid: "مدفوع بزيادة",
};

const salesInvoiceRegisterPaymentMethodAr: Record<string, string> = {
  cash: "نقداً",
  card: "بطاقة",
  transfer: "تحويل",
  credit: "آجل",
};

/** A4 RTL report shared by the sales register browser print and PDF export. */
export function salesInvoiceRegisterSheetCss() {
  return `${sheetReportCss("a4")}
    @page { size: A4 landscape; margin: 9mm; }
    .sales-register-sheet { min-height: 190mm; }
    .sales-register-sheet .report-head { align-items:flex-start; }
    .sales-register-sheet .register-logo { width:auto; max-width:36mm; height:18mm; object-fit:contain; }
    .sales-register-sheet .register-subtitle { margin:3px 0 0; font-size:10px; color:#333; }
    .sales-register-sheet .register-meta { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px; margin:10px 0; border:1px solid #000; padding:7px; font-size:10px; }
    .sales-register-sheet .register-meta strong { display:block; margin-bottom:2px; }
    .sales-register-sheet .register-filters { margin:0 0 10px; font-size:9px; color:#333; }
    .sales-register-sheet .report-summary { grid-template-columns:repeat(4,1fr); }
    .sales-register-sheet .report-table { font-size:9px; }
    .sales-register-sheet .report-table thead { display:table-header-group; }
    .sales-register-sheet .report-table th { text-align:center; padding:5px 4px; }
    .sales-register-sheet .report-table td { padding:5px 4px; text-align:center; }
    .sales-register-sheet .report-table td.name { text-align:right; }
    .sales-register-sheet .report-table th,.sales-register-sheet .report-table td { line-height:1.35; white-space:nowrap; }
    .sales-register-sheet .report-table tr { break-inside:avoid; page-break-inside:avoid; }
    .sales-register-sheet .register-page + .register-page { break-before:page; page-break-before:always; }
    .sales-register-sheet .register-continued { display:flex; justify-content:space-between; gap:8px; margin:0 0 5px; font-size:10px; font-weight:700; }
    .sales-register-sheet .register-pageno { margin:4px 0 0; text-align:left; font-size:9px; color:#333; }
    .sales-register-sheet .page-totals { break-inside:avoid; page-break-inside:avoid; }
    .sales-register-sheet .page-totals td { background:#f2f2f2; font-weight:800; }
    .sales-register-sheet .page-totals tr:first-child td { border-top:2px solid #000; }
    .sales-register-sheet .page-totals td.label { text-align:right; }
    .sales-register-sheet .page-totals tr.grand td { background:#e4e4e4; font-size:10px; }
    .sales-register-sheet .num { direction:ltr; unicode-bidi:isolate; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .sales-register-sheet .empty-row { padding:18px !important; text-align:center !important; }
    .sales-register-pdf-host { position:fixed; left:-10000px; top:0; width:279mm; padding:0; overflow:visible; background:#fff; color:#000; }
    @media print {
      html,body { margin:0 !important; padding:0 !important; background:#fff !important; }
      .sales-register-sheet { width:100% !important; box-shadow:none !important; }
      .sales-register-sheet .report-table,.sales-register-sheet .report-summary,.sales-register-sheet .register-meta { visibility:visible !important; }
      * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    }
  `;
}

export function salesInvoiceRegisterPrintHtml(input: SalesInvoiceRegisterPrintInput) {
  const dateText = (value?: string | null) => value ? statementDate(value) : "—";
  const paymentStatus = (value?: string | null) => salesInvoiceRegisterPaymentStatusAr[String(value ?? "")] || String(value || "—");
  const paymentMethod = (value?: string | null) => salesInvoiceRegisterPaymentMethodAr[String(value ?? "")] || String(value || "—");
  // Rows per printed A4-landscape page: the first page also carries the header, meta and summary
  // cards. Cells do not wrap (long names are shortened), so every row has the same height and each
  // page keeps its own totals at the bottom.
  const REGISTER_FIRST_PAGE_ROWS = 14;
  const REGISTER_OTHER_PAGE_ROWS = 24;
  const money = (value: number | string | null | undefined) => statementEsc(formatCurrency(value ?? 0));
  // Shortened as text (not a CSS clip box): html2canvas cuts clipped Arabic text in half in the PDF.
  const clipText = (value: string, max: number) => { const chars = Array.from(value); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value; };
  const rowHtml = (row: SalesInvoiceRegisterPrintRow, index: number) => `<tr><td class="num">${statementEsc(index + 1)}</td><td class="num">${statementEsc(row.invoiceNo)}</td><td class="num">${statementEsc(dateText(row.date))}</td><td class="name">${statementEsc(clipText(row.customerName || "عميل نقدي", 40))}</td><td class="num">${money(row.total)}</td><td class="num">${money(row.paidAmount)}</td><td class="num">${money(row.remainingAmount)}</td><td>${statementEsc(paymentStatus(row.paymentStatus))}</td><td>${statementEsc(paymentMethod(row.paymentMethod))}</td><td class="name">${statementEsc(clipText(row.employeeName || "—", 24))}</td></tr>`;
  const pages = paginateWithTotals(
    input.rows,
    ["total", "paidAmount", "remainingAmount"] as const,
    (row, key) => row[key],
    { firstPage: REGISTER_FIRST_PAGE_ROWS, otherPages: REGISTER_OTHER_PAGE_ROWS },
  );
  const totalsRow = (label: string, count: number, totals: { total: number; paidAmount: number; remainingAmount: number }, grand = false) =>
    `<tr${grand ? " class=\"grand\"" : ""}><td class="label" colspan="4">${statementEsc(label)} <span class="num">(${statementEsc(count)} فاتورة)</span></td><td class="num">${money(totals.total)}</td><td class="num">${money(totals.paidAmount)}</td><td class="num">${money(totals.remainingAmount)}</td><td colspan="3"></td></tr>`;
  const tableHead = "<thead><tr><th>#</th><th>رقم الفاتورة</th><th>التاريخ</th><th>العميل</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th>حالة الدفع</th><th>طريقة الدفع</th><th>الموظف</th></tr></thead>";
  const pageTotalsHtml = (page: (typeof pages)[number]) => {
    const last = page.page === page.pageCount;
    if (page.pageCount === 1) return totalsRow("المجموع", page.rows.length, page.pageTotals, true);
    return totalsRow("مجموع هذه الصفحة", page.rows.length, page.pageTotals)
      + totalsRow(last ? "المجموع الكلي لكل الصفحات" : "المجموع المتراكم حتى هذه الصفحة", page.runningCount, page.runningTotals, last);
  };
  const logo = input.logoUrl ? `<img class="register-logo" src="${statementEsc(input.logoUrl)}" alt="AJN" onerror="this.remove()">` : "<div></div>";
  const contact = [input.companyAddress, input.companyPhone, input.companyWebsite].filter(Boolean).map(statementEsc).join(" · ");
  const period = input.periodFrom || input.periodTo ? `${dateText(input.periodFrom)} — ${dateText(input.periodTo)}` : "كل الفترات";
  const filters = input.filters?.filter(Boolean).join(" · ") || "بدون فلاتر إضافية";
  const companyTitle = statementEsc(input.companyName || AJN_COMPANY_NAME);
  const tables = pages.length
    ? pages.map((page) => `<section class="register-page">${page.page > 1 ? `<div class="register-continued"><span>${companyTitle} — سجل فواتير المبيعات (تابع)</span><span>${statementEsc(input.employeeName)}</span></div>` : ""}<table class="report-table">${tableHead}<tbody>${page.rows.map((row, offset) => rowHtml(row, page.start + offset)).join("")}</tbody><tbody class="page-totals">${pageTotalsHtml(page)}</tbody></table>${page.pageCount > 1 ? `<p class="register-pageno">صفحة <span class="num">${statementEsc(page.page)}</span> من <span class="num">${statementEsc(page.pageCount)}</span></p>` : ""}</section>`).join("")
    : `<table class="report-table">${tableHead}<tbody><tr><td colspan="10" class="empty-row">لا توجد فواتير مطابقة للفلاتر المحددة.</td></tr></tbody></table>`;
  return `<main class="report-sheet sales-register-sheet"><header class="report-head">${logo}<div><div class="report-company">${statementEsc(input.companyName || AJN_COMPANY_NAME)}</div><h1 class="report-title">سجل فواتير المبيعات</h1><p class="register-subtitle">تقرير حسب الموظف والفلاتر المحددة</p></div><div class="report-meta">تاريخ الطباعة: <span class="num">${statementEsc(englishDateTime.format(new Date()))}</span><br>عدد الفواتير: <span class="num">${statementEsc(input.rows.length)}</span></div></header><section class="register-meta"><div><strong>الموظف</strong><span>${statementEsc(input.employeeName)}</span></div><div><strong>الفترة</strong><span class="num">${statementEsc(period)}</span></div><div><strong>الفلاتر</strong><span>${statementEsc(filters)}</span></div></section><section class="report-summary"><div class="report-stat"><span>عدد الفواتير</span><strong class="num">${statementEsc(input.rows.length)}</strong></div><div class="report-stat"><span>إجمالي المبيعات</span><strong class="num">${statementEsc(formatCurrency(input.totalSales))}</strong></div><div class="report-stat"><span>إجمالي المدفوع</span><strong class="num">${statementEsc(formatCurrency(input.totalPaid))}</strong></div><div class="report-stat"><span>إجمالي المتبقي</span><strong class="num">${statementEsc(formatCurrency(input.totalRemaining))}</strong></div></section>${tables}<footer class="report-footer">${statementEsc(input.companyName || AJN_COMPANY_NAME)}${contact ? `<br>${contact}` : ""}</footer></main>`;
}

export function openSalesInvoiceRegisterPrintWindow(input: SalesInvoiceRegisterPrintInput) {
  const popup = window.open("", "_blank", "width=1280,height=820");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>سجل فواتير المبيعات</title><style>${salesInvoiceRegisterSheetCss()}</style></head><body>${salesInvoiceRegisterPrintHtml(input)}${printWhenImagesReadyScript()}</body></html>`);
  popup.document.close();
}

export type EmployeeAccountStatementPayment = {
  date: string;
  amount: number;
  method?: string | null;
  reference?: string | null;
  status?: string | null;
  recordedBy?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
};

export type EmployeeAccountStatementTransaction = {
  date: string;
  type: string;
  direction: "addition" | "deduction";
  amount: number;
  reference?: string | null;
  description?: string | null;
  status?: string | null;
};

export type EmployeeAccountStatementPrintInput = {
  companyName?: string;
  logoUrl?: string;
  companyPhone?: string | null;
  companyAddress?: string | null;
  companyEmail?: string | null;
  statementNumber: string;
  employeeName: string;
  employeeCode?: string | null;
  department?: string | null;
  jobTitle?: string | null;
  periodStart: string;
  periodEnd: string;
  baseSalary: number;
  attendance: {
    scheduledDays: number;
    attendedDays: number;
    absentDays: number;
    paidLeaveDays: number;
    unpaidLeaveDays: number;
    workingHours: number;
    lateMinutes: number;
    earlyLeaveMinutes: number;
  };
  overtimeHours: number;
  overtimeAmount: number;
  bonuses: number;
  allowances: number;
  otherEarnings: number;
  deductions: number;
  advances: number;
  grossSalary: number;
  amountPaid: number;
  remainingBalance: number;
  netSalary: number;
  payments: EmployeeAccountStatementPayment[];
  transactions?: EmployeeAccountStatementTransaction[];
};

/** A4 employee salary/account statement shared by browser printing and PDF export. */
export function employeeAccountStatementSheetCss() {
  return `${sheetReportCss("a4")}
    @page { size: A4 portrait; margin: 11mm; }
    .employee-account-statement { max-width:188mm; margin:0 auto; }
    .employee-account-statement .report-head { align-items:flex-start; }
    .employee-account-statement .company-contact { margin-top:3px; font-size:9px; line-height:1.65; }
    .employee-account-statement .statement-id { direction:ltr; unicode-bidi:isolate; font-variant-numeric:tabular-nums; }
    .employee-account-statement .employee-card { display:grid; grid-template-columns:repeat(4,1fr); gap:0; border:1px solid #000; margin:10px 0; }
    .employee-account-statement .employee-field { min-height:52px; padding:7px; border-inline-start:1px solid #000; }
    .employee-account-statement .employee-field:first-child { border-inline-start:0; }
    .employee-account-statement .employee-field span { display:block; font-size:9px; margin-bottom:3px; }
    .employee-account-statement .employee-field strong { display:block; font-size:11px; }
    .employee-account-statement .statement-summary { grid-template-columns:repeat(4,1fr); }
    .employee-account-statement .statement-summary .net { border-width:2px; }
    .employee-account-statement .statement-section { margin-top:12px; break-inside:avoid; page-break-inside:avoid; }
    .employee-account-statement .statement-section.allow-break { break-inside:auto; page-break-inside:auto; }
    .employee-account-statement .section-title { border-bottom:1.5px solid #000; padding-bottom:4px; margin-bottom:6px; font-size:12px; font-weight:800; }
    .employee-account-statement .attendance-grid { display:grid; grid-template-columns:repeat(4,1fr); border:1px solid #000; }
    .employee-account-statement .attendance-item { padding:6px; border-inline-start:1px solid #000; border-bottom:1px solid #000; }
    .employee-account-statement .attendance-item:nth-child(4n + 1) { border-inline-start:0; }
    .employee-account-statement .attendance-item:nth-last-child(-n + 4) { border-bottom:0; }
    .employee-account-statement .attendance-item span { display:block; font-size:9px; }
    .employee-account-statement .attendance-item strong { display:block; margin-top:2px; font-size:11px; }
    .employee-account-statement .financial-columns { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
    .employee-account-statement .financial-table { width:100%; border-collapse:collapse; }
    .employee-account-statement .financial-table td { border:1px solid #000; padding:5px 7px; }
    .employee-account-statement .financial-table td:last-child { width:42%; text-align:left; }
    .employee-account-statement .ledger-table { font-size:9px; }
    .employee-account-statement .ledger-table thead { display:table-header-group; }
    .employee-account-statement .ledger-table th,
    .employee-account-statement .ledger-table td { padding:4px; }
    .employee-account-statement .ledger-table tr { break-inside:avoid; page-break-inside:avoid; }
    .employee-account-statement .num { direction:ltr; unicode-bidi:isolate; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .employee-account-statement .empty-row { text-align:center; padding:16px !important; }
    .employee-account-statement-pdf-host { position:fixed; left:-10000px; top:0; width:188mm; padding:0; background:#fff; color:#000; }
    @media print {
      nav, aside, button, .no-print { display:none !important; }
      .employee-account-statement { width:100%; max-width:none; }
    }
  `;
}

const englishNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const englishDate = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit" });
const englishDateTime = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });

function statementDate(value: string) {
  if (!value) return "—";
  const date = new Date(value.length <= 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value : englishDate.format(date);
}

function statementMoney(value: number) {
  return formatCurrency(Number.isFinite(Number(value)) ? Number(value) : 0);
}

export function employeeAccountStatementPrintHtml(input: EmployeeAccountStatementPrintInput) {
  const info = [input.companyAddress, input.companyPhone, input.companyEmail].filter(Boolean).map(statementEsc).join(" · ");
  const attendance = [
    ["أيام الدوام", input.attendance.scheduledDays],
    ["أيام الحضور", input.attendance.attendedDays],
    ["أيام الغياب", input.attendance.absentDays],
    ["إجازة مدفوعة", input.attendance.paidLeaveDays],
    ["إجازة غير مدفوعة", input.attendance.unpaidLeaveDays],
    ["ساعات العمل", input.attendance.workingHours],
    ["دقائق التأخير", input.attendance.lateMinutes],
    ["دقائق الانصراف المبكر", input.attendance.earlyLeaveMinutes],
  ].map(([label, value]) => `<div class="attendance-item"><span>${label}</span><strong class="num">${statementEsc(englishNumber.format(Number(value) || 0))}</strong></div>`).join("");
  const earnings: Array<[string, number]> = [
    ["الراتب الأساسي", input.baseSalary],
    ["العمل الإضافي", input.overtimeAmount],
    ["المكافآت", input.bonuses],
    ["البدلات", input.allowances],
    ["إضافات وعمولات أخرى", input.otherEarnings],
    ["إجمالي الراتب", input.grossSalary],
  ];
  const settlement: Array<[string, number]> = [
    ["إجمالي الاستقطاعات", input.deductions],
    ["السلف", input.advances],
    ["الدفعات", input.amountPaid],
    ["الرصيد المتبقي", input.remainingBalance],
    ["صافي الراتب", input.netSalary],
  ];
  const financialRows = (rows: Array<[string, number]>) => rows.map(([label, value]) => `<tr><td>${label}</td><td class="num">${statementEsc(statementMoney(value))}</td></tr>`).join("");
  const paymentRows = input.payments.map((payment) => ({ date: payment.date, html: `<tr><td class="num">${statementEsc(statementDate(payment.date))}</td><td>دفعة راتب${payment.method ? ` · ${statementEsc(payment.method)}` : ""}</td><td class="statement-id">${statementEsc(payment.reference || "—")}</td><td class="num">${statementEsc(statementMoney(payment.amount))}</td><td>${statementEsc(payment.status || "مسجلة")}${payment.recordedBy ? `<br><small>${statementEsc(payment.recordedBy)}</small>` : ""}</td></tr>` }));
  const transactionRows = (input.transactions || []).map((transaction) => ({ date: transaction.date, html: `<tr><td class="num">${statementEsc(statementDate(transaction.date))}</td><td>${transaction.direction === "addition" ? "إضافة" : "استقطاع"} · ${statementEsc(transaction.type)}</td><td class="statement-id">${statementEsc(transaction.reference || "—")}</td><td class="num">${statementEsc(statementMoney(transaction.amount))}</td><td>${statementEsc(transaction.status || "مسجلة")}${transaction.description ? `<br><small>${statementEsc(transaction.description)}</small>` : ""}</td></tr>` }));
  const ledgerRows = [...paymentRows, ...transactionRows].sort((a, b) => String(b.date).localeCompare(String(a.date))).map((entry) => entry.html).join("") || `<tr><td class="empty-row" colspan="5">لا توجد معاملات أو دفعات مسجلة لهذه الفترة</td></tr>`;
  return `<main class="report-sheet employee-account-statement">
    <header class="report-head"><div><div class="report-company">${statementEsc(input.companyName || AJN_COMPANY_NAME)}</div><div class="report-title">كشف حساب موظف</div>${info ? `<div class="company-contact">${info}</div>` : ""}</div>${input.logoUrl ? `<img class="report-logo" src="${statementEsc(input.logoUrl)}" alt="AJN" onerror="this.remove()">` : ""}<div class="report-meta">رقم الكشف: <span class="statement-id">${statementEsc(input.statementNumber)}</span><br>تاريخ الطباعة: <span class="num">${statementEsc(englishDateTime.format(new Date()))}</span></div></header>
    <section class="employee-card"><div class="employee-field"><span>الموظف</span><strong>${statementEsc(input.employeeName)}</strong></div><div class="employee-field"><span>الرمز الوظيفي</span><strong class="statement-id">${statementEsc(input.employeeCode || "—")}</strong></div><div class="employee-field"><span>القسم / المسمى</span><strong>${statementEsc([input.department, input.jobTitle].filter(Boolean).join(" · ") || "—")}</strong></div><div class="employee-field"><span>فترة الكشف</span><strong class="num">${statementEsc(statementDate(input.periodStart))} — ${statementEsc(statementDate(input.periodEnd))}</strong></div></section>
    <section class="report-summary statement-summary"><div class="report-stat">الراتب الأساسي<strong class="num">${statementEsc(statementMoney(input.baseSalary))}</strong></div><div class="report-stat">الدفعات<strong class="num">${statementEsc(statementMoney(input.amountPaid))}</strong></div><div class="report-stat">الرصيد المتبقي<strong class="num">${statementEsc(statementMoney(input.remainingBalance))}</strong></div><div class="report-stat net">صافي الراتب<strong class="num">${statementEsc(statementMoney(input.netSalary))}</strong></div></section>
    <section class="statement-section"><div class="section-title">ملخص الحضور والإضافي</div><div class="attendance-grid">${attendance}</div><div class="report-meta" style="margin-top:5px">ساعات الإضافي: <span class="num">${statementEsc(englishNumber.format(Number(input.overtimeHours) || 0))}</span> · قيمة الإضافي: <span class="num">${statementEsc(statementMoney(input.overtimeAmount))}</span></div></section>
    <section class="statement-section"><div class="section-title">التفاصيل المالية</div><div class="financial-columns"><table class="financial-table"><tbody>${financialRows(earnings)}</tbody></table><table class="financial-table"><tbody>${financialRows(settlement)}</tbody></table></div></section>
    <section class="statement-section allow-break"><div class="section-title">سجل المعاملات والدفعات</div><table class="report-table ledger-table"><thead><tr><th>التاريخ</th><th>البيان</th><th>المرجع</th><th>المبلغ</th><th>الحالة / المنفذ</th></tr></thead><tbody>${ledgerRows}</tbody></table></section>
    <footer class="report-footer">كشف مالي للقراءة فقط صادر من نظام AJN · لا ينشئ أو يعدل أي قيد محاسبي</footer>
  </main>`;
}

export function openEmployeeAccountStatementPrintWindow(input: EmployeeAccountStatementPrintInput) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>كشف حساب ${statementEsc(input.employeeName)}</title><style>${employeeAccountStatementSheetCss()}</style></head><body>${employeeAccountStatementPrintHtml(input)}${printWhenImagesReadyScript()}</body></html>`);
  popup.document.close();
}

/**
 * Shared depreciation report styles.  Both the browser print window and the
 * downloadable PDF preview use this builder so A4 and thermal never drift.
 */
export function depreciationReportCss(kind: "a4" | "80mm") {
  if (kind === "80mm")
    return `${thermalReceiptCss("80mm")}
    .depreciation-thermal .asset { padding:4px 0; border-bottom:1.5px solid #000; }
    .depreciation-thermal .asset b { display:block; font-size:1.03em; }
    .depreciation-thermal .asset .line { display:flex; justify-content:space-between; gap:5px; font-size:.88em; }
    .depreciation-thermal .filter-note { font-size:.82em; line-height:1.45; }
  `;
  return `${sheetReportCss("a4")}
    @page { size:A4 portrait; margin:10mm; }
    .depreciation-sheet { min-height:277mm; }
    .depreciation-sheet .report-summary { grid-template-columns:repeat(5,1fr); }
    .depreciation-sheet .filter-note { border:1px solid #000; padding:7px; margin:10px 0; font-size:10px; }
    .depreciation-sheet .report-table { font-size:9px; }
    .depreciation-sheet .report-table thead { display:table-header-group; }
    .depreciation-sheet .report-table tr { break-inside:avoid; page-break-inside:avoid; }
    .depreciation-sheet .report-table .num { direction:ltr; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .depreciation-sheet .print-page { position:fixed; bottom:2mm; left:10mm; right:10mm; display:flex; justify-content:space-between; font-size:9px; }
    .depreciation-sheet .page-counter:after { content:"صفحة " counter(page); }
  `;
}

export type ThermalReceiptRow = {
  label: string;
  value: string | number | null | undefined;
  strong?: boolean;
};

export type ThermalReceiptInput = {
  /** Document title, e.g. "قسيمة راتب" or "وصل سداد قرض". */
  title: string;
  docNo?: string | null;
  dateTime?: string | null;
  rows: ThermalReceiptRow[];
  /** Bold headline amount inside the framed total box. */
  amountLabel?: string;
  amountValue?: string | number | null;
  /** Extra pay lines rendered under the total (already formatted). */
  extraLines?: Array<{ label: string; value: string | number }>;
  statusText?: string | null;
  notes?: string | null;
  companyName?: string | null;
  companyPhone?: string | null;
  logoUrl?: string | null;
  footerText?: string | null;
};

/**
 * Shared receipt for NON-item documents (salary, loan repayment, vehicle
 * partnership payouts…) on the branded template (src/lib/branded-receipt.ts):
 * 80mm/58mm thermal by default, or the branded A5 page. Read-only: it only
 * renders values passed in; it performs no financial calculation. The company
 * identity comes from the receipt settings (companyName/logoUrl/companyPhone
 * are kept for older callers and no longer override it).
 */
export function buildThermalReceiptHtml(input: ThermalReceiptInput, size: BrandedReceiptSize = "80mm", brand?: ReceiptBrand): string {
  return buildBrandedReceiptHtml(thermalReceiptDoc(input, size), size, brand);
}

function thermalReceiptDoc(input: ThermalReceiptInput & { state?: BrandedReceiptDoc["state"]; signatures?: string[] }, size: BrandedReceiptSize): BrandedReceiptDoc {
  return {
    documentTitle: input.docNo || input.title,
    title: input.title,
    icon: "receipt",
    state: input.state ?? null,
    facts: [
      { label: "رقم الوصل", value: input.docNo, icon: "receipt" },
      { label: "التاريخ والوقت", value: input.dateTime, icon: "calendar" },
      ...input.rows.map((row) => ({ label: row.label, value: row.value })),
      { label: "الحالة", value: input.statusText },
    ],
    totals: [
      ...(input.amountValue === undefined || input.amountValue === null ? [] : [{ label: input.amountLabel || "الإجمالي", value: input.amountValue, tone: "due" as const }]),
      ...(input.extraLines ?? []).map((line) => ({ label: line.label, value: line.value })),
    ],
    notes: input.notes?.trim() || null,
    footNote: input.footerText?.trim() || "وصل للقراءة والطباعة فقط",
    signatures: size === "a5" ? input.signatures : undefined,
    hideQr: true,
  };
}

/** Shared A4 salary-slip layout. Keep salary printing out of view-local CSS. */
export function salarySlipCss() {
  return `
    ${sheetReportCss("a4")}
    .salary-slip { border: 1px solid #111; padding: 9mm; min-height: 180mm; }
    .salary-person { display: grid; grid-template-columns: repeat(2,1fr); gap: 8px; margin: 14px 0; }
    .salary-person .field { border: 1px solid #bbb; padding: 8px; min-height: 52px; }
    .salary-person .field span { display:block; font-size:10px; margin-bottom:4px; }
    .salary-person .field b { font-size:13px; }
    .salary-components { width:100%; border-collapse:collapse; margin-top:12px; font-variant-numeric:tabular-nums; }
    .salary-components th,.salary-components td { border:1px solid #111; padding:7px; text-align:right; }
    .salary-components th { background:#f2f2f2; font-weight:800; }
    .salary-net { display:flex; justify-content:space-between; align-items:center; border:2px solid #111; padding:12px; margin-top:14px; font-size:18px; font-weight:800; }
    .salary-signatures { display:flex; justify-content:space-between; gap:30px; margin-top:35px; }
    .salary-signatures div { width:42%; border-top:1px dashed #111; padding-top:7px; text-align:center; }
    .salary-slip .qr-block { margin-top:14px; text-align:center; break-inside:avoid; page-break-inside:avoid; }
    .salary-slip .qr-code { width:96px; height:96px; object-fit:contain; image-rendering:pixelated; display:block; margin:0 auto 4px; }
    .salary-slip .qr-block small { display:block; font-variant-numeric:tabular-nums; }
  `;
}

export type SimpleSalarySlipPrintInput = {
  companyName?: string | null;
  logoUrl?: string | null;
  employeeName: string;
  department?: string | null;
  month: string;
  baseSalary: number;
  bonus: number;
  deduction: number;
  netSalary: number;
  paymentStatus: "paid" | "unpaid" | string;
  paidAt?: string | null;
};

/**
 * Pure builder for a simple salary slip on the branded receipt: A5 page ("a4"
 * is accepted for older callers and prints the A5 page) or 80mm/58mm. No
 * auto-print script and no financial mutation — every amount is passed in
 * already computed. An unpaid slip says it is not proof of payment.
 */
export function buildSimpleSalarySlipDocumentHtml(
  input: SimpleSalarySlipPrintInput,
  paperSize: SalesInvoicePrintSize | "a5" = "a5",
  brand?: ReceiptBrand,
): string {
  const paid = input.paymentStatus === "paid";
  const size: BrandedReceiptSize = paperSize === "58mm" || paperSize === "80mm" ? paperSize : "a5";
  return buildBrandedReceiptHtml(thermalReceiptDoc({
    title: "قسيمة راتب موظف",
    docNo: input.month,
    dateTime: englishDateTime.format(new Date()),
    rows: [
      { label: "الموظف", value: input.employeeName, strong: true },
      { label: "القسم", value: input.department || "—" },
      { label: "تاريخ الصرف", value: input.paidAt ? statementDate(input.paidAt) : "—" },
    ],
    amountLabel: "صافي الراتب",
    amountValue: statementMoney(input.netSalary),
    extraLines: [
      { label: "الراتب الأساسي", value: statementMoney(input.baseSalary) },
      { label: "المكافأة", value: statementMoney(input.bonus) },
      { label: "الخصم", value: statementMoney(input.deduction) },
    ],
    statusText: paid ? "تم الصرف" : "غير مصروف",
    state: paid ? null : { text: "الراتب غير مصروف بعد — هذه القسيمة لا تثبت الصرف" },
    signatures: ["توقيع الموظف", "اعتماد الإدارة"],
    footerText: "قسيمة للقراءة والطباعة فقط · لا تنشئ أو تعدل أي حركة مالية",
  }, size), size, brand);
}

/** A4 print window for the new simple salary module. */
export function openSimpleSalarySlipPrintWindow(input: SimpleSalarySlipPrintInput) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.open();
  popup.document.write(
    buildSimpleSalarySlipDocumentHtml(input, "a5").replace(
      "</body>",
      `${printWhenImagesReadyScript()}</body>`,
    ),
  );
  popup.document.close();
}

export type CompanyLoanPrintInput = {
  loanNo: string;
  lenderName: string;
  lenderPhone?: string | null;
  originalAmount: number;
  totalRepaid: number;
  remainingAmount: number;
  receivedDate: string;
  agreementDate?: string | null;
  dueDate?: string | null;
  paymentMethod: string;
  referenceNo?: string | null;
  notes?: string | null;
  status: string;
  repayments: Array<{ repaymentNo: string; paymentDate: string; amount: number; paymentMethod: string; cashAccount?: string | null; status: string; notes?: string | null }>;
};

const loanStatusAr: Record<string, string> = { pending: "بانتظار الموافقة", active: "نشط", partially_repaid: "مسدد جزئياً", fully_repaid: "مسدد بالكامل", cancelled: "ملغي", rejected: "مرفوض", executed: "منفذ", reversed: "معكوس", partially_reversed: "عكس جزئي" };
const loanMethodAr: Record<string, string> = { cash: "نقد", transfer: "تحويل", card: "بطاقة", pos: "نقطة بيع", other: "أخرى" };

/** Pure A4 builder for a company-loan statement (report-only — no thermal). */
export function buildCompanyLoanStatementDocumentHtml(input: CompanyLoanPrintInput): string {
  const cell = (label: string, value: unknown) => `<div class="loan-field"><span>${statementEsc(label)}</span><b>${statementEsc(value || "—")}</b></div>`;
  const rows = input.repayments.length ? input.repayments.map((item) => `<tr><td class="num">${statementEsc(item.repaymentNo)}</td><td class="num">${statementEsc(statementDate(item.paymentDate))}</td><td class="num">${statementEsc(statementMoney(item.amount))}</td><td>${statementEsc(loanMethodAr[item.paymentMethod] || item.paymentMethod)}</td><td>${statementEsc(item.cashAccount || "الصندوق الرئيسي")}</td><td>${statementEsc(loanStatusAr[item.status] || item.status)}</td></tr>`).join("") : `<tr><td colspan="6" class="empty-row">لا توجد دفعات سداد مسجلة.</td></tr>`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>كشف التزام ${statementEsc(input.loanNo)}</title><style>${sheetReportCss("a4")}.loan-sheet{min-height:250mm}.loan-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin:15px 0}.loan-field{border:1px solid #111;padding:8px;min-height:50px}.loan-field span{display:block;color:#555;font-size:10px;margin-bottom:4px}.loan-note{border:1px solid #111;padding:10px;white-space:pre-wrap;margin:12px 0}.loan-summary{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0}.loan-summary div{border:1px solid #111;padding:9px}.loan-summary span{display:block;font-size:10px}.loan-summary b{font-size:15px}.loan-sheet table{width:100%;border-collapse:collapse;margin-top:10px}.loan-sheet th,.loan-sheet td{border:1px solid #111;padding:7px;text-align:right}.loan-sheet th{background:#f2f2f2}.num{font-variant-numeric:tabular-nums}@media(max-width:640px){.loan-grid,.loan-summary{grid-template-columns:1fr}}</style></head><body><main class="report-sheet loan-sheet"><header class="report-head"><div><div class="report-company">${AJN_COMPANY_NAME}</div><div class="report-title">كشف قرض وتمويل — التزام</div><p>هذا القرض التزام على الشركة وليس إيراداً تشغيلياً.</p></div><div class="report-meta">رقم القرض: <b class="num">${statementEsc(input.loanNo)}</b><br>تاريخ الطباعة: <span class="num">${statementEsc(englishDateTime.format(new Date()))}</span></div></header><section class="loan-grid">${cell("المقرض", input.lenderName)}${cell("رقم الهاتف", input.lenderPhone)}${cell("تاريخ الاستلام", statementDate(input.receivedDate))}${cell("تاريخ الاتفاق", input.agreementDate ? statementDate(input.agreementDate) : "—")}${cell("تاريخ الاستحقاق", input.dueDate ? statementDate(input.dueDate) : "—")}${cell("طريقة الاستلام", loanMethodAr[input.paymentMethod] || input.paymentMethod)}${cell("رقم المرجع", input.referenceNo)}${cell("الحالة", loanStatusAr[input.status] || input.status)}</section><section class="loan-summary"><div><span>أصل القرض</span><b class="num">${statementEsc(statementMoney(input.originalAmount))}</b></div><div><span>إجمالي المسدد</span><b class="num">${statementEsc(statementMoney(input.totalRepaid))}</b></div><div><span>الالتزام المتبقي</span><b class="num">${statementEsc(statementMoney(input.remainingAmount))}</b></div></section><section class="loan-note"><b>الملاحظات</b><br>${statementEsc(input.notes || "لا توجد ملاحظات")}</section><h2>سجل السداد</h2><table><thead><tr><th>رقم السداد</th><th>التاريخ</th><th>المبلغ</th><th>الطريقة</th><th>الصندوق / الحساب</th><th>الحالة</th></tr></thead><tbody>${rows}</tbody></table><footer class="report-footer">كشف للقراءة والطباعة فقط — لا ينشئ ولا يعدل أي حركة مالية.</footer></main></body></html>`;
}

/** Shared A4 RTL print builder for company-loan statements. */
export function openCompanyLoanStatementPrintWindow(input: CompanyLoanPrintInput) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.open();
  popup.document.write(
    buildCompanyLoanStatementDocumentHtml(input).replace(
      "</body>",
      `${printWhenImagesReadyScript()}</body>`,
    ),
  );
  popup.document.close();
}

/**
 * Pure builder for a single company-loan repayment receipt on the branded
 * receipt: A5 page ("a4" is accepted for older callers) or 80mm/58mm.
 * No auto-print script; read-only. A repayment that is not executed says so.
 */
export function buildCompanyLoanRepaymentReceiptDocumentHtml(
  input: Omit<CompanyLoanPrintInput, "repayments"> & { repayment: CompanyLoanPrintInput["repayments"][number] },
  paperSize: SalesInvoicePrintSize | "a5" = "a5",
  brand?: ReceiptBrand,
): string {
  const r = input.repayment;
  const size: BrandedReceiptSize = paperSize === "58mm" || paperSize === "80mm" ? paperSize : "a5";
  const statusText = loanStatusAr[r.status] || r.status;
  const done = r.status === "executed";
  return buildBrandedReceiptHtml(thermalReceiptDoc({
    title: "وصل سداد قرض",
    docNo: r.repaymentNo,
    dateTime: statementDate(r.paymentDate),
    rows: [
      { label: "رقم القرض", value: input.loanNo },
      { label: "المقرض", value: input.lenderName, strong: true },
      { label: "طريقة الدفع", value: loanMethodAr[r.paymentMethod] || r.paymentMethod },
      { label: "الصندوق / الحساب", value: r.cashAccount || "الصندوق الرئيسي" },
    ],
    amountLabel: "المبلغ المسدد",
    amountValue: statementMoney(r.amount),
    extraLines: [{ label: "المتبقي بعد السداد", value: statementMoney(input.remainingAmount) }],
    statusText,
    state: done ? null : { text: `${statusText}: هذا الوصل لا يثبت السداد`, tone: r.status === "pending" ? "warn" : "danger" },
    notes: r.notes || undefined,
    signatures: ["توقيع المقرض", "توقيع المحاسب"],
    footerText: "وصل للقراءة والطباعة فقط — لا ينشئ ولا يعدل أي حركة مالية.",
  }, size), size, brand);
}

/** Printable receipt for one approved/executed company-loan repayment. */
export function openCompanyLoanRepaymentReceiptPrintWindow(input: Omit<CompanyLoanPrintInput, "repayments"> & { repayment: CompanyLoanPrintInput["repayments"][number] }) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.open();
  popup.document.write(
    buildCompanyLoanRepaymentReceiptDocumentHtml(input, "a5").replace(
      "</body>",
      `${printWhenImagesReadyScript()}</body>`,
    ),
  );
  popup.document.close();
}

/** A4 portrait sheet containing two identical compact luxury invoices for cutting. */
export function luxuryDuplicateInvoiceCss() {
  return `
    @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&display=swap');
    ${localCairoFontFace()}
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    html, body { margin:0; padding:0; background:#fffdf9; direction:rtl; font-family:Cairo,Tahoma,Arial,sans-serif; color:#7a3e52; }
    .luxury-invoice-page { width:210mm; min-height:297mm; padding:5mm 7mm; background:linear-gradient(135deg,#fffdf9 0%,#fff7f0 52%,#fffdf9 100%); }
    .luxury-invoice-copy { position:relative; height:140mm; overflow:hidden; padding:5mm; border:0.45mm solid #d8a94d; border-radius:5mm 5mm 2.5mm 2.5mm; background:linear-gradient(145deg,rgba(255,253,249,.98),rgba(255,239,239,.86)); }
    .luxury-invoice-copy:before,.luxury-invoice-copy:after { content:""; position:absolute; width:31mm; height:31mm; pointer-events:none; opacity:.62; background:radial-gradient(circle at 24% 26%,#f9bdc6 0 10%,transparent 11%),radial-gradient(circle at 42% 17%,#eab166 0 5%,transparent 6%),radial-gradient(circle at 58% 30%,#f5d9a4 0 4%,transparent 5%),radial-gradient(circle at 75% 17%,#e1b951 0 3%,transparent 4%); }
    .luxury-invoice-copy:before { top:-3mm; right:-3mm; transform:rotate(15deg); } .luxury-invoice-copy:after { bottom:-4mm; left:-3mm; transform:rotate(195deg); }
    .luxury-cut { height:7mm; display:flex; align-items:center; gap:3mm; color:#d897a7; font-size:10px; letter-spacing:.16em; }
    .luxury-cut:before,.luxury-cut:after { content:""; flex:1; border-top:.25mm dashed #d897a7; }.luxury-cut .scissors { color:#c69a3d; font-size:17px; line-height:1; }
    .li-header { position:relative; z-index:1; display:grid; grid-template-columns:31mm 1fr 41mm; gap:3mm; align-items:start; }
    .li-meta,.li-customer { border:.2mm solid #efc7cc; border-radius:3mm; padding:2.2mm 2.8mm; background:rgba(255,255,255,.6); font-size:8px; line-height:1.45; }.li-meta b,.li-customer b { color:#b64969; }.li-kv { display:flex; justify-content:space-between; gap:2mm; }.li-kv + .li-kv { margin-top:1mm; }
    .li-brand { text-align:center; padding-top:1mm; }.li-logo { width:17mm; height:10mm; object-fit:contain; display:block; margin:0 auto .5mm; }.li-brand-name { font:700 13px "Playfair Display",Cairo,serif; letter-spacing:.07em; color:#bb8540; }.li-brand-ar { font-size:10px; font-weight:800; color:#c65370; }.li-title { margin-top:1mm; font:700 17px "Playfair Display",Cairo,serif; color:#c7506e; letter-spacing:.08em; }.li-subtitle { color:#c49643; font-size:7px; font-weight:700; letter-spacing:.22em; }
    .li-qr { width:18mm; height:18mm; object-fit:contain; image-rendering:pixelated; display:block; margin:2mm auto 0; }
    .li-section { position:relative; z-index:1; margin-top:2.2mm; }.li-section-title { display:flex; align-items:center; gap:2mm; color:#bf506e; font-size:8px; font-weight:800; }.li-section-title:after { content:""; height:.2mm; flex:1; background:linear-gradient(90deg,#e8c675,transparent); }
    .li-table { width:100%; margin-top:1.5mm; border-collapse:separate; border-spacing:0; overflow:hidden; border:.2mm solid #efc4c8; border-radius:2mm; font-size:7px; table-layout:fixed; background:rgba(255,255,255,.45); }.li-table th { padding:1.2mm 1mm; color:#ad3e5a; background:linear-gradient(90deg,#fde1e4,#fff0ee); font-weight:800; text-align:center; }.li-table td { padding:1.05mm 1mm; border-top:.15mm solid #f3d8d3; vertical-align:top; text-align:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }.li-table td:nth-child(2),.li-table td:nth-child(3) { text-align:right; }.li-table .num { font-variant-numeric:tabular-nums; }
    .li-bottom { position:relative; z-index:1; display:grid; grid-template-columns:1.1fr .9fr; gap:3mm; margin-top:2mm; }.li-payments { display:flex; flex-wrap:wrap; gap:1.2mm; margin-top:1.5mm; }.li-chip { border:.18mm solid #e8c68b; border-radius:10mm; padding:1mm 2mm; font-size:6.5px; color:#976e33; background:rgba(255,255,255,.55); }.li-notes { margin-top:2.5mm; font-size:7px; color:#975f6c; line-height:1.5; }.li-sign { display:flex; align-items:end; justify-content:space-between; gap:2mm; margin-top:2.8mm; font-size:6.5px; }.li-sign-line { width:33mm; border-bottom:.2mm solid #c79b45; text-align:center; padding-bottom:.8mm; font-family:"Playfair Display",serif; font-size:11px; color:#b85c73; }
    .li-summary { padding:2mm 2.4mm; border-radius:2.5mm; background:rgba(255,255,255,.5); }.li-summary-row { display:flex; justify-content:space-between; gap:3mm; padding:.55mm 0; border-bottom:.12mm solid #f2dfd4; font-size:7px; }.li-total-card { margin-top:1.5mm; padding:2mm; border:.35mm solid #d7a849; border-radius:2.5mm; text-align:center; background:linear-gradient(135deg,#fde4e7,#fff1e5); box-shadow:inset 0 0 0 .35mm rgba(255,255,255,.7); }.li-total-card span { display:block; color:#b4506a; font-size:7px; font-weight:800; letter-spacing:.13em; }.li-total-card b { display:block; margin-top:.6mm; color:#c34b67; font:700 16px "Playfair Display",Cairo,serif; }
    .li-footer { position:absolute; z-index:1; right:5mm; left:5mm; bottom:3.3mm; display:flex; justify-content:space-between; align-items:center; padding-top:1.5mm; border-top:.15mm solid #e8cd9a; color:#a67840; font-size:6.2px; direction:ltr; }.li-stamp { width:13mm; height:13mm; border:.3mm solid #d29b4a; border-radius:50%; display:flex; align-items:center; justify-content:center; color:#bf5871; font:700 7px "Playfair Display",serif; transform:rotate(-10deg); }
    @media screen { .luxury-invoice-page { margin:20px auto; box-shadow:0 20px 50px rgba(133,91,79,.16); } }
    @media print { html,body { width:210mm; height:297mm; background:#fffdf9; }.luxury-invoice-page { margin:0; box-shadow:none; } }
  `;
}

/**
 * Premium full-page wedding invoice. The outer sheet is 216 × 303 mm so the
 * 210 × 297 mm A4 trim receives a real 3 mm bleed on every edge.
 * Palette targets CMYK-friendly blush/rose/champagne inks while keeping body
 * copy dark enough for reliable offset and office printing.
 */
export function luxuryWeddingInvoiceCss() {
  return `
    @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700&display=swap');
    ${localCairoFontFace()}
    @page { size: 216mm 303mm; margin: 0; }
    :root { --wi-ivory:#fffaf3; --wi-cream:#fff3e7; --wi-blush:#f8dfe3; --wi-rose:#b64b68; --wi-rose-dark:#733647; --wi-gold:#c6953f; --wi-gold-light:#e7c87d; --wi-ink:#4d3038; }
    * { box-sizing:border-box; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    html,body { margin:0; min-height:100%; background:#f4f0ed; color:var(--wi-ink); direction:rtl; font-family:Cairo,Tahoma,Arial,sans-serif; }
    /* One pixel under the 303 mm page (inside the trimmed bleed): a sheet exactly as tall as the page spilled a blank last page. */
    .wedding-invoice-bleed { position:relative; width:216mm; min-height:calc(303mm - 1px); margin:0 auto; padding:3mm; overflow:hidden; background:linear-gradient(145deg,#fffdf9 0%,var(--wi-cream) 52%,#fffdf9 100%); }
    .wedding-invoice { position:relative; min-height:calc(297mm - 1px); padding:11mm 11mm 9mm; overflow:hidden; isolation:isolate; background:radial-gradient(circle at 50% 3%,rgba(255,255,255,.96),rgba(255,255,255,0) 34%),linear-gradient(135deg,rgba(255,255,255,.96),rgba(255,248,242,.94)); border:.35mm solid var(--wi-gold); }
    .wedding-invoice:before { content:""; position:absolute; inset:2.2mm; z-index:0; pointer-events:none; border:.18mm solid rgba(198,149,63,.72); border-radius:7mm 7mm 4mm 4mm; }
    .wedding-invoice:after { content:""; position:absolute; inset:4.1mm; z-index:0; pointer-events:none; border:.12mm solid rgba(182,75,104,.24); border-radius:5.5mm; }
    .wi-content { position:relative; z-index:3; min-height:274mm; display:flex; flex-direction:column; }
    .wi-floral { position:absolute; z-index:2; width:59mm; height:84mm; object-fit:contain; pointer-events:none; }
    .wi-floral.tr { top:-8mm; right:-8mm; }.wi-floral.tl { top:-8mm; left:-8mm; transform:scaleX(-1); }
    .wi-floral.br { right:-8mm; bottom:-10mm; transform:scaleY(-1); }.wi-floral.bl { left:-8mm; bottom:-10mm; transform:scale(-1); }
    .wi-sparkles { position:absolute; inset:8mm; z-index:1; pointer-events:none; opacity:.42; background-image:radial-gradient(circle,#d8a84d 0 .35mm,rgba(216,168,77,0) .42mm),radial-gradient(circle,#e5afbc 0 .3mm,rgba(229,175,188,0) .38mm); background-size:38mm 43mm,51mm 37mm; background-position:5mm 8mm,21mm 18mm; }
    .wi-crop { position:absolute; z-index:9; width:5mm; height:5mm; pointer-events:none; opacity:.75; }.wi-crop:before,.wi-crop:after { content:""; position:absolute; background:#5b3b42; }
    .wi-crop:before { width:5mm; height:.12mm; top:2.5mm; }.wi-crop:after { width:.12mm; height:5mm; left:2.5mm; }
    .wi-crop.tl{top:.5mm;left:.5mm}.wi-crop.tr{top:.5mm;right:.5mm}.wi-crop.bl{bottom:.5mm;left:.5mm}.wi-crop.br{bottom:.5mm;right:.5mm}
    /* Upper section: burgundy, gold and ivory. Ribbons, banner and rule are SVG images so print, PDF and screen draw them alike. */
    .wi-hero-ribbons { position:absolute; z-index:1; top:3.5mm; left:0; width:100%; height:40mm; pointer-events:none; }
    .wi-floral.hero { width:64mm; height:91mm; opacity:1; filter:none; }
    .wi-floral.hero.tr { top:-7mm; right:-9mm; }.wi-floral.hero.tl { top:-7mm; left:-9mm; }
    .wi-hero { --wh-burgundy:#6b1426; --wh-burgundy-deep:#430a16; --wh-gold:#b8893a; --wh-gold-soft:#d2ad66; --wh-ink:#2b1519; --wh-muted:#664850; position:relative; display:grid; grid-template-columns:minmax(0,1fr) 56mm minmax(0,1fr); grid-template-areas:"customer brand details"; column-gap:3.4mm; align-items:start; break-inside:avoid; page-break-inside:avoid; }
    .wi-hero-brand { grid-area:brand; min-width:0; display:flex; flex-direction:column; align-items:center; text-align:center; }
    .wi-medal { width:27mm; height:27mm; padding:.9mm; border-radius:50%; background:linear-gradient(135deg,#f3dc9a 0%,#b8893a 42%,#ecd290 68%,#9c7128 100%); box-shadow:0 1mm 2.6mm rgba(67,10,22,.22); }
    .wi-medal-ring { width:100%; height:100%; padding:.55mm; border-radius:50%; background:#5a0f1f; }
    .wi-medal-in { width:100%; height:100%; display:flex; align-items:center; justify-content:center; overflow:hidden; border:.25mm solid #e3c47e; border-radius:50%; background:radial-gradient(circle at 50% 35%,#fffdf8 0%,#fbf0df 100%); }
    .wi-medal-in img { max-width:78%; max-height:64%; object-fit:contain; }
    .wi-hero-name { margin-top:2.4mm; max-width:100%; color:var(--wh-burgundy); font-size:17.5px; font-weight:800; line-height:1.2; overflow-wrap:anywhere; text-wrap:balance; }
    .wi-hero-group { margin-top:.5mm; padding-left:.3em; color:#94692a; font:700 12px "Playfair Display",Georgia,serif; letter-spacing:.3em; line-height:1.2; direction:ltr; white-space:nowrap; }
    .wi-hero-rule { display:block; width:34mm; height:2mm; margin-top:1.8mm; }
    .wi-hero-tagline { display:flex; align-items:center; justify-content:center; gap:1.8mm; max-width:100%; margin-top:1.3mm; color:var(--wh-burgundy-deep); font-size:9px; font-weight:800; line-height:1.3; }
    .wi-hero-tagline:before,.wi-hero-tagline:after { content:""; flex:none; width:7mm; height:.3mm; }
    .wi-hero-tagline:before { background:linear-gradient(90deg,var(--wh-gold),rgba(184,137,58,0)); }
    .wi-hero-tagline:after { background:linear-gradient(90deg,rgba(184,137,58,0),var(--wh-gold)); }
    .wi-hero-tagline span { min-width:0; overflow-wrap:anywhere; }
    .wi-hero-banner { position:relative; display:flex; align-items:center; justify-content:center; width:52mm; height:13mm; margin-top:2.6mm; }
    .wi-hero-banner img { position:absolute; inset:0; width:100%; height:100%; }
    .wi-hero-banner b { position:relative; padding-bottom:.5mm; color:#fff3dc; font-size:17px; font-weight:800; line-height:1; text-shadow:0 .3mm .6mm rgba(40,4,10,.35); }
    .wi-hero-flourish { display:block; width:40mm; height:6mm; margin-top:2mm; }
    .wi-hero-invoice { margin-top:1.6mm; padding-left:.42em; color:#8a6427; font:700 10px "Playfair Display",Georgia,serif; letter-spacing:.42em; line-height:1.2; direction:ltr; }
    .wi-hp { min-width:0; align-self:stretch; display:flex; flex-direction:column; margin-top:24mm; padding:2.4mm 3mm 2.6mm; border:.28mm solid var(--wh-gold-soft); border-radius:5mm; background:linear-gradient(180deg,#fffefb 0%,#fff9f1 100%); box-shadow:0 .6mm 2.2mm rgba(67,10,22,.07); }
    .wi-hp.customer { grid-area:customer; }.wi-hp.details { grid-area:details; }
    .wi-hp-title { display:flex; align-items:center; gap:1.4mm; min-height:7.4mm; margin:0 0 1.2mm; padding:0 2.8mm; border:.25mm solid #d8b46c; border-radius:4mm; color:#fff4e2; background:linear-gradient(90deg,#4a0b18 0%,#7d1b30 55%,#4a0b18 100%); box-shadow:inset 0 0 0 .35mm rgba(255,236,200,.16); font-size:7.3px; font-weight:800; line-height:1.15; white-space:nowrap; }
    .wi-hp-title svg { flex:none; width:3.6mm; height:3.6mm; }
    .wi-hp-title i { color:#e3c47e; font-style:normal; font-weight:600; }
    .wi-hp-title small { min-width:0; color:#f1d79c; font:700 6px "Playfair Display",Cairo,serif; letter-spacing:.05em; direction:ltr; }
    .wi-hp-rows { flex:1 1 auto; margin:0; display:flex; flex-direction:column; }
    .wi-hp-row { flex:1 0 auto; display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:2mm; min-height:5.1mm; padding:.85mm .4mm; border-bottom:.14mm solid rgba(184,137,58,.32); }
    .wi-hp-row:last-child { border-bottom:0; }
    .wi-hp-row dt { display:flex; align-items:center; gap:1.3mm; color:var(--wh-muted); font-size:7px; font-weight:700; line-height:1.25; white-space:nowrap; }
    .wi-hp-row dt:after { content:":"; margin-inline-start:.3mm; color:#a07a4a; }
    .wi-hp-row dt svg { flex:none; width:3.3mm; height:3.3mm; }
    .wi-hp-row dd { margin:0; min-width:0; color:var(--wh-ink); font-size:8.2px; font-weight:800; line-height:1.3; text-align:end; overflow-wrap:anywhere; }
    .wi-hp-row dd.ltr { direction:ltr; unicode-bidi:isolate; text-align:left; font-variant-numeric:tabular-nums; }
    .wi-hp-status { display:inline-flex; align-items:center; gap:1.1mm; padding:.6mm 2.3mm; border-radius:4mm; color:#fff3dc; background:linear-gradient(90deg,#5a0f1f,#8a2238); font-size:7.4px; font-weight:800; line-height:1.2; white-space:nowrap; }
    .wi-hp-status svg { flex:none; width:3.3mm; height:3.3mm; }
    .wi-hp-status.is-paid { color:#3d0a15; background:linear-gradient(90deg,#c9a24f,#ecd290); }
    .wi-hp-status.is-unpaid { padding:.35mm 2.05mm; color:var(--wh-burgundy); background:#fff; border:.25mm solid var(--wh-burgundy); }
    .wi-hp-status.is-void { color:#fff; background:#5d5052; }
    .wi-hp-codes { display:grid; grid-template-columns:21mm minmax(0,1fr); gap:2.6mm; align-items:end; margin-top:auto; padding-top:2.2mm; }
    .wi-hp-qr { text-align:center; }
    .wi-hp-qr img { display:block; width:20mm; height:20mm; margin:0 auto; padding:1mm; border:.3mm solid var(--wh-gold-soft); border-radius:2.2mm; background:#fff; image-rendering:pixelated; }
    .wi-hp-qr span { display:block; margin-top:.7mm; color:var(--wh-burgundy); font-size:6.2px; font-weight:700; }
    .wi-hp-code { min-width:0; }
    .wi-hp-barcode { height:12mm; overflow:hidden; background:#fff; }.wi-hp-barcode svg { display:block; width:100%; height:12mm; }
    .wi-hp-code b { display:block; margin-top:.7mm; direction:ltr; color:var(--wh-ink); font:700 7px ui-monospace,Consolas,monospace; letter-spacing:.14em; text-align:center; white-space:nowrap; }
    .wi-section { margin-top:3.4mm; }
    .wi-section-heading { display:flex; align-items:center; gap:2mm; margin-bottom:1.5mm; color:var(--wi-rose); font-size:9px; font-weight:800; }
    .wi-section-heading:before { content:"✦"; color:var(--wi-gold); }.wi-section-heading:after { content:""; height:max(1px,.15mm); flex:1; background:linear-gradient(90deg,var(--wi-gold-light),rgba(231,200,125,0)); }
    table.wi-items { width:100%; border-collapse:separate; border-spacing:0; table-layout:fixed; overflow:hidden; border:.2mm solid rgba(198,149,63,.65); border-radius:3mm; font-size:7.1px; font-variant-numeric:tabular-nums; }
    .wi-items thead { display:table-header-group; }.wi-items th { padding:2mm 1mm; color:#923e57; background:linear-gradient(90deg,#f9d8de,#fff0e9); border-bottom:.2mm solid rgba(198,149,63,.55); font-weight:800; text-align:center; }
    .wi-items td { padding:1.7mm 1mm; border-bottom:.12mm solid #ecd8d1; border-inline-start:.1mm solid #f0dfd8; vertical-align:top; text-align:center; overflow-wrap:anywhere; }
    .wi-items tbody tr:nth-child(even) td { background:rgba(249,223,227,.32); }.wi-items tbody tr:last-child td { border-bottom:0; }
    .wi-items td.service,.wi-items td.description { text-align:right; }.wi-items td.num { direction:ltr; white-space:nowrap; }
    .wi-items tbody tr.wi-group td { padding:1.3mm 2mm; text-align:right; color:var(--wi-rose); background:linear-gradient(90deg,rgba(248,223,227,.6),rgba(255,243,231,.35)); border-bottom:.15mm solid rgba(198,149,63,.45); border-inline-start:0; font-size:7.4px; font-weight:800; }
    .wi-items tr.wi-group td:before { content:"✦"; margin-inline-end:1.2mm; color:var(--wi-gold); }
    .wi-items tr.wi-group { break-after:avoid; page-break-after:avoid; }
    .wi-items td.included { color:#8a653d; font-size:6.4px; font-weight:700; line-height:1.3; }
    .wi-totals-card { margin-top:3.5mm; padding:2.8mm; border:.22mm solid rgba(198,149,63,.58); border-radius:3.5mm; background:rgba(255,255,255,.7); break-inside:avoid; page-break-inside:avoid; }
    .wi-totals-layout { display:grid; grid-template-columns:minmax(0,1fr) 38mm; overflow:hidden; border:.15mm solid rgba(198,149,63,.34); border-radius:2.6mm; background:#fffdfa; }
    .wi-summary-grid { display:grid; grid-template-columns:repeat(6,minmax(0,1fr)); align-items:stretch; }
    .wi-summary-cell { display:flex; min-width:0; flex-direction:column; justify-content:space-between; gap:1.2mm; padding:2.5mm 1.5mm; border-inline-start:.12mm solid #ead9d1; text-align:center; }.wi-summary-cell:first-child { border-inline-start:0; }.wi-summary-cell span { color:#865666; font-size:6.5px; font-weight:700; line-height:1.25; }.wi-summary-cell small { display:block; margin-top:.35mm; color:#a78470; direction:ltr; font:600 5.6px "Playfair Display",Cairo,serif; letter-spacing:.03em; }.wi-summary-cell b { direction:ltr; color:var(--wi-ink); font-size:7.5px; font-variant-numeric:tabular-nums; white-space:nowrap; }.wi-summary-cell.remaining { background:rgba(248,223,227,.42); }.wi-summary-cell.remaining span,.wi-summary-cell.remaining b { color:var(--wi-rose); }
    .wi-grand { position:relative; display:flex; min-height:21mm; flex-direction:column; align-items:center; justify-content:center; padding:2.6mm 1.5mm; text-align:center; border-inline-start:.25mm solid var(--wi-gold); background:linear-gradient(135deg,#f7d9df,#fff0e3); box-shadow:inset 0 0 0 .6mm rgba(255,255,255,.75); }.wi-grand:before{content:"♛";position:absolute;top:-3.2mm;right:calc(50% - 3mm);width:6mm;color:var(--wi-gold);background:var(--wi-ivory);font-size:12px}.wi-grand span{display:block;color:#9d4059;font:700 6.5px "Playfair Display",Cairo,serif;letter-spacing:.05em}.wi-grand b{display:block;margin-top:.8mm;color:var(--wi-rose);font:700 14px "Playfair Display",Cairo,serif;direction:ltr;white-space:nowrap}
    .wi-signatures { display:grid; grid-template-columns:repeat(6,1fr); gap:2.4mm; margin-top:auto; padding:5mm 3mm 0; break-inside:avoid; page-break-inside:avoid; }.wi-signature { min-height:16mm; text-align:center; color:#724b56; font-size:6.5px; }.wi-signature .line { display:flex; align-items:flex-end; justify-content:center; height:10mm; border-bottom:.16mm solid #c79b51; color:#8d5362; font:600 10px "Playfair Display",Cairo,serif; }.wi-stamp { width:18mm; height:18mm; margin:-2mm auto 0; display:flex; align-items:center; justify-content:center; border:.35mm double var(--wi-rose); border-radius:50%; color:var(--wi-rose); font:700 7px "Playfair Display",serif; transform:rotate(-8deg); }
    .wi-footer { margin-top:3.2mm; padding:2.4mm 15mm 0; border-top:.16mm solid rgba(198,149,63,.65); text-align:center; }.wi-footer-main { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:1.3mm 4mm; direction:ltr; color:#7b5360; font-size:6.2px; }.wi-footer-main span:before{content:"✦";margin-right:1mm;color:var(--wi-gold)}.wi-footer-address{margin-top:1mm;color:#8a653d;font-size:6.3px}.wi-website-qr{position:absolute;bottom:4.2mm;left:7mm;width:13mm;height:13mm;padding:.6mm;background:#fff;border:.15mm solid var(--wi-gold-light);border-radius:1.5mm}
    .wi-status { display:inline-flex; align-items:center; justify-content:center; padding:.7mm 2mm; border-radius:8mm; color:#fff; background:var(--wi-rose); font-size:6.2px; font-weight:800; }
    .wi-continued { display:none; }
    /* Screen spacing lives on the stage: the PDF copies only the sheet, and a margin on it shifted the PDF page and spilled a strip onto a new page. */
    @media screen { .wedding-invoice-bleed { margin:0 auto; box-shadow:0 8px 24px rgba(92,54,62,.16); }.wedding-invoice-stage{overflow:auto;padding:20px 1px}.wi-crop{display:none} }
    @media print { html,body { width:216mm; min-height:303mm; background:#fff; }.wedding-invoice-bleed{margin:0;box-shadow:none;break-after:auto}.wedding-invoice-stage{overflow:visible}.wi-items tr,.wi-totals-card,.wi-signatures{break-inside:avoid;page-break-inside:avoid} }
  `;
}

/** Print the current document only after every logo/QR/decorative image settles. */
/**
 * The comprehensive booking invoice (on top of luxuryWeddingInvoiceCss): fixed A4 sheets laid
 * out one after another in .wi-pages, a slim header on continuation pages, grouped booking lines
 * with design specifications, the payments table and notes. Scoped so store-order invoices keep
 * their single sheet unchanged.
 */
export function bookingInvoiceCss() {
  return `
    .wi-pages { width:216mm; margin:0 auto; }
    .wi-pages .wedding-invoice-bleed { height:calc(303mm - 1px); min-height:0; }
    .wi-pages .wedding-invoice { height:calc(297mm - 1px); min-height:0; }
    .wi-pages .wi-content { height:274mm; min-height:0; }
    .wi-pages .wi-content > * { flex-shrink:0; }
    /* Each sheet starts its own page (print, and the PDF exporter's CSS page breaks). */
    .wi-pages > .wedding-invoice-bleed + .wedding-invoice-bleed { break-before:page; page-break-before:always; }
    .wi-tail { margin-top:auto; }
    .wi-tail .wi-signatures { margin-top:0; padding-top:3mm; }
    .wi-page-foot { position:absolute; z-index:4; left:0; right:0; bottom:3.2mm; display:flex; justify-content:center; gap:2mm; color:#8a653d; font-size:6.4px; font-weight:700; }
    .wi-page-foot:empty { display:none; }
    .wi-cont-head { display:grid; grid-template-columns:1fr auto 1fr; align-items:center; gap:4mm; padding:0 1mm 2.6mm; border-bottom:.25mm solid rgba(198,149,63,.7); }
    .wch-brand { display:flex; align-items:center; gap:2.2mm; }
    .wch-medal { width:13mm; height:13mm; padding:.6mm; box-shadow:none; }
    .wch-brand b { display:block; color:#6b1426; font-size:9.5px; font-weight:800; line-height:1.2; }
    .wch-brand small { display:block; color:#94692a; font:700 6.5px "Playfair Display",Georgia,serif; letter-spacing:.3em; direction:ltr; text-align:right; }
    .wch-title { display:flex; flex-direction:column; align-items:center; gap:.6mm; padding:1.4mm 6mm; border:.25mm solid #d8b46c; border-radius:4mm; color:#fff4e2; background:linear-gradient(90deg,#4a0b18 0%,#7d1b30 55%,#4a0b18 100%); }
    .wch-title span { font-size:9px; font-weight:800; line-height:1.1; }
    .wch-title bdi { color:#f1d79c; font:700 7px ui-monospace,Consolas,monospace; letter-spacing:.12em; }
    .wch-meta { display:flex; flex-direction:column; align-items:flex-end; gap:.4mm; text-align:left; }
    .wch-meta b { color:var(--wi-ink); font-size:8.6px; font-weight:800; }
    .wch-meta span { color:#865666; font-size:6.8px; font-weight:700; }
    .wch-meta em { color:#8a653d; font-size:6.6px; font-style:normal; font-weight:800; }
    table.wi-full { font-size:7.4px; background:#fffefb; }
    .wi-full td { padding:1mm 1mm; vertical-align:middle; line-height:1.45; }
    .wi-full th { padding:1.5mm 1mm; line-height:1.3; }
    .wi-full .amt { direction:ltr; unicode-bidi:isolate; white-space:nowrap; font-variant-numeric:tabular-nums; }
    .wi-full tr.wi-group td:before { content:none; }
    .wi-full tr.wi-group td { padding:1.1mm 2.2mm; font-size:7.8px; line-height:1.4; }
    .wg { display:flex; align-items:baseline; gap:2.4mm; }
    .wg-title { display:flex; align-items:baseline; gap:1.6mm; min-width:0; }
    .wg-title i { color:var(--wi-gold); font-style:normal; }
    .wg-title small { color:#8a653d; font-size:6.8px; font-weight:700; }
    .wg-total { margin-inline-start:auto; color:#6b1426; font-size:8.2px; font-weight:800; white-space:nowrap; }
    .wi-full tr.wi-spec td { padding:1.3mm 2.2mm 1.5mm; text-align:right; background:#fffdf8 !important; border-inline-start:0; }
    .ws-label { display:block; margin-bottom:1.1mm; color:#923e57; font-size:6.6px; font-weight:800; }
    .ws-chips { display:flex; flex-wrap:wrap; gap:1.1mm 1.3mm; margin:0; padding:0; list-style:none; }
    .ws-chips li { display:inline-flex; align-items:center; gap:1mm; padding:.5mm 1.8mm; border:.15mm solid rgba(198,149,63,.55); border-radius:3mm; background:#fff; font-size:6.8px; font-weight:700; color:var(--wi-ink); }
    .ws-chips em { color:#865666; font-style:normal; font-weight:700; }
    .ws-chips em:after { content:":"; color:#a07a4a; }
    .ws-long { display:grid; grid-template-columns:1fr 1fr; gap:1mm 4mm; margin:1.4mm 0 0; }
    .ws-long div { display:flex; gap:1.3mm; font-size:6.8px; line-height:1.5; }
    .ws-long dt { flex:none; color:#865666; font-weight:800; }
    .ws-long dt:after { content:":"; color:#a07a4a; }
    .ws-long dd { margin:0; color:var(--wi-ink); font-weight:600; }
    .wc { display:inline-flex; align-items:center; gap:.9mm; white-space:nowrap; }
    .wc i { display:inline-block; width:2.4mm; height:2.4mm; border-radius:50%; border:.15mm solid rgba(77,48,56,.35); }
    .wi-full td.strong { font-weight:800; color:#4a0b18; }
    .wi-full tr.is-included td { color:#6f5a5f; }
    .wi-full td.included { color:#8a653d; font-size:6.6px; font-weight:700; }
    .wi-pay tfoot td { padding:1.6mm 2mm; text-align:right; color:#6b1426; background:linear-gradient(90deg,rgba(248,223,227,.6),rgba(255,243,231,.35)); border-top:.2mm solid rgba(198,149,63,.55); font-weight:800; }
    .wi-pay tfoot td.num { text-align:center; }
    .wi-pay tfoot tr.wi-pay-note td { padding:1.1mm 2mm; color:#865666; background:#fffdf8; font-size:6.8px; font-weight:700; }
    .wi-summary-grid.wi-dyn .wi-summary-cell b { font-size:8.6px; }
    .wi-notes { display:grid; grid-template-columns:1fr 1.25fr; gap:3mm; margin-top:3.4mm; }
    .wi-notes.single { grid-template-columns:1fr; }
    .wi-note-card { padding:2.4mm 3mm; border:.2mm solid rgba(198,149,63,.55); border-radius:3mm; background:rgba(255,255,255,.8); }
    .wi-note-card h3 { display:flex; align-items:baseline; gap:1.6mm; margin:0 0 1.2mm; color:var(--wi-rose); font-size:8px; font-weight:800; }
    .wi-note-card h3 small { color:#a78470; font:600 5.6px "Playfair Display",Cairo,serif; letter-spacing:.05em; }
    .wi-note-card ul,.wi-note-card ol { margin:0; padding-inline-start:4mm; color:var(--wi-ink); font-size:6.9px; line-height:1.65; }
    .wi-note-card li::marker { color:var(--wi-gold); font-weight:800; }
    @media screen { .wedding-invoice-stage .wi-pages > .wedding-invoice-bleed + .wedding-invoice-bleed { margin-top:20px; } }
  `;
}

export async function printDocumentWhenImagesReady(
  root: ParentNode = document,
) {
  const images = Array.from(root.querySelectorAll("img"));
  await Promise.all(
    images.map((img) =>
      img.complete && img.naturalWidth > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
            window.setTimeout(done, 2500);
          }),
    ),
  );
  window.print();
}

export function printWhenImagesReadyScript(closeAfterPrint = true) {
  return `
    <script>
      function waitForImages() {
        var imgs = Array.prototype.slice.call(document.images || []);
        if (!imgs.length) return Promise.resolve();
        return Promise.all(imgs.map(function(img) {
          if (img.complete && img.naturalWidth > 0) return Promise.resolve();
          return new Promise(function(resolve) {
            var done = function() { resolve(); };
            img.onload = done;
            img.onerror = done;
            setTimeout(done, 2200);
          });
        }));
      }
      window.onload = function() {
        waitForImages().then(function() {
          setTimeout(function() {
            var desktopPrint = window.ajnDesktop && window.ajnDesktop.print;
            if (desktopPrint) {
              Promise.resolve(desktopPrint()).finally(function() {
                ${closeAfterPrint ? "setTimeout(function(){ window.close(); }, 250);" : ""}
              });
            } else {
              window.print();
              ${closeAfterPrint ? "setTimeout(function(){ window.close(); }, 700);" : ""}
            }
          }, 150);
        });
      };
    </script>
  `;
}

export function openQrPrintWindow({
  qrDataUrl,
  customerName,
  amount,
  title = "QR الفاتورة",
  paperSize = "80mm",
}: {
  qrDataUrl?: string | null;
  customerName?: string | null;
  amount?: string | number | null;
  title?: string;
  paperSize?: ThermalPaperSize;
}) {
  if (!qrDataUrl) {
    throw new Error("تعذر توليد QR للطباعة");
  }
  const amountText =
    amount === null || amount === undefined || amount === ""
      ? ""
      : formatCurrency(amount);
  const safeName = customerName?.trim() || "عميل";
  const html = `<!DOCTYPE html><html dir="rtl"><head><meta charset="utf-8">
    <title>${title}</title>
    <style>
      ${thermalBaseCss(paperSize, paperSize === "58mm" ? "9px" : "10px")}
      body { text-align: center; }
      .qr-label { padding: 4mm 2mm; }
      .title { font-size: 1.1em; margin-bottom: 6px; }
      .name { font-size: 1.05em; font-weight: 700; margin-top: 6px; }
      .amount { font-size: 1.05em; font-weight: 700; margin-top: 3px; }
    </style>
  </head><body>
    <div class="qr-label">
      <div class="title">${title}</div>
      <img class="qr-code" src="${qrDataUrl}" alt="QR" />
      <div class="name">${safeName}</div>
      ${amountText ? `<div class="amount">${amountText}</div>` : ""}
    </div>
    ${printWhenImagesReadyScript()}
  </body></html>`;
  const w = window.open("", "_blank", "width=360,height=520");
  if (!w) throw new Error("تعذر فتح نافذة الطباعة");
  w.document.write(html);
  w.document.close();
}

export function graduationLabelCss(size: "40x30" | "58mm" | "80mm" = "40x30") {
  if (size !== "40x30")
    return thermalBaseCss(size, size === "58mm" ? "9px" : "10px");
  return `
    @page { size: 40mm 30mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { width: 40mm; min-height: 30mm; margin: 0; padding: 0; }
    body { direction: rtl; background: #fff; color: #000; font-family: Cairo, Tahoma, Arial, sans-serif; }
    .graduation-label { width: 40mm; min-height: 30mm; padding: 1.6mm; display: grid; grid-template-columns: 1fr 15mm; gap: 1.2mm; align-items: center; overflow: hidden; }
    .graduation-label .brand { font-size: 8px; font-weight: 900; }
    .graduation-label .name { margin-top: 1mm; font-size: 9px; line-height: 1.2; font-weight: 900; }
    .graduation-label .meta { margin-top: .7mm; font-size: 7px; line-height: 1.35; font-weight: 700; }
    .graduation-label .code { margin-top: .8mm; direction: ltr; font-family: ui-monospace, Consolas, monospace; font-size: 6.5px; font-weight: 900; overflow-wrap: anywhere; }
    .graduation-label img { display: block; width: 15mm; height: 15mm; object-fit: contain; image-rendering: pixelated; }
    @media print { body { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
  `;
}

export function openGraduationLabelPrintWindow({
  qrDataUrl,
  studentName,
  studentCode,
  itemType,
  size,
  color,
  group,
  paperSize = "40x30",
}: {
  qrDataUrl: string;
  studentName: string;
  studentCode: string;
  itemType: string;
  size?: string | null;
  color?: string | null;
  group?: string | null;
  paperSize?: "40x30" | "58mm" | "80mm";
}) {
  const html = `<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>${itemType} - ${studentCode}</title><style>${graduationLabelCss(paperSize)}</style></head><body>
    <main class="graduation-label"><section><div class="brand">AJN · ${AJN_COMPANY_NAME}</div><div class="name">${studentName}</div><div class="meta">${itemType}${size ? ` · ${size}` : ""}${color ? ` · ${color}` : ""}${group ? `<br>${group}` : ""}</div><div class="code">${studentCode}</div></section><img src="${qrDataUrl}" alt="QR"></main>
    ${printWhenImagesReadyScript()}
  </body></html>`;
  const popup = window.open("", "_blank", "width=420,height=420");
  if (!popup) throw new Error("تعذر فتح نافذة طباعة الملصق");
  popup.document.write(html);
  popup.document.close();
}

export function openGraduationProductionSheet({
  sheetType,
  studentName,
  studentCode,
  orderNo,
  snapshot,
}: {
  sheetType: string;
  studentName: string;
  studentCode: string;
  orderNo: string;
  snapshot?: Record<string, unknown> | null;
}) {
  const labels: Record<string, string> = {
    cutting: "ملف القص",
    sewing: "ملف الخياطة",
    printing: "ملف الطباعة",
    embroidery: "ملف التطريز",
    quality_control: "قائمة فحص الجودة",
    packaging: "قائمة التغليف",
    delivery: "ملف التسليم",
  };
  const safe = escapePrintHtml;
  const details = Object.entries(snapshot || {})
    .filter(
      ([key]) =>
        !["orderId", "studentName", "studentCode", "orderNo"].includes(key),
    )
    .map(
      ([key, value]) =>
        `<tr><th>${safe(key)}</th><td><pre>${safe(typeof value === "object" ? JSON.stringify(value, null, 2) : value)}</pre></td></tr>`,
    )
    .join("");
  const html = `<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>${safe(labels[sheetType] || sheetType)} - ${safe(studentCode)}</title><style>${sheetReportCss("a4")} pre{white-space:pre-wrap;font:inherit;margin:0}.sheet-title{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;margin-bottom:18px}.check{height:18px;width:18px;border:1px solid #111;display:inline-block;margin-left:7px}</style></head><body><main class="sheet"><header class="sheet-title"><div><div class="eyebrow">AJN · ${AJN_COMPANY_NAME}</div><h1>${safe(labels[sheetType] || sheetType)}</h1><p>${safe(studentName)} · ${safe(studentCode)}</p></div><div><strong>${safe(orderNo)}</strong><p>${new Date().toLocaleDateString("ar-IQ-u-nu-latn")}</p></div></header><table><tbody>${details || "<tr><td>لا توجد تفاصيل إضافية.</td></tr>"}</tbody></table><section class="signature-row"><div><span class="check"></span>تم التنفيذ</div><div>اسم الموظف: __________________</div><div>التوقيع: __________________</div></section></main>${printWhenImagesReadyScript()}</body></html>`;
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة طباعة ملف الإنتاج");
  popup.document.write(html);
  popup.document.close();
}

export function openResearchReceiptPrint({
  order,
  chapters = [],
  sources = [],
}: {
  order: Record<string, any>;
  chapters?: Array<Record<string, any>>;
  sources?: Array<Record<string, any>>;
}) {
  const safe = escapePrintHtml;
  const rows = chapters
    .map(
      (chapter) =>
        `<tr><td>${safe(chapter.title)}</td><td>${safe(chapter.status)}</td><td class="num">${safe(chapter.progress)}%</td></tr>`,
    )
    .join("");
  const references = sources
    .slice(0, 12)
    .map(
      (source, index) =>
        `<li><strong>[${index + 1}]</strong> ${safe(source.authors?.join?.(", ") || "")}. ${safe(source.title)}. ${safe(source.publicationYear || "")}${source.doi ? `. DOI: ${safe(source.doi)}` : ""}</li>`,
    )
    .join("");
  const html = `<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>${safe(order.researchNo)}</title><style>${sheetReportCss("a4")}.research-head{display:flex;justify-content:space-between;gap:18px;align-items:flex-start;margin-bottom:20px}.research-code{font-family:ui-monospace,Consolas,monospace}.research-meta{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:16px 0}.research-meta>div{border:1px solid #111;padding:8px}.references{font-size:10px;line-height:1.7;padding-right:18px}.num{font-variant-numeric:tabular-nums}@media(max-width:700px){.research-meta{grid-template-columns:1fr}}</style></head><body><main class="sheet"><header class="research-head"><div><div class="eyebrow">${AJN_COMPANY_NAME}</div><h1>ملف طلب بحث أكاديمي</h1><p>${safe(order.title)}</p></div><div><strong class="research-code">${safe(order.researchNo)}</strong><p>${new Date().toLocaleDateString("ar-IQ-u-nu-latn")}</p></div></header><section class="research-meta"><div><strong>الجامعة</strong><br>${safe(order.universityName)}</div><div><strong>الكلية والقسم</strong><br>${safe(order.college)} · ${safe(order.department)}</div><div><strong>نمط التوثيق</strong><br>${safe(order.citationStyle)}</div><div><strong>الإجمالي</strong><br>${formatCurrency(order.totalAmount)}</div><div><strong>المدفوع</strong><br>${formatCurrency(order.paidAmount)}</div><div><strong>المتبقي</strong><br>${formatCurrency(order.remainingAmount)}</div></section><h2>الفصول والتقدم</h2><table><thead><tr><th>الفصل</th><th>الحالة</th><th>الإنجاز</th></tr></thead><tbody>${rows}</tbody></table>${references ? `<h2>المراجع المختارة</h2><ol class="references">${references}</ol>` : ""}<footer><p>هذا المستند ملخص تشغيلي صادر من AJN Research Center.</p></footer></main>${printWhenImagesReadyScript()}</body></html>`;
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة طباعة ملف البحث");
  popup.document.write(html);
  popup.document.close();
}

export function downloadDataUrl(
  dataUrl: string | undefined | null,
  filename: string,
) {
  if (!dataUrl) throw new Error("لا توجد صورة QR للتحميل");
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
