/**
 * AJN AI customer service — PostgreSQL access. All statements target the
 * isolated ai_cs_* tables from migration 0145, plus read-only lookups of the
 * existing catalog, customers and bookings. The only writes outside ai_cs_*
 * made here are rows in the existing admin_activity_logs (audit) and
 * notifications tables, exactly as other AJN modules write them. Real bookings
 * are created only by the booking centre's own path (see api.ts).
 */
import { sql, type SQL } from "drizzle-orm";
import {
  effectiveMode,
  isClassification,
  isMode,
  messagingWindow,
  type AiCsActor,
  type AiCsBookAs,
  type AiCsCatalogItem,
  type AiCsChannel,
  type AiCsConversationRow,
  type AiCsGalleryItem,
  type AiCsLead,
  type AiCsMessageRow,
  type AiCsSettings,
} from "../lib/ai-customer-service";
import { bookingGaps, type AiCsBookingItem } from "../lib/ai-cs-booking";
import { normalizeBookingEventType } from "../lib/booking-event-types";
import { shortBookingNumber } from "../lib/booking-number";
import { channelTokenConfigured } from "./ai-cs-meta";

export interface AiCsExecutor {
  execute(query: SQL): Promise<any>;
}
export interface AiCsDatabase extends AiCsExecutor {
  transaction<T>(run: (tx: AiCsExecutor) => Promise<T>): Promise<T>;
}

export class AiCsError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = "AiCsError";
  }
}

export async function rows<T = any>(ex: AiCsExecutor, query: SQL): Promise<T[]> {
  const result = await ex.execute(query);
  if (!Array.isArray(result?.rows)) throw new Error("Invalid AI customer service query response");
  return result.rows as T[];
}
export async function one<T = any>(ex: AiCsExecutor, query: SQL): Promise<T | null> {
  return (await rows<T>(ex, query))[0] ?? null;
}

const iso = (value: unknown): string | null => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const num = (value: unknown, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const arr = (value: unknown): any[] => (Array.isArray(value) ? value : []);

/** Map a missing-table error to a clear "run the migration" response. */
export function storageError(error: unknown): never {
  if (error instanceof AiCsError) throw error;
  const code = (error as any)?.code ?? (error as any)?.cause?.code;
  if (code === "42P01" || code === "42703")
    throw new AiCsError(503, "AI_CS_SCHEMA_UNAVAILABLE", "مركز خدمة الزبائن الذكي غير مهيأ بعد: طبّق ترحيل قاعدة البيانات 0145", true);
  if (code === "40P01" || code === "40001")
    throw new AiCsError(503, "AI_CS_RETRY", "تزامن طلب آخر مع الحفظ؛ أعد المحاولة", true);
  if (code === "23505") throw new AiCsError(409, "AI_CS_DUPLICATE", "تمت معالجة هذا الطلب مسبقاً");
  throw error;
}

// ---------------------------------------------------------------------------
// Settings & channels
// ---------------------------------------------------------------------------

export function mapSettings(r: any): AiCsSettings {
  return {
    aiEnabled: r.ai_enabled === true,
    defaultMode: isMode(r.default_mode) ? r.default_mode : "assist",
    testMode: r.test_mode !== false,
    testContactIds: arr(r.test_contact_ids).map(String),
    dailyCapUsd: num(r.daily_cap_usd),
    monthlyCapUsd: num(r.monthly_cap_usd),
    model: String(r.model || "claude-sonnet-5-6"),
    inputUsdPerMtok: num(r.input_usd_per_mtok, 2),
    outputUsdPerMtok: num(r.output_usd_per_mtok, 10),
    humanAgentTag: r.human_agent_tag === true,
    staffLockMinutes: num(r.staff_lock_minutes, 30),
    maxImagesPerReply: num(r.max_images_per_reply, 3),
    catalogCategoryIds: arr(r.catalog_category_ids).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0),
    autoBooking: r.auto_booking === true,
    version: num(r.version, 1),
    updatedAt: iso(r.updated_at),
  };
}

export async function readSettings(ex: AiCsExecutor): Promise<AiCsSettings> {
  const r = await one(ex, sql`SELECT * FROM ai_cs_settings WHERE id = 1`);
  if (!r) throw new AiCsError(503, "AI_CS_SCHEMA_UNAVAILABLE", "إعدادات المساعد غير موجودة: طبّق ترحيل 0145", true);
  return mapSettings(r);
}

export function mapChannel(r: any): AiCsChannel {
  return {
    id: num(r.id),
    platform: r.platform,
    label: String(r.label ?? ""),
    username: r.username ?? null,
    externalAccountId: String(r.external_account_id),
    apiHost: r.api_host === "facebook" ? "facebook" : "instagram",
    pageId: r.page_id ?? null,
    tokenEnv: String(r.token_env),
    tokenConfigured: channelTokenConfigured(String(r.token_env)),
    modeOverride: isMode(r.mode_override) ? r.mode_override : null,
    enabled: r.enabled === true,
    brandNote: String(r.brand_note ?? ""),
    inboxMode: r.inbox_mode === "webhook" ? "webhook" : "poll",
    lastPollAt: iso(r.last_poll_at),
    pollError: r.poll_error ?? null,
    version: num(r.version, 1),
  };
}

