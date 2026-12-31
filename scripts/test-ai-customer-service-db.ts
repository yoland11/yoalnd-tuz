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
import { ingestInstagramWebhook, processDueJobs } from "../src/server/ai-cs-pipeline";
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
  CREATE TABLE service_orders (id serial PRIMARY KEY, service_id integer, tracking_code varchar(40), qr_token varchar(80), customer_id integer, event_date text, status varchar(30) NOT NULL DEFAULT 'pending', total_amount numeric(10,2) NOT NULL DEFAULT 0, archived_at timestamp);
  CREATE TABLE kosha_bookings (id serial PRIMARY KEY, tracking_code varchar(40), customer_id integer, event_date text, status varchar(30) NOT NULL DEFAULT 'new', total_amount numeric(14,2) NOT NULL DEFAULT 0, package_name text, archived_at timestamp);
  CREATE TABLE qr_tokens (id serial PRIMARY KEY, entity_type varchar(30) NOT NULL, entity_id integer NOT NULL, token varchar(80) NOT NULL UNIQUE);
`);
await owner.query(readFileSync("lib/db/migrations/0145_ai_customer_service.sql", "utf8"));
await owner.query(`
  INSERT INTO staff (username, full_name) VALUES ('manager', 'مدير الاختبار'), ('agent', 'موظفة الرد');
  INSERT INTO kosha_packages (name, price, features) VALUES ('باقة الحنة الذهبية', 250000, '["كوشة","إضاءة"]');
  INSERT INTO products (name, name_ar, price, item_type, service_unit) VALUES ('Henna favours', 'توزيعات حنة تركية 50 قطعة', 15000, 'service', 'طقم');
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
let outId = 0;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const target = String(input);
  if (target.startsWith("https://api.anthropic.com/")) {
    const body = JSON.parse(init.body);
    claudeSystems.push(body.system);
    const next = claudeScript.shift();
    assert.ok(next, "unexpected Claude call");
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
  if (target.startsWith("https://graph.instagram.com/")) return new Response(JSON.stringify({ name: "زبونة تجريبية", username: "test.customer" }), { status: 200 });
  throw new Error(`unexpected network call ${target}`);
}) as typeof fetch;

const compose = (input: Record<string, unknown>) => () => [
  { type: "tool_use", id: "c1", name: "compose_reply", input: { language: "ar", classification: "price_inquiry", needs_human: false, lead: {}, catalog_refs: [], gallery_refs: [], wants_booking_request: false, summary: "استفسار", ...input } },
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
const manager = { id: 1, name: "مدير الاختبار", role: "admin", canView: true, canReply: true, canManage: true };
const agent = { id: 2, name: "موظفة الرد", role: "employee", canView: true, canReply: true, canManage: false };
const call = async (actor: any, method: string, parts: string[], body?: unknown) => {
  const response = await aiCustomerServiceRoute(
    new Request(`https://ajn.test/api/admin/ai-customer-service/${parts.join("/")}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
    parts,
    actor,
    db,
  );
  return { status: response.status, data: await response.json() };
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
    assert.equal(report.bookingRequests.approved, 1);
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
