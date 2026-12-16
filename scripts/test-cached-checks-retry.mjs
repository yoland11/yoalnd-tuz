import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// «تعذر التحقق من الجلسة» on every screen after the shop PC restarted: the server's one-time
// schema checks keep their promise for the life of the process. A check that ran while
// PostgreSQL was still starting kept its failure, so every later request failed in a few
// milliseconds until the service was restarted. Each cache must forget a failure.
const files = [];
const walk = (dir) => { for (const name of readdirSync(dir)) { const full = path.join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (full.endsWith(".ts")) files.push(full); } };
walk("src/server");
const declaration = /^let ([A-Za-z0-9_]+): Promise<[^>]*> \| null = null;$/gm;
const neverFails = new Map([["adminSessionsShapePromise", /adminSessionsShapePromise \?\?= Promise\.resolve\(\);/]]);
const missing = [];
let caches = 0;
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [, name] of text.matchAll(declaration)) {
    caches += 1;
    if (neverFails.has(name) && neverFails.get(name).test(text)) continue;
    if (!new RegExp(`\\b${name} = null\\b`).test(text)) missing.push(`${file.replaceAll("\\", "/")}: ${name}`);
  }
}
assert.ok(caches >= 40, `expected the server's cached checks to be found (found ${caches})`);
assert.deepEqual(missing, [], "every cached one-time check forgets a failure so the next request retries");

// Run the two checks behind the session and product routes with a database that is still
// starting on the first call: the second call must reach the database again and succeed.
const api = readFileSync("src/server/api.ts", "utf8");
const pick = (name) => {
  const start = api.indexOf(`async function ${name}(): Promise<void> {`);
  assert.ok(start >= 0, `${name} exists`);
  const end = api.indexOf("\n}\n", start);
  return api.slice(start, end + 2);
};
for (const [fn, cache] of [["ensureStaffTableShape", "staffTableShapePromise"], ["ensureImageMetadataColumns", "imageMetadataColumnsPromise"]]) {
  const source = `let ${cache}: Promise<void> | null = null;\n${pick(fn)}\nexports.run = ${fn};`;
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  let calls = 0; let starting = true;
  const db = { execute: async () => { calls += 1; if (starting) throw Object.assign(new Error("the database system is starting up"), { code: "57P03" }); return { rows: [] }; } };
  const module = { exports: {} };
  new Function("exports", "db", "sql", code)(module.exports, db, (strings) => strings.join("?"));
  await assert.rejects(module.exports.run(), /starting up/, `${fn} reports the failure while the database starts`);
  starting = false;
  const before = calls;
  await module.exports.run();
  assert.ok(calls > before, `${fn} asks the database again after a failure instead of repeating it`);
  await module.exports.run();
}

console.log(`PASS cached checks retry: ${caches} cached server checks forget failures; session and product checks recover once the database is up`);