export async function listChannels(ex: AiCsExecutor): Promise<AiCsChannel[]> {
  return (await rows(ex, sql`SELECT * FROM ai_cs_channels ORDER BY id`)).map(mapChannel);
}

export async function findChannelByAccount(ex: AiCsExecutor, platform: string, externalAccountId: string) {
  const r = await one(
    ex,
    sql`SELECT * FROM ai_cs_channels WHERE platform = ${platform} AND (external_account_id = ${externalAccountId} OR page_id = ${externalAccountId}) LIMIT 1`,
  );
  return r ? mapChannel(r) : null;
}

export async function getChannel(ex: AiCsExecutor, id: number) {
  const r = await one(ex, sql`SELECT * FROM ai_cs_channels WHERE id = ${id}`);
  return r ? mapChannel(r) : null;
}

// ---------------------------------------------------------------------------
// Audit & notifications (existing AJN tables)
// ---------------------------------------------------------------------------

export async function audit(
  ex: AiCsExecutor,
  actor: Pick<AiCsActor, "id" | "name"> | null,
  action: string,
  entityType: string,
  entityId: number | null,
  metadata: Record<string, unknown> = {},
) {
  await ex.execute(sql`
    INSERT INTO admin_activity_logs (staff_id, user_name, action, entity_type, entity_id, metadata)
    VALUES (${actor?.id ?? null}, ${actor?.name ?? "AJN AI"}, ${action.slice(0, 80)}, ${entityType.slice(0, 80)}, ${entityId},
            ${JSON.stringify({ module: "ai_customer_service", ...metadata })}::jsonb)`);
}

export async function notifyStaff(
  ex: AiCsExecutor,
  input: { type: string; title: string; body: string; conversationId: number | null },
) {
  await ex.execute(sql`
    INSERT INTO notifications (audience_type, type, title, body, entity_type, entity_id, href, metadata)
    VALUES ('admin', ${input.type.slice(0, 60)}, ${input.title}, ${input.body.slice(0, 500)}, 'ai_cs_conversation', ${input.conversationId},
            ${input.conversationId ? `/admin/ai-customer-service?conversation=${input.conversationId}` : "/admin/ai-customer-service"}, ${JSON.stringify({ module: "ai_customer_service" })}::jsonb)`);
}

// ---------------------------------------------------------------------------
// Contacts, conversations, messages
// ---------------------------------------------------------------------------

export async function upsertContact(ex: AiCsExecutor, channelId: number, externalUserId: string, inboundAt: Date | null) {
  const r = await one(
    ex,
    sql`INSERT INTO ai_cs_contacts (channel_id, external_user_id, last_inbound_at)
        VALUES (${channelId}, ${externalUserId}, ${inboundAt})
        ON CONFLICT (channel_id, external_user_id) DO UPDATE SET
          last_inbound_at = GREATEST(ai_cs_contacts.last_inbound_at, EXCLUDED.last_inbound_at),
          updated_at = now()
        RETURNING *, (xmax = 0) AS inserted`,
  );
  return r!;
}

export async function ensureConversation(ex: AiCsExecutor, channelId: number, contactId: number) {
  const r = await one(
    ex,
    sql`INSERT INTO ai_cs_conversations (channel_id, contact_id)
        VALUES (${channelId}, ${contactId})
        ON CONFLICT (contact_id) DO UPDATE SET updated_at = ai_cs_conversations.updated_at
        RETURNING *`,
  );
  return r!;
}

export async function insertMessage(
  ex: AiCsExecutor,
  input: {
    conversationId: number;
    direction: "in" | "out";
    sender: AiCsMessageRow["sender"];
    body: string;
    status: AiCsMessageRow["status"];
    externalId?: string | null;
    clientToken?: string | null;
    attachments?: Array<{ type: string; url: string }>;
    staffId?: number | null;
    replyToId?: number | null;
    holdReason?: string | null;
    aiMeta?: Record<string, unknown>;
    createdAt?: Date;
    sentAt?: Date | null;
  },
) {
  return one(
    ex,
    sql`INSERT INTO ai_cs_messages (conversation_id, direction, sender, external_id, client_token, body, attachments, status, hold_reason, staff_id, reply_to_id, ai_meta, sent_at, created_at)
        VALUES (${input.conversationId}, ${input.direction}, ${input.sender}, ${input.externalId ?? null}, ${input.clientToken ?? null},
                ${input.body}, ${JSON.stringify(input.attachments ?? [])}::jsonb, ${input.status}, ${input.holdReason ?? null},
                ${input.staffId ?? null}, ${input.replyToId ?? null}, ${JSON.stringify(input.aiMeta ?? {})}::jsonb,
                ${input.sentAt ?? null}, ${input.createdAt ?? new Date()})
        ON CONFLICT DO NOTHING
        RETURNING *`,
  );
}

export async function enqueueJob(ex: AiCsExecutor, kind: "reply" | "send", conversationId: number, messageId: number, runAfter = new Date()) {
  await ex.execute(sql`
    INSERT INTO ai_cs_jobs (kind, conversation_id, message_id, run_after)
    VALUES (${kind}, ${conversationId}, ${messageId}, ${runAfter})
    ON CONFLICT (kind, message_id) DO UPDATE SET status = 'queued', run_after = EXCLUDED.run_after, locked_until = NULL
    WHERE ai_cs_jobs.status IN ('failed', 'queued')`);
}

