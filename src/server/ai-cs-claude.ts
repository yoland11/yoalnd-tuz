/**
 * Claude API boundary for AJN AI customer service. Uses the official Messages
 * API with a JSON output schema, so every answer arrives as structured data
 * (reply + classification + lead + booking fields) instead of free text. The
 * model may look up a date first; the schema applies to its final answer.
 */
import { BOOKING_EVENT_TYPES, normalizeBookingEventType } from "../lib/booking-event-types";
import {
  AI_CS_CLASSIFICATIONS,
  AI_CS_LANGUAGES,
  isClassification,
  type AiCsClassification,
  type AiCsLanguage,
  type AiCsLead,
} from "../lib/ai-customer-service";

export class ClaudeApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = "ClaudeApiError";
  }
  /** Tokens already billed before the failure, so cost caps stay honest. */
  usage?: ClaudeUsage;
}

export type ChatTurn = { role: "customer" | "business"; text: string };

export type ComposedReply = {
  reply: string;
  language: AiCsLanguage;
  classification: AiCsClassification;
  needsHuman: boolean;
  needsHumanReason: string | null;
  lead: Partial<AiCsLead>;
  catalogRefs: string[];
  galleryRefs: string[];
  wantsBookingRequest: boolean;
  /** The customer explicitly accepted a summary of item, price and date. */
  bookingConfirmed: boolean;
  bookingItems: Array<{ ref: string; quantity: number }>;
  requestedDate: string | null;
  summary: string;
};

export type ClaudeUsage = { inputTokens: number; outputTokens: number };

export type AvailabilityLookup = (date: string) => Promise<Record<string, unknown>>;

const optional = (type: "string" | "number", description?: string) => ({ type: [type, "null"], ...(description ? { description } : {}) });
const LEAD_PROPERTIES = {
  customer_name: optional("string"),
  event_type: {
    anyOf: [{ type: "string", enum: BOOKING_EVENT_TYPES.map((t) => t.key) }, { type: "null" }],
    description: "The occasion the customer stated: engagement = خطوبة, henna = حنة, wedding = زفاف/عرس, birthday = عيد ميلاد, graduation = تخرج, other = any other stated occasion.",
  },
  event_date: optional("string", "YYYY-MM-DD only when the customer gave an exact date."),
  event_date_text: optional("string", "The date exactly as the customer wrote it."),
  event_time: optional("string", "24-hour HH:MM only when the customer stated the time."),
  event_location: optional("string"),
  services: { type: "array", items: { type: "string" } },
  budget_iqd: optional("number"),
  guests: optional("number"),
  phone: optional("string", "The mobile number exactly as the customer wrote it."),
  notes: optional("string"),
} as const;
const REPLY_PROPERTIES = {
  reply: { type: "string", description: "The message to the customer, max ~700 characters, in the customer's language." },
  language: { type: "string", enum: [...AI_CS_LANGUAGES] },
  classification: { type: "string", enum: [...AI_CS_CLASSIFICATIONS] },
  needs_human: { type: "boolean", description: "True for complaints, refunds, discounts, unclear prices, angry customers, changes to an existing booking, or anything outside your permissions." },
  needs_human_reason: optional("string"),
  lead: {
    type: "object",
    additionalProperties: false,
    description: "Only facts the customer actually stated. Use null when not stated. Never guess gender, age or location from a name or photo.",
    required: Object.keys(LEAD_PROPERTIES),
    properties: LEAD_PROPERTIES,
  },
  catalog_refs: { type: "array", items: { type: "string" }, description: "Catalog refs (e.g. kp:3) of every package or price you mention." },
  gallery_refs: { type: "array", items: { type: "string" }, description: "Gallery refs (e.g. g:15) worth sending as samples." },
  wants_booking_request: { type: "boolean", description: "True only when the customer clearly wants to book and gave at least the date and service." },
  booking_items: {
    type: "array",
    description: "Exactly what the customer asked to book (not everything you mentioned), by catalog ref. Empty when they are only asking.",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["ref", "quantity"],
      properties: { ref: { type: "string" }, quantity: { type: "integer", description: "1 unless the customer asked for more." } },
    },
  },
  booking_confirmed: { type: "boolean", description: "True only when your previous message summarised the item, price and date and the customer's latest message explicitly agreed to register it." },
  requested_date: optional("string", "YYYY-MM-DD of the requested event date if known."),
  summary: { type: "string", description: "One short Arabic line for staff describing what the customer wants." },
} as const;

