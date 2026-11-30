/**
 * Smart booking details — shared vocabulary and pure rules for the server, the
 * booking workspace and the PDF documents. No database, no DOM.
 */

export const BOOKING_SERVICE_GROUPS = [
  { key: "kosha", label: "الكوشات" },
  { key: "photography", label: "التصوير الفوتوغرافي" },
  { key: "video", label: "تصوير الفيديو" },
  { key: "dj_sound", label: "الديجي والصوتيات" },
  { key: "albums", label: "الألبومات" },
  { key: "henna_gifts", label: "توزيعات الحنة والخطوبة" },
  { key: "gifts", label: "الهدايا" },
  { key: "graduation", label: "تجهيزات التخرج" },
  { key: "equipment_rental", label: "تأجير المعدات" },
  { key: "extra", label: "خدمات إضافية" },
] as const;
export type BookingServiceGroup = (typeof BOOKING_SERVICE_GROUPS)[number]["key"];
export const isServiceGroup = (value: unknown): value is BookingServiceGroup => BOOKING_SERVICE_GROUPS.some((group) => group.key === value);
export const serviceGroupLabel = (key: string) => BOOKING_SERVICE_GROUPS.find((group) => group.key === key)?.label ?? "خدمات إضافية";

/** The structured kosha design. Colour fields get a picker; long fields a textarea. */
export const DESIGN_SPEC_FIELDS = [
  { key: "primaryColor", label: "اللون الأساسي", kind: "color" },
  { key: "secondaryColor", label: "اللون الثانوي", kind: "color" },
  { key: "flowerType", label: "نوع الورد", kind: "text" },
  { key: "flowerColor", label: "لون الورد", kind: "color" },
  { key: "lightingType", label: "نوع الإضاءة", kind: "text" },
  { key: "lightingColor", label: "لون الإضاءة", kind: "color" },
  { key: "backgroundType", label: "نوع الخلفية", kind: "text" },
  { key: "width", label: "عرض الكوشة", kind: "text" },
  { key: "height", label: "ارتفاع الكوشة", kind: "text" },
  { key: "chairType", label: "نوع الكراسي", kind: "text" },
  { key: "aisleDetails", label: "تفاصيل ممر العرسان", kind: "textarea" },
  { key: "tableDetails", label: "تفاصيل الطاولات", kind: "textarea" },
  { key: "installationInstructions", label: "تعليمات التركيب", kind: "textarea" },
  { key: "customerNotes", label: "ملاحظات الزبون", kind: "textarea" },
] as const;
export type DesignSpecKey = (typeof DESIGN_SPEC_FIELDS)[number]["key"];
export type DesignSpecs = Partial<Record<DesignSpecKey, string>>;

/** The agreed design is kept apart from inspiration so nobody confuses them. */
export const DESIGN_IMAGE_KINDS = [
  { key: "main", label: "التصميم المعتمد", hint: "الصورة المتفق عليها مع الزبون" },
  { key: "references", label: "صور مرجعية", hint: "أمثلة للاستئناس فقط" },
  { key: "layout", label: "مخطط التركيب", hint: "توزيع القطع في القاعة" },
  { key: "inspiration", label: "صور من الزبون", hint: "إلهام أرسله الزبون" },
] as const;
export type DesignImageKind = (typeof DESIGN_IMAGE_KINDS)[number]["key"];
export type DesignImages = Partial<Record<DesignImageKind, string[]>>;

export const PRESET_COLORS = [
  { name: "أبيض", hex: "#FFFFFF" }, { name: "عاجي", hex: "#F5EFE0" }, { name: "ذهبي", hex: "#C9A227" }, { name: "فضي", hex: "#C0C0C0" },
  { name: "وردي فاتح", hex: "#F4C2C2" }, { name: "عنابي", hex: "#7B1E3A" }, { name: "أحمر", hex: "#C62828" }, { name: "كحلي", hex: "#1B2A4A" },
  { name: "أخضر زيتي", hex: "#6B7A3A" }, { name: "بيج", hex: "#D8C3A5" }, { name: "أسود", hex: "#111111" }, { name: "بنفسجي", hex: "#6A4C93" },
] as const;

