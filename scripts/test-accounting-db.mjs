/**
 * Accounting PostgreSQL integration suite: books, chart hierarchy, period closing
 * (with its posting guard trigger) and customer receivable aging.
 *
 * Write test: runs ONLY with AJN_ENV=test, ALLOW_TEST_WRITES=true and a separate
 * TEST_DATABASE_URL on 127.0.0.1 whose name matches ajn_*_test_* (never
 * DATABASE_URL). Each test works inside its own run-owned schema and removes it.
 * Without such a database the suite reports SKIPPED (exit 0), never PASS;
 * with --strict a skip exits 2.
 */
import { spawnSync } from "node:child_process";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

const strict = process.argv.includes("--strict");
const tests = [
  "scripts/test-accounting-books.ts",
  "scripts/test-accounting-chart.ts",
  "scripts/test-accounting-periods.ts",
  "scripts/test-customer-receivable-aging.ts",
];

function skip(reason) {
  console.log(`SKIPPED accounting PostgreSQL suite: ${reason} (not reported as PASS).`);
  process.exit(strict ? 2 : 0);
}

let target;
try {
  target = assertSafeTestDatabase(process.env);
} catch {
  skip("separate verified TEST database and write flags unavailable");
}
const url = new URL(target.url);
if (url.hostname !== "127.0.0.1" || !/^ajn_.*_test_/.test(target.database)) {
  skip("these tests only run against a loopback 127.0.0.1 TEST database named ajn_*_test_*");
}

for (const test of tests) {
  console.log(`\n[accounting-db] ${test}`);
  // Only the verified TEST database reaches the child; DATABASE_URL is removed.
  const env = { ...process.env };
  delete env.DATABASE_URL;
  const result = spawnSync(process.execPath, ["scripts/run-tsx.mjs", "--tsconfig", "tsconfig.json", test], {
    cwd: process.cwd(),
    env,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    console.error(`FAIL accounting PostgreSQL suite: ${test} exited with ${result.status ?? "no status"}.`);
    process.exit(result.status || 1);
  }
}
console.log(`\nPASS accounting PostgreSQL suite on isolated ${target.database}: ${tests.length} tests.`);
