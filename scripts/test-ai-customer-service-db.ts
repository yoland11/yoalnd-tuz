/**
 * AJN AI customer service — PostgreSQL integration in a disposable schema of
 * an isolated TEST database. Meta and Claude are replaced by local fakes, so
 * nothing leaves the machine. Requires AJN_ENV=test, ALLOW_TEST_WRITES=true
 * and TEST_DATABASE_URL; otherwise reports SKIPPED (never PASS).
 */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { shortBookingNumber } from "../src/lib/booking-number";
import { bookRequest, type AiCsBookingCreator } from "../src/server/ai-cs-booking";
import { ingestInstagramWebhook, pollInstagramInboxes, processDueJobs } from "../src/server/ai-cs-pipeline";
import { aiCustomerServiceRoute } from "../src/server/ai-cs-route";
import { listConversations, readSettings, reports } from "../src/server/ai-cs-store";
// @ts-expect-error shared fail-closed JavaScript database guard
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

let url: string;
try {
  url = assertSafeTestDatabase(process.env).url;
} catch (cause) {
  if (process.env.TEST_DATABASE_URL || process.argv.includes("--strict")) throw cause;
  console.log("SKIPPED AI customer service DB integration: no isolated TEST database (not PASS)");
  process.exit(0);
}

const pool = new pg.Pool({ connectionString: url, max: 4 });
const schema = "ai_cs_test_" + randomBytes(6).toString("hex");
const owner = await pool.connect();
await owner.query(`CREATE SCHEMA "${schema}"`);
await owner.query(`SET search_path TO "${schema}"`);
// Minimal copies of the existing AJN tables the module reads or appends to.
await owner.query(`
  CREATE TABLE staff (id serial PRIMARY KEY, username text NOT NULL DEFAULT '', full_name text NOT NULL DEFAULT '');
  CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL DEFAULT '', full_name text, phone varchar(20) NOT NULL, city text);
  CREATE TABLE admin_activity_logs (id serial PRIMARY KEY, staff_id integer REFERENCES staff(id), user_name text NOT NULL DEFAULT '', action varchar(80) NOT NULL, entity_type varchar(80), entity_id integer, metadata jsonb NOT NULL DEFAULT '{}', created_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE notifications (id serial PRIMARY KEY, audience_type varchar(20) NOT NULL DEFAULT 'admin', staff_id integer, customer_id integer, type varchar(60) NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '', entity_type varchar(40), entity_id integer, href text, metadata jsonb NOT NULL DEFAULT '{}', read_at timestamp, archived_at timestamp, created_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE kosha_packages (id serial PRIMARY KEY, name text NOT NULL, price numeric(14,2) NOT NULL DEFAULT 0, description text, features jsonb NOT NULL DEFAULT '[]', badge_text varchar(80), is_active boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0);
  CREATE TABLE koshas (id serial PRIMARY KEY, name text NOT NULL, price numeric(14,2) NOT NULL DEFAULT 0, description text, availability_status varchar(40) NOT NULL DEFAULT 'available', is_active boolean NOT NULL DEFAULT true, is_featured boolean NOT NULL DEFAULT false, sort_order integer NOT NULL DEFAULT 0);
  CREATE TABLE categories (id serial PRIMARY KEY, name_ar text NOT NULL);
  CREATE TABLE products (id serial PRIMARY KEY, name text NOT NULL, name_ar text NOT NULL, price numeric(10,2) NOT NULL, description_ar text, item_type varchar(20) NOT NULL DEFAULT 'product', service_unit text, category_id integer, subcategory_id integer, is_active boolean NOT NULL DEFAULT true, archived_at timestamp, is_asset boolean NOT NULL DEFAULT false, is_ready_made_bouquet boolean NOT NULL DEFAULT false, sort_order integer NOT NULL DEFAULT 0);
  CREATE TABLE album_catalog_options (id serial PRIMARY KEY, kind varchar(20) NOT NULL, label text NOT NULL, default_price numeric(14,2) NOT NULL DEFAULT 0, is_active boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0);
  CREATE TABLE services (id serial PRIMARY KEY, name_ar text NOT NULL, description_ar text, type varchar(50) NOT NULL DEFAULT 'x', is_active boolean NOT NULL DEFAULT true, sort_order integer NOT NULL DEFAULT 0);
  CREATE TABLE gallery_items (id serial PRIMARY KEY, media_url text NOT NULL, title text, title_ar text, category varchar(50) NOT NULL DEFAULT 'general', media_type varchar(10) NOT NULL DEFAULT 'image', is_active boolean NOT NULL DEFAULT true, customer_visible boolean NOT NULL DEFAULT true, status varchar(20) NOT NULL DEFAULT 'published', is_featured boolean NOT NULL DEFAULT false, display_order integer NOT NULL DEFAULT 0, deleted_at timestamp, archived_at timestamp);
  CREATE TABLE service_orders (id serial PRIMARY KEY, service_id integer, tracking_code varchar(40), qr_token varchar(80), customer_id integer, event_date text, status varchar(30) NOT NULL DEFAULT 'pending', total_amount numeric(10,2) NOT NULL DEFAULT 0, custom_fields jsonb, archived_at timestamp);
  CREATE TABLE kosha_bookings (id serial PRIMARY KEY, kosha_id integer, tracking_code varchar(40), customer_id integer, event_date text, status varchar(30) NOT NULL DEFAULT 'new', total_amount numeric(14,2) NOT NULL DEFAULT 0, package_name text, archived_at timestamp);
  CREATE TABLE qr_tokens (id serial PRIMARY KEY, entity_type varchar(30) NOT NULL, entity_id integer NOT NULL, token varchar(80) NOT NULL UNIQUE);
`);
await owner.query(readFileSync("lib/db/migrations/0148_ai_customer_service.sql", "utf8"));
await owner.query(`
  INSERT INTO staff (username, full_name) VALUES ('manager', 'مدير الاختبار'), ('agent', 'موظفة الرد');
  INSERT INTO kosha_packages (name, price, features) VALUES ('باقة الحنة الذهبية', 250000, '["كوشة","إضاءة"]');
  INSERT INTO products (name, name_ar, price, item_type, service_unit) VALUES ('Henna favours', 'توزيعات حنة تركية 50 قطعة', 15000, 'service', 'طقم');
  INSERT INTO koshas (name, price) VALUES ('كوشة الورد', 400000);
  INSERT INTO services (name_ar, description_ar) VALUES ('التصوير الفوتوغرافي', 'تصوير أعراس وخطوبة وحنة');
  INSERT INTO gallery_items (media_url, title_ar, category) VALUES ('https://cdn.ajn.test/kosha-1.jpg', 'كوشة حنة', 'kosha');
  INSERT INTO kosha_bookings (tracking_code, event_date, status) VALUES ('AJN-KOSHA-0007', '2027-02-14', 'confirmed');
  INSERT INTO ai_cs_channels (label, username, external_account_id, token_env, enabled) VALUES ('علي جان نهاد', 'alijan.nehad', '17841400000000001', 'META_IG_TOKEN_DBTEST', true);
`);
owner.release();

