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
import { bookingGaps, bookingItemsFromCatalog, bookingReceipt, bookingTotal, buildBookingDraft, pickBookingService } from "../src/lib/ai-cs-booking";
import { ATTACHMENT_PLACEHOLDER, buildSendBody, instagramReader, metaTime, parseInstagramWebhook, polledMessageEvent, sendEndpoint, sendInstagramMessage, verifyMetaSignature, MetaInstagramError } from "../src/server/ai-cs-meta";
import { ClaudeApiError, composeWithClaude, parseComposedReply, REPLY_SCHEMA, toClaudeMessages } from "../src/server/ai-cs-claude";
import { bannedPhrases, buildSystemPrompt, discountsAllowed, DEFAULT_PERSONA } from "../src/server/ai-cs-prompt";
import { aiCustomerServiceRoute } from "../src/server/ai-cs-route";
import { isPublicUrl } from "../src/server/ai-cs-store";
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
  assert.equal(parsed.bookingConfirmed, false);
  const booking = parseComposedReply({ reply: "x", booking_confirmed: true, booking_items: [{ ref: "kp:1", quantity: 1 }, { ref: "kp:1", quantity: 1 }, { ref: "p:2", quantity: 0 }, { ref: "p:3", quantity: 2.5 }, { ref: "p:4", quantity: 3 }], lead: { event_type: "حنة", event_time: "7pm" } });
  assert.deepEqual(booking.bookingItems, [{ ref: "kp:1", quantity: 1 }, { ref: "p:4", quantity: 3 }], "a repeated line never doubles, bad quantities are dropped");
  assert.equal(booking.lead.eventType, "henna");
  assert.equal(booking.lead.eventTime, null);
});

