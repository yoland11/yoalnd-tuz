/**
 * AJN AI customer service — pure contract tests (no database, no network).
 * Run: pnpm run test:ai-customer-service
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  capExceeded,
  costUsd,
  decideAiAction,
  effectiveMode,
  extractPriceMentions,
  guardReply,
  mergeLead,
  messagingWindow,
} from "../src/lib/ai-customer-service";
import { buildSendBody, parseInstagramWebhook, sendEndpoint, sendInstagramMessage, verifyMetaSignature, MetaInstagramError } from "../src/server/ai-cs-meta";
import { composeWithClaude, parseComposedReply, toClaudeMessages } from "../src/server/ai-cs-claude";
import { bannedPhrases, buildSystemPrompt, discountsAllowed, DEFAULT_PERSONA } from "../src/server/ai-cs-prompt";
import { aiCustomerServiceRoute } from "../src/server/ai-cs-route";
import { isDestructiveMigrationSql } from "./lib/migration-safety.mjs";

let passed = 0;
async function test(name: string, run: () => void | Promise<void>) {
  await run();
  passed++;
  console.log(`PASS  ${name}`);
}

const now = new Date("2026-12-31T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

await test("webhook parser keeps customer messages and echoes, ignores reads and malformed items", () => {
  const events = parseInstagramWebhook({
    object: "instagram",
    entry: [
      {
        id: "17841400000000000",
        time: 1,
        messaging: [
          { sender: { id: "555" }, recipient: { id: "17841400000000000" }, timestamp: 1767182400000, message: { mid: "m1", text: "شكد سعر الكوشة؟" } },
          { sender: { id: "17841400000000000" }, recipient: { id: "555" }, timestamp: 1767182401000, message: { mid: "m2", text: "هلا", is_echo: true } },
          { sender: { id: "555" }, recipient: { id: "17841400000000000" }, read: { mid: "m1" } },
          { sender: { id: "555" }, recipient: { id: "17841400000000000" }, message: { text: "no mid" } },
          { sender: { id: "555" }, recipient: { id: "17841400000000000" }, message: { mid: "m3", attachments: [{ type: "image", payload: { url: "https://cdn.example/a.jpg" } }, { type: "image", payload: { url: "http://insecure" } }] } },
          { sender: { id: "555" }, recipient: { id: "17841400000000000" }, message: { mid: "m4", is_deleted: true } },
        ],
      },
    ],
  });
  assert.equal(events.length, 3);
  assert.deepEqual(events.map((e) => [e.messageId, e.customerId, e.isEcho]), [["m1", "555", false], ["m2", "555", true], ["m3", "555", false]]);
  assert.equal(events[0].eventKey, "ig:m1");
  assert.equal(events[2].attachments.length, 1, "only https attachments are kept");
  assert.deepEqual(parseInstagramWebhook({ object: "whatsapp_business_account", entry: [] }), []);
  assert.deepEqual(parseInstagramWebhook(null), []);
});

await test("Meta signature is verified against the raw body with the app secret", () => {
  const raw = JSON.stringify({ object: "instagram", entry: [] });
  const good = "sha256=" + createHmac("sha256", "secret").update(raw).digest("hex");
  assert.equal(verifyMetaSignature(raw, good, "secret"), true);
  assert.equal(verifyMetaSignature(raw + " ", good, "secret"), false);
  assert.equal(verifyMetaSignature(raw, good, "other"), false);
  assert.equal(verifyMetaSignature(raw, null, "secret"), false);
  assert.equal(verifyMetaSignature(raw, good, undefined), false);
});

const baseSettings = { aiEnabled: true, defaultMode: "auto" as const, testMode: false, testContactIds: [] as string[] };
const baseConversation = { modeOverride: null, aiPaused: false, handler: "ai" as const, needsHuman: false, staffLockUntil: null };
const channel = { enabled: true, modeOverride: null };

await test("operating modes: conversation overrides channel overrides global; disabled AI is manual", () => {
  assert.equal(effectiveMode({ aiEnabled: true, defaultMode: "assist" }, { modeOverride: "auto" }, { modeOverride: null }), "auto");
  assert.equal(effectiveMode({ aiEnabled: true, defaultMode: "assist" }, { modeOverride: "auto" }, { modeOverride: "manual" }), "manual");
  assert.equal(effectiveMode({ aiEnabled: false, defaultMode: "auto" }, null, null), "manual");
});

await test("AI decision matrix keeps a human in control and prevents double replies", () => {
  const decide = (over: Partial<Parameters<typeof decideAiAction>[0]>) =>
    decideAiAction({ settings: baseSettings, channel, conversation: baseConversation, contactExternalId: "1", windowOpen: true, now, ...over });
  assert.deepEqual(decide({}), { action: "send" });
  assert.equal(decide({ settings: { ...baseSettings, aiEnabled: false } }).action, "none");
  assert.equal(decide({ channel: { enabled: false, modeOverride: null } }).action, "none");
  assert.equal(decide({ conversation: { ...baseConversation, aiPaused: true } }).action, "none");
  assert.equal(decide({ conversation: { ...baseConversation, modeOverride: "manual" } }).action, "none");
  assert.equal(decide({ capExceeded: true }).action, "none");
  assert.equal(decide({ conversation: { ...baseConversation, handler: "staff" } }).action, "suggest");
  assert.equal(decide({ conversation: { ...baseConversation, staffLockUntil: new Date(now.getTime() + 60_000) } }).action, "suggest");
  assert.equal(decide({ conversation: { ...baseConversation, staffLockUntil: new Date(now.getTime() - 60_000) } }).action, "send");
  assert.equal(decide({ conversation: { ...baseConversation, needsHuman: true } }).action, "suggest");
  assert.equal(decide({ windowOpen: false }).action, "suggest");
  assert.equal(decide({ settings: { ...baseSettings, defaultMode: "assist" } }).action, "suggest");
  assert.equal(decide({ settings: { ...baseSettings, testMode: true, testContactIds: ["2"] } }).action, "suggest", "test mode only auto-replies to test accounts");
  assert.equal(decide({ settings: { ...baseSettings, testMode: true, testContactIds: ["1"] } }).action, "send");
});

await test("Meta messaging window: 24h for everyone, 7 days only for humans with HUMAN_AGENT", () => {
  assert.deepEqual(messagingWindow(hoursAgo(2), "ai", false, now), { allowed: true, tag: null });
  assert.equal(messagingWindow(hoursAgo(25), "ai", true, now).allowed, false, "the assistant never uses the human agent tag");
  assert.equal(messagingWindow(hoursAgo(25), "staff", false, now).allowed, false);
  assert.deepEqual(messagingWindow(hoursAgo(25), "staff", true, now), { allowed: true, tag: "HUMAN_AGENT" });
  assert.equal(messagingWindow(hoursAgo(24 * 8), "staff", true, now).allowed, false);
  assert.equal(messagingWindow(null, "staff", true, now).allowed, false, "businesses cannot start Instagram conversations");
});

await test("cost and daily/monthly caps", () => {
  assert.equal(costUsd(1_000_000, 0, 3, 15), 3);
  assert.equal(costUsd(2000, 500, 3, 15), 0.0135);
  assert.equal(capExceeded({ today: 1, month: 10 }, { dailyCapUsd: 5, monthlyCapUsd: 60 }), false);
  assert.equal(capExceeded({ today: 5, month: 10 }, { dailyCapUsd: 5, monthlyCapUsd: 60 }), "daily");
  assert.equal(capExceeded({ today: 1, month: 60 }, { dailyCapUsd: 5, monthlyCapUsd: 60 }), "monthly");
});

await test("price extraction understands Iraqi formats and ignores phones and years", () => {
  assert.deepEqual(extractPriceMentions("الكوشة بـ 250,000 دينار"), [250000]);
  assert.deepEqual(extractPriceMentions("سعرها ٥٠ ألف"), [50000]);
  assert.deepEqual(extractPriceMentions("السعر 1.5 مليون"), [1500000]);
  assert.deepEqual(extractPriceMentions("50 قطعة بـ15 ألف"), [15000]);
  assert.deepEqual(extractPriceMentions("رقمنا 07701234567 والحفلة 2026"), []);
  assert.deepEqual(extractPriceMentions("الباقة 300 الف دينار والتصوير 150 الف"), [300000, 150000]);
});

await test("reply guard holds invented prices, discounts, confirmations, banned phrases and human claims", () => {
  const input = { catalogPrices: [250000, 15000], bannedPhrases: ["أرخص من الكل"], discountsAllowed: false };
  assert.deepEqual(guardReply("هلا بيك 🤍 الكوشة بـ 250,000 دينار", input), []);
  assert.match(guardReply("الكوشة بـ 99 ألف", input).join(), /سعر غير موجود/);
  assert.match(guardReply("نسويلك خصم 10%", input).join(), /خصم/);
  assert.equal(guardReply("نسويلك خصم 10%", { ...input, discountsAllowed: true }).length, 0);
  assert.match(guardReply("تم تأكيد حجزك ليوم الجمعة", input).join(), /التأكيد النهائي/);
  assert.match(guardReply("إحنا أرخص من الكل", input).join(), /ممنوعة/);
  assert.match(guardReply("آني موظف بشري", input).join(), /بشري/);
  assert.match(guardReply("  ", input).join(), /فارغ/);
});

await test("lead merging never erases earlier answers and never accepts invented dates", () => {
  const first = mergeLead(null, { customerName: "زهراء", eventDate: "2027-02-14", services: ["كوشة"] });
  const second = mergeLead(first, { customerName: null, eventDate: "14/2", budgetIqd: 500000, services: ["تصوير", "كوشة"] });
  assert.equal(second.customerName, "زهراء");
  assert.equal(second.eventDate, "2027-02-14");
  assert.equal(second.budgetIqd, 500000);
  assert.deepEqual(second.services, ["كوشة", "تصوير"]);
});

await test("system prompt carries live catalog prices, approved knowledge and the hard rules", () => {
  const knowledge = [
    { id: 1, kind: "hours", title: "الدوام", question: null, content: "من 10 الصبح لـ 10 بالليل" },
    { id: 2, kind: "banned_phrase", title: "ممنوع", question: null, content: "أرخص من الكل" },
    { id: 3, kind: "faq", title: "التوصيل", question: "توصلون لكركوك؟", content: "إي نوصل" },
    { id: 4, kind: "pricing_policy", title: "الخصومات", question: null, content: "لا يوجد خصم إلا بموافقة المدير" },
  ];
  const prompt = buildSystemPrompt({
    knowledge,
    catalog: [{ ref: "kp:1", group: "باقات الكوشات", name: "باقة الحنة", priceIqd: 250000, description: "" }, { ref: "s:2", group: "أقسام الخدمات", name: "التصوير", priceIqd: null, description: "" }],
    gallery: [{ ref: "g:9", title: "كوشة حنة", category: "kosha", url: "https://x/y.jpg" }],
    channel: { label: "علي جان نهاد", username: "alijan.nehad", brandNote: "" },
    lead: null,
    introduced: false,
    today: "2026-12-31",
    maxImages: 3,
  });
  assert.ok(prompt.startsWith(DEFAULT_PERSONA.slice(0, 20)), "default Iraqi persona when none approved");
  assert.match(prompt, /\[kp:1\] باقة الحنة — 250,000 د\.ع/);
  assert.match(prompt, /التصوير — السعر يحدده الفريق/);
  assert.match(prompt, /ابدأ بتعريف لطيف/);
  assert.match(prompt, /توصلون لكركوك/);
  assert.match(prompt, /لا تؤكد أي حجز نهائياً/);
  assert.deepEqual(bannedPhrases(knowledge as any), ["أرخص من الكل"]);
  assert.equal(discountsAllowed(knowledge as any), false);
  assert.match(buildSystemPrompt({ knowledge: [], catalog: [], gallery: [], channel: { label: "x", username: null, brandNote: "" }, lead: null, introduced: true, today: "2026-12-31", maxImages: 0 }), /لا تكرر التعريف/);
});

await test("Claude history alternates roles and structured output is sanitised", () => {
  const messages = toClaudeMessages([
    { role: "business", text: "رسالة قديمة" },
    { role: "customer", text: "هلا" },
    { role: "customer", text: "شكد السعر؟" },
    { role: "business", text: "أهلين" },
    { role: "customer", text: "" },
  ]);
  assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "user"]);
  assert.equal(messages[0].content, "هلا\nشكد السعر؟");
  const parsed = parseComposedReply({ reply: " هلا ", language: "xx", classification: "nonsense", needs_human: "yes", lead: { event_date: "next friday", budget_iqd: "500" }, catalog_refs: ["kp:1", 5], gallery_refs: [], wants_booking_request: true, summary: "" });
  assert.equal(parsed.reply, "هلا");
  assert.equal(parsed.language, "ar");
  assert.equal(parsed.classification, "new_customer");
  assert.equal(parsed.needsHuman, false);
  assert.equal(parsed.lead.eventDate, null);
  assert.equal(parsed.lead.budgetIqd, null);
  assert.deepEqual(parsed.catalogRefs, ["kp:1"]);
});

await test("Claude tool loop: availability lookup then compose_reply, usage summed", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  const calls: any[] = [];
  const fake = (async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const content =
      calls.length === 1
        ? [{ type: "tool_use", id: "t1", name: "check_availability", input: { date: "2027-02-14" } }]
        : [{ type: "tool_use", id: "t2", name: "compose_reply", input: { reply: "التاريخ يبين متاح مبدئياً", language: "ar", classification: "booking_interest", needs_human: false, lead: {}, catalog_refs: [], gallery_refs: [], wants_booking_request: false, summary: "يسأل عن 14 شباط" } }];
    return new Response(JSON.stringify({ content, usage: { input_tokens: 100, output_tokens: 20 } }), { status: 200 });
  }) as unknown as typeof fetch;
  const looked: string[] = [];
  const result = await composeWithClaude({
    model: "claude-test",
    system: "s",
    history: [{ role: "customer", text: "عندكم 14/2/2027؟" }],
    availability: async (date) => {
      looked.push(date);
      return { status: "no_bookings_yet" };
    },
    fetcher: fake,
  });
  assert.deepEqual(looked, ["2027-02-14"]);
  assert.equal(result.reply.classification, "booking_interest");
  assert.deepEqual(result.usage, { inputTokens: 200, outputTokens: 40 });
  assert.equal(calls[0].tool_choice.type, "any");
  assert.equal(calls[1].messages.at(-1).content[0].type, "tool_result");
  assert.equal(calls[0].headers, undefined);
});

await test("Instagram send: endpoints, HUMAN_AGENT tag, token from env only, window errors", async () => {
  process.env.META_IG_GRAPH_VERSION = "v23.0";
  const ig = { apiHost: "instagram" as const, externalAccountId: "1784", pageId: null, tokenEnv: "META_IG_TOKEN_UNIT" };
  assert.equal(sendEndpoint(ig, "v23.0"), "https://graph.instagram.com/v23.0/1784/messages");
  assert.equal(sendEndpoint({ ...ig, apiHost: "facebook", pageId: "99" }, "v23.0"), "https://graph.facebook.com/v23.0/99/messages");
  assert.deepEqual(buildSendBody("555", { kind: "text", text: "هلا" }, "HUMAN_AGENT"), { recipient: { id: "555" }, message: { text: "هلا" }, messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" });
  await assert.rejects(sendInstagramMessage(ig, "555", { kind: "text", text: "x" }, null, (async () => new Response("{}")) as any), (e: any) => e instanceof MetaInstagramError && e.code === "META_IG_TOKEN_MISSING");
  process.env.META_IG_TOKEN_UNIT = "tok";
  let auth = "";
  const sent = await sendInstagramMessage(ig, "555", { kind: "text", text: "x" }, null, (async (_u: string, init: any) => {
    auth = init.headers.Authorization;
    return new Response(JSON.stringify({ recipient_id: "555", message_id: "mid.out" }), { status: 200 });
  }) as any);
  assert.equal(sent.messageId, "mid.out");
  assert.equal(auth, "Bearer tok");
  await assert.rejects(
    sendInstagramMessage(ig, "555", { kind: "text", text: "x" }, null, (async () => new Response(JSON.stringify({ error: { code: 10, error_subcode: 2018278 } }), { status: 400 })) as any),
    (e: any) => e.code === "META_IG_WINDOW_CLOSED" && e.retryable === false,
  );
  await assert.rejects(
    sendInstagramMessage(ig, "555", { kind: "text", text: "x" }, null, (async () => new Response("{}", { status: 503 })) as any),
    (e: any) => e.retryable === true,
  );
});

await test("route boundary: 401 without session, 403 without ai_cs permissions, manage-only actions", async () => {
  const neverDb = { execute: async () => { throw new Error("db must not be reached"); }, transaction: async () => { throw new Error("db must not be reached"); } } as any;
  const request = (method: string, path: string, body?: unknown) =>
    new Request(`https://ajn.test/api/admin/ai-customer-service/${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const anon = await aiCustomerServiceRoute(request("GET", ""), [], null, neverDb);
  assert.equal(anon.status, 401);
  const viewerless = { id: 1, name: "x", role: "employee", canView: false, canReply: false, canManage: false };
  assert.equal((await aiCustomerServiceRoute(request("GET", ""), [], viewerless, neverDb)).status, 403);
  const replier = { ...viewerless, canView: true, canReply: true };
  const simulate = await aiCustomerServiceRoute(request("POST", "simulate", { turns: [{ role: "customer", text: "هلا" }] }), ["simulate"], replier, neverDb);
  assert.equal(simulate.status, 403);
  const settings = await aiCustomerServiceRoute(request("POST", "settings", { version: 1 }), ["settings"], replier, neverDb);
  assert.equal(settings.status, 403);
  const payload = await settings.json();
  assert.equal(payload.code, "PERMISSION_DENIED");
  assert.ok(payload.requestId);
});

await test("migration 0145 is isolated, additive and private", () => {
  const migration = readFileSync("lib/db/migrations/0145_ai_customer_service.sql", "utf8");
  assert.equal(isDestructiveMigrationSql(migration), false);
  const tables = [...migration.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(tables.length >= 12);
  assert.ok(tables.every((t) => t.startsWith("ai_cs_")), "only new ai_cs_* tables are created");
  for (const table of tables) assert.match(migration, new RegExp(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`));
  assert.doesNotMatch(migration, /\b(?:token|secret|password)\b\s+(?:text|varchar)/i, "no credential columns");
});

await test("permissions are declared on the server and the admin client", () => {
  const server = readFileSync("src/server/api.ts", "utf8");
  const client = readFileSync("src/views/admin/_lib.ts", "utf8");
  for (const permission of ["ai_cs.view", "ai_cs.reply", "ai_cs.manage"]) {
    assert.ok(server.includes(`"${permission}",`), `server ALL_PERMISSIONS has ${permission}`);
    assert.ok(client.includes(`"${permission}",`), `client permissions have ${permission}`);
    assert.ok(client.includes(`"${permission}": "`), `client label for ${permission}`);
  }
});

console.log(`\n${passed} AI customer service contract checks passed`);
