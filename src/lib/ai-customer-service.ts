/**
 * AJN AI customer service — shared, dependency-free contracts and pure rules.
 *
 * Imported by the server pipeline, the admin UI and the unit tests. Keep this
 * file free of database, Next.js and network imports.
 */

export const AI_CS_MODES = ["auto", "assist", "manual"] as const;
export type AiCsMode = (typeof AI_CS_MODES)[number];
export const AI_CS_MODE_LABELS: Record<AiCsMode, string> = {
  auto: "تلقائي — المساعد يرد مباشرة",
  assist: "شبه تلقائي — يقترح الرد وينتظر موافقة الموظف",
  manual: "يدوي — الموظف يرد بنفسه",
};

export const AI_CS_CLASSIFICATIONS = [
  "new_customer",
  "booking_interest",
  "price_inquiry",
  "awaiting_reply",
  "needs_followup",
  "has_booking",
  "complaint",
  "booking_completed",
] as const;
export type AiCsClassification = (typeof AI_CS_CLASSIFICATIONS)[number];
export const AI_CS_CLASSIFICATION_LABELS: Record<AiCsClassification, string> = {
  new_customer: "زبون جديد",
  booking_interest: "مهتم بالحجز",
  price_inquiry: "يستفسر عن الأسعار",
  awaiting_reply: "ينتظر الرد",
  needs_followup: "يحتاج متابعة",
  has_booking: "لديه حجز فعلي",
  complaint: "شكوى",
  booking_completed: "اكتمل الحجز",
};

export const AI_CS_KNOWLEDGE_KINDS = [
  "persona",
  "faq",
  "example",
  "preferred_phrase",
  "banned_phrase",
  "pricing_policy",
  "service_info",
  "branch_info",
  "hours",
  "permissions",
  "correction",
] as const;
export type AiCsKnowledgeKind = (typeof AI_CS_KNOWLEDGE_KINDS)[number];
export const AI_CS_KNOWLEDGE_LABELS: Record<AiCsKnowledgeKind, string> = {
  persona: "تعليمات شخصية المساعد",
  faq: "سؤال وجواب شائع",
  example: "نموذج محادثة معتمد",
  preferred_phrase: "عبارة مفضلة",
  banned_phrase: "كلمة أو عبارة ممنوعة",
  pricing_policy: "سياسة الأسعار والخصومات",
  service_info: "معلومات خدمة",
  branch_info: "الفروع والعناوين",
  hours: "ساعات العمل",
  permissions: "صلاحيات المساعد",
  correction: "تصحيح رد سابق",
};

export const AI_CS_LANGUAGES = ["ar", "tr", "tk", "ku", "en"] as const;
export type AiCsLanguage = (typeof AI_CS_LANGUAGES)[number];
export const AI_CS_LANGUAGE_LABELS: Record<AiCsLanguage, string> = {
  ar: "العربية",
  tr: "التركية",
  tk: "التركمانية",
  ku: "الكردية",
  en: "الإنجليزية",
};

export const AI_CS_PERMISSIONS = ["ai_cs.view", "ai_cs.reply", "ai_cs.manage"] as const;
export type AiCsPermission = (typeof AI_CS_PERMISSIONS)[number];

export type AiCsActor = {
  id: number;
  name: string;
  role: string;
  canView: boolean;
  canReply: boolean;
  canManage: boolean;
  /** The existing AJN "bookings" permission: may create a real booking. */
  canBook: boolean;
};

export type AiCsSettings = {
  aiEnabled: boolean;
  defaultMode: AiCsMode;
  testMode: boolean;
  testContactIds: string[];
  dailyCapUsd: number;
  monthlyCapUsd: number;
  model: string;
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
  humanAgentTag: boolean;
  staffLockMinutes: number;
  maxImagesPerReply: number;
  catalogCategoryIds: number[];
  /** Register a complete, customer-approved request as a real booking awaiting management confirmation. */
  autoBooking: boolean;
  version: number;
  updatedAt: string | null;
};

export type AiCsChannel = {
  id: number;
  platform: "instagram" | "messenger" | "whatsapp";
  label: string;
  username: string | null;
  externalAccountId: string;
  apiHost: "instagram" | "facebook";
  pageId: string | null;
  tokenEnv: string;
  tokenConfigured: boolean;
  modeOverride: AiCsMode | null;
  enabled: boolean;
  brandNote: string;
  /** "poll": AJN asks Instagram for new messages (works on the shop PC, nothing is opened to the internet). */
  inboxMode: "poll" | "webhook";
  lastPollAt: string | null;
  pollError: string | null;
  version: number;
};

