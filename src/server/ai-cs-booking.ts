/**
 * AJN AI customer service — booking requests and their real bookings.
 * A request becomes a booking only through the creator injected by api.ts,
 * which is the booking centre's own transaction; this file never writes to
 * booking tables. The booking stays "pending" until management confirms it,
 * no payment is recorded and no stock moves.
 */
import { sql } from "drizzle-orm";
import {
  bookingGaps,
  bookingItemsFromCatalog,
  bookingReceipt,
  bookingTotal,
  buildBookingDraft,
  type AiCsBookingDraft,
  type AiCsBookingItem,
} from "../lib/ai-cs-booking";
import type { AiCsActor } from "../lib/ai-customer-service";
import { shortBookingNumber } from "../lib/booking-number";
import { AiCsError, audit, baghdadToday, insertMessage, mapBookingRequest, one, readCatalog, readLead, readSettings, bookingRequestRows, requestItems, type AiCsDatabase, type AiCsExecutor } from "./ai-cs-store";

export type CreatedBooking = { id: number; trackingCode: string | null; customerId: number | null; total: number };
/** `link` runs inside the booking transaction: if it throws, no booking exists. */
export type AiCsBookingCreator = (draft: AiCsBookingDraft, link: (tx: AiCsExecutor, booking: CreatedBooking) => Promise<void>, actor: AiCsActor | null) => Promise<CreatedBooking>;

const CANCELLED = sql`('cancelled', 'canceled', 'rejected', 'deleted', 'archived')`;

/**
 * Store what the customer asked to book. One open request per conversation
 * (new details correct it) and one request per date once booked, so a repeated
 * "yes" can never create a second booking.
 */
export async function recordBookingRequest(
  tx: AiCsExecutor,
  input: {
    conversationId: number;
    messageId: number;
    eventDate: string | null;
    eventLocation: string | null;
    items: AiCsBookingItem[];
    customerConfirmed: boolean;
    availability: Record<string, unknown>;
    notes: string | null;
  },
): Promise<{ id: number; created: boolean } | null> {
  const { conversationId, eventDate } = input;
  if (eventDate) {
    await tx.execute(sql`
      UPDATE ai_cs_booking_requests r SET status = 'cancelled', decision_note = 'أُلغي الحجز المرتبط', version = version + 1, updated_at = now()
      WHERE r.conversation_id = ${conversationId} AND r.event_date = ${eventDate} AND r.status = 'approved' AND (
        EXISTS (SELECT 1 FROM service_orders o WHERE r.booking_source = 'service' AND o.id = r.booking_id AND (o.archived_at IS NOT NULL OR lower(o.status) IN ${CANCELLED}))
        OR EXISTS (SELECT 1 FROM kosha_bookings b WHERE r.booking_source = 'kosha' AND b.id = r.booking_id AND (b.archived_at IS NOT NULL OR lower(b.status) IN ${CANCELLED})))`);
    if (await one(tx, sql`SELECT 1 FROM ai_cs_booking_requests WHERE conversation_id = ${conversationId} AND event_date = ${eventDate} AND status = 'approved'`)) return null;
  }
  const items = JSON.stringify(input.items);
  const total = bookingTotal(input.items);
  const updated = await one(
    tx,
    sql`UPDATE ai_cs_booking_requests SET event_date = coalesce(${eventDate}::date, event_date), event_location = coalesce(${input.eventLocation}, event_location),
          items = ${input.items.length ? sql`${items}::jsonb` : sql`items`}, estimated_total_iqd = ${input.items.length ? total : sql`estimated_total_iqd`},
          customer_confirmed = ${input.customerConfirmed}, availability = ${JSON.stringify(input.availability)}::jsonb, notes = coalesce(${input.notes}, notes),
          source_message_id = ${input.messageId}, booking_error = NULL, version = version + 1, updated_at = now()
        WHERE conversation_id = ${conversationId} AND status = 'pending' RETURNING id`,
  );
  if (updated) return { id: Number(updated.id), created: false };
  const created = await one(
    tx,
    sql`INSERT INTO ai_cs_booking_requests (conversation_id, event_date, event_location, items, estimated_total_iqd, availability, notes, source_message_id, customer_confirmed)
        VALUES (${conversationId}, ${eventDate}, ${input.eventLocation}, ${items}::jsonb, ${total}, ${JSON.stringify(input.availability)}::jsonb, ${input.notes}, ${input.messageId}, ${input.customerConfirmed})
        ON CONFLICT DO NOTHING RETURNING id`,
  );
  if (!created) return null;
  await audit(tx, null, "ai_cs_booking_request_created", "ai_cs_booking_request", Number(created.id), { conversationId, date: eventDate });
  return { id: Number(created.id), created: true };
}

/** A named kosha already on another live booking that day needs a person to decide. */
async function koshaTaken(ex: AiCsExecutor, koshaId: number, date: string) {
  const r = await one(
    ex,
    sql`SELECT EXISTS (SELECT 1 FROM kosha_bookings WHERE kosha_id = ${koshaId} AND left(event_date, 10) = ${date} AND archived_at IS NULL AND lower(status) NOT IN ${CANCELLED})
          OR EXISTS (SELECT 1 FROM service_orders WHERE left(event_date, 10) = ${date} AND archived_at IS NULL AND lower(status) NOT IN ${CANCELLED}
            AND (custom_fields->>'koshaId' = ${String(koshaId)}
              OR (custom_fields->'koshaSelection'->>'mode' = 'custom' AND custom_fields->'koshaSelection'->>'id' = ${String(koshaId)}))) AS taken`,
  );
  return r?.taken === true;
}