export type ClaimedJob = { id: number; kind: "reply" | "send"; conversationId: number; messageId: number; attempts: number };

/** Claim due jobs; a crashed worker's lease expires after four minutes (longer than one full Claude reply). */
export async function claimJobs(ex: AiCsExecutor, limit: number): Promise<ClaimedJob[]> {
  const claimed = await rows(
    ex,
    sql`UPDATE ai_cs_jobs SET status = 'running', attempts = attempts + 1, locked_until = now() + interval '4 minutes'
        WHERE id IN (
          SELECT id FROM ai_cs_jobs
          WHERE run_after <= now() AND (status = 'queued' OR (status = 'running' AND locked_until < now()))
          ORDER BY run_after, id
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED)
        RETURNING id, kind, conversation_id, message_id, attempts`,
  );
  return claimed.map((r) => ({ id: num(r.id), kind: r.kind, conversationId: num(r.conversation_id), messageId: num(r.message_id), attempts: num(r.attempts) }));
}

export async function finishJob(ex: AiCsExecutor, id: number, status: "done" | "skipped", note: string | null = null) {
  await ex.execute(sql`UPDATE ai_cs_jobs SET status = ${status}, finished_at = now(), locked_until = NULL, last_error = ${note} WHERE id = ${id}`);
}

export const MAX_JOB_ATTEMPTS = 5;
export async function failJob(ex: AiCsExecutor, job: ClaimedJob, message: string, retryable: boolean) {
  const retry = retryable && job.attempts < MAX_JOB_ATTEMPTS;
  const delaySeconds = Math.min(900, 15 * 2 ** Math.max(0, job.attempts - 1));
  await ex.execute(sql`
    UPDATE ai_cs_jobs SET status = ${retry ? "queued" : "failed"}, last_error = ${message.slice(0, 500)}, locked_until = NULL,
      run_after = ${retry ? sql`now() + make_interval(secs => ${delaySeconds})` : sql`run_after`},
      finished_at = ${retry ? null : new Date()}
    WHERE id = ${job.id}`);
  return retry;
}

export async function loadReplyContext(ex: AiCsExecutor, conversationId: number) {
  const conversation = await one(ex, sql`SELECT * FROM ai_cs_conversations WHERE id = ${conversationId}`);
  if (!conversation) return null;
  const contact = await one(ex, sql`SELECT * FROM ai_cs_contacts WHERE id = ${conversation.contact_id}`);
  const channelRow = await one(ex, sql`SELECT * FROM ai_cs_channels WHERE id = ${conversation.channel_id}`);
  if (!contact || !channelRow) return null;
  return { conversation, contact, channel: mapChannel(channelRow) };
}

export async function recentHistory(ex: AiCsExecutor, conversationId: number, limit = 30) {
  const list = await rows(
    ex,
    sql`SELECT id, direction, sender, body, attachments, status, reply_to_id, created_at FROM (
          SELECT * FROM ai_cs_messages
          WHERE conversation_id = ${conversationId} AND (direction = 'in' OR status = 'sent')
          ORDER BY created_at DESC, id DESC LIMIT ${limit}) recent
        ORDER BY created_at, id`,
  );
  return list;
}

export async function readLead(ex: AiCsExecutor, conversationId: number): Promise<AiCsLead | null> {
  const r = await one(ex, sql`SELECT * FROM ai_cs_leads WHERE conversation_id = ${conversationId}`);
  if (!r) return null;
  return {
    customerName: r.customer_name ?? null,
    eventType: normalizeBookingEventType(r.event_type),
    eventTime: r.event_time ?? null,
    eventDate: dateOnly(r.event_date),
    eventDateText: r.event_date_text ?? null,
    eventLocation: r.event_location ?? null,
    services: arr(r.services).map(String),
    budgetIqd: r.budget_iqd == null ? null : num(r.budget_iqd),
    guests: r.guests == null ? null : num(r.guests),
    phone: r.phone ?? null,
    notes: r.notes ?? null,
  };
}

export async function saveLead(ex: AiCsExecutor, conversationId: number, lead: AiCsLead) {
  await ex.execute(sql`
    INSERT INTO ai_cs_leads (conversation_id, customer_name, event_type, event_time, event_date, event_date_text, event_location, services, budget_iqd, guests, phone, notes)
    VALUES (${conversationId}, ${lead.customerName}, ${lead.eventType}, ${lead.eventTime}, ${lead.eventDate}, ${lead.eventDateText}, ${lead.eventLocation},
            ${JSON.stringify(lead.services)}::jsonb, ${lead.budgetIqd}, ${lead.guests}, ${lead.phone?.slice(0, 20) ?? null}, ${lead.notes})
    ON CONFLICT (conversation_id) DO UPDATE SET
      customer_name = EXCLUDED.customer_name, event_type = EXCLUDED.event_type, event_time = EXCLUDED.event_time, event_date = EXCLUDED.event_date, event_date_text = EXCLUDED.event_date_text,
      event_location = EXCLUDED.event_location, services = EXCLUDED.services, budget_iqd = EXCLUDED.budget_iqd,
      guests = EXCLUDED.guests, phone = EXCLUDED.phone, notes = EXCLUDED.notes, updated_at = now()`);
}

// ---------------------------------------------------------------------------
// Knowledge, catalog and gallery
// ---------------------------------------------------------------------------