export type AiCsConversationRow = {
  id: number;
  channelId: number;
  channelLabel: string;
  contactId: number;
  contactName: string | null;
  contactUsername: string | null;
  contactAvatar: string | null;
  externalUserId: string;
  customerId: number | null;
  status: "open" | "closed";
  handler: "ai" | "staff";
  aiPaused: boolean;
  modeOverride: AiCsMode | null;
  effectiveMode: AiCsMode;
  classification: AiCsClassification;
  needsHuman: boolean;
  needsHumanReason: string | null;
  unreadCount: number;
  assignedStaffId: number | null;
  assignedStaffName: string | null;
  staffLockUntil: string | null;
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  lastMessagePreview: string;
  pendingSuggestions: number;
  windowOpen: boolean;
  version: number;
};

export type AiCsMessageRow = {
  id: number;
  direction: "in" | "out";
  sender: "customer" | "ai" | "staff" | "staff_app" | "system";
  body: string;
  attachments: Array<{ type: string; url: string }>;
  status: "received" | "suggested" | "approved" | "queued" | "sent" | "failed" | "rejected" | "skipped";
  holdReason: string | null;
  staffId: number | null;
  staffName: string | null;
  replyToId: number | null;
  aiMeta: Record<string, unknown>;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
};

export type AiCsLead = {
  customerName: string | null;
  /** Key from BOOKING_EVENT_TYPES (engagement, henna, wedding…). */
  eventType: string | null;
  eventDate: string | null;
  eventDateText: string | null;
  eventTime: string | null;
  eventLocation: string | null;
  services: string[];
  budgetIqd: number | null;
  guests: number | null;
  phone: string | null;
  notes: string | null;
};

/** How a catalogue item is written on a real booking; null = staff book it by hand. */
export type AiCsBookAs = "kosha_package" | "kosha" | "service_item" | "flower" | "gift";

export type AiCsCatalogItem = {
  /** Stable reference understood by the model, e.g. "kp:12" (kosha package). */
  ref: string;
  group: string;
  name: string;
  priceIqd: number | null;
  description: string;
  bookAs?: AiCsBookAs | null;
};

export type AiCsGalleryItem = { ref: string; title: string; category: string; url: string };

// ---------------------------------------------------------------------------
// Operating mode
// ---------------------------------------------------------------------------

export function effectiveMode(
  settings: Pick<AiCsSettings, "defaultMode" | "aiEnabled">,
  channel: { modeOverride: AiCsMode | null } | null,
  conversation: { modeOverride: AiCsMode | null } | null,
): AiCsMode {
  if (!settings.aiEnabled) return "manual";
  return conversation?.modeOverride ?? channel?.modeOverride ?? settings.defaultMode;
}

export type AiReplyDecision =
  | { action: "send" }
  | { action: "suggest"; reason: string }
  | { action: "none"; reason: string };

/**
 * Decide what the assistant may do with a new customer message. "send" is the
 * only path that reaches the customer without a staff member; everything else
 * keeps a human in control.
 */
export function decideAiAction(input: {
  settings: Pick<AiCsSettings, "aiEnabled" | "defaultMode" | "testMode" | "testContactIds">;
  channel: { enabled: boolean; modeOverride: AiCsMode | null };
  conversation: {
    modeOverride: AiCsMode | null;
    aiPaused: boolean;
    handler: "ai" | "staff";
    needsHuman: boolean;
    staffLockUntil: string | Date | null;
  };
  contactExternalId: string;
  now?: Date;
  capExceeded?: boolean;
  windowOpen: boolean;
}): AiReplyDecision {
  const now = input.now ?? new Date();
  const mode = effectiveMode(input.settings, input.channel, input.conversation);
  if (!input.settings.aiEnabled) return { action: "none", reason: "المساعد الذكي متوقف من الإعدادات" };
  if (!input.channel.enabled) return { action: "none", reason: "الحساب غير مفعّل" };
  if (input.conversation.aiPaused) return { action: "none", reason: "الذكاء الاصطناعي موقوف لهذه المحادثة" };
  if (mode === "manual") return { action: "none", reason: "الوضع اليدوي" };
  if (input.capExceeded) return { action: "none", reason: "تم بلوغ حد تكلفة الذكاء الاصطناعي" };
  const lock = input.conversation.staffLockUntil ? new Date(input.conversation.staffLockUntil) : null;
  if (input.conversation.handler === "staff" || (lock && lock.getTime() > now.getTime()))
    return { action: "suggest", reason: "يدير المحادثة موظف حالياً" };
  if (input.conversation.needsHuman) return { action: "suggest", reason: "المحادثة محوّلة لموظف" };
  if (!input.windowOpen) return { action: "suggest", reason: "نافذة المراسلة المسموحة (24 ساعة) مغلقة" };
  if (mode === "assist") return { action: "suggest", reason: "الوضع شبه التلقائي" };
  if (input.settings.testMode && !input.settings.testContactIds.includes(input.contactExternalId))
    return { action: "suggest", reason: "الوضع التجريبي: الرد التلقائي لحسابات الاختبار فقط" };
  return { action: "send" };
}

