/**
 * AJN AI customer service — turning a customer's request into a real booking.
 * Pure rules shared by the server, the admin UI and the tests: what is still
 * missing, the exact fields the booking centre saves, and the receipt text.
 * Prices come only from the catalogue items passed in.
 */
import { bookingEventTypeStorage } from "./booking-event-types";
import { formatIqd, type AiCsBookAs, type AiCsCatalogItem, type AiCsLead } from "./ai-customer-service";
import { normalizeIraqiPhone } from "./phone";

export type AiCsBookingItem = { ref: string; name: string; quantity: number; priceIqd: number | null; bookAs: AiCsBookAs | null };

/** service_orders.total_amount is numeric(10,2). */
export const MAX_BOOKING_TOTAL_IQD = 99_000_000;

const isKosha = (item: Pick<AiCsBookingItem, "bookAs">) => item.bookAs === "kosha" || item.bookAs === "kosha_package";
const refId = (ref: string) => Number(ref.split(":")[1]);

/** Keep only items that exist in the live catalogue, at the catalogue price. */
export function bookingItemsFromCatalog(requested: Array<{ ref: string; quantity: number }>, catalog: AiCsCatalogItem[]) {
  const byRef = new Map(catalog.map((item) => [item.ref, item]));
  const items: AiCsBookingItem[] = [];
  const unknown: string[] = [];
  for (const { ref, quantity } of requested) {
    const found = byRef.get(ref);
    if (!found) {
      unknown.push(ref);
      continue;
    }
    const bookAs = found.bookAs ?? null;
    items.push({ ref, name: found.name, quantity: isKosha({ bookAs }) ? 1 : quantity, priceIqd: found.priceIqd, bookAs });
  }
  return { items, unknown };
}

/** Null when any price is still missing. */
export function bookingTotal(items: AiCsBookingItem[]): number | null {
  if (!items.length || items.some((item) => item.priceIqd == null)) return null;
  return items.reduce((sum, item) => sum + item.priceIqd! * item.quantity, 0);
}

export type AiCsBookingFacts = {
  lead: AiCsLead | null;
  eventDate: string | null;
  items: AiCsBookingItem[];
  /** Today in Baghdad, YYYY-MM-DD. */
  today: string;
};

/** What still prevents a real booking, in words staff can act on. Empty = ready. */
export function bookingGaps({ lead, eventDate, items, today }: AiCsBookingFacts): string[] {
  const gaps: string[] = [];
  if (!lead?.customerName) gaps.push("اسم الزبون");
  if (!normalizeIraqiPhone(lead?.phone)) gaps.push("رقم موبايل عراقي صحيح");
  if (!bookingEventTypeStorage(lead?.eventType)) gaps.push("نوع المناسبة");
  if (!eventDate || !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) gaps.push("تاريخ المناسبة");
  else if (eventDate < today) gaps.push("تاريخ المناسبة مضى");
  if (!items.length) gaps.push("الباقة أو الخدمة المطلوبة");
  const manual = items.filter((item) => !item.bookAs);
  if (manual.length) gaps.push(`تُحجز يدوياً من مركز الحجوزات: ${manual.map((item) => item.name).join("، ")}`);
  const unpriced = items.filter((item) => item.bookAs && item.priceIqd == null);
  if (unpriced.length) gaps.push(`سعر غير محدد: ${unpriced.map((item) => item.name).join("، ")}`);
  if (items.filter(isKosha).length > 1) gaps.push("أكثر من كوشة بنفس الحجز");
  if ((bookingTotal(items) ?? 0) > MAX_BOOKING_TOTAL_IQD) gaps.push("المبلغ أكبر من الحد المسموح للحجز");
  return gaps;
}

export type AiCsBookingDraft = {
  requestId: number;
  conversationId: number;
  customerName: string;
  /** 9647XXXXXXXXX */
  phone: string;
  eventDate: string;
  eventLocation: string;
  notes: string | null;
  departments: string[];
  /** Everything except priced service lines, exactly like the booking centre form. */
  baseAmount: number;
  serviceItems: Array<{ productId: number; quantity: number }>;
  total: number;
  customFields: Record<string, unknown>;
};