export async function approvedKnowledge(ex: AiCsExecutor) {
  return rows(
    ex,
    sql`SELECT id, kind, title, question, content FROM ai_cs_knowledge WHERE status = 'approved' ORDER BY kind, id LIMIT 400`,
  );
}

const money = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};
const clip = (value: unknown, length: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, length);

const PHOTO_WORDS = /تصوير|فيديو|فديو|سيشن|ريلز|كاميرا|photo|video|reel/i;
const GIFT_WORDS = /توزيع|هدايا|هدية|هديه|gift/i;
/** Which booking line a store item becomes; anything unclear is booked by staff. */
function productBookAs(r: any): AiCsBookAs | null {
  if (r.is_ready_made_bouquet === true) return "flower";
  const words = `${r.name_ar ?? ""} ${r.name ?? ""} ${r.category ?? ""}`;
  if (r.item_type === "service" && String(r.service_unit ?? "").trim() && PHOTO_WORDS.test(words)) return "service_item";
  return r.item_type !== "service" || GIFT_WORDS.test(words) ? "gift" : null;
}

/**
 * The exact prices the assistant may quote. Everything comes from existing
 * AJN tables; nothing here is invented or edited.
 */
export async function readCatalog(ex: AiCsExecutor, categoryIds: number[]): Promise<AiCsCatalogItem[]> {
  const items: AiCsCatalogItem[] = [];
  for (const r of await rows(ex, sql`SELECT id, name, price, description, features, badge_text FROM kosha_packages WHERE is_active ORDER BY sort_order, id LIMIT 60`))
    items.push({
      ref: `kp:${r.id}`,
      bookAs: "kosha_package",
      group: "باقات الكوشات",
      name: clip(r.name, 120),
      priceIqd: money(r.price),
      description: clip([r.description, ...arr(r.features)].filter(Boolean).join(" • "), 300),
    });
  for (const r of await rows(ex, sql`SELECT id, name, price, description, availability_status FROM koshas WHERE is_active ORDER BY is_featured DESC, sort_order, id LIMIT 60`))
    items.push({
      ref: `k:${r.id}`,
      bookAs: "kosha",
      group: "الكوشات",
      name: clip(r.name, 120),
      priceIqd: money(r.price),
      description: clip(`${r.description ?? ""}${r.availability_status && r.availability_status !== "available" ? ` (الحالة: ${r.availability_status})` : ""}`, 240),
    });
  const categoryFilter = categoryIds.length
    ? sql`OR p.category_id IN (${sql.join(categoryIds.map((id) => sql`${id}`), sql`, `)}) OR p.subcategory_id IN (${sql.join(categoryIds.map((id) => sql`${id}`), sql`, `)})`
    : sql``;
  for (const r of await rows(
    ex,
    sql`SELECT p.id, p.name_ar, p.name, p.price, p.description_ar, p.item_type, p.service_unit, p.is_ready_made_bouquet, c.name_ar AS category
        FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.is_active AND p.archived_at IS NULL AND NOT p.is_asset
          AND (p.item_type = 'service' OR p.is_ready_made_bouquet ${categoryFilter})
        ORDER BY p.item_type DESC, p.sort_order, p.id LIMIT 160`,
  ))
    items.push({
      ref: `p:${r.id}`,
      bookAs: productBookAs(r),
      group: clip(r.category || (r.item_type === "service" ? "خدمات" : "منتجات"), 60),
      name: clip(r.name_ar || r.name, 120),
      priceIqd: money(r.price),
      description: clip(`${r.description_ar ?? ""}${r.service_unit ? ` (الوحدة: ${r.service_unit})` : ""}`, 240),
    });
  for (const r of await rows(ex, sql`SELECT id, kind, label, default_price FROM album_catalog_options WHERE is_active ORDER BY kind, sort_order, id LIMIT 60`))
    items.push({ ref: `al:${r.id}`, group: "الألبومات والطباعة", name: clip(`${r.label} (${r.kind})`, 120), priceIqd: money(r.default_price), description: "" });
  for (const r of await rows(ex, sql`SELECT id, name_ar, description_ar, type FROM services WHERE is_active ORDER BY sort_order, id LIMIT 60`))
    items.push({ ref: `s:${r.id}`, group: "أقسام الخدمات", name: clip(r.name_ar, 120), priceIqd: null, description: clip(r.description_ar, 240) });
  return items;
}

/** Instagram and its customers cannot open the shop's private network. */
export function isPublicUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (
      protocol === "https:" &&
      hostname.includes(".") &&
      !/\.(?:local|localhost|lan|home|internal)$/i.test(hostname) &&
      !/^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(hostname)
    );
  } catch {
    return false;
  }
}
/** APP_BASE_URL when customers can open it; null on the shop's local server. */
export function publicBaseUrl(): string | null {
  const base = process.env.APP_BASE_URL?.trim().replace(/\/$/, "") ?? "";
  return isPublicUrl(base) ? base : null;
}
export function absoluteMediaUrl(url: string): string | null {
  const base = publicBaseUrl();
  const absolute = url.startsWith("/") && base ? `${base}${url}` : url;
  return isPublicUrl(absolute) ? absolute : null;
}