export const AGREEMENT_DOC_TYPES = [
  { key: "customer", label: "نسخة الزبون", suffix: "", needsApproval: true },
  { key: "crew", label: "نسخة كادر الكوشات", suffix: "-CREW", needsApproval: false },
  { key: "warehouse", label: "نسخة المخزن والنقل", suffix: "-WH", needsApproval: false },
] as const;
export type AgreementDocType = (typeof AGREEMENT_DOC_TYPES)[number]["key"];
export const isAgreementDocType = (value: unknown): value is AgreementDocType => AGREEMENT_DOC_TYPES.some((type) => type.key === value);

export const AGREEMENT_STATUS_LABELS: Record<string, string> = {
  draft: "مسودة",
  awaiting_approval: "بانتظار موافقة الزبون",
  approved: "النسخة المعتمدة",
  superseded: "نسخة سابقة",
  issued: "صادرة",
};

export const EXECUTION_STATUS_LABELS: Record<string, string> = {
  draft: "قيد التوثيق",
  submitted: "بانتظار مراجعة الإدارة",
  approved: "اعتُمد التنفيذ",
  rejected: "أُعيد للتعديل",
};

// ----------------------------------------------------------------- permissions

export const BOOKING_DETAILS_PERMISSIONS = [
  "booking_components_manage",
  "booking_costs_view",
  "booking_agreements_manage",
  "booking_agreements_approve",
  "booking_signatures_view",
  "booking_templates_manage",
  "booking_execution_review",
] as const;
export type BookingDetailsPermission = (typeof BOOKING_DETAILS_PERMISSIONS)[number];
export const BOOKING_DETAILS_PERMISSION_LABELS: Record<BookingDetailsPermission, string> = {
  booking_components_manage: "الحجوزات: تعديل مكونات وتفاصيل وتصميم الحجز",
  booking_costs_view: "الحجوزات: عرض تكاليف المكونات والربحية",
  booking_agreements_manage: "الحجوزات: إنشاء ملفات PDF والاتفاقات",
  booking_agreements_approve: "الحجوزات: اعتماد الاتفاق وتوقيع الزبون",
  booking_signatures_view: "الحجوزات: عرض تواقيع الزبائن",
  booking_templates_manage: "الحجوزات: إدارة قوالب الكوشات الجاهزة",
  booking_execution_review: "الحجوزات: اعتماد توثيق تنفيذ الكوشة",
};

// ----------------------------------------------------------------------- money

export function cents(value: unknown) {
  const text = String(value ?? "").replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[,٬\s]/g, "");
  const number = Number(text);
  return Number.isFinite(number) ? Math.round(number * 100) : 0;
}
export const amount = (value: number) => (value / 100).toFixed(2);

export type ComponentSnapshot = {
  id?: number;
  serviceGroup: string;
  kind: "catalog" | "manual";
  productId: number | null;
  name: string;
  code: string | null;
  imageUrl: string | null;
  category: string | null;
  color: string | null;
  size: string | null;
  quantity: number;
  unitPrice: string;
  unitCost?: string;
  specs: string | null;
  customerNote: string | null;
  internalNote?: string | null;
  showInCustomerPdf: boolean;
  showPriceInPdf: boolean;
};

/** One definition of the component totals, used by the table, the PDFs and the profitability view. */
export function componentTotals(components: Array<Pick<ComponentSnapshot, "quantity" | "unitPrice"> & { unitCost?: string }>) {
  let quantity = 0;
  let price = 0;
  let cost = 0;
  for (const component of components) {
    const qty = Number(component.quantity) || 0;
    quantity += qty;
    price += Math.round(cents(component.unitPrice) * qty);
    cost += Math.round(cents(component.unitCost) * qty);
  }
  return { quantity: Math.round(quantity * 100) / 100, price: amount(price), cost: amount(cost), margin: amount(price - cost) };
}

/** A customer document never carries costs, internal notes or hidden rows. */
export function customerComponents<T extends ComponentSnapshot>(components: T[]) {
  return components
    .filter((component) => component.showInCustomerPdf)
    .map(({ unitCost: _cost, internalNote: _internal, ...rest }) => ({ ...rest, unitPrice: rest.showPriceInPdf ? rest.unitPrice : "" }));
}

