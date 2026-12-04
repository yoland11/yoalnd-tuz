import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST } from "../app/api/[...path]/route";

const { default: config } = await import(new URL("../next.config.mjs", import.meta.url).href);

function setMode(mode?: string, upstream?: string, runtime?: string) {
  for (const [key, value] of Object.entries({
    AJN_ONLINE_MODE: mode,
    AJN_ONLINE_UPSTREAM: upstream,
    AJN_RUNTIME_MODE: runtime,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

setMode(undefined, undefined, "local");
assert.deepEqual(await config.rewrites(), [], "LAN mode keeps its existing routes");

setMode("local-authority", "https://relay.ajn-example.com");
assert.deepEqual(await config.rewrites(), {
  beforeFiles: [{ source: "/:path*", destination: "https://relay.ajn-example.com/:path*" }],
  afterFiles: [],
  fallback: [],
}, "pages, assets and API writes use the same local authority before app routes");

for (const invalid of [undefined, "http://relay.ajn-example.com", "https://127.0.0.1", "https://user@relay.ajn-example.com", "https://relay.ajn-example.com/path", "https://relay.ajn-example.com?unsafe=1"]) {
  setMode("local-authority", invalid);
  await assert.rejects(config.rewrites(), /AJN_ONLINE_UPSTREAM/);
}
setMode("local-authority", "https://relay.ajn-example.com", "local");
await assert.rejects(config.rewrites(), /local runtime/i);
setMode("direct", "https://relay.ajn-example.com");
await assert.rejects(config.rewrites(), /AJN_ONLINE_UPSTREAM/);

setMode("local-authority", "https://relay.ajn-example.com");
delete process.env.DATABASE_URL;
const requestId = "online-forwarder-guard-test";
const response = await POST(new NextRequest("https://website.ajn-example.com/api/admin/sales-invoices", {
  method: "POST",
  headers: { "x-request-id": requestId, "content-type": "application/json" },
  body: JSON.stringify({ items: [] }),
}), { params: Promise.resolve({ path: ["admin", "sales-invoices"] }) });
assert.equal(response.status, 503, "a direct call to the cloud fallback cannot enter financial routes");
assert.equal(response.headers.get("x-request-id"), requestId);
assert.equal(response.headers.get("cache-control"), "no-store");
assert.equal((await response.json()).requestId, requestId);
console.log("PASS online entry routes through the local authority and refuses cloud API fallback");