await test("reply schema follows the structured output rules", () => {
  const walk = (node: any, path: string) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false, `${path} is closed`);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort(), `${path} requires every field`);
    }
    for (const banned of ["minimum", "maximum", "maxItems", "minLength", "maxLength", "oneOf", "nullable"]) assert.ok(!(banned in node) || path.endsWith(".properties"), `${path} avoids ${banned}`);
    for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`);
  };
  walk(REPLY_SCHEMA, "reply");
});

await test("Claude loop: availability lookup, then a structured answer; usage summed", async () => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  const calls: any[] = [];
  const fake = (async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const content =
      calls.length === 1
        ? [{ type: "tool_use", id: "t1", name: "check_availability", input: { date: "2027-02-14" } }]
        : [{ type: "thinking", thinking: "", signature: "s" }, { type: "text", text: JSON.stringify({ reply: "التاريخ يبين متاح مبدئياً", language: "ar", classification: "booking_interest", needs_human: false, lead: {}, catalog_refs: [], gallery_refs: [], wants_booking_request: false, summary: "يسأل عن 14 شباط" }) }];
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
  assert.equal(calls[0].tool_choice.type, "auto", "current models reject a forced tool");
  assert.equal(calls[0].output_config.format.type, "json_schema");
  assert.equal(calls[0].output_config.effort, "medium");
  assert.equal(calls[1].messages.at(-1).content[0].type, "tool_result");
  assert.deepEqual([calls[1].system, calls[1].tools, calls[1].messages[0]], [calls[0].system, calls[0].tools, calls[0].messages[0]], "earlier turns stay identical between rounds");
  assert.equal(calls[0].headers, undefined);
});

await test("Claude failures: refusal goes to staff, cut-off answers retry, endless lookups stop, cost is kept", async () => {
  const run = (reply: (body: any) => any, model = "claude-sonnet-5-6") => {
    const bodies: any[] = [];
    const promise = composeWithClaude({
      model,
      system: "s",
      history: [{ role: "customer", text: "هلا" }],
      availability: async () => ({ status: "no_bookings_yet" }),
      fetcher: (async (_url: string, init: any) => {
        bodies.push(JSON.parse(init.body));
        return Response.json({ usage: { input_tokens: 10, output_tokens: 5 }, ...reply(bodies.at(-1)) });
      }) as any,
    }).then(() => null, (cause: ClaudeApiError) => cause);
    return promise.then((cause) => ({ cause, bodies }));
  };
  const refused = await run(() => ({ stop_reason: "refusal", content: [] }));
  assert.deepEqual([refused.cause?.code, refused.cause?.retryable, refused.cause?.usage?.inputTokens], ["CLAUDE_REFUSED", false, 10]);
  for (const stop of ["max_tokens", "schema_enforcement_failed"]) {
    const cut = await run(() => ({ stop_reason: stop, content: [{ type: "text", text: '{"reply":"هل' }] }));
    assert.deepEqual([cut.cause?.code, cut.cause?.retryable], ["CLAUDE_INVALID_OUTPUT", true]);
  }
  const looping = await run(() => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "check_availability", input: { date: "2027-02-14" } }] }));
  assert.equal(looping.bodies.length, 4);
  assert.equal(looping.bodies.at(-1).tool_choice.type, "none");
  assert.equal(looping.cause?.usage?.inputTokens, 40);
  const older = await run(() => ({ stop_reason: "refusal", content: [] }), "claude-haiku-4-5");
  assert.equal(older.bodies[0].output_config.effort, undefined, "4.5 models reject effort");
});

const catalog = [
  { ref: "kp:1", group: "باقات", name: "باقة الحنة", priceIqd: 250000, description: "", bookAs: "kosha_package" as const },
  { ref: "k:4", group: "كوشات", name: "كوشة ورد", priceIqd: 400000, description: "", bookAs: "kosha" as const },
  { ref: "p:7", group: "تصوير", name: "سيشن خارجي", priceIqd: 100000, description: "", bookAs: "service_item" as const },
  { ref: "p:8", group: "ورد", name: "مسكة", priceIqd: 35000, description: "", bookAs: "flower" as const },
  { ref: "p:9", group: "توزيعات", name: "توزيعات حنة", priceIqd: 15000, description: "", bookAs: "gift" as const },
  { ref: "s:2", group: "أقسام", name: "الصوت", priceIqd: null, description: "" },
];
const lead = mergeLead(null, { customerName: "سارة أحمد", phone: "0770 123 4567", eventType: "henna", eventDate: "2027-02-14", eventTime: "18:30", eventLocation: "قاعة طوز" });

await test("booking rules: nothing is booked while a fact, a price or a bookable item is missing", () => {
  const items = bookingItemsFromCatalog([{ ref: "kp:1", quantity: 5 }, { ref: "p:9", quantity: 3 }, { ref: "zz:1", quantity: 1 }], catalog);
  assert.deepEqual(items.unknown, ["zz:1"]);
  assert.equal(items.items[0].quantity, 1, "one kosha per booking");
  assert.equal(bookingTotal(items.items), 295000);
  const facts = { lead, eventDate: "2027-02-14", items: items.items, today: "2026-12-31" };
  assert.deepEqual(bookingGaps(facts), []);
  const gap = (over: Partial<typeof facts>) => bookingGaps({ ...facts, ...over }).join(" | ");
  assert.match(gap({ lead: null }), /اسم الزبون.*موبايل.*نوع المناسبة/);
  assert.match(gap({ lead: { ...lead, phone: "12345" } }), /موبايل/);
  assert.match(gap({ eventDate: null }), /تاريخ/);
  assert.match(gap({ eventDate: "2026-12-30" }), /مضى/);
  assert.equal(gap({ eventDate: "2026-12-31" }), "", "today is still bookable");
  assert.match(gap({ items: [] }), /الباقة أو الخدمة/);
  assert.match(gap({ items: bookingItemsFromCatalog([{ ref: "s:2", quantity: 1 }], catalog).items }), /يدوياً.*الصوت/);
  assert.match(gap({ items: bookingItemsFromCatalog([{ ref: "kp:1", quantity: 1 }, { ref: "k:4", quantity: 1 }], catalog).items }), /أكثر من كوشة/);
  assert.match(gap({ items: [{ ...items.items[0], priceIqd: null }] }), /سعر غير محدد/);
  assert.match(gap({ items: [{ ...items.items[1], quantity: 1000, priceIqd: 1_000_000 }] }), /أكبر من الحد/);
  assert.throws(() => buildBookingDraft({ ...facts, lead: null, requestId: 1, conversationId: 1, eventLocation: null, notes: null }), /Incomplete/);
});

await test("booking draft writes the booking centre's own fields and its parts add up to the quoted total", () => {
  const { items } = bookingItemsFromCatalog([{ ref: "kp:1", quantity: 1 }, { ref: "p:7", quantity: 2 }, { ref: "p:8", quantity: 1 }, { ref: "p:9", quantity: 3 }], catalog);
  const draft = buildBookingDraft({ lead, eventDate: "2027-02-14", items, today: "2026-12-31", requestId: 11, conversationId: 22, eventLocation: "قاعة طوز", notes: null });
  assert.equal(draft.phone, "9647701234567");
  assert.equal(draft.total, 250000 + 200000 + 35000 + 45000);
  assert.equal(draft.baseAmount, 250000 + 35000 + 45000);
  assert.deepEqual(draft.serviceItems, [{ productId: 7, quantity: 2 }]);
  assert.deepEqual(draft.departments, ["kosha", "photography", "flowers", "gifts"]);
  const fields: any = draft.customFields;
  assert.equal(fields.bookingCenterVersion, 2);
  assert.deepEqual(fields.koshaSelection, { mode: "package", id: 1, name: "باقة الحنة", price: 250000 });
  assert.deepEqual(fields.giftItems, [{ productId: 9, variantId: null, name: "توزيعات حنة", variantLabel: null, quantity: 3, unitPrice: 15000 }]);
  assert.equal(fields.bookingCenterServices.find((s: any) => s.type === "flowers").amount, 35000);
  assert.ok(!("paymentMethod" in fields), "no payment is recorded");
  const receipt = bookingReceipt({ number: "S-1", eventDate: "2027-02-14", eventLocation: "قاعة طوز", items, total: draft.total });
  assert.match(receipt, /530,000 د\.ع/);
  assert.match(receipt, /بانتظار تأكيد الإدارة/);
  assert.ok(receipt.length <= 1000);
  const services = [{ id: 1, type: "sound", name: "Sound", nameAr: "صوت" }, { id: 2, type: "kosha", name: "Kosha", nameAr: "كوشات" }, { id: 3, type: "event", name: "Setup", nameAr: "تجهيز" }];
  assert.equal(pickBookingService(["kosha"], services)?.id, 2);
  assert.equal(pickBookingService(["gifts"], services)?.id, 3);
  assert.equal(pickBookingService(["gifts"], []), null);
});

await test("inbox polling: messages, echoes, attachments and times are read like a webhook", async () => {
  assert.equal(metaTime("2027-01-05T10:00:00+0000")?.toISOString(), "2027-01-05T10:00:00.000Z");
  assert.equal(metaTime(1767182400)?.getTime(), 1767182400000);
  assert.equal(metaTime("nonsense"), null);
  const account = { externalAccountId: "1784", ids: ["1784", "99"], username: "alijan.nehad" };
  const at = new Date(0);
  const customer = polledMessageEvent({ id: "m1", created_time: "2027-01-05T10:00:00+0000", from: { id: "555", username: "sara" }, to: { data: [{ id: "1784" }] }, message: "هلا" }, account, at)!;
  assert.deepEqual([customer.eventKey, customer.customerId, customer.isEcho, customer.text, customer.placeholder], ["ig:m1", "555", false, "هلا", undefined]);
  for (const from of [{ id: "1784" }, { id: "99" }, { id: "7", username: "AliJan.Nehad" }]) {
    const echo = polledMessageEvent({ id: "m2", from, to: { data: [{ id: "555" }] }, message: "أهلين" }, account, at)!;
    assert.deepEqual([echo.isEcho, echo.customerId], [true, "555"]);
  }
  assert.equal(polledMessageEvent({ id: "m3", from: { id: "555" }, message: "" }, account, at)?.placeholder, ATTACHMENT_PLACEHOLDER);
  assert.equal(polledMessageEvent({ id: "m4" }, account, at), null);

  process.env.META_IG_GRAPH_VERSION = "v27.0";
  process.env.META_IG_TOKEN_POLL = "tok";
  const channel = { apiHost: "instagram" as const, externalAccountId: "1784", pageId: null, tokenEnv: "META_IG_TOKEN_POLL" };
  const urls: string[] = [];
  const times: number[] = [];
  const reader = (reply: (url: string) => Response) => instagramReader(channel, { gapMs: 30, fetcher: (async (url: string, init: any) => {
    urls.push(url);
    times.push(Date.now());
    assert.equal(init.headers.Authorization, "Bearer tok");
    return reply(url);
  }) as any });
  const pages = reader((url) => Response.json(url.includes("after=p2")
    ? { data: [{ id: "c1", updated_time: "2027-01-05T09:00:00+0000" }, { id: "old", updated_time: "2026-01-01T00:00:00+0000" }] }
    : { data: [{ id: "c2", updated_time: 1799150000 }], paging: { cursors: { after: "p2" } } }));
  assert.deepEqual((await pages.conversationsSince(new Date("2027-01-01T00:00:00Z"))).map((c) => c.id).sort(), ["c1", "c2"], "follows pages, stops at old conversations");
  assert.ok(times[1] - times[0] >= 25, "calls are spaced for Meta's limit");
  assert.ok(urls.every((u) => u.startsWith("https://graph.instagram.com/v27.0/") && !u.includes("tok")), "the token never travels in the address");
  const failing = (status: number, code: number) => reader(() => Response.json({ error: { code, message: "tok" } }, { status })).me().then(() => null, (e: MetaInstagramError) => e);
  const expired = await failing(400, 190);
  assert.deepEqual([expired?.code, expired?.retryable], ["META_IG_TOKEN_EXPIRED", false]);
  assert.match(expired!.message, /META_IG_TOKEN_POLL/);
  assert.equal((await failing(400, 100))?.retryable, false);
  assert.equal((await failing(400, 4))?.retryable, true, "rate limits retry");
  assert.equal((await failing(503, 2))?.retryable, true);
});

await test("private shop addresses are never sent to customers", () => {
  for (const url of ["https://ajn.local", "https://localhost:18443", "https://192.168.0.181:18443/x.jpg", "https://10.0.0.2", "https://172.20.1.1", "https://shop", "http://ajn.test", "/local.jpg", ""]) assert.equal(isPublicUrl(url), false, url);
  for (const url of ["https://ajn.test", "https://cdn.example.com/a.jpg", "https://172.217.0.1/a"]) assert.equal(isPublicUrl(url), true, url);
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
  const viewerless = { id: 1, name: "x", role: "employee", canView: false, canReply: false, canManage: false, canBook: false };
  assert.equal((await aiCustomerServiceRoute(request("GET", ""), [], viewerless, neverDb)).status, 403);
  const replier = { ...viewerless, canView: true, canReply: true };
  const simulate = await aiCustomerServiceRoute(request("POST", "simulate", { turns: [{ role: "customer", text: "هلا" }] }), ["simulate"], replier, neverDb);
  assert.equal(simulate.status, 403);
  const settings = await aiCustomerServiceRoute(request("POST", "settings", { version: 1 }), ["settings"], replier, neverDb);
  assert.equal(settings.status, 403);
  const manager = { ...replier, canManage: true };
  assert.equal((await aiCustomerServiceRoute(request("POST", "booking-requests/1/book", { version: 1 }), ["booking-requests", "1", "book"], manager, neverDb)).status, 403, "creating a booking needs AJN's booking permission");
  assert.equal((await aiCustomerServiceRoute(request("POST", "booking-requests/1/book", { version: 1 }), ["booking-requests", "1", "book"], { ...manager, canBook: true }, neverDb)).status, 503);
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
  assert.match(migration, /"auto_booking" boolean NOT NULL DEFAULT false/, "automatic booking starts off");
  assert.match(migration, /"ai_enabled" boolean NOT NULL DEFAULT false/, "the assistant starts off");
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