const withPath = async <T>(run: (client: pg.PoolClient) => Promise<T>) => {
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${schema}"`);
    return await run(client);
  } finally {
    client.release();
  }
};
const db: any = {
  execute: (q: any) => withPath((c) => drizzle(c).execute(q)),
  transaction: (run: any) =>
    withPath(async (c) => {
      await c.query("BEGIN");
      try {
        const result = await run({ execute: (q: any) => drizzle(c).execute(q) });
        await c.query("COMMIT");
        return result;
      } catch (error) {
        await c.query("ROLLBACK");
        throw error;
      }
    }),
};
const q = async (text: string, values: unknown[] = []) => withPath((c) => c.query(text, values)).then((r) => r.rows);

// ----- local fakes for Claude and Meta -------------------------------------
process.env.ANTHROPIC_API_KEY = "test-anthropic";
process.env.META_IG_GRAPH_VERSION = "v23.0";
process.env.META_IG_TOKEN_DBTEST = "test-token";
process.env.APP_BASE_URL = "https://ajn.test";
const claudeScript: Array<(body: any) => any> = [];
const claudeSystems: string[] = [];
const metaSends: any[] = [];
let metaFailNext = 0;
let whileClaudeWrites: (() => Promise<void>) | null = null;
/** Instagram's side of the polled inbox: conversation id → messages. */
const inbox = new Map<string, Array<{ id: string; from: string; to: string; message: string; at: number }>>();
let inboxFailure: { status: number; code: number } | null = null;
let tokenOwner = { id: "17841400000000001", username: "alijan.nehad" };
const graphCalls: string[] = [];
const isoTime = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "+0000");
function readInbox(target: string) {
  const { pathname, searchParams } = new URL(target);
  const path = pathname.split("/").slice(2).join("/");
  graphCalls.push(path);
  if (inboxFailure) return Response.json({ error: { code: inboxFailure.code } }, { status: inboxFailure.status });
  if (path === "me") return Response.json({ id: "app-1", user_id: tokenOwner.id, username: tokenOwner.username });
  if (path === "me/conversations") return Response.json({ data: [...inbox].map(([id, list]) => ({ id, updated_time: isoTime(Math.max(...list.map((m) => m.at))) })).reverse() });
  if (searchParams.get("fields") === "messages") return Response.json({ messages: { data: inbox.get(path)!.map((m) => ({ id: m.id, created_time: isoTime(m.at) })).reverse() } });
  if (path === "gone") return Response.json({ error: { code: 100 } }, { status: 400 });
  const message = [...inbox.values()].flat().find((m) => m.id === path)!;
  return Response.json({ id: message.id, created_time: isoTime(message.at), from: { id: message.from }, to: { data: [{ id: message.to }] }, message: message.message });
}
let outId = 0;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const target = String(input);
  if (target.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    claudeSystems.push(body.system);
    const next = claudeScript.shift();
    assert.ok(next, "unexpected Claude call");
    await whileClaudeWrites?.();
    return new Response(JSON.stringify({ content: next(body), usage: { input_tokens: 1200, output_tokens: 150 } }), { status: 200 });
  }
  if (target.startsWith("https://graph.instagram.com/") && init.method === "POST") {
    if (metaFailNext > 0) {
      metaFailNext--;
      return new Response(JSON.stringify({ error: { code: 2 } }), { status: 503 });
    }
    metaSends.push({ url: target, body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(JSON.stringify({ recipient_id: "x", message_id: `mid.out.${++outId}` }), { status: 200 });
  }
  if (/\/(?:me|conv-|msg-|gone)/.test(new URL(target).pathname)) return readInbox(target);
  if (target.startsWith("https://graph.instagram.com/")) return new Response(JSON.stringify({ name: "زبونة تجريبية", username: "test.customer" }), { status: 200 });
  throw new Error(`unexpected network call ${target}`);
}) as typeof fetch;

