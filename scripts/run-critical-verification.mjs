import { spawnSync } from "node:child_process";
import {
  assertSafeTestDatabase,
  printBlockedTest,
} from "./lib/test-database-guard.mjs";

const deploy = process.argv.includes("--deploy");
const strict = process.argv.includes("--strict");
const steps = [
  ["TypeScript", "pnpm", ["run", "typecheck"]],
  ["Employee mobile validation and legacy contact preservation", "node", ["scripts/run-tsx.mjs", "--tsconfig", "tsconfig.json", "scripts/test-staff-phone.ts"]],
  ["Scientific research operations, approved finance, private files, procurement and RTL contracts", "pnpm", ["run", "test:research-department"]],
  ["Site audit: purchase, salary, private previews, session and read-failure regressions", "pnpm", ["run", "test:site-audit-regressions"]],
  ["Database contracts", "pnpm", ["run", "test:db-contracts"]],
  ["Production write guard", "pnpm", ["run", "test:production-lock"]],
  ["Runtime DDL protection", "pnpm", ["run", "test:no-runtime-ddl"]],
  ["Migration safety classification (trigger event names vs real data changes)", "pnpm", ["run", "test:migration-safety"]],
  ["Database/shared-core change authorization", "pnpm", ["run", "test:critical-file-changes"]],
  ["Financial approval invariant", "pnpm", ["run", "test:financial-approval"]],
  ["Payment-state reconciliation invariant", "pnpm", ["run", "test:payment-state"]],
  ["Installment approval and retry contracts", "pnpm", ["run", "test:installments"]],
  ["Payroll movement schema recovery", "pnpm", ["run", "test:payroll-movement-schema"]],
  ["Graduation student sash selection", "pnpm", ["run", "test:graduation-student-flow"]],
  ["Graduation group sash names and duplicates", "pnpm", ["run", "test:graduation-sash-name"]],
  ["Graduation inventory transaction safety", "pnpm", ["run", "test:graduation-inventory-transaction"]],
  ["Stock engine transaction safety", "pnpm", ["run", "test:stock-engine-transaction"]],
  ["Graduation archive, pending payments and original production writer safety", "pnpm", ["run", "test:graduation-archive"]],
  ["Graduation archival UI scope, permissions and failure retention", "pnpm", ["run", "test:graduation-archive-ui"]],
  ["Tailor student reference visibility", "pnpm", ["run", "test:tailor-student-references"]],
  ["Booking details: components, templates, immutable PDF agreements and reuse of reservation/preparation/finance", "pnpm", ["run", "test:booking-details"]],
  ["Album management: stages, permissions, invoice/cash-box/stock reuse and additive migration", "pnpm", ["run", "test:albums"]],
  ["Graduation invoice number length", "pnpm", ["run", "test:graduation-invoice-number"]],
  ["Graduation group per-sash pricing", "pnpm", ["run", "test:graduation-group-pricing"]],
  ["Graduation group confirmation navigation", "pnpm", ["run", "test:graduation-group-step-flow"]],
  ["Calendar event target", "pnpm", ["run", "test:calendar-event-target"]],
  ["Customer followup scope, canonical booking conversion and simple UI", "pnpm", ["run", "test:customer-followups"]],
  ["AJN AI customer service: Meta webhook, Claude guards, modes, window, caps and permissions", "pnpm", ["run", "test:ai-customer-service"]],
  ["AJN AI customer service PostgreSQL pipeline (isolated schema)", "pnpm", ["run", "test:ai-customer-service-db"]],
  ["Occasion messaging templates and signed provider delivery", "pnpm", ["run", "test:event-messaging"]],
  ["Occasion campaigns PostgreSQL concurrency and consent", "pnpm", ["run", "test:event-messaging-db"]],
  ["Booking center read preflight", "pnpm", ["run", "test:booking-center-read"]],
  ["Calendar read preflight", "pnpm", ["run", "test:calendar-read"]],
  ["Shared Arabic date field", "pnpm", ["run", "test:date-field"]],
  ["Radix controls follow the page direction", "pnpm", ["run", "test:radix-direction"]],
  ["Single expense voucher print", "pnpm", ["run", "test:expense-voucher"]],
  ["Booking calendar department counters", "pnpm", ["run", "test:booking-calendar"]],
  ["Booking calendar real database", "pnpm", ["run", "test:booking-calendar-db"]],
  ["Daily booking operations read model and permissions", "pnpm", ["run", "test:booking-daily-operations"]],
  ["Booking Center operational readiness evidence and permissions", "pnpm", ["run", "test:booking-readiness"]],
  ["Booking resource periods, source identity and original reservation guards", "pnpm", ["run", "test:booking-resource-period"]],
  ["Booking original calendar and assignment transition guards", "pnpm", ["run", "test:booking-resource-transition"]],
  ["Original photography scheduling, crew and transactional source synchronization", "pnpm", ["run", "test:photography-resource-period"]],
  ["Original photography shoot clock consistency", "pnpm", ["run", "test:photography-shoot-clock"]],
  ["Booking group photos (isolated PostgreSQL and local private storage)", "pnpm", ["run", "test:booking-group-photos"]],
  ["Equipment rentals pricing, permissions, inventory and deposits", "pnpm", ["run", "test:equipment-rentals"]],
  ["Equipment rentals original PostgreSQL lifecycle", "pnpm", ["run", "test:equipment-rentals-db"]],
  ["Booking resource review regressions and original graduation photo requests", "pnpm", ["run", "test:booking-resource-review"]],
  ["Repeated booking destination operational isolation", "pnpm", ["run", "test:booking-repeat"]],
  ["Read-only booking conflict report, permissions and RTL UI", "pnpm", ["run", "test:booking-conflicts"]],
  ["Booking loading, QR, original returns and custody evidence", "pnpm", ["run", "test:booking-loading"]],
  ["Booking batch preparation metadata and retry safety", "pnpm", ["run", "test:booking-bulk"]],
  ["Booking preparation task/booking approval consistency", "pnpm", ["run", "test:booking-preparation"]],
  ["Booking preparation groups and truthful preparation evidence", "pnpm", ["run", "test:booking-preparation-groups"]],
  ["Assigned staff preparation groups and approval-safe progress", "pnpm", ["run", "test:staff-preparation-groups"]],
  ["Booking profitability source and approval isolation", "pnpm", ["run", "test:booking-profitability"]],
  ["Preparation A4 and 80mm printing", "pnpm", ["run", "test:preparation-print"]],
  ["Kosha preparation booking cards", "pnpm", ["run", "test:preparation-cards"]],
  ["Kosha equipment and decimal inventory", "pnpm", ["run", "test:kosha-equipment"]],
  ["Quantity-based assets", "pnpm", ["run", "test:quantity-assets"]],
  ["Multi-warehouse balances and transfers", "pnpm", ["run", "test:warehouses"]],
  ["Generic approval requests stay open until their work is done", "pnpm", ["run", "test:approval-requests"]],
  ["Attendance verification and payroll integration", "pnpm", ["run", "test:attendance"]],
  ["Equipment custody transactions and ownership", "pnpm", ["run", "test:custody-safety"]],
  ["Shared asset status and repair retry safety", "pnpm", ["run", "test:asset-status-safety"]],
  ["Asset list thumbnails", "pnpm", ["run", "test:asset-list"]],
  ["Booked Kosha workspace photo", "pnpm", ["run", "test:booking-kosha-photo"]],
  ["Booking WhatsApp details and original booked photos", "pnpm", ["run", "test:booking-share"]],
  ["Unified booking occasions, legacy edits and existing follow-up integration", "pnpm", ["run", "test:booking-event-types"]],
  ["Report PDF download", "pnpm", ["run", "test:report-pdf"]],
  ["Product details analytics", "pnpm", ["run", "test:product-insights"]],
  ["Work command center", "pnpm", ["run", "test:work-commands"]],
  ["Booking products shared stock", "pnpm", ["run", "test:booking-stock"]],
  ["Booking product lines: notes, manual products, one reservation per product, customer-safe documents", "pnpm", ["run", "test:booking-product-lines"]],
  ["Booking payments reach the cash box", "pnpm", ["run", "test:booking-cashbox"]],
  ["Supplier form opens for add and edit", "pnpm", ["run", "test:supplier-form"]],
  ["Image upload recovers from a stale saved session", "pnpm", ["run", "test:image-upload-resume"]],
  ["Server checks recover after the database restarts", "pnpm", ["run", "test:cached-checks-retry"]],
  ["Database comes back after a power cut left a stale lock", "pnpm", ["run", "test:database-lock-guard"]],
  ["Duplicates answer their own message, not a server error", "pnpm", ["run", "test:database-error-codes"]],
  ["Services added to a saved booking", "pnpm", ["run", "test:booking-add-services"]],
  ["Booking invoice lists every part of the booking", "pnpm", ["run", "test:booking-invoice-lines"]],
  ["Opening intro: public pages only, once per visit, skippable", "pnpm", ["run", "test:site-intro"]],
  ["Company loans follow their financial request", "pnpm", ["run", "test:company-loans"]],
  ["Booking transport reaches the vehicle accounts", "pnpm", ["run", "test:booking-transport"]],
  ["Vehicle transportation and actual signed result contracts", "pnpm", ["run", "test:vehicle-transportation"]],
  ["Single-vehicle partnership domain and schema contracts", "pnpm", ["run", "test:vehicle-partnership"]],
  ["Simple vehicle partner split and payout ceiling", "pnpm", ["run", "test:vehicle-partner-share"]],
  ["Fleet report totals, partner split and contracts", "pnpm", ["run", "test:vehicle-fleet-report"]],
  ["Vehicle partnership PostgreSQL integration (isolated TEST only)", "pnpm", ["run", "test:vehicle-partnership-db"]],
  ["Booking multi-trip transportation and 80mm receipt safety", "pnpm", ["run", "test:booking-transport-receipts"]],
  ["Standalone preparation requests", "pnpm", ["run", "test:preparation-requests"]],
  ["Staff password visibility control", "pnpm", ["run", "test:staff-password-toggle"]],
  ["Sales invoice premium UI contract", "pnpm", ["run", "test:sales-invoice-ui"]],
  ["Sales invoice customer search", "pnpm", ["run", "test:sales-customer-search"]],
  ["Credit invoices sync a valid financial payment method", "pnpm", ["run", "test:invoice-credit-sync"]],
  ["Grouped sales returns rules and contracts", "pnpm", ["run", "test:sales-returns"]],
  ["Grouped sales returns PostgreSQL integration (isolated TEST only)", "pnpm", ["run", "test:sales-returns-db"]],
  ["Accounting books, chart hierarchy, period closing and aging PostgreSQL integration (isolated TEST only)", "pnpm", ["run", "test:accounting-db"]],
  ["Sales invoice product search", "pnpm", ["run", "test:sales-product-search"]],
  ["Kosha routed instruction persistence", "pnpm", ["run", "test:kosha-instruction-store"]],
  ["Kosha staff detail instruction redaction", "pnpm", ["run", "test:kosha-staff-detail"]],
  ["Photography production center", "pnpm", ["run", "test:photography-production"]],
  ["SQL array parameter safety", "pnpm", ["run", "test:sql-array-params"]],
  ["Representative payment approval routes", "pnpm", ["run", "test:representative-payment-approval"]],
  ["Tailor 80mm sheet page sizing", "pnpm", ["run", "test:tailor-thermal-page"]],
  ["Graduation student self-edit", "pnpm", ["run", "test:graduation-student-edit"]],
  ["Production build", "pnpm", ["run", "build"]],
  ["Git whitespace integrity", "git", ["diff", "--check"]],
];

