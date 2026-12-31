/**
 * AJN AI customer service pipeline:
 *   webhook → ai_cs_webhook_events (dedupe) → message + reply job (queue)
 *   job → Claude (structured) → server guards → send or suggest
 * Every customer-facing send goes through sendOutboundMessage, which applies
 * the Meta messaging window and the double-reply locks.
 */
import { sql } from "drizzle-orm";
import {
  capExceeded,
  costUsd,
  decideAiAction,
  guardReply,
  mergeLead,
  messagingWindow,
  type AiCsActor,
  type AiCsCatalogItem,
  type AiCsSettings,
} from "../lib/ai-customer-service";
import { composeWithClaude, ClaudeApiError, type ChatTurn, type ComposedReply } from "./ai-cs-claude";
import {
  fetchInstagramProfile,
  MetaInstagramError,
  parseInstagramWebhook,
  sendInstagramMessage,
  type ChannelCredentials,
} from "./ai-cs-meta";
import { bannedPhrases, buildSystemPrompt, discountsAllowed, type KnowledgeEntry } from "./ai-cs-prompt";
import {
  AiCsError,
  approvedKnowledge,
  audit,
  claimJobs,
  dateAvailability,
  enqueueJob,
  ensureConversation,
  failJob,
  findChannelByAccount,
  finishJob,
  insertMessage,
  loadReplyContext,
  notifyStaff,
  one,
  readCatalog,
  readGallery,
  readLead,
  readSettings,
  recentHistory,
  recordUsage,
  rows,
  saveLead,
  spentUsd,
  upsertContact,
  type AiCsDatabase,
  type AiCsExecutor,
  type ClaimedJob,
} from "./ai-cs-store";
import { safeServerError } from "./safe-server-log";

const baghdadToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(new Date());
const credentials = (channel: { apiHost: "instagram" | "facebook"; externalAccountId: string; pageId: string | null; tokenEnv: string }): ChannelCredentials => ({
  apiHost: channel.apiHost,
  externalAccountId: channel.externalAccountId,
  pageId: channel.pageId,
  tokenEnv: channel.tokenEnv,
});

// ---------------------------------------------------------------------------
// Webhook ingestion
// ---------------------------------------------------------------------------