/** Same piece across versions: its catalog product, or its name + code for manual items. */
export function componentKey(component: Pick<ComponentSnapshot, "productId" | "name" | "code" | "serviceGroup">) {
  return component.productId ? `p:${component.productId}` : `m:${component.serviceGroup}:${component.name.trim().toLowerCase()}:${(component.code ?? "").trim().toLowerCase()}`;
}

const COMPARED_FIELDS: Array<[keyof ComponentSnapshot, string]> = [
  ["quantity", "العدد"], ["color", "اللون"], ["size", "القياس"], ["specs", "المواصفات"], ["customerNote", "الملاحظات"], ["unitPrice", "السعر"], ["name", "الاسم"],
];
export type ComponentDiff = {
  added: ComponentSnapshot[];
  removed: ComponentSnapshot[];
  modified: Array<{ key: string; name: string; changes: Array<{ field: string; from: string; to: string }> }>;
};
/** What changed between two agreement versions (added / removed / modified pieces). */
export function diffComponents(before: ComponentSnapshot[], after: ComponentSnapshot[]): ComponentDiff {
  const group = (list: ComponentSnapshot[]) => {
    const map = new Map<string, ComponentSnapshot>();
    for (const component of list) {
      const key = componentKey(component);
      const existing = map.get(key);
      map.set(key, existing ? { ...existing, quantity: Number(existing.quantity) + Number(component.quantity) } : { ...component });
    }
    return map;
  };
  const a = group(before);
  const b = group(after);
  const added = [...b.entries()].filter(([key]) => !a.has(key)).map(([, value]) => value);
  const removed = [...a.entries()].filter(([key]) => !b.has(key)).map(([, value]) => value);
  const modified: ComponentDiff["modified"] = [];
  for (const [key, next] of b) {
    const previous = a.get(key);
    if (!previous) continue;
    const changes = COMPARED_FIELDS.flatMap(([field, label]) => {
      const from = field === "unitPrice" ? amount(cents(previous[field])) : String(previous[field] ?? "");
      const to = field === "unitPrice" ? amount(cents(next[field])) : String(next[field] ?? "");
      return from === to ? [] : [{ field: label, from, to }];
    });
    if (changes.length) modified.push({ key, name: next.name, changes });
  }
  return { added, removed, modified };
}

// ------------------------------------------------------------------ documents

/** AJN-00185-V01.pdf (customer), AJN-00185-CREW-V01.pdf, AJN-00185-WH-V01.pdf */
export function agreementFileName(bookingNumber: string, docType: AgreementDocType, version: number, signed = false) {
  const suffix = AGREEMENT_DOC_TYPES.find((type) => type.key === docType)?.suffix ?? "";
  const base = String(bookingNumber || "AJN").replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "AJN";
  return `${base}${suffix}-V${String(version).padStart(2, "0")}${signed ? "-SIGNED" : ""}.pdf`;
}

export function whatsappMessage(input: { customerName: string; bookingNumber: string; eventDate: string | null }) {
  return [
    `مرحباً ${input.customerName}،`,
    "",
    "نرفق لكم ملف تفاصيل حجزكم لدى مجموعة علي جان نهاد لتنظيم المناسبات، والمتضمن جميع الخدمات والتجهيزات والمواصفات المتفق عليها.",
    "",
    `رقم الحجز: ${input.bookingNumber}`,
    "",
    `تاريخ المناسبة: ${input.eventDate || "—"}`,
    "",
    "يرجى مراجعة التفاصيل وإبلاغنا في حال وجود أي تعديل قبل اعتماد الحجز.",
    "",
    "شكراً لاختياركم مجموعة علي جان نهاد.",
  ].join("\n");
}

/** wa.me needs the international number without "+" or leading zeros. */
export function whatsappLink(phone: string, text: string) {
  const digits = String(phone ?? "").replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/\D/g, "");
  const international = digits.startsWith("964") ? digits : digits.startsWith("0") ? `964${digits.slice(1)}` : digits.length === 10 ? `964${digits}` : digits;
  return `https://wa.me/${international}?text=${encodeURIComponent(text)}`;
}