/** The structured answer Claude must return (`output_config.format`). */
export const REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: Object.keys(REPLY_PROPERTIES),
  properties: REPLY_PROPERTIES,
} as const;

export const AVAILABILITY_TOOL = {
  name: "check_availability",
  description:
    "Check how busy a date is in the AJN booking system before talking about availability. The result is preliminary; only management confirms bookings.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["date"],
    properties: { date: { type: "string", description: "YYYY-MM-DD" } },
  },
} as const;

/** Alternate customer/business turns as the Messages API requires. */
export function toClaudeMessages(history: ChatTurn[]) {
  const merged: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const turn of history) {
    const role = turn.role === "customer" ? "user" : "assistant";
    const text = turn.text.trim() || "[مرفق بدون نص]";
    const last = merged[merged.length - 1];
    if (last && last.role === role) last.content += `\n${text}`;
    else merged.push({ role, content: text });
  }
  while (merged.length && merged[0].role !== "user") merged.shift();
  return merged;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const strings = (value: unknown, limit: number) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim()).slice(0, limit) : [];

/** One line per ref; a repeated ref keeps the larger quantity instead of adding up. */
function bookingItems(value: unknown) {
  const items = new Map<string, number>();
  for (const item of Array.isArray(value) ? value.slice(0, 20) : []) {
    const ref = text(item?.ref);
    const quantity = Number(item?.quantity);
    if (!ref || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) continue;
    items.set(ref, Math.max(items.get(ref) ?? 0, quantity));
  }
  return [...items].map(([ref, quantity]) => ({ ref, quantity }));
}

export function parseComposedReply(input: any): ComposedReply {
  if (!input || typeof input !== "object") throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "مخرجات Claude غير صالحة", true);
  const reply = typeof input.reply === "string" ? input.reply.trim() : "";
  const lead = input.lead && typeof input.lead === "object" ? input.lead : {};
  const date = (value: unknown) => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
  return {
    reply,
    language: (AI_CS_LANGUAGES as readonly string[]).includes(input.language) ? input.language : "ar",
    classification: isClassification(input.classification) ? input.classification : "new_customer",
    needsHuman: input.needs_human === true,
    needsHumanReason: text(input.needs_human_reason),
    lead: {
      customerName: text(lead.customer_name),
      eventType: normalizeBookingEventType(lead.event_type),
      eventDate: date(lead.event_date),
      eventDateText: text(lead.event_date_text),
      eventTime: typeof lead.event_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(lead.event_time) ? lead.event_time : null,
      eventLocation: text(lead.event_location),
      services: strings(lead.services, 12),
      budgetIqd: typeof lead.budget_iqd === "number" ? lead.budget_iqd : null,
      guests: typeof lead.guests === "number" ? lead.guests : null,
      phone: text(lead.phone),
      notes: text(lead.notes),
    },
    catalogRefs: strings(input.catalog_refs, 20),
    galleryRefs: strings(input.gallery_refs, 5),
    wantsBookingRequest: input.wants_booking_request === true,
    bookingConfirmed: input.booking_confirmed === true,
    bookingItems: bookingItems(input.booking_items),
    requestedDate: date(input.requested_date),
    summary: text(input.summary) ?? "",
  };
}