let safeTestDatabase = null;
try {
  safeTestDatabase = assertSafeTestDatabase(process.env);
} catch (error) {
  if (strict) {
    printBlockedTest(error, "STRICT VERIFICATION BLOCKED");
    process.exit(2);
  }
  console.warn("AJN DATABASE INTEGRATION TESTS SKIPPED — no valid isolated TEST_DATABASE_URL is configured.");
  console.warn("Run `pnpm run verify:strict` with AJN_ENV=test, ALLOW_TEST_WRITES=true, and a separate TEST_DATABASE_URL to include write/integration tests.");
}

console.log(
  deploy
    ? strict
      ? "AJN STRICT DEPLOYMENT SAFETY GATE"
      : "AJN DEPLOYMENT SAFETY GATE"
    : strict
      ? "AJN STRICT CRITICAL SAFETY GATE"
      : "AJN CRITICAL SAFETY GATE",
);
for (const [subsystem, command, args] of steps) {
  console.log(`\n[AJN] ${subsystem}`);
  const executable =
    command === "pnpm" && process.env.npm_execpath
      ? process.execPath
      : command === "git" && process.platform === "win32"
        ? "git.exe"
        : command;
  const commandArgs =
    command === "pnpm" && process.env.npm_execpath
      ? [process.env.npm_execpath, ...args]
      : args;
  const result = spawnSync(executable, commandArgs, {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
    shell:
      process.platform === "win32" &&
      command === "pnpm" &&
      !process.env.npm_execpath,
  });
  if (result.status !== 0) {
    if (deploy && subsystem === "Critical save/API/idempotency/legacy suite" && !process.env.TEST_DATABASE_URL) {
      console.error("DEPLOYMENT VERIFICATION INCOMPLETE: TEST_DATABASE_URL is unavailable.");
    }
    console.error("AJN CRITICAL REGRESSION");
    console.error(`Subsystem: ${subsystem}`);
    console.error(`Operation: ${command} ${args.join(" ")}`);
    console.error("Expected: Validation passes before release.");
    console.error(`Actual: Command exited with ${result.status ?? "no status"}.`);
    console.error("Deployment: BLOCKED");
    process.exit(result.status ?? 1);
  }
}