export async function readGallery(ex: AiCsExecutor): Promise<AiCsGalleryItem[]> {
  const list = await rows(
    ex,
    sql`SELECT id, media_url, title_ar, title, category FROM gallery_items
        WHERE is_active AND customer_visible AND status = 'published' AND media_type = 'image'
          AND deleted_at IS NULL AND archived_at IS NULL
        ORDER BY is_featured DESC, display_order, id DESC LIMIT 40`,
  );
  return list
    .map((r) => ({ ref: `g:${r.id}`, title: clip(r.title_ar || r.title || "", 80), category: clip(r.category, 40), url: absoluteMediaUrl(String(r.media_url ?? "")) ?? "" }))
    .filter((g) => g.url);
}

// ---------------------------------------------------------------------------
// Availability (preliminary, read-only)
// ---------------------------------------------------------------------------

export async function dateAvailability(ex: AiCsExecutor, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)))
    return { date, status: "invalid", note: "تاريخ غير صالح" };
  if (date < baghdadToday()) return { date, status: "past", note: "التاريخ مضى" };
  const service = await one(
    ex,
    sql`SELECT count(*)::int AS n FROM service_orders
        WHERE left(event_date, 10) = ${date} AND archived_at IS NULL AND status NOT IN ('cancelled', 'rejected')`,
  );
  const kosha = await one(
    ex,
    sql`SELECT count(*)::int AS n FROM kosha_bookings
        WHERE left(event_date, 10) = ${date} AND archived_at IS NULL AND status NOT IN ('cancelled', 'rejected')`,
  );
  const serviceCount = num(service?.n);
  const koshaCount = num(kosha?.n);
  return {
    date,
    status: serviceCount + koshaCount === 0 ? "no_bookings_yet" : "has_bookings",
    serviceBookings: serviceCount,
    koshaBookings: koshaCount,
    note: "نتيجة أولية: توفر المصورين والكوشات والمعدات تتحقق منه الإدارة عند اعتماد الطلب",
  };
}

// ---------------------------------------------------------------------------
// Usage & caps
// ---------------------------------------------------------------------------

export async function spentUsd(ex: AiCsExecutor) {
  const r = await one(
    ex,
    sql`SELECT
          coalesce(sum(cost_usd) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'Asia/Baghdad'), 0) AS today,
          coalesce(sum(cost_usd) FILTER (WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'Asia/Baghdad'), 0) AS month
        FROM ai_cs_usage
        WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'Asia/Baghdad' - interval '1 day'`,
  );
  return { today: num(r?.today), month: num(r?.month) };
}

export async function recordUsage(
  ex: AiCsExecutor,
  input: { conversationId: number | null; messageId: number | null; staffId: number | null; purpose: "reply" | "simulate"; model: string; inputTokens: number; outputTokens: number; costUsd: number },
) {
  await ex.execute(sql`
    INSERT INTO ai_cs_usage (conversation_id, message_id, staff_id, purpose, model, input_tokens, output_tokens, cost_usd)
    VALUES (${input.conversationId}, ${input.messageId}, ${input.staffId}, ${input.purpose}, ${input.model.slice(0, 80)},
            ${input.inputTokens}, ${input.outputTokens}, ${input.costUsd})`);
}

// ---------------------------------------------------------------------------
// Read models for the admin centre
// ---------------------------------------------------------------------------

export function mapConversation(r: any, settings: AiCsSettings, now = new Date()): AiCsConversationRow {
  return {
    id: num(r.id),
    channelId: num(r.channel_id),
    channelLabel: String(r.channel_label ?? ""),
    contactId: num(r.contact_id),
    contactName: r.display_name ?? null,
    contactUsername: r.username ?? null,
    contactAvatar: r.avatar_url ?? null,
    externalUserId: String(r.external_user_id ?? ""),
    customerId: r.customer_id == null ? null : num(r.customer_id),
    status: r.status === "closed" ? "closed" : "open",
    handler: r.handler === "staff" ? "staff" : "ai",
    aiPaused: r.ai_paused === true,
    modeOverride: isMode(r.mode_override) ? r.mode_override : null,
    effectiveMode: effectiveMode(settings, { modeOverride: isMode(r.channel_mode) ? r.channel_mode : null }, { modeOverride: isMode(r.mode_override) ? r.mode_override : null }),
    classification: isClassification(r.classification) ? r.classification : "new_customer",
    needsHuman: r.needs_human === true,
    needsHumanReason: r.needs_human_reason ?? null,
    unreadCount: num(r.unread_count),
    assignedStaffId: r.assigned_staff_id == null ? null : num(r.assigned_staff_id),
    assignedStaffName: r.assigned_staff_name ?? null,
    staffLockUntil: iso(r.staff_lock_until),
    lastMessageAt: iso(r.last_message_at),
    lastInboundAt: iso(r.last_inbound_at),
    lastOutboundAt: iso(r.last_outbound_at),
    lastMessagePreview: clip(r.last_body, 120),
    pendingSuggestions: num(r.pending_suggestions),
    windowOpen: messagingWindow(r.contact_last_inbound_at ?? r.last_inbound_at ?? null, "ai", false, now).allowed,
    version: num(r.version, 1),
  };
}

const conversationProjection = sql`c.*, ch.label AS channel_label, ch.mode_override AS channel_mode,
  ct.display_name, ct.username, ct.avatar_url, ct.external_user_id, ct.customer_id, ct.phone, ct.language, ct.last_inbound_at AS contact_last_inbound_at,
  s.full_name AS assigned_staff_name,
  (SELECT m.body FROM ai_cs_messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_body,
  (SELECT count(*)::int FROM ai_cs_messages m WHERE m.conversation_id = c.id AND m.status = 'suggested') AS pending_suggestions`;