export function claudeConfigured() {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

async function callMessages(body: Record<string, unknown>, fetcher: typeof fetch, timeoutMs: number) {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new ClaudeApiError(503, "CLAUDE_NOT_CONFIGURED", "أضف ANTHROPIC_API_KEY في ملف إعدادات السيرفر");
  let response: Response;
  try {
    response = await fetcher("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
  } catch {
    throw new ClaudeApiError(502, "CLAUDE_UNREACHABLE", "تعذر الاتصال بـ Claude API", true);
  }
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    throw new ClaudeApiError(
      response.status,
      response.status === 401 ? "CLAUDE_AUTH" : "CLAUDE_FAILED",
      `رفض Claude API الطلب (HTTP ${response.status}${data?.error?.type ? ` / ${data.error.type}` : ""})`,
      retryable,
    );
  }
  return data;
}

const MAX_ROUNDS = 4;
/** Total time for one reply, kept below the queue's job lease. */
const COMPOSE_BUDGET_MS = 110_000;

/**
 * Run the bounded loop: the model may check availability a few times, then
 * answers with the JSON schema. Newer models reject a forced tool choice, so
 * the final round only switches tools off. System prompt, tools and earlier
 * turns stay byte-identical between rounds, as thinking blocks require.
 */
export async function composeWithClaude(options: {
  model: string;
  system: string;
  history: ChatTurn[];
  availability: AvailabilityLookup;
  fetcher?: typeof fetch;
  maxTokens?: number;
}): Promise<{ reply: ComposedReply; usage: ClaudeUsage; availabilityChecks: Array<Record<string, unknown>> }> {
  const fetcher = options.fetcher ?? fetch;
  const messages: any[] = toClaudeMessages(options.history);
  if (!messages.length) throw new ClaudeApiError(422, "CLAUDE_EMPTY_HISTORY", "لا توجد رسالة من الزبون للرد عليها");
  // The conversation may end with our own message (a staff note after the customer's); Claude needs a user turn last.
  while (messages[messages.length - 1]?.role === "assistant") messages.pop();
  const usage: ClaudeUsage = { inputTokens: 0, outputTokens: 0 };
  const checks: Array<Record<string, unknown>> = [];
  const deadline = Date.now() + COMPOSE_BUDGET_MS;
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const data = await callMessages(
        {
          model: options.model,
          // Thinking counts towards this limit; the reply itself is a few hundred tokens.
          max_tokens: options.maxTokens ?? 6000,
          system: options.system,
          tools: [AVAILABILITY_TOOL],
          tool_choice: { type: round < MAX_ROUNDS - 1 ? "auto" : "none" },
          // The 4.5 models reject an effort setting; every newer one accepts it.
          output_config: { ...(/-4-5(?:-|$)/.test(options.model) ? {} : { effort: "medium" }), format: { type: "json_schema", schema: REPLY_SCHEMA } },
          messages,
        },
        fetcher,
        Math.max(5_000, Math.min(60_000, deadline - Date.now())),
      );
      usage.inputTokens += Number(data?.usage?.input_tokens) || 0;
      usage.outputTokens += Number(data?.usage?.output_tokens) || 0;
      const blocks: any[] = Array.isArray(data?.content) ? data.content : [];
      if (data?.stop_reason === "refusal") throw new ClaudeApiError(422, "CLAUDE_REFUSED", "اعتذر Claude عن الرد على هذه الرسالة؛ يرد عليها موظف");
      // A cut-off or schema-breaking answer is discarded whole, tool calls included.
      if (data?.stop_reason === "max_tokens" || data?.stop_reason === "schema_enforcement_failed")
        throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "لم يكتمل رد Claude", true);
      const lookups = blocks.filter((b) => b?.type === "tool_use");
      if (!lookups.length) {
        const answer = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").at(-1)?.text;
        let parsed: unknown;
        try {
          parsed = JSON.parse(answer);
        } catch {
          throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "لم يرجع Claude رداً منظماً", true);
        }
        return { reply: parseComposedReply(parsed), usage, availabilityChecks: checks };
      }
      messages.push({ role: "assistant", content: blocks });
      const results = [];
      for (const lookup of lookups) {
        const date = typeof lookup.input?.date === "string" ? lookup.input.date : "";
        const result: Record<string, unknown> =
          lookup.name !== AVAILABILITY_TOOL.name
            ? { error: "أداة غير معروفة" }
            : /^\d{4}-\d{2}-\d{2}$/.test(date)
              ? await options.availability(date)
              : { error: "صيغة التاريخ يجب أن تكون YYYY-MM-DD" };
        checks.push({ date, ...result });
        results.push({ type: "tool_result", tool_use_id: lookup.id, content: JSON.stringify(result) });
      }
      messages.push({ role: "user", content: results });
    }
    throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "لم يكمل Claude الرد", true);
  } catch (cause) {
    if (cause instanceof ClaudeApiError) cause.usage = usage;
    throw cause;
  }
}
