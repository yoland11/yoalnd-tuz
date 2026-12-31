/**
 * Claude API boundary for AJN AI customer service. Uses the official Messages
 * API with forced tool use, so every answer arrives as validated structured
 * data (reply + classification + lead fields) instead of free text.
 */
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
  requestedDate: string | null;
  summary: string;
};

export type ClaudeUsage = { inputTokens: number; outputTokens: number };

export type AvailabilityLookup = (date: string) => Promise<Record<string, unknown>>;

export const COMPOSE_TOOL = {
  name: "compose_reply",
  description:
    "Return the single reply to send to the customer plus your structured reading of the conversation. Always call this exactly once as your final action.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["reply", "language", "classification", "needs_human", "lead", "catalog_refs", "gallery_refs", "wants_booking_request", "summary"],
    properties: {
      reply: { type: "string", description: "The message to the customer, max ~700 characters, in the customer's language." },
      language: { type: "string", enum: [...AI_CS_LANGUAGES] },
      classification: { type: "string", enum: [...AI_CS_CLASSIFICATIONS] },
      needs_human: { type: "boolean", description: "True for complaints, refunds, discounts, unclear prices, angry customers, or anything outside your permissions." },
      needs_human_reason: { type: ["string", "null"] },
      lead: {
        type: "object",
        additionalProperties: false,
        description: "Only facts the customer actually stated. Use null when not stated. Never guess gender, age or location from a name or photo.",
        properties: {
          customer_name: { type: ["string", "null"] },
          event_date: { type: ["string", "null"], description: "YYYY-MM-DD only when the customer gave an exact date." },
          event_date_text: { type: ["string", "null"], description: "The date exactly as the customer wrote it." },
          event_location: { type: ["string", "null"] },
          services: { type: "array", items: { type: "string" } },
          budget_iqd: { type: ["number", "null"] },
          guests: { type: ["number", "null"] },
          phone: { type: ["string", "null"] },
          notes: { type: ["string", "null"] },
        },
      },
      catalog_refs: { type: "array", items: { type: "string" }, description: "Catalog refs (e.g. kp:3) of every package or price you mention." },
      gallery_refs: { type: "array", items: { type: "string" }, description: "Up to 3 gallery refs (e.g. g:15) worth sending as samples." },
      wants_booking_request: { type: "boolean", description: "True only when the customer clearly wants to book and gave at least the date and service." },
      requested_date: { type: ["string", "null"], description: "YYYY-MM-DD of the requested event date if known." },
      summary: { type: "string", description: "One short Arabic line for staff describing what the customer wants." },
    },
  },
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
      eventDate: date(lead.event_date),
      eventDateText: text(lead.event_date_text),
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
    requestedDate: date(input.requested_date),
    summary: text(input.summary) ?? "",
  };
}

export function claudeConfigured() {
  return !!process.env.ANTHROPIC_API_KEY?.trim();
}

async function callMessages(body: Record<string, unknown>, fetcher: typeof fetch) {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) throw new ClaudeApiError(503, "CLAUDE_NOT_CONFIGURED", "أضف ANTHROPIC_API_KEY في متغيرات البيئة الآمنة");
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
      signal: AbortSignal.timeout(45_000),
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

/**
 * Run the bounded tool loop: the model may check availability (at most twice)
 * and must finish with compose_reply.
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
  const usage: ClaudeUsage = { inputTokens: 0, outputTokens: 0 };
  const checks: Array<Record<string, unknown>> = [];
  for (let round = 0; round < 3; round++) {
    const finalRound = round === 2;
    const data = await callMessages(
      {
        model: options.model,
        max_tokens: options.maxTokens ?? 1200,
        system: options.system,
        tools: finalRound ? [COMPOSE_TOOL] : [AVAILABILITY_TOOL, COMPOSE_TOOL],
        tool_choice: finalRound ? { type: "tool", name: COMPOSE_TOOL.name } : { type: "any" },
        messages,
      },
      fetcher,
    );
    usage.inputTokens += Number(data?.usage?.input_tokens) || 0;
    usage.outputTokens += Number(data?.usage?.output_tokens) || 0;
    const blocks: any[] = Array.isArray(data?.content) ? data.content : [];
    const compose = blocks.find((b) => b?.type === "tool_use" && b.name === COMPOSE_TOOL.name);
    if (compose) return { reply: parseComposedReply(compose.input), usage, availabilityChecks: checks };
    const lookups = blocks.filter((b) => b?.type === "tool_use" && b.name === AVAILABILITY_TOOL.name);
    if (!lookups.length) throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "لم يرجع Claude رداً منظماً", true);
    messages.push({ role: "assistant", content: blocks });
    const results = [];
    for (const lookup of lookups) {
      const date = typeof lookup.input?.date === "string" ? lookup.input.date : "";
      const result = /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? await options.availability(date)
        : { error: "صيغة التاريخ يجب أن تكون YYYY-MM-DD" };
      checks.push({ date, ...result });
      results.push({ type: "tool_result", tool_use_id: lookup.id, content: JSON.stringify(result) });
    }
    messages.push({ role: "user", content: results });
  }
  throw new ClaudeApiError(502, "CLAUDE_INVALID_OUTPUT", "لم يكمل Claude الرد", true);
}