if (safeTestDatabase) {
  console.log(`\n[AJN] Critical save/API/idempotency/legacy suite (isolated ${safeTestDatabase.database})`);
  const executable = process.env.npm_execpath ? process.execPath : "pnpm";
  const args = process.env.npm_execpath
    ? [process.env.npm_execpath, "run", "test:save-smoke"]
    : ["run", "test:save-smoke"];
  const result = spawnSync(executable, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: "inherit",
    shell: process.platform === "win32" && !process.env.npm_execpath,
  });
  if (result.status !== 0) {
    console.error("AJN CRITICAL REGRESSION");
    console.error("Subsystem: Critical save/API/idempotency/legacy suite");
    console.error("Operation: pnpm run test:save-smoke");
    console.error("Expected: Validation passes against the isolated test database.");
    console.error(`Actual: Command exited with ${result.status ?? "no status"}.`);
    console.error("Deployment: BLOCKED");
    process.exit(result.status ?? 1);
  }
} else {
  console.warn("AJN DATABASE INTEGRATION TESTS: SKIPPED (normal release policy; not reported as PASS).");
}

console.log(
  deploy
    ? "AJN DEPLOYMENT SAFETY CHECK PASSED — Deployment may proceed."
    : "AJN SAFETY CHECK PASSED — Push allowed.",
);