// ---------------------------------------------------------------------------
// Meta messaging window
// ---------------------------------------------------------------------------

export const STANDARD_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HUMAN_AGENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type WindowCheck =
  | { allowed: true; tag: null | "HUMAN_AGENT" }
  | { allowed: false; reason: string };

/**
 * Instagram/Messenger rules: any reply within 24 hours of the customer's last
 * message; a human (never the assistant) may reply up to 7 days later with the
 * HUMAN_AGENT tag when the app has that permission.
 */
export function messagingWindow(
  lastInboundAt: string | Date | null,
  sender: "ai" | "staff",
  humanAgentTag: boolean,
  now: Date = new Date(),
): WindowCheck {
  if (!lastInboundAt) return { allowed: false, reason: "لم يراسلنا الزبون بعد؛ لا يسمح Meta ببدء المحادثة" };
  const age = now.getTime() - new Date(lastInboundAt).getTime();
  if (!Number.isFinite(age)) return { allowed: false, reason: "وقت آخر رسالة غير صالح" };
  if (age <= STANDARD_WINDOW_MS) return { allowed: true, tag: null };
  if (sender === "staff" && humanAgentTag && age <= HUMAN_AGENT_WINDOW_MS) return { allowed: true, tag: "HUMAN_AGENT" };
  return {
    allowed: false,
    reason:
      sender === "ai"
        ? "مرت 24 ساعة على آخر رسالة من الزبون؛ المساعد لا يرسل خارج النافذة"
        : humanAgentTag
          ? "مرت 7 أيام على آخر رسالة من الزبون؛ لا يسمح Meta بالإرسال"
          : "مرت 24 ساعة على آخر رسالة من الزبون؛ فعّل وسم HUMAN_AGENT بعد موافقة Meta للرد حتى 7 أيام",
  };
}

// ---------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------

export function costUsd(inputTokens: number, outputTokens: number, inPerMtok: number, outPerMtok: number): number {
  const value = (Math.max(0, inputTokens) * inPerMtok + Math.max(0, outputTokens) * outPerMtok) / 1_000_000;
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function capExceeded(
  spent: { today: number; month: number },
  caps: Pick<AiCsSettings, "dailyCapUsd" | "monthlyCapUsd">,
): false | "daily" | "monthly" {
  if (spent.month >= caps.monthlyCapUsd) return "monthly";
  if (spent.today >= caps.dailyCapUsd) return "daily";
  return false;
}

// ---------------------------------------------------------------------------
// Reply guards: prices, discounts, confirmations, banned phrases
// ---------------------------------------------------------------------------

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
export function normalizeDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)))
    .replace(/[٬،](?=\d{3}\b)/g, ",");
}

const THOUSAND = /^(?:ألف|الف|آلاف|الاف|ألاف|k|K|bin)/;
const MILLION = /^(?:مليون|ملايين|ملیون|milyon|million|m\b)/i;
const CURRENCY = /(?:دينار|د\.ع|IQD|iqd|ع\.د|\$|دولار|dinar|lira|ألف|الف|آلاف|الاف|مليون|bin|milyon)/;

/** Numbers the reply presents as money, normalised to whole Iraqi dinars. */
export function extractPriceMentions(text: string): number[] {
  const source = normalizeDigits(text);
  const found: number[] = [];
  const pattern = /(\d{1,3}(?:[,.]\d{3})+|\d+(?:\.\d+)?)\s*([^\s\d]{0,8})?\s*([^\s\d]{0,8})?/g;
  for (const match of source.matchAll(pattern)) {
    const raw = match[1];
    const unit1 = match[2] ?? "";
    const unit2 = match[3] ?? "";
    const tail = `${unit1} ${unit2}`;
    const before = source.slice(Math.max(0, (match.index ?? 0) - 12), match.index ?? 0);
    const isMoney = CURRENCY.test(tail) || /(?:بـ|ب|سعر|السعر|بسعر|\$)\s*$/.test(before);
    if (!isMoney) continue;
    let value = Number(raw.replace(/,/g, "").replace(/\.(?=\d{3}\b)/g, ""));
    if (!Number.isFinite(value)) continue;
    if (THOUSAND.test(unit1) || THOUSAND.test(unit2)) value *= 1000;
    else if (MILLION.test(unit1) || MILLION.test(unit2)) value *= 1_000_000;
    if (/\$|دولار/.test(tail) || /\$\s*$/.test(before)) continue; // USD is never quoted by the assistant
    value = Math.round(value);
    if (value >= 1000) found.push(value);
  }
  return [...new Set(found)];
}

