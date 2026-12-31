/**
 * /api/admin/ai-customer-service/* — admin centre API.
 * Authentication is resolved by api.ts; this boundary maps AJN permissions
 * (ai_cs.view / ai_cs.reply / ai_cs.manage) and never grants roles.
 */
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import {
  AI_CS_KNOWLEDGE_KINDS,
  isClassification,
  isKnowledgeKind,
  isMode,
  mergeLead,
  type AiCsActor,
} from "../lib/ai-customer-service";
import { claudeConfigured, ClaudeApiError, type ChatTurn } from "./ai-cs-claude";
import { normalizeBookingEventType } from "../lib/booking-event-types";
import { shortBookingNumber } from "../lib/booking-number";
import { bookRequest, queueBookingReceipt, type AiCsBookingCreator } from "./ai-cs-booking";
import { MetaInstagramError } from "./ai-cs-meta";
import { pollInstagramInboxes, processDueJobs, queueHealth, sendOutboundMessage, simulateConversation } from "./ai-cs-pipeline";
import {
  AiCsError,
  audit,
  bookingRequestRows,
  conversationDetail,
  listChannels,
  listConversations,
  mapBookingRequest,
  mapSettings,
  one,
  publicBaseUrl,
  readCatalog,
  readLead,
  readSettings,
  reports,
  rows,
  saveLead,
  spentUsd,
  storageError,
  type AiCsDatabase,
  type AiCsExecutor,
} from "./ai-cs-store";
import { codeForHttpStatus, createApiErrorPayload, makeRequestId, type ApiErrorCode } from "./write-safety";
import { safeServerError } from "./safe-server-log";

type Ctx = { db: AiCsDatabase; createBooking?: AiCsBookingCreator; actor: AiCsActor; method: string; parts: string[]; query: URLSearchParams; body: () => Promise<any> };
type Result = { status: number; data: unknown };

const ok = (data: unknown, status = 200): Result => ({ status, data });
const fail = (status: number, code: string, message: string): never => {
  throw new AiCsError(status, code, message);
};
const id = (value: unknown, label = "المعرّف") => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) fail(400, "VALIDATION_ERROR", `${label} غير صحيح`);
  return n;
};
const text = (value: unknown, max: number, label: string, required = true) => {
  const s = typeof value === "string" ? value.trim() : "";
  if (required && !s) fail(400, "VALIDATION_ERROR", `${label} مطلوب`);
  if (s.length > max) fail(400, "VALIDATION_ERROR", `${label} أطول من ${max} حرف`);
  return s;
};
const version = (value: unknown) => id(value, "رقم النسخة");
const token = (value: unknown) => {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9:_-]{8,100}$/.test(s)) fail(400, "VALIDATION_ERROR", "معرّف الإرسال مطلوب لمنع التكرار");
  return s;
};

const needView = (actor: AiCsActor) => {
  if (!actor.canView) fail(403, "PERMISSION_DENIED", "لا تملك صلاحية مركز خدمة الزبائن الذكي");
};
const needReply = (actor: AiCsActor) => {
  if (!actor.canReply) fail(403, "PERMISSION_DENIED", "لا تملك صلاحية الرد على الزبائن");
};
const needManage = (actor: AiCsActor) => {
  if (!actor.canManage) fail(403, "PERMISSION_DENIED", "هذه العملية لإدارة المساعد الذكي فقط");
};

export async function aiCustomerServiceRoute(request: Request, parts: string[], actor: AiCsActor | null, db: AiCsDatabase, createBooking?: AiCsBookingCreator) {
  const requestId = makeRequestId(request.headers.get("x-request-id"));
  const headers = { "Cache-Control": "private, no-store", "x-request-id": requestId };
  if (!actor) return NextResponse.json(createApiErrorPayload({ status: 401, code: "AUTH_REQUIRED", requestId }), { status: 401, headers });
  try {
    const result = await handle({ db, createBooking, actor, method: request.method, parts, query: new URL(request.url).searchParams, body: () => request.json() });
    return NextResponse.json(result.data, { status: result.status, headers });
  } catch (cause) {
    let known: AiCsError | ClaudeApiError | MetaInstagramError | null = null;
    try {
      if (cause instanceof AiCsError || cause instanceof ClaudeApiError || cause instanceof MetaInstagramError) known = cause;
      else storageError(cause);
    } catch (mapped) {
      if (mapped instanceof AiCsError) known = mapped;
    }
    const badJson = cause instanceof SyntaxError;
    const status = known ? known.status : badJson ? 400 : 500;
    const code: ApiErrorCode =
      known && known.code === "STALE_DATA"
        ? "STALE_DATA"
        : status >= 500
          ? known instanceof ClaudeApiError || known instanceof MetaInstagramError
            ? "NETWORK_ERROR"
            : "DATABASE_ERROR"
          : codeForHttpStatus(status);
    (status >= 500 ? console.error : console.warn)("AJN AI customer service request failed", { requestId, actorId: actor.id, action: parts.join("/") || request.method, error: safeServerError(cause) });
    return NextResponse.json(
      {
        ...createApiErrorPayload({
          status,
          code,
          requestId,
          ...(known ? { message: known.message, retryable: known.retryable } : badJson ? { message: "صيغة الطلب غير صحيحة", retryable: false } : { retryable: true }),
        }),
        ...(known ? { featureCode: known.code } : {}),
      },
      { status, headers },
    );
  }
}