export async function ingestInstagramWebhook(db: AiCsDatabase, body: unknown) {
  const events = parseInstagramWebhook(body);
  let queued = 0;
  let duplicates = 0;
  let ignored = 0;
  for (const event of events) {
    const stored = await one(
      db,
      sql`INSERT INTO ai_cs_webhook_events (event_key, channel_external_id, payload)
          VALUES (${event.eventKey}, ${event.accountId}, ${JSON.stringify({ ...event, timestamp: event.timestamp.toISOString() })}::jsonb)
          ON CONFLICT (event_key) DO NOTHING RETURNING id`,
    );
    if (!stored) {
      duplicates++;
      continue;
    }
    const channel = await findChannelByAccount(db, "instagram", event.accountId);
    if (!channel) {
      ignored++;
      await db.execute(sql`UPDATE ai_cs_webhook_events SET status = 'ignored', error = 'unregistered account', processed_at = now() WHERE id = ${stored.id}`);
      continue;
    }
    const settings = await readSettings(db);
    const result = await db.transaction(async (tx) => {
      const contact = await upsertContact(tx, channel.id, event.customerId, event.isEcho ? null : event.timestamp);
      const conversation = await ensureConversation(tx, channel.id, contact.id);
      if (event.isEcho) {
        const ours = await one(
          tx,
          sql`UPDATE ai_cs_messages SET external_id = ${event.messageId}
              WHERE id = (SELECT id FROM ai_cs_messages WHERE conversation_id = ${conversation.id} AND direction = 'out'
                            AND external_id IS NULL AND status IN ('queued', 'approved', 'sent') AND body = ${event.text}
                            AND created_at > now() - interval '10 minutes' ORDER BY id DESC LIMIT 1)
              RETURNING id`,
        );
        if (ours) return { kind: "echo-own" as const, conversationId: conversation.id };
        const inserted = await insertMessage(tx, {
          conversationId: conversation.id,
          direction: "out",
          sender: "staff_app",
          body: event.text,
          attachments: event.attachments,
          status: "sent",
          externalId: event.messageId,
          createdAt: event.timestamp,
          sentAt: event.timestamp,
        });
        if (inserted) {
          // A teammate answered from the Instagram app: the assistant steps back.
          await tx.execute(sql`
            UPDATE ai_cs_conversations SET last_outbound_at = ${event.timestamp}, last_message_at = GREATEST(last_message_at, ${event.timestamp}),
              staff_lock_until = now() + make_interval(mins => ${settings.staffLockMinutes}), version = version + 1, updated_at = now()
            WHERE id = ${conversation.id}`);
        }
        return { kind: "echo" as const, conversationId: conversation.id };
      }
      const message = await insertMessage(tx, {
        conversationId: conversation.id,
        direction: "in",
        sender: "customer",
        body: event.text,
        attachments: event.attachments,
        status: "received",
        externalId: event.messageId,
        createdAt: event.timestamp,
      });
      if (!message) return { kind: "duplicate" as const, conversationId: conversation.id };
      await tx.execute(sql`
        UPDATE ai_cs_conversations SET unread_count = unread_count + 1, status = 'open',
          last_inbound_at = GREATEST(coalesce(last_inbound_at, ${event.timestamp}), ${event.timestamp}),
          last_message_at = GREATEST(coalesce(last_message_at, ${event.timestamp}), ${event.timestamp}),
          version = version + 1, updated_at = now()
        WHERE id = ${conversation.id}`);
      await enqueueJob(tx, "reply", conversation.id, Number(message.id));
      return { kind: "inbound" as const, conversationId: conversation.id, contact, text: event.text };
    });
    await db.execute(sql`UPDATE ai_cs_webhook_events SET status = 'processed', processed_at = now() WHERE id = ${stored.id}`);
    if (result.kind === "inbound") {
      queued++;
      if (!result.contact.display_name && !result.contact.username) {
        const profile = await fetchInstagramProfile(credentials(channel), event.customerId);
        if (profile)
          await db.execute(sql`UPDATE ai_cs_contacts SET display_name = ${profile.name}, username = ${profile.username}, avatar_url = ${profile.avatarUrl}, updated_at = now() WHERE id = ${result.contact.id}`);
      }
      await notifyStaff(db, {
        type: "ai_cs_message",
        title: `رسالة جديدة على ${channel.label}`,
        body: result.text || "مرفق",
        conversationId: result.conversationId,
      });
    }
  }
  return { events: events.length, queued, duplicates, ignored };
}

// ---------------------------------------------------------------------------
// Queue worker
// ---------------------------------------------------------------------------

export async function processDueJobs(db: AiCsDatabase, options: { limit?: number; budgetMs?: number } = {}) {
  const started = Date.now();
  const budget = options.budgetMs ?? 25_000;
  const summary = { processed: 0, sent: 0, suggested: 0, skipped: 0, retrying: 0, failed: 0 };
  while (Date.now() - started < budget) {
    const jobs = await claimJobs(db, Math.min(5, options.limit ?? 10));
    if (!jobs.length) break;
    for (const job of jobs) {
      summary.processed++;
      try {
        const outcome = job.kind === "reply" ? await runReplyJob(db, job) : await runSendJob(db, job);
        summary[outcome]++;
      } catch (cause) {
        summary.failed++;
        const retryable = cause instanceof ClaudeApiError || cause instanceof MetaInstagramError || cause instanceof AiCsError ? cause.retryable : true;
        const message = cause instanceof Error ? cause.message : "unknown error";
        const retried = await failJob(db, job, message, retryable);
        console.error("AJN AI customer service job failed", { jobId: job.id, kind: job.kind, retried, error: safeServerError(cause) });
        if (!retried && job.kind === "reply")
          await db.execute(sql`UPDATE ai_cs_conversations SET needs_human = true, needs_human_reason = ${`تعذر توليد رد: ${message}`.slice(0, 300)}, updated_at = now() WHERE id = ${job.conversationId}`);
      }
      if ((options.limit ?? 10) <= summary.processed) return summary;
    }
  }
  return summary;
}

type Outcome = "sent" | "suggested" | "skipped" | "retrying";

