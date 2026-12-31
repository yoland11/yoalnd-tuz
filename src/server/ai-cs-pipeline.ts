/**
 * AJN AI customer service pipeline:
 *   inbox poll or webhook → ai_cs_webhook_events (dedupe) → message + reply job
 *   job → Claude (structured) → server guards → send or suggest → booking
 * Every customer-facing send goes through sendOutboundMessage, which applies
 * the Meta messaging window and the double-reply locks.
 */
import { sql } from "drizzle-orm";
import { bookingGaps, bookingItemsFromCatalog, bookingTotal, type AiCsBookingItem } from "../lib/ai-cs-booking";
import {
  capExceeded,
  costUsd,
  decideAiAction,
  extractPriceMentions,
  guardReply,
  mergeLead,
  messagingWindow,
  type AiCsActor,
  type AiCsCatalogItem,
  type AiCsSettings,
} from "../lib/ai-customer-service";
import { bookRequest, noteBookingFailure, queueBookingReceipt, recordBookingRequest, type AiCsBookingCreator } from "./ai-cs-booking";
import { composeWithClaude, ClaudeApiError, type ChatTurn, type ClaudeUsage, type ComposedReply } from "./ai-cs-claude";
import {
  eventKey,
  fetchInstagramProfile,
  instagramReader,
  MetaInstagramError,
  parseInstagramWebhook,
  polledMessageEvent,
  sendInstagramMessage,
  type ChannelCredentials,
  type InboundInstagramEvent,
} from "./ai-cs-meta";
import { bannedPhrases, buildSystemPrompt, discountsAllowed, type KnowledgeEntry } from "./ai-cs-prompt";
import {
  AiCsError,
  approvedKnowledge,
  audit,
  baghdadToday,
  bookingRequestRows,
  claimJobs,
  dateAvailability,
  enqueueJob,
  ensureConversation,
  failJob,
  findChannelByAccount,
  finishJob,
  insertMessage,
  loadReplyContext,
  mapBookingRequest,
  mapChannel,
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

const credentials = (channel: { apiHost: "instagram" | "facebook"; externalAccountId: string; pageId: string | null; tokenEnv: string }): ChannelCredentials => ({
  apiHost: channel.apiHost,
  externalAccountId: channel.externalAccountId,
  pageId: channel.pageId,
  tokenEnv: channel.tokenEnv,
});

// ---------------------------------------------------------------------------
// Ingestion (webhook deliveries and polled inboxes share one path)
// ---------------------------------------------------------------------------

export async function ingestInstagramWebhook(db: AiCsDatabase, body: unknown) {
  return ingestInstagramEvents(db, parseInstagramWebhook(body));
}

export async function ingestInstagramEvents(db: AiCsDatabase, events: InboundInstagramEvent[]) {
  let queued = 0;
  let duplicates = 0;
  let ignored = 0;
  for (const raw of events) {
    // PostgreSQL text cannot hold NUL; one odd message must not block the inbox.
    const event = { ...raw, text: raw.text.replaceAll("\u0000", "") };
    const body = event.text || event.placeholder || "";
    const channel = await findChannelByAccount(db, "instagram", event.accountId);
    const settings = await readSettings(db);
    // The event key and everything it causes commit together: a crash leaves nothing behind, and a redelivery starts clean.
    const result = await db.transaction(async (tx) => {
      const stored = await one(
        tx,
        sql`INSERT INTO ai_cs_webhook_events (event_key, channel_external_id, payload, status, error, processed_at)
            VALUES (${event.eventKey}, ${event.accountId}, ${JSON.stringify({ ...event, timestamp: event.timestamp.toISOString() })}::jsonb,
                    ${channel ? "processed" : "ignored"}, ${channel ? null : "unregistered account"}, now())
            ON CONFLICT (event_key) DO NOTHING RETURNING id`,
      );
      if (!stored) return { kind: "duplicate" as const };
      if (!channel) return { kind: "ignored" as const };
      const contact = await upsertContact(tx, channel.id, event.customerId, event.isEcho ? null : event.timestamp);
      const conversation = await ensureConversation(tx, channel.id, contact.id);
      if (event.isEcho) {
        // Our own message coming back. It also proves delivery when the send call timed out or the server stopped half way.
        const sameContent = event.text ? sql`body = ${event.text}` : sql`(body = '' AND jsonb_array_length(attachments) > 0)`;
        const ours = await one(
          tx,
          sql`UPDATE ai_cs_messages m SET status = 'sent', error = NULL, sent_at = coalesce(m.sent_at, ${event.timestamp}),
                external_id = CASE WHEN m.external_id IS NULL AND NOT EXISTS (SELECT 1 FROM ai_cs_messages other WHERE other.external_id = ${event.messageId}) THEN ${event.messageId} ELSE m.external_id END
              WHERE m.id = (SELECT id FROM ai_cs_messages WHERE conversation_id = ${conversation.id} AND direction = 'out' AND (
                  external_id = ${event.messageId}
                  OR (sender <> 'staff_app' AND ${sameContent} AND (
                    status IN ('queued', 'approved')
                    OR (status IN ('sent', 'failed') AND coalesce(sent_at, created_at) BETWEEN ${event.timestamp}::timestamptz - interval '10 minutes' AND ${event.timestamp}::timestamptz + interval '10 minutes'))))
                ORDER BY (external_id IS NOT DISTINCT FROM ${event.messageId}) DESC, (external_id IS NULL) DESC, id DESC LIMIT 1)
              RETURNING m.id`,
        );
        if (ours) return { kind: "echo-own" as const };
        const inserted = await insertMessage(tx, {
          conversationId: conversation.id,
          direction: "out",
          sender: "staff_app",
          body,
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
              staff_lock_until = GREATEST(staff_lock_until, ${event.timestamp}::timestamptz + make_interval(mins => ${settings.staffLockMinutes})), version = version + 1, updated_at = now()
            WHERE id = ${conversation.id}`);
        }
        return { kind: "echo" as const };
      }
      const message = await insertMessage(tx, {
        conversationId: conversation.id,
        direction: "in",
        sender: "customer",
        body,
        attachments: event.attachments,
        status: "received",
        externalId: event.messageId,
        createdAt: event.timestamp,
      });
      if (!message) return { kind: "duplicate" as const };
      await tx.execute(sql`
        UPDATE ai_cs_conversations SET unread_count = unread_count + 1, status = 'open',
          last_inbound_at = GREATEST(coalesce(last_inbound_at, ${event.timestamp}), ${event.timestamp}),
          last_message_at = GREATEST(coalesce(last_message_at, ${event.timestamp}), ${event.timestamp}),
          version = version + 1, updated_at = now()
        WHERE id = ${conversation.id}`);
      await enqueueJob(tx, "reply", conversation.id, Number(message.id));
      return { kind: "inbound" as const, conversationId: conversation.id, contact, channel };
    });
    if (result.kind === "duplicate") duplicates++;
    if (result.kind === "ignored") ignored++;
    if (result.kind === "inbound") {
      queued++;
      if (!result.contact.display_name && !result.contact.username) {
        const profile = await fetchInstagramProfile(credentials(result.channel), event.customerId);
        if (profile)
          await db.execute(sql`UPDATE ai_cs_contacts SET display_name = ${profile.name}, username = ${profile.username}, avatar_url = ${profile.avatarUrl}, updated_at = now() WHERE id = ${result.contact.id}`);
      }
      await notifyStaff(db, {
        type: "ai_cs_message",
        title: `رسالة جديدة على ${result.channel.label}`,
        body: body || "مرفق",
        conversationId: result.conversationId,
      });
    }
  }
  return { events: events.length, queued, duplicates, ignored };
}

// ---------------------------------------------------------------------------
// Inbox polling: the shop server asks Instagram, nothing connects to it
// ---------------------------------------------------------------------------

/** After a long outage older messages stay in the Instagram app; Meta's reply window has closed on them anyway. */
const MAX_CATCH_UP_MS = 3 * 24 * 60 * 60 * 1000;
const IDENTITY_TTL_MS = 60 * 60 * 1000;
const identities = new Map<string, { at: number; ids: string[]; username: string | null }>();
let polling = false;

type PollOptions = { budgetMs?: number; gapMs?: number; fetcher?: typeof fetch };

/** Read every enabled "poll" account once. Errors are stored on the channel, never swallowed. */
export async function pollInstagramInboxes(db: AiCsDatabase, options: PollOptions = {}) {
  const summary = { channels: 0, conversations: 0, events: 0, queued: 0, failed: 0, busy: polling };
  if (polling) return summary;
  polling = true;
  try {
    const deadline = Date.now() + (options.budgetMs ?? 25_000);
    const channels = await rows(db, sql`SELECT * FROM ai_cs_channels WHERE enabled AND platform = 'instagram' AND inbox_mode = 'poll' ORDER BY last_poll_at NULLS FIRST, id`);
    for (const row of channels) {
      if (Date.now() >= deadline) break;
      summary.channels++;
      try {
        const result = await pollChannel(db, row, deadline, options);
        summary.conversations += result.conversations;
        summary.events += result.events;
        summary.queued += result.queued;
        await db.execute(sql`UPDATE ai_cs_channels SET last_poll_at = now(), poll_error = NULL WHERE id = ${row.id}`);
      } catch (cause) {
        summary.failed++;
        const known = cause instanceof MetaInstagramError;
        const reason = known ? cause.message : "تعذر حفظ رسائل إنستغرام في النظام";
        console.error("AJN Instagram inbox poll failed", { channelId: Number(row.id), error: safeServerError(cause) });
        await db.execute(sql`UPDATE ai_cs_channels SET last_poll_at = now(), poll_error = ${reason} WHERE id = ${row.id}`);
        // A dropped connection fixes itself; anything else needs a person, told once per problem.
        if (!(known && cause.retryable) && row.poll_error !== reason)
          await notifyStaff(db, { type: "ai_cs_poll_error", title: `توقف استلام رسائل ${row.label}`, body: reason, conversationId: null });
      }
    }
    return summary;
  } finally {
    polling = false;
  }
}

async function pollChannel(db: AiCsDatabase, row: any, deadline: number, options: PollOptions) {
  const channel = mapChannel(row);
  const result = { conversations: 0, events: 0, queued: 0 };
  const reader = instagramReader(credentials(channel), { fetcher: options.fetcher, gapMs: options.gapMs });
  const key = `${channel.id}:${channel.version}:${channel.externalAccountId}`;
  let me = identities.get(key);
  if (!me || Date.now() - me.at > IDENTITY_TTL_MS) {
    const found = await reader.me();
    if (!found.ids.includes(channel.externalAccountId) && (!channel.username || found.username !== channel.username.toLowerCase()))
      throw new MetaInstagramError(422, "META_IG_WRONG_ACCOUNT", `رمز ${channel.tokenEnv} يعود لحساب آخر${found.username ? ` (@${found.username})` : ""}؛ راجع معرف الحساب والرمز`);
    me = { at: Date.now(), ...found };
    identities.set(key, me);
  }
  if (!row.poll_since) {
    // First run starts from now: nobody gets an answer to an old conversation.
    await db.execute(sql`UPDATE ai_cs_channels SET poll_since = now(), poll_cursor = now() WHERE id = ${channel.id}`);
    return result;
  }
  const since = new Date(row.poll_since);
  const floor = new Date(Math.max(new Date(row.poll_cursor ?? row.poll_since).getTime(), Date.now() - MAX_CATCH_UP_MS));
  for (const conversation of await reader.conversationsSince(floor)) {
    if (Date.now() >= deadline) break;
    result.conversations++;
    const ids = (await skipUnreadable(() => reader.messageIds(conversation.id), channel.id)) ?? [];
    const recent = ids.filter((m) => m.createdAt >= since);
    if (recent.length) {
      const known = new Set(
        (await rows(db, sql`SELECT event_key FROM ai_cs_webhook_events WHERE event_key IN (${sql.join(recent.map((m) => sql`${eventKey(m.id)}`), sql`, `)})`)).map((r) => String(r.event_key)),
      );
      // Read the whole exchange before storing it, so an answer a teammate already gave is seen with the question.
      const events: InboundInstagramEvent[] = [];
      for (const message of recent) {
        if (known.has(eventKey(message.id))) continue;
        const data = await skipUnreadable(() => reader.message(message.id), channel.id);
        const event = data && polledMessageEvent(data, { externalAccountId: channel.externalAccountId, ids: me.ids, username: me.username }, message.createdAt);
        if (event) events.push(event);
        else
          await db.execute(sql`
            INSERT INTO ai_cs_webhook_events (event_key, channel_external_id, payload, status, error, processed_at)
            VALUES (${eventKey(message.id)}, ${channel.externalAccountId}, '{}'::jsonb, 'ignored', 'unreadable message', now()) ON CONFLICT (event_key) DO NOTHING`);
      }
      const stored = await ingestInstagramEvents(db, events);
      result.events += events.length;
      result.queued += stored.queued;
    }
    await db.execute(sql`UPDATE ai_cs_channels SET poll_cursor = GREATEST(poll_cursor, ${conversation.updatedAt}) WHERE id = ${channel.id}`);
  }
  return result;
}

/** Meta refuses details of some messages (deleted, unsupported). Skip those; every other failure stops the poll. */
async function skipUnreadable<T>(read: () => Promise<T>, channelId: number): Promise<T | null> {
  try {
    return await read();
  } catch (cause) {
    if (!(cause instanceof MetaInstagramError) || cause.code !== "META_IG_READ_FAILED" || cause.retryable) throw cause;
    console.error("AJN Instagram item skipped", { channelId, error: safeServerError(cause) });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Queue worker
// ---------------------------------------------------------------------------

/** `createBooking` is the booking centre's own path; without it requests simply wait for staff. */
export async function processDueJobs(db: AiCsDatabase, options: { limit?: number; budgetMs?: number; createBooking?: AiCsBookingCreator } = {}) {
  const started = Date.now();
  const budget = options.budgetMs ?? 25_000;
  const summary = { processed: 0, sent: 0, suggested: 0, skipped: 0, retrying: 0, failed: 0 };
  while (Date.now() - started < budget) {
    const jobs = await claimJobs(db, Math.min(5, options.limit ?? 10));
    if (!jobs.length) break;
    for (const job of jobs) {
      summary.processed++;
      try {
        const outcome = job.kind === "reply" ? await runReplyJob(db, job, options.createBooking) : await runSendJob(db, job);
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

async function runReplyJob(db: AiCsDatabase, job: ClaimedJob, createBooking?: AiCsBookingCreator): Promise<Outcome> {
  const context = await loadReplyContext(db, job.conversationId);
  const inbound = await one(db, sql`SELECT * FROM ai_cs_messages WHERE id = ${job.messageId}`);
  if (!context || !inbound || inbound.direction !== "in") {
    await finishJob(db, job.id, "skipped", "missing conversation or message");
    return "skipped";
  }
  // A stopped server may have left this answer written but unsent: finish that one, never write a second.
  const unfinished = await rows(
    db,
    sql`SELECT id, status FROM ai_cs_messages WHERE conversation_id = ${job.conversationId} AND reply_to_id = ${inbound.id} AND direction = 'out'
          AND sender = 'ai' AND staff_id IS NULL AND status IN ('queued', 'failed', 'sent') ORDER BY id`,
  );
  if (unfinished.length) {
    const result = await deliver(db, job.conversationId, unfinished.filter((m) => m.status !== "sent").map((m) => Number(m.id)));
    if (result !== "skipped") await autoBook(db, createBooking, job.conversationId, Number(inbound.id));
    await finishJob(db, job.id, "done");
    return result;
  }
  const later = await one(
    db,
    sql`SELECT
          EXISTS (SELECT 1 FROM ai_cs_messages WHERE conversation_id = ${job.conversationId} AND direction = 'in' AND (created_at, id) > (${inbound.created_at}, ${inbound.id})) AS newer_inbound,
          EXISTS (SELECT 1 FROM ai_cs_messages o LEFT JOIN ai_cs_messages q ON q.id = o.reply_to_id
            WHERE o.conversation_id = ${job.conversationId} AND o.direction = 'out' AND o.status IN ('sent', 'queued', 'approved', 'suggested')
              -- An answer to an earlier message, written while this one was arriving, does not answer this one.
              AND CASE WHEN q.id IS NULL THEN o.created_at >= ${inbound.created_at} ELSE (q.created_at, q.id) >= (${inbound.created_at}, ${inbound.id}) END) AS answered`,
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

  const history = inReplyOrder(await recentHistory(db, conversation.id));
  const turns: ChatTurn[] = history.map((m) => ({ role: m.direction === "in" ? "customer" : "business", text: attachmentText(m) }));
  const composed = await composeReply(db, {
    settings,
    channel,
    conversationId: conversation.id,
    introduced: !!conversation.ai_introduced_at,
    history: turns,
    purpose: "reply",
    messageId: Number(inbound.id),
    staffId: null,
  });
  const reply = composed.reply;
  const previousLead = await readLead(db, conversation.id);
  const lead = mergeLead(previousLead, reply.lead);
  const holdReasons = [...composed.guard];
  const willSend = decision.action === "send" && !holdReasons.length;
  const wantsBooking = reply.wantsBookingRequest || reply.bookingConfirmed;
  // A "yes" counts only when our previous message really showed these prices, not because the model says so.
  const lastAnswer = turns.findLastIndex((t) => t.role === "business");
  const beforeIt = turns.findLastIndex((t, index) => index < lastAnswer && t.role === "customer");
  const shown = new Set(extractPriceMentions(turns.slice(beforeIt + 1, lastAnswer + 1).map((t) => t.text).join("\n")));
  const priceShown = shown.has(bookingTotal(composed.bookingItems) ?? -1) || composed.bookingItems.every((i) => i.priceIqd != null && shown.has(i.priceIqd));
  const customerConfirmed = reply.bookingConfirmed && composed.bookingItems.length > 0 && !composed.unknownBookingRefs.length && priceShown;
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
    let request: Awaited<ReturnType<typeof recordBookingRequest>> = null;
    const date = reply.requestedDate ?? lead.eventDate;
    // Items the customer chose; a plain "I want to book" falls back to what was quoted, for staff to complete.
    const items = composed.bookingItems.length ? composed.bookingItems : bookingItemsFromCatalog(composed.catalogRefs.map((ref) => ({ ref, quantity: 1 })), composed.catalogItems).items;
    if (wantsBooking && date && items.length)
      request = await recordBookingRequest(tx, {
        conversationId: conversation.id,
        messageId: Number(inbound.id),
        eventDate: date,
        eventLocation: lead.eventLocation,
        items,
        customerConfirmed,
        availability: await dateAvailability(tx, date),
        notes: reply.summary || null,
      });
    return { textMessageId: textMessage ? Number(textMessage.id) : null, imageMessages, request };
  });
  const booksItself = willSend && customerConfirmed && settings.autoBooking && !!createBooking;
  if (outcome.request?.created && !booksItself)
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
  const result = await deliver(db, conversation.id, [outcome.textMessageId, ...outcome.imageMessages].filter((id): id is number => id != null));
  // A teammate may have stepped in at the last moment; then the booking is theirs too.
  if (result !== "skipped") await autoBook(db, createBooking, conversation.id, Number(inbound.id));
  await finishJob(db, job.id, "done");
  return result;
}

/** Send the parts of one answer in order; when the first cannot go now, the rest wait behind it. */
async function deliver(db: AiCsDatabase, conversationId: number, messageIds: number[]): Promise<Outcome> {
  let result: Outcome = messageIds.length ? "skipped" : "sent";
  for (const [index, id] of messageIds.entries()) {
    const sent = await sendOutboundMessage(db, id, null);
    if (sent.status === "sent") {
      result = "sent";
    } else if (sent.status === "retry") {
      for (const [offset, waiting] of messageIds.slice(index).entries()) await enqueueJob(db, "send", conversationId, waiting, new Date(Date.now() + 15_000 * (offset + 1)));
      return "retrying";
    } else if (index === 0) {
      // Blocked at the last moment (window closed, staff took over): tell the team.
      await notifyStaff(db, { type: "ai_cs_not_sent", title: "لم يُرسل رد المساعد", body: sent.reason, conversationId });
      return "skipped";
    }
  }
  return result;
}

/**
 * Register the request the customer just agreed to as a real booking awaiting
 * management, then send its receipt. Anything missing or unusual leaves the
 * request pending with the reason, for a person to finish.
 */
async function autoBook(db: AiCsDatabase, create: AiCsBookingCreator | undefined, conversationId: number, inboundId: number) {
  const settings = await readSettings(db);
  if (!create || !settings.autoBooking) return;
  const request = await one(
    db,
    sql`SELECT id, EXISTS (SELECT 1 FROM ai_cs_booking_requests other WHERE other.conversation_id = ${conversationId} AND other.status = 'approved' AND other.event_date >= ${baghdadToday()}) AS has_booking
        FROM ai_cs_booking_requests WHERE conversation_id = ${conversationId} AND source_message_id = ${inboundId} AND status = 'pending' AND customer_confirmed`,
  );
  if (!request) return;
  const requestId = Number(request.id);
  try {
    if (request.has_booking) throw new AiCsError(409, "AI_CS_HAS_BOOKING", "للزبون حجز قادم؛ راجع إذا يريد تعديله لو حجزاً ثانياً");
    const booked = await bookRequest(db, create, requestId, { actor: null });
    const receipt = await queueBookingReceipt(db, booked, null, inboundId);
    if (receipt) await deliver(db, conversationId, [receipt]);
  } catch (cause) {
    const reason = cause instanceof AiCsError ? cause.message : "تعذر إنشاء الحجز تلقائياً؛ أنشئه من صفحة طلبات الحجز";
    console.error("AJN AI customer service booking failed", { requestId, error: safeServerError(cause) });
    await noteBookingFailure(db, requestId, reason);
    await notifyStaff(db, { type: "ai_cs_booking_request", title: "طلب حجز يحتاج إكمال من الإدارة", body: reason, conversationId });
  }
}

/** Put each answer right after the message it answers, even if another arrived meanwhile. */
function inReplyOrder(history: any[]) {
  const position = new Map(history.map((m, index) => [Number(m.id), index]));
  const place = (m: any, index: number) => (m.direction === "out" && position.has(Number(m.reply_to_id)) ? position.get(Number(m.reply_to_id))! + 0.5 : index);
  return history
    .map((m, index) => ({ m, at: place(m, index) }))
    .sort((a, b) => a.at - b.at)
    .map(({ m }) => m);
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
  bookingItems: AiCsBookingItem[];
  unknownBookingRefs: string[];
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
    requests: input.conversationId ? (await bookingRequestRows(db, sql`r.conversation_id = ${input.conversationId}`, 5)).map(mapBookingRequest) : [],
    today: baghdadToday(),
    maxImages: input.settings.maxImagesPerReply,
  });
  const cost = (usage: ClaudeUsage) => costUsd(usage.inputTokens, usage.outputTokens, input.settings.inputUsdPerMtok, input.settings.outputUsdPerMtok);
  const bill = (usage: ClaudeUsage) =>
    recordUsage(db, {
      conversationId: input.conversationId,
      messageId: input.messageId,
      staffId: input.staffId,
      purpose: input.purpose,
      model: input.settings.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: cost(usage),
    });
  const result = await composeWithClaude({
    model: input.settings.model,
    system,
    history: input.history,
    availability: (date) => dateAvailability(db, date),
  }).catch(async (cause) => {
    // Failed answers are billed too; the daily cap must see them.
    if (cause instanceof ClaudeApiError && cause.usage && (cause.usage.inputTokens || cause.usage.outputTokens)) await bill(cause.usage);
    throw cause;
  });
  await bill(result.usage);
  const byRef = new Map(catalog.map((item) => [item.ref, item]));
  const catalogItems = result.reply.catalogRefs.map((ref) => byRef.get(ref)).filter((i): i is AiCsCatalogItem => !!i);
  const galleryByRef = new Map(gallery.map((g) => [g.ref, g]));
  const galleryRefs = result.reply.galleryRefs.filter((ref) => galleryByRef.has(ref)).slice(0, input.settings.maxImagesPerReply);
  const { items: bookingItems, unknown: unknownBookingRefs } = bookingItemsFromCatalog(result.reply.bookingItems, catalog);
  const guard = guardReply(result.reply.reply, {
    // Sums the server itself works out from catalogue prices are as safe to quote as the prices.
    catalogPrices: [...catalog.map((i) => i.priceIqd), ...bookingItems.map((i) => i.priceIqd && i.priceIqd * i.quantity), bookingTotal(bookingItems)].filter((p): p is number => p != null),
    bannedPhrases: bannedPhrases(knowledge),
    discountsAllowed: discountsAllowed(knowledge),
  });
  const unknownRefs = [...new Set([...result.reply.catalogRefs.filter((ref) => !byRef.has(ref)), ...unknownBookingRefs])];
  if (unknownRefs.length) guard.push(`مرجع كتالوج غير موجود: ${unknownRefs.join("، ")}`);
  return {
    reply: result.reply,
    guard,
    catalogRefs: catalogItems.map((i) => i.ref),
    catalogItems,
    bookingItems,
    unknownBookingRefs,
    galleryRefs,
    galleryUrls: galleryRefs.map((ref) => galleryByRef.get(ref)!.url),
    availabilityChecks: result.availabilityChecks,
    usage: { ...result.usage, costUsd: cost(result.usage) },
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
    booking: {
      items: composed.bookingItems,
      total: bookingTotal(composed.bookingItems),
      confirmed: composed.reply.bookingConfirmed,
      gaps: bookingGaps({
        lead: mergeLead(null, composed.reply.lead),
        eventDate: composed.reply.requestedDate ?? composed.reply.lead.eventDate ?? null,
        items: composed.bookingItems,
        today: baghdadToday(),
      }),
    },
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
