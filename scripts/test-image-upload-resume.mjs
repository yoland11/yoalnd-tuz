import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";

// «تعذر رفع الصورة» stuck on every retry: an upload saved its session in the tab to resume it,
// and when the server later refused that session (expired after two hours, saved by another user
// on the same device, or its partial file gone) every retry asked about the same session again.
// This runs the real upload code against a fake server; only fetch and the tab storage are doubled.
const source = readFileSync("src/lib/large-image-upload.ts", "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const MB = 1024 * 1024;
const stubs = {
  "@/lib/image-tools": { dataUrlToFile: async () => { throw new Error("not used"); }, formatBytes: (value) => `${value} B`, processImageFile: async () => { throw new Error("not used"); } },
  "@/lib/image-upload-config": { IMAGE_UPLOAD_CONFIG: { maxSourceBytes: 100 * MB, maxOutputBytes: 8 * MB, maxLogoOutputBytes: 2 * MB }, outputByteTarget: () => 8 * MB },
};
const module = { exports: {} };
new Function("require", "exports", "module", code)((name) => { if (!stubs[name]) throw new Error(`unexpected import ${name}`); return stubs[name]; }, module.exports, module);
const { uploadTaskFile, ImageUploadError } = module.exports;

const store = new Map();
globalThis.window = { sessionStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)), removeItem: (key) => store.delete(key) } };
let calls = [];
let answers = {};
globalThis.fetch = async (url, init) => {
  const action = String(url).split("/").pop();
  const payload = JSON.parse(init.body);
  calls.push(`${action}:${payload.session ?? "-"}`);
  const answer = answers[action]?.(payload);
  if (!answer) throw new Error(`unexpected ${action}`);
  if (answer === "drop") throw new TypeError("Failed to fetch");
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
};

const bytes = new Uint8Array(4096).map((_, index) => (index * 31) % 251);
const file = new File([bytes], "scan.pdf", { type: "application/pdf" });
const key = `ajn:image-upload:uploads/tasks:${createHash("sha256").update(bytes).digest("hex")}:original`;
const stored = { status: 200, body: { offset: bytes.length, url: "/api/local-files/done" } };
const fresh = { init: () => ({ status: 200, body: { session: "fresh", offset: 0 } }), chunk: () => stored };
const refused = { status: 401, body: { error: "جلسة رفع الصور غير صالحة أو انتهت." } };
const reset = (saved, nextAnswers) => { store.clear(); if (saved) store.set(key, saved); calls = []; answers = nextAnswers; };
const failure = async (promise) => { try { await promise; } catch (error) { return error; } assert.fail("the upload should have failed"); };

// 1. A saved session the server refuses (expired / other user) is dropped and the upload starts fresh.
reset("stale", { status: () => refused, ...fresh });
assert.equal((await uploadTaskFile(file)).url, "/api/local-files/done");
assert.deepEqual(calls, ["status:stale", "init:-", "chunk:fresh"], "a refused saved session leads to a fresh upload");
assert.equal(store.has(key), false, "nothing stays saved after the upload completes");

// 2. Same when the server can no longer find the partial file (answers with a server error).
reset("lost", { status: () => ({ status: 500, body: { error: "تعذر إكمال العملية." } }), ...fresh });
assert.equal((await uploadTaskFile(file)).url, "/api/local-files/done");
assert.deepEqual(calls, ["status:lost", "init:-", "chunk:fresh"]);

// 3. A dropped connection while checking keeps the saved session so the next try can resume.
reset("keep", { status: () => "drop" });
const dropped = await failure(uploadTaskFile(file));
assert.ok(dropped instanceof ImageUploadError && dropped.retryable && dropped.status === undefined);
assert.equal(store.get(key), "keep", "the saved session survives a dropped connection");
assert.deepEqual(calls, ["status:keep"]);

// 4. A chunk the server refuses clears the session and the server's own words reach the screen.
reset(null, { init: fresh.init, chunk: () => refused });
const refusal = await failure(uploadTaskFile(file));
assert.equal(refusal.message, "جلسة رفع الصور غير صالحة أو انتهت.");
assert.equal(refusal.status, 401);
assert.equal(store.has(key), false, "a refused session is not resumed on the next try");
calls = []; answers = fresh;
assert.equal((await uploadTaskFile(file)).url, "/api/local-files/done");
assert.deepEqual(calls, ["init:-", "chunk:fresh"], "the retry after a refusal starts fresh");

// 5. A server fault on a chunk keeps the session; the retry resumes from the server's offset.
reset(null, { init: fresh.init, chunk: () => ({ status: 500, body: { error: "تعذر إكمال العملية." } }) });
await failure(uploadTaskFile(file));
assert.equal(store.get(key), "fresh");
calls = []; answers = { status: () => ({ status: 200, body: { offset: 0 } }), chunk: () => stored };
assert.equal((await uploadTaskFile(file)).url, "/api/local-files/done");
assert.deepEqual(calls, ["status:fresh", "chunk:fresh"], "a server fault resumes the same session");

// 6. A saved session that already finished returns its file and is forgotten.
reset("finished", { status: () => ({ status: 200, body: { offset: bytes.length, url: "/api/local-files/old" } }) });
assert.equal((await uploadTaskFile(file)).url, "/api/local-files/old");
assert.deepEqual(calls, ["status:finished"]);
assert.equal(store.has(key), false);

// The image editor shows that reason instead of one fixed line.
const editor = readFileSync("src/components/image-upload-editor.tsx", "utf8");
assert.match(editor, /if \(cause instanceof DOMException && cause\.name === "AbortError"\) throw cause;\s*\/\/[^\n]*\n\s*if \(cause instanceof ImageUploadError\) throw cause;\s*console\.error\("Image upload failed", cause\);\s*throw new ImageUploadError\("تعذر رفع الصورة"\);/, "the editor keeps the real upload error");

console.log("PASS image upload resume: refused or lost sessions restart fresh, dropped connections resume, and the real reason is shown");