async function runSendJob(db: AiCsDatabase, job: ClaimedJob): Promise<Outcome> {
  const result = await sendOutboundMessage(db, job.messageId, null);
  if (result.status === "sent") {
    await finishJob(db, job.id, "done");
    return "sent";
  }
  if (result.status === "retry") throw new MetaInstagramError(502, "META_IG_RETRY", result.reason, true);
  await finishJob(db, job.id, "skipped", result.reason);
  return "skipped";
}

async function runReplyJob(db: AiCsDatabase, job: ClaimedJob): Promise<Outcome> {
  const context = await loadReplyContext(db, job.conversationId);
  const inbound = await one(db, sql`SELECT * FROM ai_cs_messages WHERE id = ${job.messageId}`);
  if (!context || !inbound || inbound.direction !== "in") {
    await finishJob(db, job.id, "skipped", "missing conversation or message");
    return "skipped";
  }
  const later = await one(
    db,
    sql`SELECT
          EXISTS (SELECT 1 FROM ai_cs_messages WHERE conversation_id = ${job.conversationId} AND direction = 'in' AND (created_at, id) > (${inbound.created_at}, ${inbound.id})) AS newer_inbound,
          EXISTS (SELECT 1 FROM ai_cs_messages WHERE conversation_id = ${job.conversationId} AND direction = 'out' AND status IN ('sent', 'queued', 'approved', 'suggested') AND created_at >= ${inbound.created_at}) AS answered`,
  );
  if (later?.newer_inbound) {
    await finishJob(db, job.id, "skipped", "a newer customer message will be answered");
    return "skipped";
  }
  if (later?.answered) {
    await finishJob(db, job.id, "skipped", "already answered");
    return "skipped";
  }
  const settings = await readSettings(db);
  const spent = await spentUsd(db);
  const cap = capExceeded(spent, settings);
  const { conversation, contact, channel } = context;
  const window = messagingWindow(contact.last_inbound_at, "ai", false);
  const decision = decideAiAction({
    settings,
    channel,
    conversation: {
      modeOverride: conversation.mode_override,
      aiPaused: conversation.ai_paused === true,
      handler: conversation.handler,
      needsHuman: conversation.needs_human === true,
      staffLockUntil: conversation.staff_lock_until,
    },
    contactExternalId: contact.external_user_id,
    capExceeded: !!cap,
    windowOpen: window.allowed,
  });
  if (decision.action === "none") {
    if (cap && !conversation.needs_human) {
      await db.execute(sql`UPDATE ai_cs_conversations SET needs_human = true, needs_human_reason = ${decision.reason}, updated_at = now() WHERE id = ${conversation.id}`);
      await notifyStaff(db, { type: "ai_cs_cap", title: "توقف المساعد الذكي مؤقتاً", body: `${decision.reason} (${cap === "daily" ? "الحد اليومي" : "الحد الشهري"})`, conversationId: conversation.id });
    }
    await finishJob(db, job.id, "skipped", decision.reason);
    return "skipped";
  }

  const composed = await composeReply(db, {
    settings,
    channel,
    conversationId: conversation.id,
    introduced: !!conversation.ai_introduced_at,
    history: (await recentHistory(db, conversation.id)).map((m) => ({ role: m.direction === "in" ? "customer" : "business", text: attachmentText(m) })),
    purpose: "reply",
    messageId: Number(inbound.id),
    staffId: null,
  });
  const reply = composed.reply;
  const previousLead = await readLead(db, conversation.id);
  const lead = mergeLead(previousLead, reply.lead);
  const holdReasons = [...composed.guard];
  const willSend = decision.action === "send" && !holdReasons.length;
  const aiMeta = {
    summary: reply.summary,
    classification: reply.classification,
    language: reply.language,
    catalogRefs: composed.catalogRefs,
    galleryRefs: composed.galleryRefs,
    guard: composed.guard,
    decision: decision.action === "send" ? "send" : decision.reason,
    needsHuman: reply.needsHuman,
    needsHumanReason: reply.needsHumanReason,
    availabilityChecks: composed.availabilityChecks,
    usage: composed.usage,
    model: settings.model,
  };
  const outcome = await db.transaction(async (tx) => {
    await saveLead(tx, conversation.id, lead);
    await tx.execute(sql`
      UPDATE ai_cs_conversations SET classification = ${reply.classification},
        needs_human = needs_human OR ${reply.needsHuman}, needs_human_reason = CASE WHEN ${reply.needsHuman} THEN ${reply.needsHumanReason ?? reply.summary} ELSE needs_human_reason END,
        version = version + 1, updated_at = now()
      WHERE id = ${conversation.id}`);
    if (reply.language) await tx.execute(sql`UPDATE ai_cs_contacts SET language = ${reply.language}, phone = coalesce(phone, ${lead.phone}) WHERE id = ${contact.id}`);
    // Older drafts answered an earlier message; the new draft replaces them.
    await tx.execute(sql`UPDATE ai_cs_messages SET status = 'skipped', hold_reason = 'استُبدل برد مقترح أحدث'
      WHERE conversation_id = ${conversation.id} AND status = 'suggested'`);
    const textMessage = await insertMessage(tx, {
      conversationId: conversation.id,
      direction: "out",
      sender: "ai",
      body: reply.reply,
      status: willSend ? "queued" : "suggested",
      holdReason: willSend ? null : [decision.action === "suggest" ? decision.reason : null, ...holdReasons].filter(Boolean).join(" • ") || null,
      replyToId: Number(inbound.id),
      aiMeta,
    });
    const images = composed.galleryUrls.slice(0, settings.maxImagesPerReply);
    const imageMessages = [];
    for (const url of images) {
      const image = await insertMessage(tx, {
        conversationId: conversation.id,
        direction: "out",
        sender: "ai",
        body: "",
        attachments: [{ type: "image", url }],
        status: willSend ? "queued" : "suggested",
        holdReason: willSend ? null : "صورة مقترحة ضمن الرد",
        replyToId: Number(inbound.id),
        aiMeta: { galleryImage: true, parentSuggestion: true },
      });
      if (image) imageMessages.push(Number(image.id));
    }
    let bookingRequestId: number | null = null;
    if (reply.wantsBookingRequest && (lead.eventDate || reply.requestedDate) && composed.catalogItems.length) {
      const date = reply.requestedDate ?? lead.eventDate;
      const availability = date ? await dateAvailability(tx, date) : {};
      const priced = composed.catalogItems.filter((i) => i.priceIqd != null);
      const created = await one(
        tx,
        sql`INSERT INTO ai_cs_booking_requests (conversation_id, event_date, event_location, items, estimated_total_iqd, availability, notes, source_message_id)
            VALUES (${conversation.id}, ${date}, ${lead.eventLocation}, ${JSON.stringify(composed.catalogItems.map((i) => ({ ref: i.ref, name: i.name, priceIqd: i.priceIqd })))}::jsonb,
                    ${priced.length ? priced.reduce((sum, i) => sum + (i.priceIqd ?? 0), 0) : null}, ${JSON.stringify(availability)}::jsonb,
                    ${reply.summary || null}, ${Number(inbound.id)})
            ON CONFLICT DO NOTHING RETURNING id`,
      );
      bookingRequestId = created ? Number(created.id) : null;
      if (created) await audit(tx, null, "ai_cs_booking_request_created", "ai_cs_booking_request", bookingRequestId, { conversationId: conversation.id, date });
    }
    return { textMessageId: textMessage ? Number(textMessage.id) : null, imageMessages, bookingRequestId };
  });
  if (outcome.bookingRequestId)
    await notifyStaff(db, { type: "ai_cs_booking_request", title: "طلب حجز أولي جديد من المساعد الذكي", body: reply.summary || "طلب حجز بانتظار موافقة الإدارة", conversationId: conversation.id });
  if (!willSend) {
    await finishJob(db, job.id, "done");
    await notifyStaff(db, {
      type: reply.needsHuman ? "ai_cs_needs_human" : "ai_cs_suggestion",
      title: reply.needsHuman ? "محادثة تحتاج تدخل موظف" : "رد مقترح بانتظار الموافقة",
      body: reply.summary || reply.reply.slice(0, 120),
      conversationId: conversation.id,
    });
    return "suggested";
  }
  let result: Outcome = "skipped";
  if (outcome.textMessageId) {
    const sent = await sendOutboundMessage(db, outcome.textMessageId, null);
    if (sent.status === "retry") {
      await enqueueJob(db, "send", conversation.id, outcome.textMessageId, new Date(Date.now() + 15_000));
      for (const id of outcome.imageMessages) await enqueueJob(db, "send", conversation.id, id, new Date(Date.now() + 30_000));
      result = "retrying";
    } else if (sent.status === "sent") {
      result = "sent";
      for (const id of outcome.imageMessages) {
        const image = await sendOutboundMessage(db, id, null);
        if (image.status === "retry") await enqueueJob(db, "send", conversation.id, id, new Date(Date.now() + 15_000));
      }
    } else {
      // Blocked at the last moment (window closed, staff took over): tell the team.
      await notifyStaff(db, { type: "ai_cs_not_sent", title: "لم يُرسل رد المساعد", body: sent.reason, conversationId: conversation.id });
    }
  }
  await finishJob(db, job.id, "done");
  return result;
}