async function handle(ctx: Ctx): Promise<Result> {
  const { db, actor, method, parts } = ctx;
  needView(actor);
  const [section, a, b] = parts;

  if (method === "GET" && (!section || section === "overview")) {
    const settings = await readSettings(db);
    const channels = await listChannels(db);
    const counts = await one(
      db,
      sql`SELECT count(*) FILTER (WHERE status = 'open')::int AS open,
            count(*) FILTER (WHERE status = 'open' AND unread_count > 0)::int AS unread,
            count(*) FILTER (WHERE status = 'open' AND needs_human)::int AS needs_human,
            count(*) FILTER (WHERE status = 'open' AND (handler = 'staff' OR ai_paused))::int AS staff,
            (SELECT count(*)::int FROM ai_cs_messages WHERE status = 'suggested') AS suggested,
            (SELECT count(*)::int FROM ai_cs_booking_requests WHERE status = 'pending') AS pending_requests
          FROM ai_cs_conversations`,
    );
    return ok({
      settings,
      channels,
      counts,
      spent: await spentUsd(db),
      queue: await queueHealth(db),
      config: {
        claude: claudeConfigured(),
        graphVersion: /^v\d+\.\d+$/.test(process.env.META_IG_GRAPH_VERSION?.trim() ?? ""),
        webhookSecret: !!process.env.META_IG_APP_SECRET?.trim(),
        webhookVerifyToken: !!process.env.META_IG_WEBHOOK_VERIFY_TOKEN?.trim(),
        cronSecret: !!process.env.CRON_SECRET?.trim(),
        publicUrl: publicBaseUrl() != null,
        scheduler: process.env.AJN_AI_CS_TICK?.trim() === "on",
      },
      capabilities: { canReply: actor.canReply, canManage: actor.canManage, canBook: actor.canBook },
    });
  }

  // ----- conversations ------------------------------------------------------
  if (section === "conversations" && !a && method === "GET") {
    const settings = await readSettings(db);
    const view = ctx.query.get("view") ?? "all";
    const allowed = ["all", "unread", "ai", "staff", "needs_human", "suggested", "closed"];
    return ok({
      items: await listConversations(db, settings, {
        view: (allowed.includes(view) ? view : "all") as any,
        classification: ctx.query.get("classification"),
        channelId: ctx.query.get("channel") ? id(ctx.query.get("channel"), "الحساب") : null,
        q: ctx.query.get("q")?.trim().slice(0, 80) || null,
        limit: Math.min(200, Math.max(10, Number(ctx.query.get("limit")) || 80)),
      }),
    });
  }
  if (section === "conversations" && a) {
    const conversationId = id(a, "المحادثة");
    if (!b && method === "GET") {
      const detail = await conversationDetail(db, await readSettings(db), conversationId);
      if (!detail) fail(404, "NOT_FOUND", "المحادثة غير موجودة");
      return ok(detail);
    }
    if (b === "read" && method === "POST") {
      await db.execute(sql`UPDATE ai_cs_conversations SET unread_count = 0, updated_at = now() WHERE id = ${conversationId}`);
      return ok({ ok: true });
    }
    if (b === "messages" && method === "POST") {
      needReply(actor);
      const body = await ctx.body();
      const message = text(body?.body, 1000, "نص الرسالة");
      const clientToken = token(body?.clientToken);
      const settings = await readSettings(db);
      const created = await db.transaction(async (tx) => {
        const conversation = await one(tx, sql`SELECT id FROM ai_cs_conversations WHERE id = ${conversationId} FOR UPDATE`);
        if (!conversation) fail(404, "NOT_FOUND", "المحادثة غير موجودة");
        const existing = await one(tx, sql`SELECT id FROM ai_cs_messages WHERE client_token = ${clientToken}`);
        if (existing) return { id: Number(existing.id), replay: true };
        const lastInbound = await one(tx, sql`SELECT id FROM ai_cs_messages WHERE conversation_id = ${conversationId} AND direction = 'in' ORDER BY created_at DESC, id DESC LIMIT 1`);
        const inserted = await one(
          tx,
          sql`INSERT INTO ai_cs_messages (conversation_id, direction, sender, client_token, body, status, staff_id, reply_to_id)
              VALUES (${conversationId}, 'out', 'staff', ${clientToken}, ${message}, 'queued', ${actor.id}, ${lastInbound?.id ?? null}) RETURNING id`,
        );
        // Staff takes the conversation: pending drafts are dropped and the assistant waits.
        await tx.execute(sql`UPDATE ai_cs_messages SET status = 'skipped', hold_reason = 'ردّ موظف بنفسه' WHERE conversation_id = ${conversationId} AND status = 'suggested'`);
        await tx.execute(sql`
          UPDATE ai_cs_conversations SET handler = 'staff', staff_lock_by = ${actor.id},
            staff_lock_until = now() + make_interval(mins => ${settings.staffLockMinutes}),
            assigned_staff_id = coalesce(assigned_staff_id, ${actor.id}), version = version + 1, updated_at = now()
          WHERE id = ${conversationId}`);
        return { id: Number(inserted!.id), replay: false };
      });
      const sent = created.replay ? { status: "skipped" as const, reason: "تم إرسال هذه الرسالة مسبقاً" } : await sendOutboundMessage(db, created.id, actor);
      return ok({ messageId: created.id, result: sent }, sent.status === "sent" || created.replay ? 200 : 202);
    }
    if (b === "control" && method === "POST") {
      needReply(actor);
      const body = await ctx.body();
      const expected = version(body?.version);
      const sets: ReturnType<typeof sql>[] = [];
      const changes: Record<string, unknown> = {};
      if (typeof body?.aiPaused === "boolean") {
        sets.push(sql`ai_paused = ${body.aiPaused}`);
        changes.aiPaused = body.aiPaused;
      }
      if (body?.handler === "ai" || body?.handler === "staff") {
        sets.push(sql`handler = ${body.handler}`);
        if (body.handler === "ai") sets.push(sql`staff_lock_until = NULL, staff_lock_by = NULL`);
        changes.handler = body.handler;
      }
      if (body && "modeOverride" in body) {
        if (body.modeOverride !== null && !isMode(body.modeOverride)) fail(400, "VALIDATION_ERROR", "وضع التشغيل غير صحيح");
        sets.push(sql`mode_override = ${body.modeOverride}`);
        changes.modeOverride = body.modeOverride;
      }
      if (typeof body?.needsHuman === "boolean") {
        sets.push(body.needsHuman ? sql`needs_human = true` : sql`needs_human = false, needs_human_reason = NULL`);
        changes.needsHuman = body.needsHuman;
      }
      if (body?.status === "open" || body?.status === "closed") {
        sets.push(sql`status = ${body.status}`);
        changes.status = body.status;
      }
      if (body?.classification !== undefined) {
        if (!isClassification(body.classification)) fail(400, "VALIDATION_ERROR", "التصنيف غير صحيح");
        sets.push(sql`classification = ${body.classification}`);
        changes.classification = body.classification;
      }
      if (body && "assignedStaffId" in body) {
        const staffId = body.assignedStaffId === null ? null : id(body.assignedStaffId, "الموظف");
        sets.push(sql`assigned_staff_id = ${staffId}`);
        changes.assignedStaffId = staffId;
      }
      if (!sets.length) fail(400, "VALIDATION_ERROR", "لا يوجد تغيير");
      const updated = await one(
        db,
        sql`UPDATE ai_cs_conversations SET ${sql.join(sets, sql`, `)}, version = version + 1, updated_at = now()
            WHERE id = ${conversationId} AND version = ${expected} RETURNING id, version`,
      );
      if (!updated) fail(409, "STALE_DATA", "تغيرت المحادثة من مستخدم آخر؛ حدّث الصفحة");
      await audit(db, actor, "ai_cs_conversation_control", "ai_cs_conversation", conversationId, changes);
      return ok({ version: Number(updated!.version) });
    }
    if (b === "notes" && method === "POST") {
      needReply(actor);
      const body = await ctx.body();
      const note = text(body?.body, 2000, "الملاحظة");
      const created = await one(db, sql`INSERT INTO ai_cs_notes (conversation_id, staff_id, body) VALUES (${conversationId}, ${actor.id}, ${note}) RETURNING id`);
      await audit(db, actor, "ai_cs_note_added", "ai_cs_conversation", conversationId, { noteId: Number(created!.id) });
      return ok({ id: Number(created!.id) }, 201);
    }
    if (b === "link-customer" && method === "POST") {
      needReply(actor);
      const body = await ctx.body();
      const customerId = body?.customerId === null ? null : id(body?.customerId, "الزبون");
      if (customerId) {
        const exists = await one(db, sql`SELECT id FROM customers WHERE id = ${customerId}`);
        if (!exists) fail(404, "NOT_FOUND", "الزبون غير موجود");
      }
      await db.execute(sql`UPDATE ai_cs_contacts SET customer_id = ${customerId}, updated_at = now() WHERE id = (SELECT contact_id FROM ai_cs_conversations WHERE id = ${conversationId})`);
      await audit(db, actor, "ai_cs_customer_linked", "ai_cs_conversation", conversationId, { customerId });
      return ok({ ok: true });
    }
  }

  if (section === "customers" && method === "GET") {
    const q = ctx.query.get("q")?.trim().slice(0, 60) ?? "";
    if (q.length < 2) return ok({ items: [] });
    const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    const list = await rows(db, sql`SELECT id, name, full_name, phone FROM customers WHERE name ILIKE ${like} OR full_name ILIKE ${like} OR phone ILIKE ${like} ORDER BY id DESC LIMIT 15`);
    return ok({ items: list.map((c) => ({ id: Number(c.id), name: c.full_name || c.name, phone: c.phone })) });
  }

  // ----- messages -----------------------------------------------------------
  if (section === "messages" && a && method === "POST") {
    const messageId = id(a, "الرسالة");
    if (b === "approve") {
      needReply(actor);
      const body = await ctx.body().catch(() => ({}));
      const edited = typeof body?.body === "string" ? text(body.body, 1000, "نص الرد") : null;
      const ids = await db.transaction(async (tx) => {
        const message = await one(tx, sql`SELECT * FROM ai_cs_messages WHERE id = ${messageId} FOR UPDATE`);
        if (!message || message.status !== "suggested") fail(409, "STALE_DATA", "هذا الرد لم يعد بانتظار الموافقة");
        const meta = { ...(message!.ai_meta ?? {}), approvedBy: actor.id, ...(edited && edited !== message!.body ? { originalBody: message!.body, editedByStaff: true } : {}) };
        await tx.execute(sql`UPDATE ai_cs_messages SET status = 'approved', staff_id = ${actor.id}, body = ${edited ?? message!.body}, ai_meta = ${JSON.stringify(meta)}::jsonb WHERE id = ${messageId}`);
        const images = await rows(
          tx,
          sql`UPDATE ai_cs_messages SET status = 'approved', staff_id = ${actor.id}
              WHERE conversation_id = ${message!.conversation_id} AND status = 'suggested' AND reply_to_id = ${message!.reply_to_id} AND body = '' AND id <> ${messageId}
              RETURNING id`,
        );
        await audit(tx, actor, "ai_cs_suggestion_approved", "ai_cs_message", messageId, { edited: !!edited && edited !== message!.body });
        return [messageId, ...images.map((r) => Number(r.id))];
      });
      const results = [];
      for (const messageToSend of ids) results.push(await sendOutboundMessage(db, messageToSend, actor));
      return ok({ result: results[0], images: results.slice(1) });
    }
    if (b === "reject") {
      needReply(actor);
      const body = await ctx.body().catch(() => ({}));
      const reason = typeof body?.reason === "string" ? body.reason.trim().slice(0, 300) : "";
      const updated = await one(
        db,
        sql`UPDATE ai_cs_messages SET status = 'rejected', staff_id = ${actor.id}, hold_reason = ${reason || "رفضه موظف"} WHERE id = ${messageId} AND status = 'suggested' RETURNING conversation_id, reply_to_id`,
      );
      if (!updated) fail(409, "STALE_DATA", "هذا الرد لم يعد بانتظار الموافقة");
      await db.execute(sql`UPDATE ai_cs_messages SET status = 'rejected' WHERE conversation_id = ${updated!.conversation_id} AND status = 'suggested' AND reply_to_id = ${updated!.reply_to_id} AND body = ''`);
      await audit(db, actor, "ai_cs_suggestion_rejected", "ai_cs_message", messageId, { reason });
      return ok({ ok: true });
    }
    if (b === "retry") {
      needReply(actor);
      const message = await one(db, sql`SELECT status FROM ai_cs_messages WHERE id = ${messageId}`);
      if (!message || message.status !== "failed") fail(409, "STALE_DATA", "يمكن إعادة إرسال الرسائل الفاشلة فقط");
      return ok({ result: await sendOutboundMessage(db, messageId, actor) });
    }
    if (b === "correction") {
      needReply(actor);
      const body = await ctx.body();
      const corrected = text(body?.correctedBody, 2000, "الرد الصحيح");
      const message = await one(db, sql`SELECT m.*, (SELECT body FROM ai_cs_messages q WHERE q.id = m.reply_to_id) AS question FROM ai_cs_messages m WHERE m.id = ${messageId}`);
      if (!message || message.sender !== "ai") fail(404, "NOT_FOUND", "رد المساعد غير موجود");
      const created = await one(
        db,
        sql`INSERT INTO ai_cs_knowledge (kind, title, question, content, status, source_message_id, created_by)
            VALUES ('correction', ${`تصحيح رد #${messageId}`}, ${String(message!.question ?? "").slice(0, 2000) || null}, ${corrected}, 'draft', ${messageId}, ${actor.id})
            RETURNING id`,
      );
      await audit(db, actor, "ai_cs_correction_submitted", "ai_cs_knowledge", Number(created!.id), { messageId });
      return ok({ id: Number(created!.id) }, 201);
    }
  }

  // ----- booking requests -----------------------------------------------------
  if (section === "booking-requests" && !a && method === "GET") {
    const status = ctx.query.get("status") ?? "pending";
    const list = await bookingRequestRows(db, ["pending", "approved", "rejected", "cancelled"].includes(status) ? sql`r.status = ${status}` : sql`TRUE`, 100);
    return ok({ items: list.map(mapBookingRequest) });
  }
  if (section === "booking-requests" && a && method === "POST") {
    needManage(actor);
    const requestId = id(a, "طلب الحجز");
    const body = await ctx.body();
    const expected = version(body?.version);
    if (b === "reject") {
      const note = text(body?.note, 500, "سبب الرفض", false);
      const updated = await one(
        db,
        sql`UPDATE ai_cs_booking_requests SET status = 'rejected', decided_by = ${actor.id}, decided_at = now(), decision_note = ${note || null}, version = version + 1, updated_at = now()
            WHERE id = ${requestId} AND status = 'pending' AND version = ${expected} RETURNING conversation_id`,
      );
      if (!updated) fail(409, "STALE_DATA", "تغير الطلب أو لم يعد معلقاً");
      await audit(db, actor, "ai_cs_booking_request_rejected", "ai_cs_booking_request", requestId, { note });
      return ok({ ok: true });
    }
    if (b === "book") {
      if (!actor.canBook) fail(403, "PERMISSION_DENIED", "إنشاء الحجز يحتاج صلاحية الحجوزات");
      if (!ctx.createBooking) fail(503, "AI_CS_BOOKING_OFF", "إنشاء الحجز غير متاح من هذا المسار");
      const current = await db.transaction((tx) => completeRequest(tx, requestId, expected, body?.details));
      const booked = await bookRequest(db, ctx.createBooking!, requestId, { actor, version: current });
      let sent: unknown = null;
      if (body?.sendReceipt === true) {
        const messageId = await queueBookingReceipt(db, booked, actor, null);
        if (messageId) sent = await sendOutboundMessage(db, messageId, actor);
      }
      return ok({ bookingId: booked.bookingId, bookingNumber: booked.number, total: booked.total, invoicePath: booked.invoicePath, sent }, 201);
    }
    if (b === "approve") {
      const source = body?.bookingSource === "kosha" ? "kosha" : body?.bookingSource === "service" ? "service" : fail(400, "VALIDATION_ERROR", "اختر نوع الحجز (خدمة أو كوشة)");
      const code = text(body?.trackingCode, 60, "رقم تتبع الحجز المعتمد").toUpperCase();
      const booking =
        source === "service"
          ? await one(db, sql`SELECT id, tracking_code, qr_token FROM service_orders WHERE upper(tracking_code) = ${code} AND archived_at IS NULL`)
          : await one(
              db,
              sql`SELECT b.id, b.tracking_code, (SELECT q.token FROM qr_tokens q WHERE q.entity_type = 'kosha_booking' AND q.entity_id = b.id ORDER BY q.id DESC LIMIT 1) AS qr_token
                  FROM kosha_bookings b WHERE upper(b.tracking_code) = ${code} AND b.archived_at IS NULL`,
            );
      if (!booking) fail(404, "NOT_FOUND", "لم يُعثر على حجز معتمد بهذا الرقم؛ أنشئ الحجز من مركز الحجوزات أولاً");
      const base = publicBaseUrl();
      const path =
        source === "service"
          ? booking!.qr_token
            ? `/track/${encodeURIComponent(booking!.qr_token)}`
            : null
          : `/kosha-tracking/${encodeURIComponent(booking!.qr_token || booking!.tracking_code)}`;
      const manualUrl = typeof body?.trackingUrl === "string" && /^https:\/\//.test(body.trackingUrl.trim()) ? body.trackingUrl.trim().slice(0, 500) : null;
      const trackingUrl = manualUrl ?? (path && base ? `${base}${path}` : null);
      const updated = await one(
        db,
        sql`UPDATE ai_cs_booking_requests SET status = 'approved', decided_by = ${actor.id}, decided_at = now(), decision_note = ${text(body?.note, 500, "الملاحظة", false) || null},
              booking_source = ${source}, booking_id = ${Number(booking!.id)}, tracking_url = ${trackingUrl}, version = version + 1, updated_at = now()
            WHERE id = ${requestId} AND status = 'pending' AND version = ${expected} RETURNING id, conversation_id`,
      );
      if (!updated) fail(409, "STALE_DATA", "تغير الطلب أو لم يعد معلقاً");
      await db.execute(sql`UPDATE ai_cs_conversations SET classification = 'has_booking', needs_human = false, version = version + 1, updated_at = now() WHERE id = ${updated!.conversation_id}`);
      await audit(db, actor, "ai_cs_booking_request_approved", "ai_cs_booking_request", requestId, { source, bookingId: Number(booking!.id) });
      let sent: unknown = null;
      if (body?.sendTracking === true) {
        // The shop server has no public address, so without a link the customer gets the booking number.
        const message = `تم اعتماد حجزك من الإدارة ✅\n${trackingUrl ? `تگدر تتابع حجزك من هنا: ${trackingUrl}` : `رقم الحجز: ${shortBookingNumber(source, Number(booking!.id), booking!.tracking_code)}`}`;
        const inserted = await one(
          db,
          sql`INSERT INTO ai_cs_messages (conversation_id, direction, sender, body, status, staff_id, client_token)
              VALUES (${updated!.conversation_id}, 'out', 'staff', ${message}, 'queued', ${actor.id}, ${`tracking:${requestId}`}) ON CONFLICT DO NOTHING RETURNING id`,
        );
        if (inserted) {
          sent = await sendOutboundMessage(db, Number(inserted.id), actor);
          if ((sent as any)?.status === "sent") await db.execute(sql`UPDATE ai_cs_booking_requests SET tracking_sent_at = now() WHERE id = ${requestId}`);
        }
      }
      return ok({ request: mapBookingRequest((await bookingRequestRows(db, sql`r.id = ${requestId}`, 1))[0]), trackingUrl, sent });
    }
  }

  // ----- knowledge ------------------------------------------------------------
  if (section === "knowledge" && !a && method === "GET") {
    const list = await rows(
      db,
      sql`SELECT k.*, c.full_name AS created_by_name, ap.full_name AS approved_by_name FROM ai_cs_knowledge k
          LEFT JOIN staff c ON c.id = k.created_by LEFT JOIN staff ap ON ap.id = k.approved_by
          WHERE k.status <> 'archived' OR ${ctx.query.get("archived") === "1"} ORDER BY k.status, k.kind, k.id DESC LIMIT 500`,
    );
    return ok({
      kinds: AI_CS_KNOWLEDGE_KINDS,
      items: list.map((k) => ({
        id: Number(k.id),
        kind: k.kind,
        title: k.title,
        question: k.question,
        content: k.content,
        status: k.status,
        sourceMessageId: k.source_message_id == null ? null : Number(k.source_message_id),
        createdByName: k.created_by_name ?? null,
        approvedByName: k.approved_by_name ?? null,
        approvedAt: k.approved_at,
        version: Number(k.version),
      })),
    });
  }
  if (section === "knowledge" && method === "POST") {
    const body = await ctx.body();
    if (!a) {
      needReply(actor);
      if (!isKnowledgeKind(body?.kind)) fail(400, "VALIDATION_ERROR", "نوع المعلومة غير صحيح");
      // Only managers publish directly; other staff create drafts for approval.
      const status = actor.canManage && body?.approve === true ? "approved" : "draft";
      const created = await one(
        db,
        sql`INSERT INTO ai_cs_knowledge (kind, title, question, content, status, created_by, approved_by, approved_at)
            VALUES (${body.kind}, ${text(body?.title, 200, "العنوان")}, ${text(body?.question, 2000, "السؤال", false) || null}, ${text(body?.content, 8000, "المحتوى")},
                    ${status}, ${actor.id}, ${status === "approved" ? actor.id : null}, ${status === "approved" ? new Date() : null}) RETURNING id`,
      );
      await audit(db, actor, "ai_cs_knowledge_created", "ai_cs_knowledge", Number(created!.id), { kind: body.kind, status });
      return ok({ id: Number(created!.id), status }, 201);
    }
    needManage(actor);
    const knowledgeId = id(a, "المعلومة");
    const expected = version(body?.version);
    let updated: any;
    if (b === "approve")
      updated = await one(db, sql`UPDATE ai_cs_knowledge SET status = 'approved', approved_by = ${actor.id}, approved_at = now(), version = version + 1, updated_at = now() WHERE id = ${knowledgeId} AND version = ${expected} RETURNING id`);
    else if (b === "archive")
      updated = await one(db, sql`UPDATE ai_cs_knowledge SET status = 'archived', version = version + 1, updated_at = now() WHERE id = ${knowledgeId} AND version = ${expected} RETURNING id`);
    else if (!b) {
      if (!isKnowledgeKind(body?.kind)) fail(400, "VALIDATION_ERROR", "نوع المعلومة غير صحيح");
      updated = await one(
        db,
        sql`UPDATE ai_cs_knowledge SET kind = ${body.kind}, title = ${text(body?.title, 200, "العنوان")}, question = ${text(body?.question, 2000, "السؤال", false) || null},
              content = ${text(body?.content, 8000, "المحتوى")}, status = 'draft', approved_by = NULL, approved_at = NULL, version = version + 1, updated_at = now()
            WHERE id = ${knowledgeId} AND version = ${expected} RETURNING id`,
      );
    } else fail(404, "NOT_FOUND", "المسار غير موجود");
    if (!updated) fail(409, "STALE_DATA", "تغيرت المعلومة من مستخدم آخر؛ حدّث الصفحة");
    await audit(db, actor, `ai_cs_knowledge_${b ?? "edited"}`, "ai_cs_knowledge", knowledgeId);
    return ok({ ok: true });
  }

  // ----- settings & channels -------------------------------------------------
  if (section === "settings" && method === "POST") {
    needManage(actor);
    const body = await ctx.body();
    const expected = version(body?.version);
    const current = await readSettings(db);
    const next = {
      aiEnabled: typeof body.aiEnabled === "boolean" ? body.aiEnabled : current.aiEnabled,
      defaultMode: isMode(body.defaultMode) ? body.defaultMode : current.defaultMode,
      testMode: typeof body.testMode === "boolean" ? body.testMode : current.testMode,
      testContactIds: Array.isArray(body.testContactIds)
        ? [...new Set(body.testContactIds.map((v: unknown) => String(v).trim()).filter((v: string) => /^\d{5,30}$/.test(v)))].slice(0, 50)
        : current.testContactIds,
      dailyCapUsd: Number.isFinite(Number(body.dailyCapUsd)) && Number(body.dailyCapUsd) >= 0 ? Math.min(10000, Number(body.dailyCapUsd)) : current.dailyCapUsd,
      monthlyCapUsd: Number.isFinite(Number(body.monthlyCapUsd)) && Number(body.monthlyCapUsd) >= 0 ? Math.min(100000, Number(body.monthlyCapUsd)) : current.monthlyCapUsd,
      model: typeof body.model === "string" && /^[a-z0-9.\-]{3,80}$/.test(body.model.trim()) ? body.model.trim() : current.model,
      inputUsdPerMtok: Number.isFinite(Number(body.inputUsdPerMtok)) && Number(body.inputUsdPerMtok) >= 0 ? Number(body.inputUsdPerMtok) : current.inputUsdPerMtok,
      outputUsdPerMtok: Number.isFinite(Number(body.outputUsdPerMtok)) && Number(body.outputUsdPerMtok) >= 0 ? Number(body.outputUsdPerMtok) : current.outputUsdPerMtok,
      humanAgentTag: typeof body.humanAgentTag === "boolean" ? body.humanAgentTag : current.humanAgentTag,
      staffLockMinutes: Number.isSafeInteger(Number(body.staffLockMinutes)) ? Math.min(1440, Math.max(1, Number(body.staffLockMinutes))) : current.staffLockMinutes,
      maxImagesPerReply: Number.isSafeInteger(Number(body.maxImagesPerReply)) ? Math.min(5, Math.max(0, Number(body.maxImagesPerReply))) : current.maxImagesPerReply,
      catalogCategoryIds: Array.isArray(body.catalogCategoryIds)
        ? [...new Set(body.catalogCategoryIds.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0))].slice(0, 50)
        : current.catalogCategoryIds,
      autoBooking: typeof body.autoBooking === "boolean" ? body.autoBooking : current.autoBooking,
    };
    if (next.aiEnabled && !next.testMode && next.defaultMode === "auto" && body.confirmLive !== true)
      fail(422, "AI_CS_CONFIRM_LIVE", "تفعيل الرد التلقائي على كل الزبائن يحتاج تأكيداً صريحاً بعد نجاح الاختبار");
    const updated = await one(
      db,
      sql`UPDATE ai_cs_settings SET ai_enabled = ${next.aiEnabled}, default_mode = ${next.defaultMode}, test_mode = ${next.testMode},
            test_contact_ids = ${JSON.stringify(next.testContactIds)}::jsonb, daily_cap_usd = ${next.dailyCapUsd}, monthly_cap_usd = ${next.monthlyCapUsd},
            model = ${next.model}, input_usd_per_mtok = ${next.inputUsdPerMtok}, output_usd_per_mtok = ${next.outputUsdPerMtok},
            human_agent_tag = ${next.humanAgentTag}, staff_lock_minutes = ${next.staffLockMinutes}, max_images_per_reply = ${next.maxImagesPerReply},
            catalog_category_ids = ${JSON.stringify(next.catalogCategoryIds)}::jsonb, auto_booking = ${next.autoBooking},
            version = version + 1, updated_by = ${actor.id}, updated_at = now()
          WHERE id = 1 AND version = ${expected} RETURNING *`,
    );
    if (!updated) fail(409, "STALE_DATA", "تغيرت الإعدادات من مستخدم آخر؛ حدّث الصفحة");
    await audit(db, actor, "ai_cs_settings_saved", "ai_cs_settings", 1, { before: current, after: next });
    return ok(mapSettings(updated));
  }
  if (section === "channels" && method === "POST") {
    needManage(actor);
    const body = await ctx.body();
    const platform = ["instagram", "messenger", "whatsapp"].includes(body?.platform) ? body.platform : "instagram";
    if (platform !== "instagram") fail(422, "AI_CS_PLATFORM_LATER", "Messenger وWhatsApp جاهزان في قاعدة البيانات، والتفعيل سيكون في مرحلة لاحقة");
    const label = text(body?.label, 120, "اسم الحساب");
    const account = text(body?.externalAccountId, 64, "معرف حساب إنستغرام المهني");
    if (!/^\d{5,30}$/.test(account)) fail(400, "VALIDATION_ERROR", "معرف الحساب أرقام فقط");
    const tokenEnv = text(body?.tokenEnv, 80, "اسم متغير رمز الوصول").toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,79}$/.test(tokenEnv)) fail(400, "VALIDATION_ERROR", "اسم المتغير يجب أن يكون بحروف إنجليزية كبيرة وأرقام و _ فقط");
    const apiHost = body?.apiHost === "facebook" ? "facebook" : "instagram";
    const pageId = text(body?.pageId, 64, "معرف الصفحة", apiHost === "facebook") || null;
    const modeOverride = body?.modeOverride === null || body?.modeOverride === undefined || body?.modeOverride === "" ? null : isMode(body.modeOverride) ? body.modeOverride : fail(400, "VALIDATION_ERROR", "وضع التشغيل غير صحيح");
    const values = {
      label,
      username: text(body?.username, 80, "اسم المستخدم", false).replace(/^@/, "") || null,
      account,
      apiHost,
      pageId,
      tokenEnv,
      modeOverride,
      enabled: body?.enabled === true,
      brandNote: text(body?.brandNote, 1000, "وصف الحساب", false),
      inboxMode: body?.inboxMode === "webhook" ? "webhook" : "poll",
    };
    if (!a) {
      const created = await one(
        db,
        sql`INSERT INTO ai_cs_channels (platform, label, username, external_account_id, api_host, page_id, token_env, mode_override, enabled, brand_note, inbox_mode, created_by)
            VALUES (${platform}, ${values.label}, ${values.username}, ${values.account}, ${values.apiHost}, ${values.pageId}, ${values.tokenEnv},
                    ${values.modeOverride}, ${values.enabled}, ${values.brandNote}, ${values.inboxMode}, ${actor.id}) RETURNING id`,
      );
      await audit(db, actor, "ai_cs_channel_created", "ai_cs_channel", Number(created!.id), { ...values });
      return ok({ id: Number(created!.id) }, 201);
    }
    const channelId = id(a, "الحساب");
    const updated = await one(
      db,
      sql`UPDATE ai_cs_channels SET label = ${values.label}, username = ${values.username}, external_account_id = ${values.account}, api_host = ${values.apiHost},
            page_id = ${values.pageId}, token_env = ${values.tokenEnv}, mode_override = ${values.modeOverride}, enabled = ${values.enabled}, brand_note = ${values.brandNote}, inbox_mode = ${values.inboxMode},
            -- Switched on again, or pointed at another account: start from now, never answer what came before.
            poll_since = CASE WHEN enabled AND external_account_id = ${values.account} AND inbox_mode = ${values.inboxMode} THEN poll_since END,
            poll_error = NULL,
            version = version + 1, updated_at = now()
          WHERE id = ${channelId} AND version = ${version(body?.version)} RETURNING id`,
    );
    if (!updated) fail(409, "STALE_DATA", "تغير الحساب من مستخدم آخر؛ حدّث الصفحة");
    await audit(db, actor, "ai_cs_channel_saved", "ai_cs_channel", channelId, { ...values });
    return ok({ ok: true });
  }

  if (section === "catalog" && method === "GET") {
    const settings = await readSettings(db);
    return ok({ items: await readCatalog(db, settings.catalogCategoryIds) });
  }

  if (section === "simulate" && method === "POST") {
    needManage(actor);
    const body = await ctx.body();
    const turns: ChatTurn[] = Array.isArray(body?.turns)
      ? body.turns
          .filter((t: any) => (t?.role === "customer" || t?.role === "business") && typeof t.text === "string" && t.text.trim())
          .slice(-30)
          .map((t: any) => ({ role: t.role, text: t.text.trim().slice(0, 2000) }))
      : [];
    if (!turns.length || turns[turns.length - 1].role !== "customer") fail(400, "VALIDATION_ERROR", "اكتب رسالة زبون تجريبية للرد عليها");
    return ok(await simulateConversation(db, actor, turns, body?.channelId ? id(body.channelId, "الحساب") : null));
  }

  if (section === "process-queue" && method === "POST") {
    needManage(actor);
    const inbox = await pollInstagramInboxes(db, { budgetMs: 15_000 });
    const summary = { ...(await processDueJobs(db, { limit: 10, budgetMs: 20_000, createBooking: ctx.createBooking })), inbox };
    await audit(db, actor, "ai_cs_queue_processed", "ai_cs_settings", 1, summary);
    return ok(summary);
  }

  if (section === "reports" && method === "GET") {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(new Date());
    const from = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.get("from") ?? "") ? ctx.query.get("from")! : new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.get("to") ?? "") ? ctx.query.get("to")! : today;
    if (from > to) fail(400, "VALIDATION_ERROR", "تاريخ البداية بعد تاريخ النهاية");
    return ok(await reports(db, from, to));
  }

  return fail(404, "NOT_FOUND", "المسار غير موجود");
}

/** Fill what the customer did not write (name, phone, occasion…) before booking. Returns the request version to book. */
async function completeRequest(tx: AiCsExecutor, requestId: number, expected: number, details: any): Promise<number> {
  const request = await one(tx, sql`SELECT conversation_id FROM ai_cs_booking_requests WHERE id = ${requestId} AND status = 'pending' AND version = ${expected} FOR UPDATE`);
  if (!request) fail(409, "STALE_DATA", "تغير الطلب أو لم يعد معلقاً؛ حدّث الصفحة");
  if (!details || typeof details !== "object") return expected;
  const conversationId = Number(request!.conversation_id);
  const eventDate = text(details.eventDate, 10, "تاريخ المناسبة", false) || null;
  if (eventDate && !/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) fail(400, "VALIDATION_ERROR", "تاريخ المناسبة غير صحيح");
  const eventLocation = text(details.eventLocation, 300, "المكان", false) || null;
  await saveLead(
    tx,
    conversationId,
    mergeLead(await readLead(tx, conversationId), {
      customerName: text(details.customerName, 120, "اسم الزبون", false),
      phone: text(details.phone, 20, "رقم الموبايل", false),
      eventType: normalizeBookingEventType(details.eventType),
      eventDate,
      eventLocation,
    }),
  );
  await tx.execute(sql`UPDATE ai_cs_booking_requests SET event_date = coalesce(${eventDate}::date, event_date), event_location = coalesce(${eventLocation}, event_location), version = version + 1, updated_at = now() WHERE id = ${requestId}`);
  return expected + 1;
}
