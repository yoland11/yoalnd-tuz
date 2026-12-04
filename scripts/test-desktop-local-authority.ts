import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  evaluateQueueCutover,
  resolveDesktopRuntime,
} from "../desktop/src/runtime";

assert.equal(resolveDesktopRuntime({}, false).mode, "cloud-client");
const local = resolveDesktopRuntime({
  AJN_DESKTOP_MODE: "local-authority",
  AJN_DESKTOP_URL: "https://192.168.1.20/admin/dashboard",
}, true);
assert.equal(local.mode, "local-authority");
assert.equal(local.origin, "https://192.168.1.20");
const workstationUrl = "https://127.0.0.1:18443/admin/login";
assert.deepEqual(resolveDesktopRuntime({
  AJN_DESKTOP_MODE: "cloud-client",
  AJN_DESKTOP_URL: "https://alijan-koshat.vercel.app/admin/dashboard",
}, false, workstationUrl), {
  mode: "local-authority", appUrl: workstationUrl, origin: "https://127.0.0.1:18443",
});
assert.throws(() => resolveDesktopRuntime({}, false, "https://example.com/admin/dashboard"), /local HTTPS origin/i);
for (const url of [
  "http://192.168.1.20/admin/dashboard",
  "https://example.com/admin/dashboard",
  "https://8.8.8.8/admin/dashboard",
  "https://192.168.1.example.com/admin/dashboard",
  "https://127.0.0.1.example.com/admin/dashboard",
  "file:///C:/AJN/index.html",
]) {
  assert.throws(() => resolveDesktopRuntime({ AJN_DESKTOP_MODE: "local-authority", AJN_DESKTOP_URL: url }, true), /local HTTPS origin/i);
}

const pending = [
  { status: "pending_sync", entityType: "فاتورة مبيعات", createdAt: "2026-11-24T08:30:00.000Z" },
  { status: "failed", entityType: "حركة الصندوق الرئيسي", createdAt: "2026-11-24T08:40:00.000Z" },
  { status: "pending_sync", entityType: "مهمة", createdAt: "2026-11-24T08:50:00.000Z" },
];
const blocked = evaluateQueueCutover(pending, null);
assert.equal(blocked.allowed, false);
assert.equal(blocked.pendingFinancial, 2);
assert.deepEqual(blocked.entityTypes, ["حركة الصندوق الرئيسي", "فاتورة مبيعات"]);
assert.equal(evaluateQueueCutover(pending, "2026-11-24T08:35:00.000Z").allowed, false);
assert.equal(evaluateQueueCutover(pending, "2026-11-24T09:00:00.000Z").allowed, true);

const [mainSource, preloadSource, controlSource] = await Promise.all([
  readFile("desktop/src/main.ts", "utf8"),
  readFile("desktop/src/preload.cts", "utf8"),
  readFile("local-server/windows/control.ps1", "utf8"),
]);
assert.match(mainSource, /desktop:service-control/);
assert.match(mainSource, /new Set\(\["start", "stop", "restart", "status"\]\)/);
assert.doesNotMatch(preloadSource, /exec|spawn|command/i);
assert.match(controlSource, /ValidateSet\('start','stop','restart','status'\)/i);

console.log("PASS desktop local-authority is LAN-only and blocks unreconciled financial queue replay");