export type GuardInput = {
  catalogPrices: number[];
  bannedPhrases: string[];
  discountsAllowed: boolean;
};

const DISCOUNT_WORDS = /(?:خصم|تخفيض|تنزيل|عرض خاص|%|٪|indirim|discount|daxistin)/i;
const CONFIRM_WORDS = /(?:تم\s+تأكيد\s+(?:ال)?حجز|حجزك\s+(?:صار\s+)?(?:مؤكد|مثبت|تأكد)|ثبتنا\s+(?:ال)?حجز|rezervasyonunuz\s+onayland|booking\s+(?:is\s+)?confirmed)/i;

/** Reasons a drafted reply must wait for a staff member instead of auto-sending. */
export function guardReply(reply: string, input: GuardInput): string[] {
  const reasons: string[] = [];
  const known = new Set(input.catalogPrices.map((p) => Math.round(p)));
  const unknown = extractPriceMentions(reply).filter((p) => !known.has(p));
  if (unknown.length) reasons.push(`سعر غير موجود في النظام: ${unknown.map((p) => p.toLocaleString("en-US")).join("، ")}`);
  if (!input.discountsAllowed && DISCOUNT_WORDS.test(reply)) reasons.push("الرد يذكر خصماً أو عرضاً غير معتمد");
  if (CONFIRM_WORDS.test(reply)) reasons.push("الرد يؤكد الحجز، والتأكيد النهائي للإدارة فقط");
  const lower = reply.toLowerCase();
  const banned = input.bannedPhrases.map((p) => p.trim()).filter(Boolean).filter((p) => lower.includes(p.toLowerCase()));
  if (banned.length) reasons.push(`عبارة ممنوعة: ${banned.join("، ")}`);
  if (/(?:أنا|آني|اني)\s+(?:موظف|موظفة)\s+(?:بشري|حقيقي)|i\s+am\s+a\s+human/i.test(reply))
    reasons.push("الرد يدّعي أن المساعد موظف بشري");
  if (!reply.trim()) reasons.push("الرد فارغ");
  if (reply.length > 1000) reasons.push("الرد أطول من حد إنستغرام (1000 حرف)");
  return reasons;
}

/** Merge newly extracted lead fields without erasing earlier answers. */
export function mergeLead(previous: AiCsLead | null, next: Partial<AiCsLead>): AiCsLead {
  const base: AiCsLead = previous ?? {
    customerName: null,
    eventType: null,
    eventDate: null,
    eventDateText: null,
    eventTime: null,
    eventLocation: null,
    services: [],
    budgetIqd: null,
    guests: null,
    phone: null,
    notes: null,
  };
  const text = (value: unknown, old: string | null) =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : old;
  const num = (value: unknown, old: number | null) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : old;
  const date =
    typeof next.eventDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(next.eventDate) && Number.isFinite(Date.parse(next.eventDate))
      ? next.eventDate
      : base.eventDate;
  const services = Array.isArray(next.services)
    ? [...new Set([...base.services, ...next.services.filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.trim().slice(0, 60))])].slice(0, 12)
    : base.services;
  return {
    customerName: text(next.customerName, base.customerName),
    eventType: text(next.eventType, base.eventType),
    eventDate: date,
    eventDateText: text(next.eventDateText, base.eventDateText),
    eventTime: text(next.eventTime, base.eventTime),
    eventLocation: text(next.eventLocation, base.eventLocation),
    services,
    budgetIqd: num(next.budgetIqd, base.budgetIqd),
    guests: num(next.guests, base.guests),
    phone: text(next.phone, base.phone),
    notes: text(next.notes, base.notes),
  };
}

export const formatIqd = (value: number | null | undefined) =>
  value == null ? "غير محدد" : `${Math.round(value).toLocaleString("en-US")} د.ع`;

export function isClassification(value: unknown): value is AiCsClassification {
  return typeof value === "string" && (AI_CS_CLASSIFICATIONS as readonly string[]).includes(value);
}
export function isMode(value: unknown): value is AiCsMode {
  return typeof value === "string" && (AI_CS_MODES as readonly string[]).includes(value);
}
export function isKnowledgeKind(value: unknown): value is AiCsKnowledgeKind {
  return typeof value === "string" && (AI_CS_KNOWLEDGE_KINDS as readonly string[]).includes(value);
}