/** The fields the booking centre itself saves (bookingCenterVersion 2). Call only when bookingGaps is empty. */
export function buildBookingDraft(input: AiCsBookingFacts & { requestId: number; conversationId: number; eventLocation: string | null; notes: string | null }): AiCsBookingDraft {
  const gaps = bookingGaps(input);
  if (gaps.length) throw new Error(`Incomplete booking: ${gaps.join(", ")}`);
  const lead = input.lead!;
  const of = (...kinds: AiCsBookAs[]) => input.items.filter((item) => item.bookAs && kinds.includes(item.bookAs));
  const sum = (items: AiCsBookingItem[]) => items.reduce((total, item) => total + item.priceIqd! * item.quantity, 0);
  const lines = (items: AiCsBookingItem[], extra: Record<string, unknown> = {}) =>
    items.map((item) => ({ productId: refId(item.ref), variantId: null, name: item.name, variantLabel: null, ...extra, quantity: item.quantity, unitPrice: item.priceIqd! }));
  const note = (items: AiCsBookingItem[]) => items.map((item) => `${item.name} × ${item.quantity}`).join("، ").slice(0, 500);
  const [kosha] = of("kosha", "kosha_package");
  const flowers = of("flower");
  const gifts = of("gift");
  const services = of("service_item");
  const bookingCenterServices = [
    ...(kosha ? [{ type: "kosha", status: "waiting", amount: 0, notes: `${kosha.bookAs === "kosha_package" ? "باقة جاهزة" : "كوشة (اختياري)"}: ${kosha.name} · ${formatIqd(kosha.priceIqd)}` }] : []),
    ...(services.length ? [{ type: "photography", status: "waiting", amount: 0, notes: note(services) }] : []),
    ...(flowers.length ? [{ type: "flowers", status: "waiting", amount: sum(flowers), notes: note(flowers) }] : []),
    ...(gifts.length ? [{ type: "gifts", status: "waiting", amount: sum(gifts), notes: note(gifts) }] : []),
  ];
  const departments = bookingCenterServices.map((service) => service.type);
  return {
    requestId: input.requestId,
    conversationId: input.conversationId,
    customerName: lead.customerName!,
    phone: normalizeIraqiPhone(lead.phone)!,
    eventDate: input.eventDate!,
    eventLocation: input.eventLocation ?? "",
    notes: input.notes,
    departments,
    baseAmount: (kosha?.priceIqd ?? 0) + sum(flowers) + sum(gifts),
    serviceItems: services.map((item) => ({ productId: refId(item.ref), quantity: item.quantity })),
    total: bookingTotal(input.items)!,
    customFields: {
      bookingCenterVersion: 2,
      eventType: lead.eventType,
      ...(lead.eventTime ? { eventTime: lead.eventTime } : {}),
      hallName: input.eventLocation ?? "",
      departments,
      bookingCenterServices,
      ...(kosha ? { koshaSelection: { mode: kosha.bookAs === "kosha_package" ? "package" : "custom", id: refId(kosha.ref), name: kosha.name, price: kosha.priceIqd } } : {}),
      ...(flowers.length ? { flowerItems: lines(flowers, { section: "ready_bouquets" }) } : {}),
      ...(gifts.length ? { giftItems: lines(gifts) } : {}),
      aiCustomerService: { requestId: input.requestId, conversationId: input.conversationId, channel: "instagram" },
    },
  };
}

type ServiceRow = { id: number; type: string; name: string; nameAr: string };
const SERVICE_HINTS: Record<string, RegExp> = {
  kosha: /kosha|stage|كوش/i,
  photography: /photo|camera|تصوير/i,
  flowers: /flower|floral|ورد|زهور/i,
  gifts: /gift|distribution|هدايا|توزيع/i,
};

/** The same choice the booking centre makes for the required service row. */
export function pickBookingService<T extends ServiceRow>(departments: string[], services: T[]): T | null {
  const words = (service: T) => `${service.type} ${service.name} ${service.nameAr}`;
  for (const department of departments) {
    const match = services.find((service) => SERVICE_HINTS[department]?.test(words(service)));
    if (match) return match;
  }
  return services.find((service) => /setup|execution|event|تجهيز|تنفيذ|مناسبات/i.test(words(service))) ?? services[0] ?? null;
}

/** Sent after a booking is saved. Written by the server from saved values, never by the model. */
export function bookingReceipt(input: { number: string; eventDate: string; eventLocation: string | null; items: AiCsBookingItem[]; total: number }): string {
  return [
    `🧾 رقم الحجز: ${input.number}`,
    `التاريخ: ${input.eventDate}${input.eventLocation ? ` — ${input.eventLocation}` : ""}`,
    ...input.items.map((item) => `• ${item.name}${item.quantity > 1 ? ` × ${item.quantity}` : ""}: ${formatIqd((item.priceIqd ?? 0) * item.quantity)}`),
    `المجموع: ${formatIqd(input.total)}`,
    "الحالة: بانتظار تأكيد الإدارة 🤍",
  ].join("\n").slice(0, 1000);
}
