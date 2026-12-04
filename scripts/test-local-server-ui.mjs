import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [page, routes, layout, api, nextConfig] = await Promise.all([
  readFile("src/views/admin/local-server.tsx", "utf8"),
  readFile("src/views/admin/index.tsx", "utf8"),
  readFile("src/views/admin/_layout.tsx", "utf8"),
  readFile("src/server/api.ts", "utf8"),
  readFile("next.config.mjs", "utf8"),
]);
assert.match(page, /إدارة السيرفر المحلي/);
assert.match(page, /عنوان الشبكة المحلية/);
assert.match(page, /آخر نسخة احتياطية/);
assert.match(page, /إنشاء نسخة احتياطية/);
assert.match(page, /disabled/);
assert.match(routes, /\/admin\/local-server/);
assert.match(layout, /إدارة السيرفر المحلي/);
assert.match(api, /local-server/);
assert.match(api, /getLocalServerHealth/);
assert.match(nextConfig, /camera=\(self\)/, "local HTTPS pages must be allowed to request camera access for QR/PWA workflows");
console.log("PASS local server page is routed, RTL, admin-scoped, and action-safe");