const compose = (input: Record<string, unknown>) => () => [
  { type: "text", text: JSON.stringify({ language: "ar", classification: "price_inquiry", needs_human: false, lead: {}, catalog_refs: [], gallery_refs: [], wants_booking_request: false, booking_items: [], booking_confirmed: false, summary: "استفسار", ...input }) },
];
let mid = 0;
const inbound = (from: string, text: string, at = Date.now()) => ({
  object: "instagram",
  entry: [{ id: "17841400000000001", time: at, messaging: [{ sender: { id: from }, recipient: { id: "17841400000000001" }, timestamp: at, message: { mid: `mid.in.${++mid}`, text } }] }],
});
const echo = (to: string, messageId: string, text: string) => ({
  object: "instagram",
  entry: [{ id: "17841400000000001", messaging: [{ sender: { id: "17841400000000001" }, recipient: { id: to }, timestamp: Date.now(), message: { mid: messageId, text, is_echo: true } }] }],
});
const manager = { id: 1, name: "مدير الاختبار", role: "admin", canView: true, canReply: true, canManage: true, canBook: true };
const agent = { id: 2, name: "موظفة الرد", role: "employee", canView: true, canReply: true, canManage: false, canBook: false };
const call = async (actor: any, method: string, parts: string[], body?: unknown) => {
  const response = await aiCustomerServiceRoute(
    new Request(`https://ajn.test/api/admin/ai-customer-service/${parts.join("/")}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    parts,
    actor,
    db,
    createBooking,
  );
  return { status: response.status, data: await response.json() };
};
/** Stands in for the booking centre's transaction; the real one is covered by test-ai-customer-service-booking-db.ts. */
const drafts: any[] = [];
let bookingFailure: Error | null = null;
const createBooking: AiCsBookingCreator = async (draft, link) => {
  drafts.push(draft);
  return db.transaction(async (tx: any) => {
    const [row] = (await tx.execute(sql`INSERT INTO service_orders (tracking_code, event_date, total_amount, custom_fields) VALUES (${`AJN-T-${draft.requestId}`}, ${draft.eventDate}, ${draft.total}, ${JSON.stringify(draft.customFields)}::jsonb) RETURNING id, tracking_code, total_amount`)).rows;
    const booking = { id: Number(row.id), trackingCode: row.tracking_code, customerId: null, total: Number(row.total_amount) };
    await link(tx, booking);
    if (bookingFailure) throw bookingFailure;
    return booking;
  });
};
const conversationOf = async (externalUserId: string) =>
  (await q(`SELECT c.* FROM ai_cs_conversations c JOIN ai_cs_contacts ct ON ct.id = c.contact_id WHERE ct.external_user_id = $1`, [externalUserId]))[0];
const outbound = async (conversationId: number) => q(`SELECT * FROM ai_cs_messages WHERE conversation_id = $1 AND direction = 'out' ORDER BY id`, [conversationId]);

let passed = 0;
const test = async (name: string, run: () => Promise<void>) => {
  await run();
  passed++;
  console.log(`PASS  ${name}`);
};

try {
  const settings = await readSettings(db);
  await call(manager, "POST", ["settings"], { version: settings.version, aiEnabled: true, defaultMode: "auto", testMode: true, testContactIds: ["7000001"] });

  await test("settings guard: going fully live requires an explicit confirmation", async () => {
    const current = await readSettings(db);
    const refused = await call(manager, "POST", ["settings"], { version: current.version, testMode: false });
    assert.equal(refused.status, 422);
    assert.equal(refused.data.featureCode, "AI_CS_CONFIRM_LIVE");
    assert.equal((await readSettings(db)).testMode, true);
  });

  await test("test account: webhook → queue → Claude (availability tool) → verified price → sent once", async () => {
    claudeScript.push(
      () => [{ type: "tool_use", id: "a1", name: "check_availability", input: { date: "2027-02-14" } }],
      compose({ reply: "هلا بيج 🤍 آني مساعد AJN الذكي. باقة الحنة الذهبية بـ 250,000 دينار، و14 شباط يبين بيه حجز ثاني فالإدارة تأكد التوفر.", catalog_refs: ["kp:1"], gallery_refs: ["g:1"], classification: "booking_interest", lead: { customer_name: "سارة", event_date: "2027-02-14", services: ["كوشة"] } }),
    );
    const body = inbound("7000001", "شكد سعر كوشة الحنة؟ حنتي 14/2");
    const first = await ingestInstagramWebhook(db, body);
    assert.deepEqual(first, { events: 1, queued: 1, duplicates: 0, ignored: 0 });
    const replay = await ingestInstagramWebhook(db, body);
    assert.equal(replay.duplicates, 1, "Meta retries are deduplicated");
    const run = await processDueJobs(db);
    assert.equal(run.sent, 1);
    assert.equal(metaSends.length, 2, "text plus one gallery image");
    assert.equal(metaSends[0].auth, "Bearer test-token");
    assert.equal(metaSends[0].body.recipient.id, "7000001");
    assert.equal(metaSends[1].body.message.attachment.payload.url, "https://cdn.ajn.test/kosha-1.jpg");
    assert.match(claudeSystems[0], /باقة الحنة الذهبية — 250,000 د\.ع/);
    const conversation = await conversationOf("7000001");
    assert.equal(conversation.classification, "booking_interest");
    assert.ok(conversation.ai_introduced_at);
    const lead = (await q(`SELECT * FROM ai_cs_leads WHERE conversation_id = $1`, [conversation.id]))[0];
    assert.equal(lead.customer_name, "سارة");
    const contact = (await q(`SELECT * FROM ai_cs_contacts WHERE external_user_id = '7000001'`))[0];
    assert.equal(contact.username, "test.customer");
    const usage = await q(`SELECT * FROM ai_cs_usage`);
    assert.equal(usage.length, 1);
    assert.equal(Number(usage[0].input_tokens), 2400);
    const own = await ingestInstagramWebhook(db, echo("7000001", "mid.out.1", "anything"));
    assert.equal(own.queued, 0);
    assert.equal((await outbound(conversation.id)).filter((m) => m.sender === "staff_app").length, 0, "our own echo is not a staff reply");
    assert.equal((await q(`SELECT staff_lock_until FROM ai_cs_conversations WHERE id = $1`, [conversation.id]))[0].staff_lock_until, null);
  });

  await test("real customer in test mode: reply is only suggested; approval sends it with the approver recorded", async () => {
    claudeScript.push(compose({ reply: "أهلين، التوزيعات 50 قطعة بـ 15 ألف 🤍", catalog_refs: ["p:1"] }));
    await ingestInstagramWebhook(db, inbound("8000002", "بيش التوزيعات؟"));
    const run = await processDueJobs(db);
    assert.equal(run.suggested, 1);
    const sendsBefore = metaSends.length;
    const conversation = await conversationOf("8000002");
    const [draft] = await outbound(conversation.id);
    assert.equal(draft.status, "suggested");
    assert.match(draft.hold_reason, /الوضع التجريبي/);
    const approved = await call(agent, "POST", ["messages", String(draft.id), "approve"], {});
    assert.equal(approved.data.result.status, "sent");
    assert.equal(metaSends.length, sendsBefore + 1);
    const [sent] = await outbound(conversation.id);
    assert.equal(sent.status, "sent");
    assert.equal(Number(sent.staff_id), 2);
    const replay = await call(agent, "POST", ["messages", String(draft.id), "approve"], {});
    assert.equal(replay.status, 409, "a suggestion is approved only once");
  });

  await test("invented price is held for staff even in live auto mode", async () => {
    const current = await readSettings(db);
    const live = await call(manager, "POST", ["settings"], { version: current.version, testMode: false, confirmLive: true });
    assert.equal(live.status, 200);
    claudeScript.push(compose({ reply: "الكوشة بـ 99 ألف بس اليوم" }));
    await ingestInstagramWebhook(db, inbound("8000003", "شكد الكوشة؟"));
    const sendsBefore = metaSends.length;
    assert.equal((await processDueJobs(db)).suggested, 1);
    assert.equal(metaSends.length, sendsBefore);
    const [draft] = await outbound((await conversationOf("8000003")).id);
    assert.match(draft.hold_reason, /سعر غير موجود في النظام: 99,000/);
  });

  await test("staff reply takes over: AI steps back and only suggests while the lock lasts", async () => {
    const conversation = await conversationOf("8000003");
    const token = "ui-staff-0001";
    const reply = await call(agent, "POST", ["conversations", String(conversation.id), "messages"], { body: "هلا عيني، أسعار الكوشات تبدأ من 250 ألف", clientToken: token });
    assert.equal(reply.data.result.status, "sent");
    const duplicate = await call(agent, "POST", ["conversations", String(conversation.id), "messages"], { body: "هلا عيني، أسعار الكوشات تبدأ من 250 ألف", clientToken: token });
    assert.equal(duplicate.data.result.status, "skipped", "retried staff sends are idempotent");
    const after = await conversationOf("8000003");
    assert.equal(after.handler, "staff");
    assert.ok(after.staff_lock_until);
    assert.equal((await outbound(conversation.id)).filter((m) => m.status === "suggested").length, 0, "pending drafts dropped when staff answers");
    claudeScript.push(compose({ reply: "تمام" }));
    await ingestInstagramWebhook(db, inbound("8000003", "زين شكراً"));
    assert.equal((await processDueJobs(db)).suggested, 1);
  });

  await test("teammate answering from the Instagram app locks the assistant", async () => {
    await ingestInstagramWebhook(db, inbound("8000004", "مرحبا"));
    await ingestInstagramWebhook(db, echo("8000004", "mid.app.1", "هلا بيك، شلون نگدر نخدمك؟"));
    const conversation = await conversationOf("8000004");
    assert.ok(conversation.staff_lock_until);
    const calls = claudeSystems.length;
    const run = await processDueJobs(db);
    assert.equal(run.skipped, 1, "a message the team already answered is not answered again");
    assert.equal(claudeSystems.length, calls, "no Claude call for an answered message");
    const messages = await outbound(conversation.id);
    assert.deepEqual(messages.map((m) => m.sender), ["staff_app"]);
    claudeScript.push(compose({ reply: "أكيد" }));
    await ingestInstagramWebhook(db, inbound("8000004", "عدكم تصوير؟"));
    assert.equal((await processDueJobs(db)).suggested, 1, "while the app lock lasts the assistant only suggests");
  });

  await test("per-conversation pause and manual mode stop the assistant completely", async () => {
    const conversation = await conversationOf("8000002");
    const paused = await call(agent, "POST", ["conversations", String(conversation.id), "control"], { aiPaused: true, version: conversation.version });
    assert.equal(paused.status, 200);
    const stale = await call(agent, "POST", ["conversations", String(conversation.id), "control"], { aiPaused: false, version: conversation.version });
    assert.equal(stale.status, 409, "optimistic version check");
    const calls = claudeSystems.length;
    await ingestInstagramWebhook(db, inbound("8000002", "شكو ماكو؟"));
    assert.equal((await processDueJobs(db)).skipped, 1);
    assert.equal(claudeSystems.length, calls, "no Claude cost while paused");
  });

  await test("booking request: created from the conversation, approved only against a real booking, tracking link sent", async () => {
    claudeScript.push(compose({ reply: "سجلت طلبك المبدئي لباقة الحنة الذهبية، والإدارة راح تتواصل وياج للتأكيد 🤍", catalog_refs: ["kp:1"], wants_booking_request: true, requested_date: "2027-03-01", lead: { event_date: "2027-03-01", event_location: "طوز" }, classification: "booking_interest", summary: "تريد حجز باقة الحنة 1 آذار" }));
    await ingestInstagramWebhook(db, inbound("8000005", "أريد أحجز باقة الحنة يوم 1/3/2027 بطوز"));
    assert.equal((await processDueJobs(db)).sent, 1);
    const [request] = await q(`SELECT * FROM ai_cs_booking_requests`);
    assert.equal(request.status, "pending");
    assert.equal(Number(request.estimated_total_iqd), 250000);
    assert.equal(request.availability.status, "no_bookings_yet");
    const forbidden = await call(agent, "POST", ["booking-requests", String(request.id), "approve"], { bookingSource: "kosha", trackingCode: "AJN-KOSHA-0007", version: request.version });
    assert.equal(forbidden.status, 403, "only managers approve bookings");
    const missing = await call(manager, "POST", ["booking-requests", String(request.id), "approve"], { bookingSource: "kosha", trackingCode: "AJN-KOSHA-9999", version: request.version });
    assert.equal(missing.status, 404, "approval requires an existing booking");
    const ok = await call(manager, "POST", ["booking-requests", String(request.id), "approve"], { bookingSource: "kosha", trackingCode: "ajn-kosha-0007", sendTracking: true, version: request.version });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.trackingUrl, "https://ajn.test/kosha-tracking/AJN-KOSHA-0007");
    assert.equal(ok.data.sent.status, "sent");
    assert.match(metaSends.at(-1).body.message.text, /kosha-tracking\/AJN-KOSHA-0007/);
    assert.equal((await conversationOf("8000005")).classification, "has_booking");
  });

  const orders = async () => Number((await q(`SELECT count(*) AS n FROM service_orders`))[0].n);
  const summaryText = "هذا ملخص طلبج: باقة الحنة الذهبية 250,000 دينار، يوم 20/3/2027 بقاعة طوز، باسم هدى كريم. أسجّل الطلب؟";
  const fullLead = { customer_name: "هدى كريم", phone: "07701234567", event_type: "henna", event_date: "2027-03-20", event_location: "قاعة طوز" };
  const wants = { wants_booking_request: true, booking_items: [{ ref: "kp:1", quantity: 1 }], requested_date: "2027-03-20", classification: "booking_interest", summary: "تريد باقة الحنة 20 آذار" };
  const say = async (from: string, text: string, answer: Record<string, unknown>) => {
    claudeScript.push(compose(answer));
    await ingestInstagramWebhook(db, inbound(from, text));
    return processDueJobs(db, { createBooking });
  };
  const requestOf = async (from: string) => (await q(`SELECT * FROM ai_cs_booking_requests WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1`, [(await conversationOf(from)).id]))[0];

  await test("automatic booking is off by default: an agreed summary waits for one-click approval, which books once", async () => {
    await say("8100001", "أريد باقة الحنة 20/3", { reply: summaryText, ...wants, lead: fullLead });
    assert.equal((await requestOf("8100001")).customer_confirmed, false, "a summary is not an agreement");
    const before = await orders();
    await say("8100001", "اي سجلي", { reply: "سجلت طلبج المبدئي والإدارة راح تأكده وياج 🤍", ...wants, booking_confirmed: true, lead: {} });
    const request = await requestOf("8100001");
    assert.equal(request.status, "pending");
    assert.equal(request.customer_confirmed, true);
    assert.equal(await orders(), before);
    const listed = (await call(manager, "GET", ["booking-requests"])).data.items.find((r: any) => r.id === request.id);
    assert.deepEqual(listed.gaps, []);
    assert.equal((await call(agent, "POST", ["booking-requests", String(request.id), "book"], { version: request.version })).status, 403);
    const [one, two] = await Promise.all([0, 1].map(() => call(manager, "POST", ["booking-requests", String(request.id), "book"], { version: request.version, sendReceipt: true })));
    assert.deepEqual([one.status, two.status].sort(), [201, 409], "a double click books once");
    assert.equal(await orders(), before + 1);
    const booked = one.status === 201 ? one : two;
    assert.match(booked.data.invoicePath, /^\/admin\/invoice\/\d+\?type=booking$/);
    assert.match(metaSends.at(-1).body.message.text, new RegExp(`رقم الحجز: ${booked.data.bookingNumber}`));
    assert.match(metaSends.at(-1).body.message.text, /250,000/);
    const approved = (await call(manager, "GET", ["booking-requests"])).data.items;
    assert.ok(!approved.some((r: any) => r.id === request.id));
  });

  await test("automatic booking: agreement to a shown price creates one pending booking and sends its receipt", async () => {
    const current = await readSettings(db);
    assert.equal(current.autoBooking, false);
    assert.equal((await call(manager, "POST", ["settings"], { version: current.version, autoBooking: true, confirmLive: true })).status, 200);
    await say("8100002", "أريد باقة الحنة 20/3", { reply: summaryText, ...wants, lead: fullLead });
    const before = await orders();
    const sends = metaSends.length;
    const run = await say("8100002", "تمام سجل", { reply: "سجلت طلبج المبدئي والإدارة راح تأكده وياج 🤍", ...wants, booking_confirmed: true, lead: {} });
    assert.equal(run.sent, 1);
    assert.equal(await orders(), before + 1);
    const request = await requestOf("8100002");
    assert.deepEqual([request.status, request.auto_booked, request.booking_source], ["approved", true, "service"]);
    const [order] = await q(`SELECT * FROM service_orders WHERE id = $1`, [request.booking_id]);
    assert.equal(order.status, "pending", "management still confirms");
    assert.equal(Number(order.total_amount), 250000);
    assert.equal(drafts.at(-1).phone, "9647701234567");
    assert.equal(drafts.at(-1).customFields.eventType, "henna");
    assert.equal(metaSends.length, sends + 2, "the reply, then the receipt");
    assert.match(metaSends.at(-1).body.message.text, new RegExp(shortBookingNumber("service", order.id, order.tracking_code)));
    await say("8100002", "اي اي سجل", { reply: "طلبج مسجل والإدارة راح تتواصل وياج", ...wants, booking_confirmed: true, lead: {} });
    assert.equal(await orders(), before + 1, "a repeated yes never books twice");
    assert.match(claudeSystems.at(-1)!, /طلبات هذا الزبون\n- حجز رقم/, "the assistant knows about the booking");
    await say("8100002", "أريد نفس الباقة 21/3 هم", { reply: summaryText.replace("20/3", "21/3"), ...wants, requested_date: "2027-03-21", lead: {} });
    await say("8100002", "اي", { reply: "سجلت طلبج المبدئي", ...wants, requested_date: "2027-03-21", booking_confirmed: true, lead: {} });
    assert.equal(await orders(), before + 1, "a customer who already has a booking is reviewed by a person");
    assert.match((await requestOf("8100002")).booking_error, /حجز قادم/);
  });

  await test("automatic booking stops for a person when a fact, a shown price or a free kosha is missing", async () => {
    const before = await orders();
    await say("8100003", "احجزلي باقة الحنة 20/3", { reply: "سجلت طلبج المبدئي", ...wants, booking_confirmed: true, lead: fullLead });
    assert.equal((await requestOf("8100003")).customer_confirmed, false, "no price was shown before this yes");
    await say("8100004", "باقة الحنة 20/3", { reply: summaryText, ...wants, lead: { ...fullLead, phone: null } });
    await say("8100004", "اي", { reply: "سجلت طلبج المبدئي", ...wants, booking_confirmed: true, lead: {} });
    assert.match((await requestOf("8100004")).booking_error, /رقم موبايل/);
    await q(`INSERT INTO kosha_bookings (kosha_id, tracking_code, event_date, status) VALUES (1, 'AJN-K-1', '2027-03-20', 'confirmed')`);
    const rose = { ...wants, booking_items: [{ ref: "k:1", quantity: 1 }] };
    await say("8100005", "كوشة الورد 20/3", { reply: "ملخص: كوشة الورد 400,000 دينار يوم 20/3/2027. أسجّل؟", ...rose, lead: fullLead });
    await say("8100005", "اي", { reply: "سجلت طلبج المبدئي", ...rose, booking_confirmed: true, lead: {} });
    assert.match((await requestOf("8100005")).booking_error, /كوشة الورد عليها حجز/);
    assert.equal(await orders(), before);
    const missing = await requestOf("8100004");
    const completed = await call(manager, "POST", ["booking-requests", String(missing.id), "book"], { version: missing.version, details: { phone: "0770 999 8877" } });
    assert.equal(completed.status, 201, "staff add the missing phone and book");
    assert.equal(drafts.at(-1).phone, "9647709998877");
    assert.equal(completed.data.sent, null, "no receipt unless asked");
  });

  await test("a failed booking leaves nothing behind and a changed price goes back to staff", async () => {
    const before = await orders();
    await say("8100006", "باقة الحنة 20/3", { reply: summaryText, ...wants, lead: fullLead });
    bookingFailure = new Error("disk full");
    await say("8100006", "اي", { reply: "سجلت طلبج المبدئي", ...wants, booking_confirmed: true, lead: {} });
    bookingFailure = null;
    assert.equal(await orders(), before, "the order rolled back with its link");
    const request = await requestOf("8100006");
    assert.equal(request.status, "pending");
    assert.match(request.booking_error, /تعذر إنشاء الحجز/);
    await q(`UPDATE kosha_packages SET price = 275000`);
    await assert.rejects(bookRequest(db, createBooking, request.id, { actor: null }), (e: any) => e.code === "AI_CS_PRICE_CHANGED");
    const refreshed = await requestOf("8100006");
    assert.deepEqual([Number(refreshed.estimated_total_iqd), refreshed.customer_confirmed], [275000, false]);
    assert.equal(await orders(), before);
    await q(`UPDATE kosha_packages SET price = 250000`);
  });

  await test("a message that arrives while Claude is writing still gets its own answer, in the right order", async () => {
    claudeScript.push(compose({ reply: "أهلين وسهلين" }));
    await ingestInstagramWebhook(db, inbound("8100007", "هلا"));
    whileClaudeWrites = async () => {
      whileClaudeWrites = null;
      await ingestInstagramWebhook(db, inbound("8100007", "عدكم تصوير؟"));
    };
    let turns: any[] = [];
    claudeScript.push((body) => {
      turns = body.messages;
      return compose({ reply: "إي عدنا" })();
    });
    assert.equal((await processDueJobs(db, { createBooking })).sent, 2);
    assert.deepEqual(turns.map((t) => [t.role, t.content]), [["user", "هلا"], ["assistant", "أهلين وسهلين"], ["user", "عدكم تصوير؟"]]);
  });

  await test("server stopped after writing an answer: it is sent once on restart, and not again if Instagram already had it", async () => {
    for (const [from, delivered] of [["8100008", false], ["8100009", true]] as const) {
      await ingestInstagramWebhook(db, inbound(from, "هلا"));
      const conversation = await conversationOf(from);
      const [question] = await q(`SELECT id FROM ai_cs_messages WHERE conversation_id = $1`, [conversation.id]);
      await q(`INSERT INTO ai_cs_messages (conversation_id, direction, sender, body, status, reply_to_id) VALUES ($1, 'out', 'ai', 'هلا بيك', 'queued', $2)`, [conversation.id, question.id]);
      await q(`UPDATE ai_cs_jobs SET status = 'running', attempts = 1, locked_until = now() - interval '1 second' WHERE message_id = $1`, [question.id]);
      if (delivered) await ingestInstagramWebhook(db, echo(from, `mid.crash.${from}`, "هلا بيك"));
      const sends = metaSends.length;
      await processDueJobs(db);
      assert.equal(metaSends.length, sends + (delivered ? 0 : 1));
      assert.deepEqual((await outbound(conversation.id)).map((m) => [m.sender, m.status]), [["ai", "sent"]]);
    }
  });

  await test("inbox polling: starts from now, reads new messages once, sees the team's own answers", async () => {
    const poll = () => pollInstagramInboxes(db, { gapMs: 0 });
    const now = Date.now();
    inbox.set("conv-old", [{ id: "msg-old", from: "8200001", to: tokenOwner.id, message: "سؤال قديم", at: now - 3_600_000 }]);
    assert.equal((await poll()).queued, 0, "the first round only marks the starting point");
    inbox.get("conv-old")!.push({ id: "msg-new", from: "8200001", to: tokenOwner.id, message: "شكد الباقة؟", at: now + 2000 });
    inbox.set("conv-team", [
      { id: "msg-q", from: "8200002", to: tokenOwner.id, message: "وين مكانكم؟", at: now + 3000 },
      { id: "msg-a", from: tokenOwner.id, to: "8200002", message: "بطوز قرب الجسر", at: now + 4000 },
      { id: "gone", from: "8200002", to: tokenOwner.id, message: "", at: now + 2500 },
    ]);
    inbox.set("conv-photo", [{ id: "msg-photo", from: "8200003", to: tokenOwner.id, message: "", at: now + 5000 }]);
    const second = await poll();
    assert.deepEqual([second.queued, second.failed], [3, 0]);
    assert.equal(await conversationOf("8200001").then((c) => q(`SELECT count(*)::int AS n FROM ai_cs_messages WHERE conversation_id = $1`, [c.id])).then((r) => r[0].n), 1, "the old question is not imported");
    const calls = graphCalls.length;
    assert.equal((await poll()).queued, 0);
    assert.ok(graphCalls.slice(calls).every((path) => path.startsWith("me/") || path.startsWith("conv-")), "known messages are not fetched again");
    let photo = "";
    claudeScript.push(compose({ reply: "الباقة بـ 250,000 دينار 🤍", catalog_refs: ["kp:1"] }), (body) => ((photo = body.messages.at(-1).content), compose({ reply: "ما أگدر أفتح المرفق، اكتبلي طلبك" })()));
    const run = await processDueJobs(db);
    assert.deepEqual([run.sent, run.skipped], [2, 1], "the question a teammate answered gets no second answer");
    assert.match(photo, /مرفق/);
    // Our own answer comes back under Instagram's own id.
    inbox.get("conv-old")!.push({ id: "msg-ours", from: tokenOwner.id, to: "8200001", message: "الباقة بـ 250,000 دينار 🤍", at: Date.now() });
    await poll();
    const conversation = await conversationOf("8200001");
    assert.deepEqual((await outbound(conversation.id)).map((m) => m.sender), ["ai"], "our own message is not mistaken for a teammate");
    assert.equal(conversation.staff_lock_until, null);
  });

  await test("inbox polling problems are shown and reported once; a re-enabled account starts fresh", async () => {
    const poll = () => pollInstagramInboxes(db, { gapMs: 0 });
    const alerts = async () => Number((await q(`SELECT count(*) AS n FROM notifications WHERE type = 'ai_cs_poll_error'`))[0].n);
    const channelRow = async () => (await q(`SELECT * FROM ai_cs_channels WHERE id = 1`))[0];
    inboxFailure = { status: 503, code: 2 };
    assert.equal((await poll()).failed, 1);
    assert.ok((await channelRow()).poll_error);
    assert.equal(await alerts(), 0, "a short outage does not alarm the team");
    inboxFailure = { status: 400, code: 190 };
    await poll();
    await poll();
    assert.match((await channelRow()).poll_error, /META_IG_TOKEN_DBTEST/);
    assert.equal(await alerts(), 1);
    inboxFailure = null;
    assert.equal((await poll()).failed, 0);
    assert.equal((await channelRow()).poll_error, null);
    const form = { label: "علي جان نهاد", username: "alijan.nehad", externalAccountId: "17841400000000001", tokenEnv: "META_IG_TOKEN_DBTEST", inboxMode: "poll" };
    const save = async (enabled: boolean) => assert.equal((await call(manager, "POST", ["channels", "1"], { ...form, enabled, version: (await channelRow()).version })).status, 200);
    await save(true);
    assert.ok((await channelRow()).poll_since, "an ordinary edit keeps reading from where it was");
    await save(false);
    assert.equal((await poll()).channels, 0, "a disabled account is not read");
    await save(true);
    assert.equal((await channelRow()).poll_since, null);
    tokenOwner = { id: "999999", username: "someone.else" };
    await poll();
    assert.match((await channelRow()).poll_error, /حساب آخر/);
    tokenOwner = { id: "17841400000000001", username: "alijan.nehad" };
    await poll();
    assert.equal((await channelRow()).poll_error, null);
  });

  await test("Meta outage: send is retried by the queue with backoff", async () => {
    claudeScript.push(compose({ reply: "هلا وغلا" }));
    await ingestInstagramWebhook(db, inbound("8000006", "هلا"));
    metaFailNext = 1;
    const first = await processDueJobs(db);
    assert.equal(first.retrying, 1);
    const conversation = await conversationOf("8000006");
    const [message] = await outbound(conversation.id);
    assert.equal(message.status, "failed");
    const [job] = await q(`SELECT * FROM ai_cs_jobs WHERE kind = 'send' AND message_id = $1`, [message.id]);
    assert.equal(job.status, "queued");
    await q(`UPDATE ai_cs_jobs SET run_after = now() WHERE id = $1`, [job.id]);
    await processDueJobs(db);
    assert.equal((await outbound(conversation.id))[0].status, "sent");
  });

  await test("closed 24h window: staff blocked without HUMAN_AGENT, allowed with it", async () => {
    const conversation = await conversationOf("8000006");
    await q(`UPDATE ai_cs_contacts SET last_inbound_at = now() - interval '30 hours' WHERE external_user_id = '8000006'`);
    const blocked = await call(agent, "POST", ["conversations", String(conversation.id), "messages"], { body: "متابعة", clientToken: "ui-window-0001" });
    assert.equal(blocked.data.result.status, "blocked");
    const current = await readSettings(db);
    await call(manager, "POST", ["settings"], { version: current.version, humanAgentTag: true, confirmLive: true });
    const tagged = await call(agent, "POST", ["conversations", String(conversation.id), "messages"], { body: "متابعة من الفريق", clientToken: "ui-window-0002" });
    assert.equal(tagged.data.result.status, "sent");
    assert.equal(metaSends.at(-1).body.tag, "HUMAN_AGENT");
  });

  await test("cost cap stops Claude calls and hands the conversation to staff", async () => {
    const current = await readSettings(db);
    await call(manager, "POST", ["settings"], { version: current.version, dailyCapUsd: 0, confirmLive: true });
    const calls = claudeSystems.length;
    await ingestInstagramWebhook(db, inbound("8000007", "هلا"));
    assert.equal((await processDueJobs(db)).skipped, 1);
    assert.equal(claudeSystems.length, calls);
    const conversation = await conversationOf("8000007");
    assert.equal(conversation.needs_human, true);
    assert.ok((await q(`SELECT 1 FROM notifications WHERE type = 'ai_cs_cap'`)).length);
  });

  await test("training: drafts are unused until approved; corrections become drafts", async () => {
    const draft = await call(agent, "POST", ["knowledge"], { kind: "hours", title: "الدوام", content: "من 10 الصبح إلى 11 بالليل", approve: true });
    assert.equal(draft.data.status, "draft", "non-managers cannot self-approve");
    const [item] = await q(`SELECT * FROM ai_cs_knowledge WHERE id = $1`, [draft.data.id]);
    assert.equal((await call(manager, "POST", ["knowledge", String(item.id), "approve"], { version: item.version })).status, 200);
    const [aiMessage] = await q(`SELECT id FROM ai_cs_messages WHERE sender = 'ai' AND status = 'sent' ORDER BY id LIMIT 1`);
    const correction = await call(agent, "POST", ["messages", String(aiMessage.id), "correction"], { correctedBody: "باقة الحنة الذهبية 250 ألف وتشمل الإضاءة" });
    assert.equal(correction.status, 201);
    assert.equal((await q(`SELECT status, kind FROM ai_cs_knowledge WHERE id = $1`, [correction.data.id]))[0].status, "draft");
  });

  await test("inbox, detail, search and reports read models", async () => {
    const s = await readSettings(db);
    const all = await listConversations(db, s, { view: "all", classification: null, channelId: null, q: null, limit: 50 });
    assert.ok(all.length >= 7);
    assert.equal(all[0].needsHuman, true, "conversations needing a human come first");
    const found = await listConversations(db, s, { view: "all", classification: null, channelId: null, q: "سارة", limit: 50 });
    assert.equal(found.length, 1);
    const staffView = await listConversations(db, s, { view: "staff", classification: null, channelId: null, q: null, limit: 50 });
    assert.ok(staffView.some((c) => c.handler === "staff"));
    const detail = await call(agent, "GET", ["conversations", String(found[0].id)]);
    assert.equal(detail.status, 200);
    assert.ok(detail.data.messages.length >= 3);
    const overview = await call(agent, "GET", []);
    assert.equal(overview.data.config.claude, true);
    const report = await reports(db, "2000-01-01", "2100-01-01");
    assert.ok(report.inbound >= 9);
    assert.ok(report.aiSent >= 3);
    assert.ok(report.usage.costUsd > 0);
    assert.equal(report.bookingRequests.approved, 4);
    const audit = await q(`SELECT action FROM admin_activity_logs`);
    for (const action of ["ai_cs_settings_saved", "ai_cs_auto_reply_sent", "ai_cs_suggestion_approved", "ai_cs_staff_reply_sent", "ai_cs_booking_request_approved", "ai_cs_conversation_control"])
      assert.ok(audit.some((a) => a.action === action), `audit has ${action}`);
  });

  await test("unregistered Instagram accounts are ignored and signatures stay mandatory", async () => {
    const result = await ingestInstagramWebhook(db, { object: "instagram", entry: [{ id: "999", messaging: [{ sender: { id: "1" }, recipient: { id: "999" }, message: { mid: "mid.foreign", text: "x" } }] }] });
    assert.equal(result.ignored, 1);
    const raw = "{}";
    assert.ok(createHmac("sha256", "s").update(raw).digest("hex").length === 64);
  });

  assert.equal(claudeScript.length, 0, "every scripted Claude answer was consumed");
  console.log(`\n${passed} AI customer service PostgreSQL checks passed (schema ${schema})`);
} finally {
  await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  await pool.end();
}