export type BookedRequest = { requestId: number; conversationId: number; bookingId: number; number: string; total: number; eventDate: string; eventLocation: string | null; items: AiCsBookingItem[]; invoicePath: string };

/** Create the real booking (and therefore its invoice) for one pending request, exactly once. */
export async function bookRequest(db: AiCsDatabase, create: AiCsBookingCreator, requestId: number, options: { actor: AiCsActor | null; version?: number }): Promise<BookedRequest> {
  const [row] = await bookingRequestRows(db, sql`r.id = ${requestId}`, 1);
  if (!row) throw new AiCsError(404, "NOT_FOUND", "طلب الحجز غير موجود");
  const request = mapBookingRequest(row);
  if (request.status !== "pending" || (options.version !== undefined && options.version !== request.version))
    throw new AiCsError(409, "STALE_DATA", "تغير الطلب أو لم يعد معلقاً؛ حدّث الصفحة");
  const settings = await readSettings(db);
  const lead = await readLead(db, request.conversationId);
  const { items, unknown } = bookingItemsFromCatalog(request.items, await readCatalog(db, settings.catalogCategoryIds));
  if (unknown.length) {
    const names = request.items.filter((item) => unknown.includes(item.ref)).map((item) => item.name).join("، ");
    throw new AiCsError(422, "AI_CS_ITEM_UNAVAILABLE", `لم يعد متوفراً في النظام: ${names}`);
  }
  if (items.some((item, index) => item.priceIqd !== request.items[index].priceIqd)) {
    // The customer was quoted another price: refresh the request and let a person look at it.
    await db.execute(sql`UPDATE ai_cs_booking_requests SET items = ${JSON.stringify(items)}::jsonb, estimated_total_iqd = ${bookingTotal(items)}, customer_confirmed = false, version = version + 1, updated_at = now() WHERE id = ${requestId} AND status = 'pending'`);
    throw new AiCsError(409, "AI_CS_PRICE_CHANGED", "تغيّر السعر بالنظام بعد ما انذكر للزبون؛ حدّثنا الطلب، راجعه قبل الحجز");
  }
  const isTest = settings.testMode && settings.testContactIds.includes(String(row.external_user_id));
  const facts = { lead, eventDate: request.eventDate, items, today: baghdadToday() };
  const gaps = bookingGaps(facts);
  if (gaps.length) throw new AiCsError(422, "AI_CS_BOOKING_INCOMPLETE", `ناقص للحجز: ${gaps.join("، ")}`);
  for (const item of items)
    if (item.bookAs === "kosha" && (await koshaTaken(db, Number(item.ref.split(":")[1]), request.eventDate!)))
      throw new AiCsError(409, "AI_CS_KOSHA_TAKEN", `${item.name} عليها حجز بنفس اليوم؛ راجعها من مركز الحجوزات`);
  const draft = buildBookingDraft({ ...facts, requestId, conversationId: request.conversationId, eventLocation: request.eventLocation, notes: [isTest && "🧪 تجربة المساعد الذكي — ألغِ الحجز بعد الاختبار", request.notes].filter(Boolean).join("\n") || null });
  const booking = await create(
    draft,
    async (tx, saved) => {
      const linked = await one(
        tx,
        sql`UPDATE ai_cs_booking_requests SET status = 'approved', booking_source = 'service', booking_id = ${saved.id}, auto_booked = ${!options.actor},
              decided_by = ${options.actor?.id ?? null}, decided_at = now(), booking_error = NULL, version = version + 1, updated_at = now()
            WHERE id = ${requestId} AND status = 'pending' AND version = ${request.version} RETURNING id`,
      );
      if (!linked) throw new AiCsError(409, "STALE_DATA", "انحجز هذا الطلب أو تغير بنفس اللحظة");
      await tx.execute(sql`UPDATE ai_cs_conversations SET classification = 'has_booking', version = version + 1, updated_at = now() WHERE id = ${request.conversationId}`);
      await tx.execute(sql`
        UPDATE ai_cs_contacts SET customer_id = coalesce(customer_id, ${saved.customerId}), updated_at = now()
        WHERE id = (SELECT contact_id FROM ai_cs_conversations WHERE id = ${request.conversationId})`);
      await audit(tx, options.actor, "ai_cs_booking_created", "service_order", saved.id, { requestId, conversationId: request.conversationId, total: saved.total, auto: !options.actor });
    },
    options.actor,
  );
  return {
    requestId,
    conversationId: request.conversationId,
    bookingId: booking.id,
    number: shortBookingNumber("service", booking.id, booking.trackingCode),
    total: booking.total,
    eventDate: request.eventDate!,
    eventLocation: request.eventLocation,
    items,
    invoicePath: `/admin/invoice/${booking.id}?type=booking`,
  };
}

/** Queue the receipt for the customer; the client token keeps it to one per booking. */
export async function queueBookingReceipt(ex: AiCsExecutor, booked: BookedRequest, actor: AiCsActor | null, replyToId: number | null): Promise<number | null> {
  const message = await insertMessage(ex, {
    conversationId: booked.conversationId,
    direction: "out",
    sender: actor ? "staff" : "ai",
    body: bookingReceipt(booked),
    status: "queued",
    staffId: actor?.id ?? null,
    replyToId,
    clientToken: `booking:${booked.requestId}`,
    aiMeta: { bookingReceipt: true, bookingId: booked.bookingId, bookingNumber: booked.number },
  });
  return message ? Number(message.id) : null;
}

export async function noteBookingFailure(ex: AiCsExecutor, requestId: number, reason: string) {
  await ex.execute(sql`UPDATE ai_cs_booking_requests SET booking_error = ${reason.slice(0, 500)}, updated_at = now() WHERE id = ${requestId} AND status = 'pending'`);
}
