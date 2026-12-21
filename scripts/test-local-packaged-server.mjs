import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

if (process.platform !== "win32" || !process.argv[2])
  throw new Error("Usage on Windows: node scripts/test-local-packaged-server.mjs <bundle> [caddy.exe] [--test-db]");
const withDatabase = process.argv[4] === "--test-db";
const database = withDatabase ? assertSafeTestDatabase() : null;
if (database && !/^127\.0\.0\.1:[1-9]\d*\/ajn_source_test_[a-f0-9]{32}$/.test(database.identity))
  throw new Error("Packaged workstation smoke requires the disposable loopback PostgreSQL database");
const adminPassword = withDatabase ? randomBytes(32).toString("hex") : undefined;

function tlsCall(url, agent, { method = "GET", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { agent, method, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    }).on("error", reject);
    request.setTimeout(2500, () => request.destroy(new Error("HTTPS probe timed out")));
    request.end(body);
  });
}

async function freePort() {
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function testHttps(binary, bundle, home, upstreamPort) {
  const port = await freePort();
  const template = await readFile(path.join(bundle, "local-server/templates/Caddyfile.template"), "utf8");
  const config = template.replace("{{AJN_HOSTNAME}}", `127.0.0.1:${port}`)
    .replace("{{AJN_NEXT_PORT}}", String(upstreamPort))
    .replace(/\{\r?\n/, "{\n  bind 127.0.0.1\n");
  assert.match(config, /^\s*bind 127\.0\.0\.1$/m, "the test HTTPS listener is loopback-only");
  const configFile = path.join(home, "Caddyfile");
  await writeFile(configFile, "{\n  admin off\n  auto_https disable_redirects\n  skip_install_trust\n}\n" + config);
  const caddy = spawn(path.resolve(binary), ["run", "--config", configFile], {
    env: { ...process.env, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home }, windowsHide: true,
    stdio: ["ignore", "ignore", "ignore"],
  });
  try {
    const caPath = path.join(home, "caddy/pki/authorities/local/root.crt");
    const base = `https://127.0.0.1:${port}`;
    let status;
    let agent;
    for (let attempt = 0; attempt < 40 && caddy.exitCode === null; attempt++) {
      try {
        agent ??= new HttpsAgent({ ca: await readFile(caPath), keepAlive: false });
        status = (await tlsCall(`${base}/manifest.webmanifest`, agent)).status;
        if (status === 200) break;
      } catch {
        // The temporary CA and its leaf certificate are generated at startup.
      }
      await delay(250);
    }
    assert.equal(status, 200, "verified local HTTPS serves packaged Next.js through Caddy");
    console.log("PASS Caddy proxied the packaged AJN server over HTTPS with a trusted test certificate");
    if (withDatabase) {
      const { Client } = (await import("pg")).default;
      const catalogDb = new Client({ connectionString: database.url });
      await catalogDb.connect();
      let expectedIds;
      let saleProductId;
      try {
        const { rows } = await catalogDb.query(`insert into products (name, name_ar, price, barcode)
          select 'AJN paging test ' || n, 'AJN paging test ' || n, 10, 'AJN-PAGE-' || n
          from generate_series(1, 296) as n returning id`);
        expectedIds = rows.map(({ id }) => id).sort((a, b) => b - a);
        saleProductId = expectedIds[0];
        await catalogDb.query("update products set stock=10, cost_price=5 where id=$1", [saleProductId]);
      } finally {
        await catalogDb.end();
      }
      const listedIds = [];
      for (const offset of [0, 120, 240, 360]) {
        const page = await tlsCall(`${base}/api/products?limit=120&offset=${offset}`, agent);
        assert.equal(page.status, 200, "the public catalog page loads");
        listedIds.push(...JSON.parse(page.body).map(({ id }) => id));
      }
      assert.equal(new Set(listedIds).size, expectedIds.length, "every same-timestamp product appears on exactly one public catalog page");
      assert.deepEqual(listedIds, expectedIds, "product ID consistently sorts records with identical creation times");
      console.log("PASS HTTPS catalog pages include all 296 same-timestamp products exactly once");

      const login = await tlsCall(`${base}/api/admin/auth/login`, agent, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ username: "ajn_workstation_pilot", password: adminPassword }),
      });
      assert.equal(login.status, 200, "packaged login uses the disposable PostgreSQL database");
      const cookies = login.headers["set-cookie"] ?? [];
      const session = cookies.find((cookie) => cookie.startsWith("ajn_admin_session="));
      assert.ok(session?.includes("HttpOnly"), "login returns an HTTP-only admin session");
      const cookie = session.split(";", 1)[0];
      const me = await tlsCall(`${base}/api/admin/auth/me`, agent, { headers: { cookie } });
      assert.equal(me.status, 200, "packaged admin session is authorized");

      const saleRequest = {
        method: "POST",
        headers: { cookie, origin: base, "content-type": "application/json", "x-idempotency-key": `TEST-sale-${randomUUID()}` },
        body: JSON.stringify({ customerName: "AJN offline HTTPS test", useCashCustomer: true, paymentMethod: "cash", paidAmount: 0,
          items: [{ productId: saleProductId, productName: "Offline test item", quantity: 2, unitPrice: 10, costPrice: 5 }] }),
      };
      const sale = await tlsCall(`${base}/api/admin/sales-invoices`, agent, saleRequest);
      assert.equal(sale.status, 201, `packaged local-only sale: ${sale.body}`);
      const repeat = await tlsCall(`${base}/api/admin/sales-invoices`, agent, saleRequest);
      assert.equal(repeat.status, 201, "the sale is retryable over HTTPS");
      assert.equal(JSON.parse(repeat.body).id, JSON.parse(sale.body).id, "the sale is recorded once");
      const product = await tlsCall(`${base}/api/products/${saleProductId}`, agent);
      assert.equal(product.status, 200);
      assert.equal(JSON.parse(product.body).stock, 8, "the locally served catalog reflects one stock deduction");
      console.log("PASS local-only HTTPS sale, retry without duplicate invoice, and updated PostgreSQL inventory");

      // «إضافة سيارة» with a plate that is already registered must say so (409), not «تعذر إكمال العملية» (500).
      const vehicleRequest = {
        method: "POST",
        headers: { cookie, origin: base, "content-type": "application/json" },
        body: JSON.stringify({ name: "TEST كيا حمل", plateNumber: `TEST-${randomUUID().slice(0, 8)}`, manufacturer: "كوريا", model: "2020",
          manufactureYear: 2020, color: "ابيض", vehicleType: "car", odometerKm: 0, purchaseDate: "2026-12-16", purchasePrice: 20051500, status: "available" }),
      };
      const vehicle = await tlsCall(`${base}/api/admin/enterprise/vehicles`, agent, vehicleRequest);
      assert.equal(vehicle.status, 201, `packaged vehicle save: ${vehicle.body}`);
      const samePlate = await tlsCall(`${base}/api/admin/enterprise/vehicles`, agent, vehicleRequest);
      assert.equal(samePlate.status, 409, `a second car with the same plate is refused with its reason: ${samePlate.body}`);
      assert.match(samePlate.body, /رقم اللوحة مستخدم مسبقاً/, "the refusal names the duplicate plate");
      console.log("PASS a car saves once; the same plate again answers «رقم اللوحة مستخدم مسبقاً» instead of a server error");

      const logout = await tlsCall(`${base}/api/admin/auth/logout`, agent, {
        method: "POST", headers: { cookie, origin: base },
      });
      assert.equal(logout.status, 200, "packaged logout revokes the session");
      const revoked = await tlsCall(`${base}/api/admin/auth/me`, agent, { headers: { cookie } });
      assert.equal(revoked.status, 401, "the revoked session is rejected");
      console.log("PASS AJN workstation: real local PostgreSQL admin login, session, logout, and revocation over HTTPS");
    }
  } finally {
    if (caddy.exitCode === null) caddy.kill();
  }
}

