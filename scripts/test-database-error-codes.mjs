// drizzle-orm 0.45 wraps PostgreSQL errors in DrizzleQueryError; the SQLSTATE code
// and constraint live on error.cause. Checks of err.code alone never matched, so a
// duplicate plate number in «إضافة سيارة» (and a duplicate branch code, section name,
// barcode, username…) ended as the generic 500 «تعذر إكمال العملية».
//   node scripts/test-database-error-codes.mjs                       unit + source scan
//   node scripts/test-database-error-codes.mjs --real <test db url>  also a real duplicate insert
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { DrizzleQueryError } from "drizzle-orm/errors";

const source = readFileSync("src/server/database-error.ts", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const helper = { exports: {} };
new Function("exports", "module", compiled)(helper.exports, helper);
const { databaseErrorCode, databaseErrorConstraint } = helper.exports;

const driverError = Object.assign(new Error('duplicate key value violates unique constraint "fleet_vehicles_plate_idx"'), { code: "23505", constraint: "fleet_vehicles_plate_idx" });
const wrapped = new DrizzleQueryError("insert into fleet_vehicles ...", ["26 A68498"], driverError);
assert.equal(wrapped.code, undefined, "drizzle keeps the SQLSTATE code off the wrapper (the original bug)");
assert.equal(databaseErrorCode(wrapped), "23505", "the code is read from the wrapped driver error");
assert.equal(databaseErrorConstraint(wrapped), "fleet_vehicles_plate_idx", "the constraint is read from the wrapped driver error");
assert.equal(databaseErrorCode(driverError), "23505", "an unwrapped driver error still works");
assert.equal(databaseErrorCode({ code: "STALE_DATA", cause: { code: "23505" } }), "STALE_DATA", "an error's own code wins over its cause");
for (const empty of [null, undefined, "text", 42, {}, { cause: null }, { code: 23505 }]) assert.equal(databaseErrorCode(empty), undefined, `no code for ${JSON.stringify(empty)}`);

// Every SQLSTATE check in the server must go through the helper (or read .cause itself).
const files = [];
const walk = (dir) => { for (const name of readdirSync(dir)) { const full = path.join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (/\.tsx?$/.test(name)) files.push(full); } };
walk("src/server");
const offenders = [];
const check = /(?<![.\w])(\((err|error|e|cause) as [^)]*\)|(err|error|e|cause))\?\.code\s*===\s*"\d{2}[0-9A-Z]{3}"|const code = (\((err|error) as any\)|err|error)\?\.code;/g;
for (const file of files) {
  readFileSync(file, "utf8").split("\n").forEach((line, index) => {
    if (/^\s*(\/\/|\*)/.test(line)) return;
    for (const match of line.matchAll(check)) {
      const name = match[2] ?? match[3] ?? match[5] ?? match[6] ?? "err";
      if (line.includes(`${match[1] ?? match[4]}?.cause?.code`) || line.includes(`${name}?.cause?.code`)) continue;
      offenders.push(`${file.replace(/\\/g, "/")}:${index + 1}: ${line.trim().slice(0, 110)}`);
    }
  });
}
assert.deepEqual(offenders, [], `database error checks that miss the wrapped code:\n${offenders.join("\n")}`);
const api = readFileSync("src/server/api.ts", "utf8");
assert.match(api, /databaseErrorCode\(err\) === "23505"\)\s*return error\("رقم اللوحة مستخدم مسبقاً", 409\)/, "a duplicate plate answers «رقم اللوحة مستخدم مسبقاً» (409)");

let real = "";
const at = process.argv.indexOf("--real");
if (at > 0) {
  const url = new URL(process.argv[at + 1] ?? "");
  if (url.hostname !== "127.0.0.1" || !/^\/ajn_source_test_[0-9a-f]{32}$/.test(url.pathname)) throw new Error("--real needs a throwaway ajn_source_test_<32 hex> database on 127.0.0.1");
  const pg = (await import("pg")).default;
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { sql } = await import("drizzle-orm");
  const pool = new pg.Pool({ connectionString: url.href, max: 1 });
  try {
    const db = drizzle(pool);
    await db.execute(sql`create temp table plate_check (plate text not null)`);
    await db.execute(sql`create unique index plate_check_idx on plate_check (plate)`);
    await db.execute(sql`insert into plate_check values ('26 A68498')`);
    const failure = await db.execute(sql`insert into plate_check values ('26 A68498')`).then(() => null, (error) => error);
    assert.ok(failure, "PostgreSQL refuses the second identical plate");
    assert.equal(failure.code, undefined, "real drizzle error carries no code of its own");
    assert.equal(databaseErrorCode(failure), "23505", "real duplicate is recognised");
    assert.equal(databaseErrorConstraint(failure), "plate_check_idx", "real constraint is recognised");
    const missing = await db.execute(sql`select 1 from table_that_does_not_exist`).then(() => null, (error) => error);
    assert.equal(databaseErrorCode(missing), "42P01", "real missing table is recognised");
    real = "; a real duplicate insert and a missing table on PostgreSQL were recognised";
  } finally {
    await pool.end();
  }
}
console.log(`PASS database error codes: duplicates answer their own message instead of «تعذر إكمال العملية» (${files.length} server files checked${real})`);