function attachmentText(m: any) {
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  const note = attachments.length ? ` [${attachments.map((a: any) => (a.type === "image" ? "صورة" : a.type === "audio" ? "رسالة صوتية" : "مرفق")).join("، ")}]` : "";
  return `${m.body ?? ""}${note}`.trim();
}

// ---------------------------------------------------------------------------
// Compose (shared by live replies and the sandbox simulator)
// ---------------------------------------------------------------------------

export async function composeReply(
  db: AiCsDatabase,
  input: {
    settings: AiCsSettings;
    channel: { label: string; username: string | null; brandNote: string };
    conversationId: number | null;
    introduced: boolean;
    history: ChatTurn[];
    purpose: "reply" | "simulate";
    messageId: number | null;
    staffId: number | null;
    leadOverride?: ReturnType<typeof mergeLead> | null;
  },
): Promise<{
  reply: ComposedReply;
  guard: string[];
  catalogRefs: string[];
  catalogItems: AiCsCatalogItem[];
  galleryRefs: string[];
  galleryUrls: string[];
  availabilityChecks: Array<Record<string, unknown>>;
  usage: { inputTokens: number; outputTokens: number; costUsd: number };
}> {
  const knowledge = (await approvedKnowledge(db)) as KnowledgeEntry[];
  const catalog = await readCatalog(db, input.settings.catalogCategoryIds);
  const gallery = input.settings.maxImagesPerReply > 0 ? await readGallery(db) : [];
  const lead = input.leadOverride ?? (input.conversationId ? await readLead(db, input.conversationId) : null);
  const system = buildSystemPrompt({
    knowledge,
    catalog,
    gallery,
    channel: input.channel,
    lead,
    introduced: input.introduced,
    today: baghdadToday(),
    maxImages: input.settings.maxImagesPerReply,
  });
  const result = await composeWithClaude({
    model: input.settings.model,
    system,
    history: input.history,
    availability: (date) => dateAvailability(db, date),
  });
  const cost = costUsd(result.usage.inputTokens, result.usage.outputTokens, input.settings.inputUsdPerMtok, input.settings.outputUsdPerMtok);
  await recordUsage(db, {
    conversationId: input.conversationId,
    messageId: input.messageId,
    staffId: input.staffId,
    purpose: input.purpose,
    model: input.settings.model,
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    costUsd: cost,
  });
  const byRef = new Map(catalog.map((item) => [item.ref, item]));
  const catalogItems = result.reply.catalogRefs.map((ref) => byRef.get(ref)).filter((i): i is AiCsCatalogItem => !!i);
  const galleryByRef = new Map(gallery.map((g) => [g.ref, g]));
  const galleryRefs = result.reply.galleryRefs.filter((ref) => galleryByRef.has(ref)).slice(0, input.settings.maxImagesPerReply);
  const guard = guardReply(result.reply.reply, {
    catalogPrices: catalog.map((i) => i.priceIqd).filter((p): p is number => p != null),
    bannedPhrases: bannedPhrases(knowledge),
    discountsAllowed: discountsAllowed(knowledge),
  });
  const unknownRefs = result.reply.catalogRefs.filter((ref) => !byRef.has(ref));
  if (unknownRefs.length) guard.push(`مرجع كتالوج غير موجود: ${unknownRefs.join("، ")}`);
  return {
    reply: result.reply,
    guard,
    catalogRefs: catalogItems.map((i) => i.ref),
    catalogItems,
    galleryRefs,
    galleryUrls: galleryRefs.map((ref) => galleryByRef.get(ref)!.url),
    availabilityChecks: result.availabilityChecks,
    usage: { ...result.usage, costUsd: cost },
  };
}

