export type SalesInvoiceThermalItem = {
  productName?: string;
  name?: string;
  quantity: number | string;
  unitPrice: number | string;
  total: number | string;
};
export type SalesInvoiceThermalInput = {
  paperSize: "58mm" | "80mm" | "a5" | "a4" | "custom";
  orientation?: "portrait" | "landscape";
  customWidthMm?: number | string | null;
  customHeightMm?: number | string | null;
  invoiceNo: string;
  issuedAt?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  employeeName?: string | null;
  items: SalesInvoiceThermalItem[];
  subtotal?: number | string | null;
  discount?: number | string | null;
  tax?: number | string | null;
  offerDeliveryFee?: number | string | null;
  deliveryFee?: number | string | null;
  total: number | string;
  paid: number | string;
  remaining: number | string;
  notes?: string | null;
  qrImageUrl?: string | null;
  qrCaption?: string | null;
  logoUrl?: string | null;
  companyName?: string | null;
  companyPhone?: string | null;
  /** Receipt identity (site setting «هوية الوصولات»): every phone, the tagline and the Instagram account. */
  companyPhones?: string[] | null;
  tagline?: string | null;
  instagram?: string | null;
  companyAddress?: string | null;
  footerText?: string | null;
  documentTitle?: string | null;
  showLogo?: boolean;
  showQr?: boolean;
  showCustomerPhone?: boolean;
  showEmployeeName?: boolean;
  showAddress?: boolean;
  horizontalOffsetMm?: number | string | null;
  verticalOffsetMm?: number | string | null;
  /** CSS that loads the receipt font (an @font-face for a bundled file). Omitted: Cairo from Google Fonts. */
  fontCss?: string | null;
};

export function toLatinDigits(value: unknown): string;
export function formatLatinNumber(
  value: unknown,
  options?: Intl.NumberFormatOptions,
): string;
export function formatLatinMoney(value: unknown): string;
export function formatLatinDate(value: unknown): string;
export function salesInvoiceThermalCss(
  size: SalesInvoiceThermalInput["paperSize"],
  horizontalOffsetMm?: number | string | null,
  verticalOffsetMm?: number | string | null,
  orientation?: "portrait" | "landscape",
  customWidthMm?: number | string | null,
  customHeightMm?: number | string | null,
  fontCss?: string | null,
): string;
export function buildSalesInvoiceThermalHtml(
  input: SalesInvoiceThermalInput,
): string;
