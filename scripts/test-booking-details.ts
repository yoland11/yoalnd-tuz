/**
 * Smart booking details: shared rules, the three PDF documents, the additive
 * migration and the reuse of existing reservation / preparation / finance
 * paths. No database writes.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AGREEMENT_DOC_TYPES, BOOKING_DETAILS_PERMISSIONS, BOOKING_SERVICE_GROUPS, DESIGN_IMAGE_KINDS, DESIGN_SPEC_FIELDS,
  agreementFileName, componentTotals, customerComponents, diffComponents, whatsappLink, whatsappMessage, type ComponentSnapshot,
} from "../src/lib/booking-details";
import { agreementBlocks, escapeHtml, type AgreementSnapshot } from "../src/lib/booking-agreement-docs";

const read = (path: string) => readFileSync(path, "utf8");

// ── Vocabulary from the request ──
assert.deepEqual(BOOKING_SERVICE_GROUPS.map((group) => group.label), ["الكوشات", "التصوير الفوتوغرافي", "تصوير الفيديو", "الديجي والصوتيات", "الألبومات", "توزيعات الحنة والخطوبة", "الهدايا", "تجهيزات التخرج", "تأجير المعدات", "خدمات إضافية"]);
assert.equal(DESIGN_SPEC_FIELDS.length, 14);
for (const label of ["اللون الأساسي", "اللون الثانوي", "نوع الورد", "لون الورد", "نوع الإضاءة", "لون الإضاءة", "نوع الخلفية", "عرض الكوشة", "ارتفاع الكوشة", "نوع الكراسي", "تفاصيل ممر العرسان", "تفاصيل الطاولات", "تعليمات التركيب", "ملاحظات الزبون"])
  assert.ok(DESIGN_SPEC_FIELDS.some((field) => field.label === label), label);
assert.equal(DESIGN_IMAGE_KINDS[0].label, "التصميم المعتمد", "the agreed design is its own image group");
assert.deepEqual(AGREEMENT_DOC_TYPES.map((type) => type.label), ["نسخة الزبون", "نسخة كادر الكوشات", "نسخة المخزن والنقل"]);

// ── Components ──
const piece = (over: Partial<ComponentSnapshot>): ComponentSnapshot => ({ serviceGroup: "kosha", kind: "catalog", productId: 1, name: "كرسي عرسان", code: "CH-1", imageUrl: null, category: null, color: "ذهبي", size: null, quantity: 2, unitPrice: "50000", unitCost: "20000", specs: null, customerNote: null, internalNote: "يُغلّف بالنايلون", showInCustomerPdf: true, showPriceInPdf: false, ...over });
assert.deepEqual(componentTotals([piece({}), piece({ productId: 2, quantity: 1, unitPrice: "10000", unitCost: "2500" })]), { quantity: 3, price: "110000.00", cost: "42500.00", margin: "67500.00" });
const forCustomer = customerComponents([piece({}), piece({ productId: 3, showInCustomerPdf: false }), piece({ productId: 4, showPriceInPdf: true })]);
assert.equal(forCustomer.length, 2, "hidden rows never reach the customer copy");
assert.ok(forCustomer.every((component) => !("unitCost" in component) && !("internalNote" in component)), "no costs or internal notes for the customer");
assert.equal(forCustomer[0].unitPrice, "", "prices stay hidden unless chosen");
assert.equal(forCustomer[1].unitPrice, "50000");

const diff = diffComponents(
  [piece({}), piece({ productId: null, kind: "manual", name: "ستاند ورد", code: null, quantity: 4 }), piece({ productId: 9, name: "شمعدان" })],
  [piece({ quantity: 3, color: "فضي" }), piece({ productId: null, kind: "manual", name: "ستاند ورد", code: null, quantity: 4 }), piece({ productId: 7, name: "قوس خلفية" })],
);
assert.deepEqual(diff.added.map((component) => component.name), ["قوس خلفية"]);
assert.deepEqual(diff.removed.map((component) => component.name), ["شمعدان"]);
assert.equal(diff.modified.length, 1);
assert.deepEqual(diff.modified[0].changes.map((change) => change.field), ["العدد", "اللون"]);

// ── Files and messages ──
assert.equal(agreementFileName("AJN-00185", "customer", 1), "AJN-00185-V01.pdf");
assert.equal(agreementFileName("AJN-00185", "customer", 3, true), "AJN-00185-V03-SIGNED.pdf");
assert.equal(agreementFileName("K-12", "warehouse", 2), "K-12-WH-V02.pdf");
assert.equal(agreementFileName("K 12/../x", "crew", 1), "K-12-x-CREW-V01.pdf", "safe file names");
const message = whatsappMessage({ customerName: "سارة", bookingNumber: "K-12", eventDate: "2026-12-05" });
for (const line of ["مرحباً سارة،", "رقم الحجز: K-12", "تاريخ المناسبة: 2026-12-05", "شكراً لاختياركم مجموعة علي جان نهاد."]) assert.ok(message.includes(line), line);
assert.equal(whatsappLink("0770 123 4567", "x"), "https://wa.me/9647701234567?text=x");
assert.equal(whatsappLink("+964 770 123 4567", "x"), "https://wa.me/9647701234567?text=x");

// ── The three PDF documents ──
const snapshot = (docType: AgreementSnapshot["docType"], count = 3, finance = true): AgreementSnapshot => ({
  docType,
  booking: { number: "K-12", customerName: "<script>سارة</script>", phone: "07701234567", eventType: "زفاف", eventDate: "2026-12-05", eventTime: "20:00", venue: "قاعة الأمير", bookingDate: "2026-11-01", responsibleEmployee: "علي",
    ...(finance ? { finance: { subtotal: "1100000.00", additionalServices: "0.00", discount: "100000.00", finalPrice: "1000000.00", confirmedPayments: "400000.00", remaining: "600000.00" } } : {}) },
  components: Array.from({ length: count }, (_, index) => ({ serviceGroup: "kosha", name: `قطعة ${index + 1}`, code: `C-${index + 1}`, imageUrl: "https://img.example/x.jpg", color: "#C9A227", size: "2م", quantity: 2, unitPrice: "", specs: "مواصفة", customerNote: "ملاحظة للزبون", ...(docType === "customer" ? {} : { internalNote: "ملاحظة داخلية", operational: { prepared: 2, loaded: 2, returned: 0, damaged: 0, missing: 0 } }) })),
  design: { specs: { primaryColor: "#FFFFFF", flowerType: "جوري", installationInstructions: "يركب قبل 3 ساعات" }, images: { main: ["https://img.example/main.jpg"], references: ["https://img.example/ref.jpg"] } },
  terms: ["شرط أول"], installationDetails: "التركيب الساعة 2", transport: { vehicle: "كيا · 12345", driver: "حسن" }, generatedAt: "2026-11-30T10:00:00Z",
});
const customer = agreementBlocks(snapshot("customer", 20), { version: 2, statusLabel: "بانتظار موافقة الزبون", qrDataUrl: "data:image/png;base64,AAAA" }).join("");
for (const text of ["AJN GROUP", "مجموعة علي جان نهاد لتنظيم المناسبات", "تصوير • كوشات • هدايا", "V02", "التصميم المتفق عليه", "الملخص المالي", "السعر النهائي المتفق عليه", "شروط الاتفاق", "توقيع الزبون", "توقيع الإدارة", "رمز الحجز", "صور مرجعية للاستئناس"])
  assert.ok(customer.includes(text), text);
assert.ok(!customer.includes("<script>") && customer.includes(escapeHtml("<script>سارة</script>")), "names are escaped");
assert.ok(!customer.includes("ملاحظة داخلية") && !customer.includes("تعليمات التركيب"), "nothing internal on the customer copy");
const customerBlocks = agreementBlocks(snapshot("customer", 20), { version: 2 });
assert.equal(customerBlocks.filter((block) => block.includes("<th")).length, 3, "20 rows → 3 table blocks, each repeating the header");
const signed = agreementBlocks(snapshot("customer"), { version: 2, signature: { imageUrl: "https://img.example/sig.png", signerName: "سارة", approvedAt: "2026-11-30T10:00:00Z", approvedByName: "علي" } }).join("");
assert.ok(signed.includes("https://img.example/sig.png") && signed.includes("تاريخ الاعتماد"), "the signature is embedded in the approved copy");
const crew = agreementBlocks(snapshot("crew", 3, false), { version: 1 }).join("");
for (const text of ["معلومات التركيب", "قائمة القطع المطلوبة", "ملاحظة داخلية", "تعليمات التركيب", "قائمة التجهيز", "قائمة إكمال التركيب"]) assert.ok(crew.includes(text), text);
assert.ok(!crew.includes("الملخص المالي"), "no money for the crew without permission (finance not in the snapshot)");
const warehouse = agreementBlocks(snapshot("warehouse", 3, false), { version: 1, barcodes: { "C-1": "<svg data-test=\"barcode\"></svg>" } }).join("");
for (const text of ["المطلوب", "المجهز", "المحمّل", "المُرجع", "التالف", "المفقود", "كيا · 12345", "حسن", "موظف المخزن — التحميل", "data-test=\"barcode\""]) assert.ok(warehouse.includes(text), text);
assert.ok(!agreementBlocks({ ...snapshot("customer"), components: [{ ...snapshot("customer").components[0], imageUrl: "javascript:alert(1)" }] }, { version: 1 }).join("").includes("javascript:"), "only safe image URLs");

// ── Migration: isolated, additive, accepted by the production runner ──
const migration = read("lib/db/migrations/0142_booking_details_agreements.sql");
const runner = read("scripts/apply-reviewed-schema-migration.ts");
const banned = runner.match(/if \((\/\\b\(\?:DROP[\s\S]*?\/i)\.test\(migrationSql\)\)/)?.[1];
assert.ok(banned);
assert.equal(new Function(`return ${banned}`)().test(migration), false, "the runner accepts 0142");
assert.ok(!/\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET\b/i.test(migration), "no data changes");
for (const table of ["booking_components", "booking_templates", "booking_design_specs", "booking_agreements", "booking_execution_reports"]) assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`), table);
assert.match(migration, /booking_agreements_version_idx ON booking_agreements \(booking_source, booking_id, doc_type, version_no\)/, "one row per version");
assert.match(migration, /booking_components_request_key_idx ON booking_components \(request_key\)/, "a retried add is applied once");
assert.match(migration, /booking_design_specs_booking_idx ON booking_design_specs \(booking_source, booking_id\)/);
assert.match(read("lib/db/src/schema/index.ts"), /export \* from "\.\/booking-details";/);

// ── Server: reuse of existing engines, immutable versions ──
const server = read("src/server/booking-details.ts");
const api = read("src/server/api.ts");
assert.match(api, /reserveAsset: async \(productId, quantity\) => \{\s+const input = BookingAssetActionSchema\.parse\(\{ mode: "reserve"/, "assets are reserved by the existing asset action");
assert.match(api, /appendManualPreparationItems\(operations, token, drafts, auth\.id\)/, "preparation uses the existing token-protected items");
assert.match(api, /FOR UPDATE`\)\)\.rows\?\.\[0\]/, "under the booking row lock");
assert.match(api, /availability: async \(ids\) => \{\s+const \{ data \} = await bookingCatalogData\(reference, \{ ids \}\);/, "availability comes from the existing date-aware catalog");
assert.match(api, /return json\(\s+await bookingCatalogData\(reference, \{/, "the pickers and the visual catalog share one catalog function");
assert.ok(!api.includes('resource === "catalog-legacy"'), "no duplicated catalog code left behind");
assert.match(server, /AND file_url IS NULL RETURNING \*/, "a version's file is written once");
assert.match(server, /AND status = 'approved' AND signed_file_url IS NULL RETURNING \*/);
assert.ok(!/UPDATE booking_agreements SET[^;]*snapshot\s*=/.test(server), "snapshots are never rewritten");
assert.match(server, /if \(!matchesCustomerVersion\(current as Row, target\.snapshot\)\)/, "a signature never approves details that changed");
// Products joined the agreement in fingerprint version 2; earlier versions are compared with the version-1 view only.
assert.match(server, /customerFingerprint\(current, Number\(saved\.fingerprintVersion\) >= 2 \? 2 : 1\) === saved\.fingerprint/, "approvals made before products joined the agreement stay valid");
assert.match(server, /fingerprintVersion: FINGERPRINT_VERSION, fingerprint: customerFingerprint\(snapshot\)/, "new customer versions record their fingerprint version");
assert.match(server, /return docType === "customer" \? view : \{ \.\.\.view, internalNote/, "customer agreement products never carry the internal note");
assert.match(server, /if \(target\.status !== "awaiting_approval"\) throw new BookingDetailsError\("هذه نسخة سابقة؛ لا يُعتمد إلا أحدث نسخة"/);
assert.match(server, /pg_advisory_xact_lock\(84211/, "version numbers are allocated under a lock");
assert.match(server, /const components = customerComponents\(all as ComponentSnapshot\[\]\);/, "customer snapshot strips costs and internal notes");
assert.match(server, /confirmedPayments: amount\(cents\(kosha \? row\.paidAmount : row\.depositAmount\)\)/, "money comes from the booking's reconciled totals");
assert.ok(!/INSERT INTO (sales_invoices|financial_transactions)/.test(server) && !/UPDATE (kosha_bookings|service_orders) SET/.test(server), "no invoices, payments or booking totals are written");
assert.match(server, /return withCosts \? \{ \.\.\.base, unitCost:/, "costs only for permitted users");
assert.match(server, /تفاصيل الحجز تحتاج تطبيق ترحيل قاعدة البيانات 0142_booking_details_agreements/, "a missing table is reported, never shown as no data");

// ── Permissions, tabs, PDF engine ──
for (const key of BOOKING_DETAILS_PERMISSIONS) {
  assert.ok(api.includes(`"${key}",`), `server permission ${key}`);
  assert.ok(read("src/views/admin/_lib.ts").includes(`"${key}"`) || read("src/views/admin/_lib.ts").includes(`${key}:`), `admin permission ${key}`);
}
const workspace = read("src/views/admin/booking-operations-workspace.tsx");
for (const [value, label] of [["components", "تفاصيل ومكونات الحجز"], ["design", "التصميم والمواصفات"], ["agreements", "ملفات PDF والاتفاقات"], ["execution", "توثيق التنفيذ"]]) {
  assert.ok(workspace.includes(`["${value}", "${label}"`), label);
  assert.ok(workspace.includes(`<TabsContent value="${value}">`), value);
}
const engine = read("src/lib/block-pdf.ts");
assert.match(engine, /function toGrayscale/, "economical black-and-white printing");
assert.match(engine, /item\.drawText\(label/, "page numbers");
assert.ok(!/https?:\/\/(fonts|cdn)\./.test(engine + read("src/lib/booking-agreement-docs.ts")), "no external fonts or CDNs in PDF generation");
const ui = ["components-tab", "design-tab", "agreements-tab", "execution-tab", "shared"].map((name) => read(`src/components/booking-details/${name}.tsx`)).join("\n");
assert.ok(!/<input[^>]*type="date"/.test(ui), "dates use the shared DateField");
assert.match(ui, /لا يُسجَّل الملف كمُرسل تلقائياً/, "sharing never claims delivery");

// ── Agreement PDFs (and album files) upload as documents, not only as images ──
const apiSource = read("src/server/api.ts");
const helperStart = apiSource.indexOf("function isTaskFileFolder(");
const helperEnd = apiSource.indexOf("function imageUploadPath(", helperStart);
assert.ok(helperStart > 0 && helperEnd > helperStart, "the upload folder rule exists");
const helperJs = apiSource.slice(helperStart, helperEnd).replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\((folder|path): string\): boolean/g, "($1)");
const uploadFolders = new Function(`${helperJs}; return { isTaskFileFolder, isTaskFilePath };`)() as { isTaskFileFolder: (folder: string) => boolean; isTaskFilePath: (path: string) => boolean };
for (const folder of ["uploads/tasks", "uploads/albums", "uploads/bookings/service-193/agreements", "uploads/bookings/kosha-7/agreements/signatures", "uploads/bookings/kosha-7/execution"])
  assert.ok(uploadFolders.isTaskFileFolder(folder), `documents allowed in ${folder}`);
for (const folder of ["products", "uploads", "uploads/bookings", "uploads/bookings/other-1/x", "uploads/bookings/service-1/../x", "settings/logo", "kosha"])
  assert.ok(!uploadFolders.isTaskFileFolder(folder), `images only in ${folder}`);
assert.ok(uploadFolders.isTaskFilePath("uploads/bookings/service-193/agreements/ab/abcd-original.pdf"));
assert.ok(!uploadFolders.isTaskFilePath("products/ab/abcd-original.pdf"));
assert.match(apiSource, /const taskFile = Boolean\(folder\) && isTaskFileFolder\(folder!\);/);
assert.equal((apiSource.match(/isTaskFilePath\(session\.path\)/g) ?? []).length, 2, "the first chunk and the final check use the same folder rule");
assert.match(read("src/components/booking-details/agreements-tab.tsx"), /const folder = `uploads\/bookings\/\$\{booking\.source\}-\$\{booking\.id\}\/agreements`/);

console.log("PASS booking details: 10 services, 14 specs, customer copy without costs/internal notes, repeated table headers, signed copy, crew/warehouse documents, version diff, safe file names, WhatsApp text, additive 0142, reuse of asset reservation/preparation/catalog, immutable versions, permissions and tabs");