export type ConversationFilter = {
  view: "all" | "unread" | "ai" | "staff" | "needs_human" | "suggested" | "closed";
  classification: string | null;
  channelId: number | null;
  q: string | null;
  limit: number;
};

export async function listConversations(ex: AiCsExecutor, settings: AiCsSettings, filter: ConversationFilter) {
  const conditions: SQL[] = [];
  if (filter.view === "closed") conditions.push(sql`c.status = 'closed'`);
  else conditions.push(sql`c.status = 'open'`);
  if (filter.view === "unread") conditions.push(sql`c.unread_count > 0`);
  if (filter.view === "ai") conditions.push(sql`c.handler = 'ai' AND NOT c.ai_paused`);
  if (filter.view === "staff") conditions.push(sql`(c.handler = 'staff' OR c.ai_paused)`);
  if (filter.view === "needs_human") conditions.push(sql`c.needs_human`);
  if (filter.view === "suggested") conditions.push(sql`EXISTS (SELECT 1 FROM ai_cs_messages m WHERE m.conversation_id = c.id AND m.status = 'suggested')`);
  if (filter.classification && isClassification(filter.classification)) conditions.push(sql`c.classification = ${filter.classification}`);
  if (filter.channelId) conditions.push(sql`c.channel_id = ${filter.channelId}`);
  if (filter.q) {
    const like = `%${filter.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    conditions.push(sql`(ct.display_name ILIKE ${like} OR ct.username ILIKE ${like} OR ct.external_user_id = ${filter.q}
      OR EXISTS (SELECT 1 FROM ai_cs_leads l WHERE l.conversation_id = c.id AND (l.customer_name ILIKE ${like} OR l.phone ILIKE ${like}))
      OR EXISTS (SELECT 1 FROM customers cu WHERE cu.id = ct.customer_id AND (cu.name ILIKE ${like} OR cu.full_name ILIKE ${like} OR cu.phone ILIKE ${like})))`);
  }
  const list = await rows(
    ex,
    sql`SELECT ${conversationProjection}
        FROM ai_cs_conversations c
        JOIN ai_cs_channels ch ON ch.id = c.channel_id
        JOIN ai_cs_contacts ct ON ct.id = c.contact_id
        LEFT JOIN staff s ON s.id = c.assigned_staff_id
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY c.needs_human DESC, c.last_message_at DESC NULLS LAST, c.id DESC
        LIMIT ${filter.limit}`,
  );
  return list.map((r) => mapConversation(r, settings));
}

export function mapMessage(r: any): AiCsMessageRow {
  return {
    id: num(r.id),
    direction: r.direction === "out" ? "out" : "in",
    sender: r.sender,
    body: String(r.body ?? ""),
    attachments: arr(r.attachments).filter((a) => a && typeof a.url === "string"),
    status: r.status,
    holdReason: r.hold_reason ?? null,
    staffId: r.staff_id == null ? null : num(r.staff_id),
    staffName: r.staff_name ?? null,
    replyToId: r.reply_to_id == null ? null : num(r.reply_to_id),
    aiMeta: r.ai_meta && typeof r.ai_meta === "object" ? r.ai_meta : {},
    error: r.error ?? null,
    sentAt: iso(r.sent_at),
    createdAt: iso(r.created_at) ?? new Date(0).toISOString(),
  };
}

export async function conversationDetail(ex: AiCsExecutor, settings: AiCsSettings, id: number) {
  const r = await one(
    ex,
    sql`SELECT ${conversationProjection}
        FROM ai_cs_conversations c
        JOIN ai_cs_channels ch ON ch.id = c.channel_id
        JOIN ai_cs_contacts ct ON ct.id = c.contact_id
        LEFT JOIN staff s ON s.id = c.assigned_staff_id
        WHERE c.id = ${id}`,
  );
  if (!r) return null;
  const conversation = mapConversation(r, settings);
  const messages = (
    await rows(
      ex,
      sql`SELECT * FROM (
            SELECT m.*, st.full_name AS staff_name FROM ai_cs_messages m LEFT JOIN staff st ON st.id = m.staff_id
            WHERE m.conversation_id = ${id} ORDER BY m.created_at DESC, m.id DESC LIMIT 200) recent
          ORDER BY created_at, id`,
    )
  ).map(mapMessage);
  const notes = (
    await rows(ex, sql`SELECT n.id, n.body, n.created_at, s.full_name FROM ai_cs_notes n LEFT JOIN staff s ON s.id = n.staff_id WHERE n.conversation_id = ${id} ORDER BY n.created_at DESC LIMIT 100`)
  ).map((n) => ({ id: num(n.id), body: String(n.body), staffName: n.full_name ?? null, createdAt: iso(n.created_at) }));
  const lead = await readLead(ex, id);
  const requests = (await bookingRequestRows(ex, sql`r.conversation_id = ${id}`, 20)).map(mapBookingRequest);
  let customer: any = null;
  let bookings: any[] = [];
  if (conversation.customerId) {
    customer = await one(ex, sql`SELECT id, name, full_name, phone, city FROM customers WHERE id = ${conversation.customerId}`);
    bookings = await customerBookings(ex, conversation.customerId);
  }
  return {
    conversation,
    contact: { phone: r.phone ?? null, language: r.language ?? null },
    messages,
    notes,
    lead,
    requests,
    customer: customer ? { id: num(customer.id), name: customer.full_name || customer.name, phone: customer.phone, city: customer.city ?? null } : null,
    bookings,
  };
}

export async function customerBookings(ex: AiCsExecutor, customerId: number) {
  const service = await rows(
    ex,
    sql`SELECT 'service' AS source, o.id, o.tracking_code, o.event_date, o.status, o.total_amount, sv.name_ar AS title
        FROM service_orders o LEFT JOIN services sv ON sv.id = o.service_id
        WHERE o.customer_id = ${customerId} AND o.archived_at IS NULL ORDER BY o.id DESC LIMIT 10`,
  );
  const kosha = await rows(
    ex,
    sql`SELECT 'kosha' AS source, b.id, b.tracking_code, b.event_date, b.status, b.total_amount, coalesce(b.package_name, 'حجز كوشة') AS title
        FROM kosha_bookings b WHERE b.customer_id = ${customerId} AND b.archived_at IS NULL ORDER BY b.id DESC LIMIT 10`,
  );
  return [...service, ...kosha].map((b) => ({
    source: b.source,
    id: num(b.id),
    trackingCode: b.tracking_code ?? null,
    eventDate: b.event_date ?? null,
    status: String(b.status ?? ""),
    total: num(b.total_amount),
    title: String(b.title ?? ""),
  }));
}

/** Booking requests with the lead facts and the real booking they are linked to. */
export function bookingRequestRows(ex: AiCsExecutor, where: SQL, limit: number) {
  return rows(
    ex,
    sql`SELECT r.*, ct.display_name, ct.username, ct.external_user_id, l.customer_name, l.phone, l.event_type, l.event_time,
          CASE WHEN r.booking_source = 'service' THEN so.tracking_code ELSE kb.tracking_code END AS booking_tracking_code,
          CASE WHEN r.booking_source = 'service' THEN so.status ELSE kb.status END AS booking_status
        FROM ai_cs_booking_requests r
        JOIN ai_cs_conversations c ON c.id = r.conversation_id JOIN ai_cs_contacts ct ON ct.id = c.contact_id
        LEFT JOIN ai_cs_leads l ON l.conversation_id = r.conversation_id
        LEFT JOIN service_orders so ON r.booking_source = 'service' AND so.id = r.booking_id
        LEFT JOIN kosha_bookings kb ON r.booking_source = 'kosha' AND kb.id = r.booking_id
        WHERE ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ${limit}`,
  );
}

/** A PostgreSQL date as text; a Date from the driver is local midnight, so never go through UTC. */
const dateOnly = (value: unknown) => (value ? (value instanceof Date ? new Intl.DateTimeFormat("en-CA").format(value) : String(value).slice(0, 10)) : null);
export const baghdadToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(new Date());

/** Stored request lines, tolerating a missing quantity. */
export function requestItems(value: unknown): AiCsBookingItem[] {
  return arr(value).map((i) => ({ ref: String(i?.ref ?? ""), name: String(i?.name ?? ""), quantity: Math.max(1, num(i?.quantity, 1)), priceIqd: i?.priceIqd == null ? null : num(i.priceIqd), bookAs: i?.bookAs ?? null }));
}

export function mapBookingRequest(r: any) {
  const items = requestItems(r.items);
  const eventDate = dateOnly(r.event_date);
  const source = r.booking_source === "service" || r.booking_source === "kosha" ? (r.booking_source as "service" | "kosha") : null;
  const lead = { customerName: r.customer_name ?? null, phone: r.phone ?? null, eventType: normalizeBookingEventType(r.event_type), eventTime: r.event_time ?? null };
  return {
    lead,
    gaps: r.status === "pending" ? bookingGaps({ lead: lead as AiCsLead, eventDate, items, today: baghdadToday() }) : [],
    customerConfirmed: r.customer_confirmed === true,
    autoBooked: r.auto_booked === true,
    bookingError: r.booking_error ?? null,
    bookingNumber: source ? shortBookingNumber(source, r.booking_id, r.booking_tracking_code) : null,
    bookingStatus: r.booking_status ?? null,
    contactName: r.customer_name || r.display_name || r.username || null,
    id: num(r.id),
    conversationId: num(r.conversation_id),
    status: r.status as "pending" | "approved" | "rejected" | "cancelled",
    eventDate,
    eventLocation: r.event_location ?? null,
    items,
    estimatedTotalIqd: r.estimated_total_iqd == null ? null : num(r.estimated_total_iqd),
    availability: r.availability ?? {},
    notes: r.notes ?? null,
    decidedAt: iso(r.decided_at),
    decisionNote: r.decision_note ?? null,
    bookingSource: source,
    bookingId: r.booking_id == null ? null : num(r.booking_id),
    trackingUrl: r.tracking_url ?? null,
    trackingSentAt: iso(r.tracking_sent_at),
    version: num(r.version, 1),
    createdAt: iso(r.created_at),
  };
}

export async function reports(ex: AiCsExecutor, from: string, to: string) {
  const range = sql`created_at >= ${from}::date AND created_at < (${to}::date + 1)`;
  const totals = await one(
    ex,
    sql`SELECT
          count(*) FILTER (WHERE direction = 'in')::int AS inbound,
          count(*) FILTER (WHERE direction = 'out' AND status = 'sent' AND sender = 'ai')::int AS ai_sent,
          count(*) FILTER (WHERE direction = 'out' AND status = 'sent' AND sender IN ('staff', 'staff_app'))::int AS staff_sent,
          count(*) FILTER (WHERE status = 'suggested')::int AS pending_suggestions,
          count(*) FILTER (WHERE status = 'failed')::int AS failed
        FROM ai_cs_messages WHERE ${range}`,
  );
  const today = await one(
    ex,
    sql`SELECT count(*)::int AS messages FROM ai_cs_messages
        WHERE direction = 'in' AND created_at >= date_trunc('day', now() AT TIME ZONE 'Asia/Baghdad') AT TIME ZONE 'Asia/Baghdad'`,
  );
  const newContacts = await one(ex, sql`SELECT count(*)::int AS n FROM ai_cs_contacts WHERE ${range}`);
  const response = await rows(
    ex,
    sql`SELECT reply.sender, count(*)::int AS replies,
          avg(extract(epoch FROM (reply.sent_at - inbound.created_at)))::float AS avg_seconds
        FROM ai_cs_messages reply
        JOIN ai_cs_messages inbound ON inbound.id = reply.reply_to_id
        WHERE reply.status = 'sent' AND reply.sent_at IS NOT NULL AND reply.created_at >= ${from}::date AND reply.created_at < (${to}::date + 1)
        GROUP BY reply.sender`,
  );
  const staffPerformance = await rows(
    ex,
    sql`SELECT s.id, s.full_name, count(*)::int AS replies,
          avg(extract(epoch FROM (reply.sent_at - inbound.created_at))) FILTER (WHERE inbound.id IS NOT NULL)::float AS avg_seconds
        FROM ai_cs_messages reply
        JOIN staff s ON s.id = reply.staff_id
        LEFT JOIN ai_cs_messages inbound ON inbound.id = reply.reply_to_id
        WHERE reply.status = 'sent' AND reply.sender = 'staff' AND reply.created_at >= ${from}::date AND reply.created_at < (${to}::date + 1)
        GROUP BY s.id, s.full_name ORDER BY replies DESC LIMIT 30`,
  );
  const conversations = await one(
    ex,
    sql`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE needs_human AND status = 'open')::int AS needs_human,
          count(*) FILTER (WHERE EXISTS (SELECT 1 FROM ai_cs_booking_requests r WHERE r.conversation_id = c.id AND r.status = 'approved'))::int AS converted
        FROM ai_cs_conversations c WHERE c.created_at >= ${from}::date AND c.created_at < (${to}::date + 1)`,
  );
  const services = await rows(
    ex,
    sql`SELECT service, count(*)::int AS n FROM ai_cs_leads l, jsonb_array_elements_text(l.services) AS service
        WHERE l.updated_at >= ${from}::date AND l.updated_at < (${to}::date + 1)
        GROUP BY service ORDER BY n DESC LIMIT 12`,
  );
  const classes = await rows(
    ex,
    sql`SELECT classification, count(*)::int AS n FROM ai_cs_conversations WHERE status = 'open' GROUP BY classification`,
  );
  const usage = await one(
    ex,
    sql`SELECT coalesce(sum(cost_usd), 0)::float AS cost, coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
          coalesce(sum(output_tokens), 0)::bigint AS output_tokens, count(*)::int AS calls
        FROM ai_cs_usage WHERE ${range}`,
  );
  const requests = await one(
    ex,
    sql`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'approved')::int AS approved,
          count(*) FILTER (WHERE status = 'rejected')::int AS rejected
        FROM ai_cs_booking_requests WHERE ${range}`,
  );
  const total = num(conversations?.total);
  return {
    range: { from, to },
    messagesToday: num(today?.messages),
    inbound: num(totals?.inbound),
    aiSent: num(totals?.ai_sent),
    staffSent: num(totals?.staff_sent),
    pendingSuggestions: num(totals?.pending_suggestions),
    failedMessages: num(totals?.failed),
    newContacts: num(newContacts?.n),
    conversations: total,
    needsHuman: num(conversations?.needs_human),
    conversionRate: total ? Math.round((num(conversations?.converted) / total) * 1000) / 10 : 0,
    converted: num(conversations?.converted),
    responseTimes: response.map((r) => ({ sender: r.sender, replies: num(r.replies), avgSeconds: r.avg_seconds == null ? null : Math.round(num(r.avg_seconds)) })),
    staffPerformance: staffPerformance.map((r) => ({ staffId: num(r.id), name: String(r.full_name ?? ""), replies: num(r.replies), avgSeconds: r.avg_seconds == null ? null : Math.round(num(r.avg_seconds)) })),
    topServices: services.map((r) => ({ service: String(r.service), count: num(r.n) })),
    classifications: classes.map((r) => ({ classification: String(r.classification), count: num(r.n) })),
    usage: { costUsd: Math.round(num(usage?.cost) * 10000) / 10000, inputTokens: num(usage?.input_tokens), outputTokens: num(usage?.output_tokens), calls: num(usage?.calls) },
    bookingRequests: { pending: num(requests?.pending), approved: num(requests?.approved), rejected: num(requests?.rejected) },
  };
}
