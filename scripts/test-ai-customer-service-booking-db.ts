/**
 * AJN AI customer service — a customer's "yes" on Instagram becomes a real
 * booking with its real invoice. Runs the installed code path (poll → Claude →
 * api.ts booking transaction → invoice API) on a disposable, fully migrated
 * database next to TEST_DATABASE_URL. Claude and Meta are local fakes and any
 * other network call fails the test. Without an isolated database: SKIPPED.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { NextRequest } from "next/server";
import pg from "pg";
import { bookingEventTypeLabel } from "../src/lib/booking-event-types";
// @ts-expect-error shared fail-closed JavaScript database guard
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

let url: string;
try {
  url = assertSafeTestDatabase(process.env).url;
} catch (cause) {
  if (process.env.TEST_DATABASE_URL || process.argv.includes("--strict")) throw cause;
  console.log("SKIPPED AI customer service real booking: no isolated TEST database (not PASS)");
  process.exit(0);
}

const database = `ajn_ai_cs_test_${randomBytes(6).toString("hex")}`;
const target = new URL(url);
target.pathname = `/${database}`;
const maintenance = new pg.Pool({ connectionString: url, max: 1 });
await maintenance.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
const pool = new pg.Pool({ connectionString: target.toString(), max: 2 });
const rows = async (text: string, values: unknown[] = []) => (await pool.query(text, values)).rows;

const account = "17841400000000001";
const customer = "7000001";
const inbox: Array<{ id: string; from: string; text: string; at: number }> = [];
const answers: Array<Record<string, unknown>> = [];
const sent: string[] = [];
const strayCalls: string[] = [];
let failed = true;

globalThis.fetch = (async (input: any, init: any = {}) => {
  const address = new URL(String(input?.url ?? input));
  if (address.hostname === "api.anthropic.com") {
    const answer = answers.shift();
    assert.ok(answer, "unexpected Claude call");
    const text = JSON.stringify({ language: "ar", classification: "booking_interest", needs_human: false, lead: {}, catalog_refs: [], gallery_refs: [], wants_booking_request: true, summary: "حجز حنة", ...answer });
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1000, output_tokens: 100 } });
  }
  if (address.hostname === "graph.instagram.com") {
    const path = address.pathname.split("/").slice(2).join("/");
    if (init.method === "POST") {
      sent.push(JSON.parse(init.body).message.text);
      return Response.json({ message_id: `out-${sent.length}` });
    }
    const time = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, "+0000");
    if (path === "me") return Response.json({ user_id: account, username: "alijan.nehad" });
    if (path === "me/conversations") return Response.json({ data: inbox.length ? [{ id: "conv", updated_time: time(Math.max(...inbox.map((m) => m.at))) }] : [] });
    if (path === "conv") return Response.json({ messages: { data: inbox.map((m) => ({ id: m.id, created_time: time(m.at) })) } });
    const message = inbox.find((m) => m.id === path);
    if (message) return Response.json({ id: message.id, created_time: time(message.at), from: { id: message.from }, to: { data: [{ id: account }] }, message: message.text });
    return Response.json({ name: "زبونة", username: "test.customer" });
  }
  strayCalls.push(address.hostname);
  throw new Error(`unexpected network call to ${address.hostname}`);
}) as typeof fetch;

try {
  await pool.query("DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
  await pool.query("DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
  await pool.query("DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
  for (const name of readdirSync("lib/db/migrations").filter((file) => /^\d+.*\.sql$/.test(file)).sort((a, b) => a.localeCompare(b, "en")))
    await pool.query(readFileSync(`lib/db/migrations/${name}`, "utf8")).catch((cause) => {
      throw new Error(`Migration ${name} failed`, { cause });
    });

  for (const key of Object.keys(process.env)) if (/TELEGRAM|WHATSAPP|TWILIO|SMTP|VAPID|APP_BASE_URL|SUPABASE/.test(key)) delete process.env[key];
  Object.assign(process.env, { DATABASE_URL: target.toString(), CRON_SECRET: "cron-test", ANTHROPIC_API_KEY: "test", META_IG_GRAPH_VERSION: "v27.0", META_IG_TOKEN_DBTEST: "test" });

  const [staff] = await rows("INSERT INTO staff (username, full_name, password_hash, role) VALUES ('ai-cs-test', 'مدير الاختبار', 'x', 'admin') RETURNING id");
  await pool.query("INSERT INTO services (name, name_ar, description, description_ar, type) SELECT 'Kosha', 'كوشات', '', '', 'kosha' WHERE NOT EXISTS (SELECT 1 FROM services WHERE type = 'kosha' AND is_active)");
  const [pack] = await rows("INSERT INTO kosha_packages (name, slug, price) VALUES ('باقة حنة الاختبار', 'ai-cs-test-henna', 250000) RETURNING id");
  const [category] = await rows("INSERT INTO categories (name, name_ar, slug) VALUES ('Favours', 'توزيعات', 'ai-cs-test-favours') RETURNING id");
  const [gift] = await rows("INSERT INTO products (name, name_ar, price, stock, category_id) VALUES ('Henna favours', 'توزيعات حنة الاختبار', 15000, 100, $1) RETURNING id, stock", [category.id]);
  await pool.query("INSERT INTO ai_cs_channels (label, username, external_account_id, token_env, enabled) VALUES ('علي جان نهاد', 'alijan.nehad', $1, 'META_IG_TOKEN_DBTEST', true)", [account]);
  await pool.query("UPDATE ai_cs_settings SET ai_enabled = true, default_mode = 'auto', test_mode = false, auto_booking = true, catalog_category_ids = $1::jsonb", [JSON.stringify([category.id])]);

  const api = await import("../src/server/api");
  const cron = await import("../app/api/cron/ai-customer-service/route");
  const round = async () => {
    const response = await cron.GET(new NextRequest("http://127.0.0.1:3000/api/cron/ai-customer-service", { headers: { authorization: "Bearer cron-test" } }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const { token } = await api.createSession(Number(staff.id));
  const get = async (path: string) => {
    const address = new URL(`http://127.0.0.1:3000/api/${path}`);
    return api.handleApi(new NextRequest(address, { headers: { authorization: `Bearer ${token}` } }), address.pathname.split("/").slice(2));
  };

  await round();
  const say = async (text: string, answer: Record<string, unknown>) => {
    inbox.push({ id: `in-${inbox.length + 1}`, from: customer, text, at: Date.now() + 1000 });
    answers.push(answer);
    return round();
  };
  const eventDate = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  const wanted = { requested_date: eventDate, booking_items: [{ ref: `kp:${pack.id}`, quantity: 1 }, { ref: `p:${gift.id}`, quantity: 2 }] };
  await say("أريد باقة الحنة مع التوزيعات", {
    ...wanted,
    reply: `ملخص طلبج: باقة حنة الاختبار 250,000 دينار وتوزيعات عدد 2 بـ 30,000 دينار، المجموع 280,000 دينار، يوم ${eventDate}. أسجّل الطلب؟`,
    booking_confirmed: false,
    lead: { customer_name: "سارة أحمد", phone: "07701234567", event_type: "henna", event_date: eventDate, event_location: "قاعة طوز" },
  });
  assert.equal((await rows("SELECT id FROM service_orders")).length, 0, "a summary alone books nothing");
  console.log("PASS  polled question answered; nothing booked before the customer agrees");

  const agreed = await say("اي سجليها", { ...wanted, booking_confirmed: true, reply: "سجلت طلبج المبدئي والإدارة راح تأكده وياج 🤍" });
  assert.equal(agreed.inbox.failed, 0);
  const orders = await rows("SELECT * FROM service_orders");
  assert.equal(orders.length, 1, JSON.stringify({ agreed, requests: await rows("SELECT status, customer_confirmed, booking_error FROM ai_cs_booking_requests"), jobs: await rows("SELECT kind, status, last_error FROM ai_cs_jobs"), messages: await rows("SELECT direction, status, body, hold_reason FROM ai_cs_messages ORDER BY id") }, null, 1));
  const [order] = orders;
  assert.deepEqual([order.status, Number(order.total_amount), Number(order.deposit_amount), Number(order.remaining_amount)], ["pending", 280000, 0, 280000]);
  assert.equal(order.phone, "9647701234567");
  assert.equal(order.event_date.slice(0, 10), eventDate);
  assert.equal(order.custom_fields.eventType, bookingEventTypeLabel("henna"), "the booking centre stores its own canonical name");
  assert.ok(order.tracking_code);
  assert.equal(Number((await rows("SELECT stock FROM products WHERE id = $1", [gift.id]))[0].stock), Number(gift.stock), "no stock moves before management confirms");
  assert.equal(Number((await rows("SELECT count(*) AS n FROM financial_transactions"))[0].n), 0, "no money is recorded");
  const [request] = await rows("SELECT * FROM ai_cs_booking_requests");
  assert.deepEqual([request.status, Number(request.booking_id), request.auto_booked], ["approved", order.id, true]);
  assert.equal(sent.length, 3);
  assert.match(sent[2], /280,000/);
  console.log("PASS  agreement creates one pending booking through the booking centre's own transaction and sends the receipt");

  const invoice = await get(`admin/invoices/${order.id}?type=booking`);
  assert.equal(invoice.status, 200);
  const invoiceText = JSON.stringify(await invoice.json());
  for (const part of ["سارة أحمد", "باقة حنة الاختبار", "توزيعات حنة الاختبار", "280000"]) assert.ok(invoiceText.includes(part), `invoice shows ${part}`);
  const bookings = await get("admin/service-orders");
  assert.equal(bookings.status, 200);
  assert.ok(JSON.stringify(await bookings.json()).includes(order.tracking_code), "the booking is listed in the booking centre");
  const list = await get("admin/ai-customer-service/booking-requests?status=approved");
  const listed = (await list.json()).items[0];
  assert.ok(sent[2].includes(listed.bookingNumber), "customer and staff see the same booking number");
  console.log("PASS  the invoice and the booking open for staff with the customer, lines and total");

  await say("اي تمام", { ...wanted, booking_confirmed: true, reply: "طلبج مسجل والإدارة راح تتواصل وياج" });
  assert.equal((await rows("SELECT id FROM service_orders")).length, 1);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(strayCalls, [], "nothing else was contacted");
  console.log("PASS  a repeated agreement never books twice and nothing else leaves the machine");
  assert.equal(answers.length, 0);
  failed = false;
} finally {
  await pool.end();
  await (globalThis as any).__ajnPool?.end?.().catch(() => undefined);
  await maintenance.query(`DROP DATABASE "${database}" WITH (FORCE)`);
  await maintenance.end();
}
if (!failed) {
  console.log("\n4 AI customer service real booking checks passed");
  process.exit(0);
}