// Give the app only this synthetic database endpoint. It accepts no SQL and
// records attempted connections separately from HTTP readiness.
let databaseConnections = 0;
const tripwire = createServer((socket) => {
  databaseConnections++;
  socket.destroy();
}).listen(0, "127.0.0.1");
await once(tripwire, "listening");
let runner;
let dataRoot;
try {
  const port = await freePort();

  const bundle = path.resolve(process.argv[2]);
  const manifest = JSON.parse(await readFile(path.join(bundle, "manifest.json"), "utf8"));
  const entry = manifest.files.find(({ path: file }) => /^app\/\.next\/static\/chunks\/.+\.js$/.test(file));
  assert.ok(entry, "the delivered manifest includes a browser JavaScript asset");
  dataRoot = await mkdtemp(path.join(tmpdir(), "ajn-packaged-server-"));
  const env = {
    SystemRoot: process.env.SystemRoot,
    TEMP: dataRoot,
    TMP: dataRoot,
    AJN_ENV: withDatabase ? "test" : "production",
    AJN_RUNTIME_MODE: "local",
    AJN_STORAGE_PROVIDER: "local",
    AJN_INTERNAL_PORT: String(port),
    AJN_DATA_ROOT: dataRoot,
    APP_BASE_URL: "https://ajn-test.invalid",
    DATABASE_URL: database?.url ?? `postgresql://ajn_smoke:isolated@127.0.0.1:${tripwire.address().port}/ajn_probe`,
    ...(withDatabase && {
      ALLOW_TEST_WRITES: "true",
      ADMIN_BOOTSTRAP_ENABLED: "true",
      ADMIN_USERNAME: "ajn_workstation_pilot",
      ADMIN_PASSWORD: adminPassword,
    }),
    AUTH_SECRET: randomBytes(32).toString("hex"),
    CRON_SECRET: randomBytes(32).toString("hex"),
    RATE_LIMIT_BACKEND: "postgres",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS: `--import=${new URL("./lib/test-loopback-only.mjs", import.meta.url).href}`,
  };
  const networkProbe = spawnSync(process.execPath, ["-e", `
    const net = require("node:net");
    try { net.connect(443, "192.0.2.1").destroy(); process.exitCode = 1; }
    catch (error) { if (error.code !== "AJN_TEST_NETWORK_BLOCKED") throw error; }
  `], { env, windowsHide: true, encoding: "utf8" });
  assert.equal(networkProbe.status, 0, `test Node processes must block non-loopback connections: ${networkProbe.stderr}`);
  console.log("PASS non-loopback TCP is blocked inside the test Node processes");
  runner = spawn(process.execPath, [path.join(bundle, "local-server/runner/ajn-service-runner.mjs")], {
    env, cwd: path.join(bundle, "app"), windowsHide: true, stdio: "inherit",
  });
  const base = `http://127.0.0.1:${port}`;
  let webManifest;
  let lastError;
  for (let attempt = 0; attempt < 30; attempt++) {
    if (runner.exitCode !== null) throw new Error(`Packaged runner exited (${runner.exitCode})`);
    try {
      webManifest = await fetch(`${base}/manifest.webmanifest`, { signal: AbortSignal.timeout(1500) });
      break;
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }
  if (!webManifest) throw new Error("Packaged runner did not answer over loopback", { cause: lastError });
  assert.equal(webManifest.status, 200, "local public assets are served");
  await webManifest.json();
  const health = await fetch(`${base}/api/healthz`, { signal: AbortSignal.timeout(20000) });
  assert.equal(health?.status, 200, `packaged health response: ${await health?.text()}`);
  const asset = await fetch(base + entry.path.replace(/^app\/\.next\//, "/_next/"), { signal: AbortSignal.timeout(5000) });
  assert.equal(asset.status, 200, "the packaged Next server serves its browser assets");
  assert.equal((await asset.arrayBuffer()).byteLength, entry.size);
  const statusFile = path.join(dataRoot, "Logs", "server-status.json");
  const readStatus = async () => JSON.parse(await readFile(statusFile, "utf8"));
  const before = await readStatus();
  assert.ok(Number.isInteger(before.pid) && before.pid > 0 && before.pid !== runner.pid);
  process.kill(before.pid);
  let after;
  for (let attempt = 0; attempt < 40; attempt++) {
    await delay(250);
    after = await readStatus();
    if (after.state === "running" && after.pid !== before.pid && after.restartCount > before.restartCount) break;
  }
  assert.equal(after.state, "running", "runner started a replacement worker");
  assert.notEqual(after.pid, before.pid);
  assert.ok(after.restartCount > before.restartCount, "worker restart was counted");
  for (let attempt = 0; attempt < 20; attempt++) {
    webManifest = await fetch(`${base}/manifest.webmanifest`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (webManifest?.ok) break;
    await delay(250);
  }
  assert.equal(webManifest?.status, 200, "the replacement worker serves local assets");
  if (process.argv[3]) await testHttps(process.argv[3], bundle, dataRoot, port);
  console.log("PASS packaged Windows server served health, JavaScript and public files, then recovered after worker termination");
  if (!withDatabase)
    console.log(`Database socket attempts to the synthetic loopback endpoint: ${databaseConnections}. No real SQL was executed.`);
} catch (error) {
  if (dataRoot) {
    const log = await readFile(path.join(dataRoot, "Logs/server.jsonl"), "utf8").catch(() => "");
    if (log) console.error(log.slice(-4000));
  }
  throw error;
} finally {
  if (runner?.pid && runner.exitCode === null) {
    const terminated = spawnSync("taskkill.exe", ["/PID", String(runner.pid), "/T", "/F"], { windowsHide: true });
    if (terminated.status !== 0) runner.kill();
  }
  tripwire.close();
}