export async function simulateConversation(db: AiCsDatabase, actor: AiCsActor, turns: ChatTurn[], channelId: number | null) {
  const settings = await readSettings(db);
  const cap = capExceeded(await spentUsd(db), settings);
  if (cap) throw new AiCsError(429, "AI_CS_CAP_REACHED", cap === "daily" ? "تم بلوغ الحد اليومي لتكلفة الذكاء الاصطناعي" : "تم بلوغ الحد الشهري لتكلفة الذكاء الاصطناعي");
  const channelRow = channelId ? await one(db, sql`SELECT * FROM ai_cs_channels WHERE id = ${channelId}`) : null;
  const composed = await composeReply(db, {
    settings,
    channel: channelRow
      ? { label: String(channelRow.label), username: channelRow.username ?? null, brandNote: String(channelRow.brand_note ?? "") }
      : { label: "AJN — اختبار", username: null, brandNote: "" },
    conversationId: null,
    introduced: turns.some((t) => t.role === "business"),
    history: turns,
    purpose: "simulate",
    messageId: null,
    staffId: actor.id,
  });
  await audit(db, actor, "ai_cs_simulated", "ai_cs_settings", 1, { turns: turns.length, costUsd: composed.usage.costUsd });
  return {
    reply: composed.reply.reply,
    classification: composed.reply.classification,
    language: composed.reply.language,
    needsHuman: composed.reply.needsHuman,
    needsHumanReason: composed.reply.needsHumanReason,
    lead: composed.reply.lead,
    summary: composed.reply.summary,
    catalogItems: composed.catalogItems,
    galleryUrls: composed.galleryUrls,
    wantsBookingRequest: composed.reply.wantsBookingRequest,
    requestedDate: composed.reply.requestedDate,
    guard: composed.guard,
    wouldAutoSend: !composed.guard.length,
    availabilityChecks: composed.availabilityChecks,
    usage: composed.usage,
  };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type SendResult = { status: "sent"; externalId: string } | { status: "skipped" | "blocked"; reason: string } | { status: "retry"; reason: string };

/**
 * Send one stored outbound message. Locks the conversation row so the
 * assistant and a staff member can never both answer the same message.
 */
export async function sendOutboundMessage(db: AiCsDatabase, messageId: number, actor: AiCsActor | null): Promise<SendResult> {
  const prepared = await db.transaction(async (tx) => {
    const message = await one(tx, sql`SELECT * FROM ai_cs_messages WHERE id = ${messageId} FOR UPDATE`);
    if (!message || message.direction !== "out") return { stop: { status: "skipped" as const, reason: "الرسالة غير موجودة" } };
    if (!["queued", "approved", "failed"].includes(message.status)) return { stop: { status: "skipped" as const, reason: `حالة الرسالة ${message.status}` } };
    const conversation = await one(tx, sql`SELECT * FROM ai_cs_conversations WHERE id = ${message.conversation_id} FOR UPDATE`);
    const contact = conversation ? await one(tx, sql`SELECT * FROM ai_cs_contacts WHERE id = ${conversation.contact_id}`) : null;
    const channelRow = conversation ? await one(tx, sql`SELECT * FROM ai_cs_channels WHERE id = ${conversation.channel_id}`) : null;
    if (!conversation || !contact || !channelRow) return { stop: { status: "skipped" as const, reason: "المحادثة غير موجودة" } };
    const settings = await readSettings(tx);
    const unattended = message.sender === "ai" && message.staff_id == null;
    if (unattended) {
      const lock = conversation.staff_lock_until ? new Date(conversation.staff_lock_until) : null;
      const block =
        conversation.ai_paused
          ? "أوقف موظف الذكاء الاصطناعي لهذه المحادثة"
          : conversation.handler === "staff" || (lock && lock > new Date())
            ? "يدير المحادثة موظف حالياً"
            : !channelRow.enabled
              ? "الحساب غير مفعّل"
              : null;
      const staffAnswered = message.reply_to_id
        ? await one(
            tx,
            sql`SELECT 1 FROM ai_cs_messages WHERE conversation_id = ${conversation.id} AND direction = 'out' AND status = 'sent'
                  AND sender IN ('staff', 'staff_app') AND created_at > (SELECT created_at FROM ai_cs_messages WHERE id = ${message.reply_to_id})`,
          )
        : null;
      const reason = block ?? (staffAnswered ? "ردّ موظف على الزبون قبل المساعد" : null);
      if (reason) {
        await tx.execute(sql`UPDATE ai_cs_messages SET status = 'skipped', hold_reason = ${reason} WHERE id = ${messageId}`);
        return { stop: { status: "skipped" as const, reason } };
      }
    }
    const window = messagingWindow(contact.last_inbound_at, unattended ? "ai" : "staff", settings.humanAgentTag);
    if (!window.allowed) {
      await tx.execute(sql`UPDATE ai_cs_messages SET status = 'failed', error = ${window.reason} WHERE id = ${messageId}`);
      return { stop: { status: "blocked" as const, reason: window.reason } };
    }
    await tx.execute(sql`UPDATE ai_cs_messages SET status = 'queued', attempts = attempts + 1, error = NULL WHERE id = ${messageId}`);
    return {
      message,
      conversation,
      contact,
      channel: {
        apiHost: channelRow.api_host === "facebook" ? ("facebook" as const) : ("instagram" as const),
        externalAccountId: String(channelRow.external_account_id),
        pageId: channelRow.page_id ?? null,
        tokenEnv: String(channelRow.token_env),
      },
      tag: window.tag,
    };
  });
  if ("stop" in prepared) return prepared.stop!;
  const { message, conversation, contact, channel, tag } = prepared;
  const attachment = Array.isArray(message.attachments) ? message.attachments.find((a: any) => a?.type === "image" && typeof a.url === "string") : null;
  try {
    const sent = await sendInstagramMessage(
      credentials(channel),
      String(contact.external_user_id),
      attachment ? { kind: "image", url: attachment.url } : { kind: "text", text: String(message.body) },
      tag,
    );
    await db.transaction(async (tx) => {
      const marked = await one(
        tx,
        sql`UPDATE ai_cs_messages SET status = 'sent', sent_at = now(), error = NULL,
              external_id = CASE WHEN EXISTS (SELECT 1 FROM ai_cs_messages other WHERE other.external_id = ${sent.messageId} AND other.id <> ${messageId}) THEN external_id ELSE ${sent.messageId} END
            WHERE id = ${messageId} RETURNING sender`,
      );
      await tx.execute(sql`
        UPDATE ai_cs_conversations SET last_outbound_at = now(), last_message_at = now(), unread_count = 0,
          ai_introduced_at = CASE WHEN ${marked?.sender === "ai"} THEN coalesce(ai_introduced_at, now()) ELSE ai_introduced_at END,
          version = version + 1, updated_at = now()
        WHERE id = ${conversation.id}`);
      await audit(tx, actor, message.sender === "ai" ? (message.staff_id ? "ai_cs_suggestion_sent" : "ai_cs_auto_reply_sent") : "ai_cs_staff_reply_sent", "ai_cs_message", Number(messageId), {
        conversationId: conversation.id,
        tag,
      });
    });
    return { status: "sent", externalId: sent.messageId };
  } catch (cause) {
    const known = cause instanceof MetaInstagramError;
    const reason = known ? cause.message : "تعذر الإرسال";
    await db.execute(sql`UPDATE ai_cs_messages SET status = 'failed', error = ${reason.slice(0, 500)} WHERE id = ${messageId}`);
    console.error("AJN AI customer service send failed", { messageId, error: safeServerError(cause) });
    if (known && cause.retryable) return { status: "retry", reason };
    if (known) return { status: "blocked", reason };
    throw cause;
  }
}

/** Rows for a quick health view of the queue. */
export async function queueHealth(ex: AiCsExecutor) {
  return rows(
    ex,
    sql`SELECT status, count(*)::int AS n, min(run_after) AS oldest FROM ai_cs_jobs
        WHERE status IN ('queued', 'running', 'failed') AND created_at > now() - interval '7 days' GROUP BY status`,
  );
}
