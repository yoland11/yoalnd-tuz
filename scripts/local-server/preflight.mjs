import { writeFile } from "node:fs/promises";
import path from "node:path";

const source = process.env.AJN_MIGRATION_SOURCE_DATABASE_URL?.trim();
const sourceIdentity = process.env.AJN_MIGRATION_SOURCE_ID?.trim();
const reportPath = process.argv[2] ? path.resolve(process.argv[2]) : "";
if (!source || !sourceIdentity || !reportPath) throw new Error("Read-only source URL, explicit source identity, and report path are required");
if (process.env.AJN_MIGRATION_SOURCE_ACCESS !== "read-only") throw new Error("Migration preflight requires an explicitly read-only source credential");
if (process.env.AJN_ENV === "test" || /(?:^|[_-])test(?:[_-]|$)/i.test(new URL(source).pathname)) throw new Error("Migration preflight refuses test database identities");
if (source === process.env.DATABASE_URL || source === process.env.TEST_DATABASE_URL)
  throw new Error("Migration source must not fall back to application or test credentials");

const parsed = new URL(source);
const report = {
  ok: true, mode: "read-only-preflight", sourceIdentity,
  sourceHost: parsed.hostname, sourceDatabase: parsed.pathname.replace(/^\//, ""),
  credential: "[REDACTED]", generatedAt: new Date().toISOString(),
  next: "Create and verify an immutable source backup; do not cut over or modify production.",
};
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({ ok: true, report: reportPath }));
