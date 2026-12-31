import assert from "node:assert/strict";
import path from "node:path";
import nextConfig from "../next.config.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import {
  createRunnerConfig,
  dailySweepDue,
  restartDelayMs,
  runAssistantRound,
  runDailySweep,
  runnerStatus,
} from "../local-server/runner/ajn-service-runner.mjs";

assert.equal(nextConfig.output, "standalone", "production build emits a standalone server");

const root = "C:\\AJN-ERP\\Data";
const config = createRunnerConfig({
  AJN_RUNTIME_MODE: "local",
  AJN_DATA_ROOT: root,
  AJN_LOG_ROOT: `${root}\\Logs`,
  AJN_INTERNAL_PORT: "3000",
  NODE_ENV: "production",
});

assert.equal(config.host, "127.0.0.1", "local Next server binds to loopback by default");
assert.equal(config.port, 3000);
assert.equal(config.serverEntry, path.resolve("server.js"), "the installed app runs its adjacent standalone entry");
assert.equal(config.logRoot, `${root}\\Logs`);
assert.ok(
  path.win32.relative(root, config.logRoot).startsWith("Logs"),
  "log directory remains below the data root",
);

assert.throws(
  () => createRunnerConfig({
    AJN_RUNTIME_MODE: "local",
    AJN_DATA_ROOT: root,
    AJN_LOG_ROOT: `${root}\\Logs`,
    AJN_INTERNAL_HOST: "0.0.0.0",
    NODE_ENV: "production",
  }),
  /AJN_INTERNAL_HOST must be 127\.0\.0\.1 in local mode/,
);

assert.throws(
  () => createRunnerConfig({
    AJN_RUNTIME_MODE: "local",
    AJN_DATA_ROOT: root,
    AJN_LOG_ROOT: "D:\\OtherLogs",
    NODE_ENV: "production",
  }),
  /AJN_LOG_ROOT must remain below AJN_DATA_ROOT/,
);

assert.deepEqual(
  [0, 1, 2, 8, 99].map(restartDelayMs),
  [1_000, 2_000, 4_000, 30_000, 30_000],
  "restart delay grows exponentially and is capped at 30 seconds",
);

assert.deepEqual(
  runnerStatus({ pid: 321, startedAt: "2026-11-24T08:00:00.000Z", restartCount: 2, lastExit: 1 }),
  {
    state: "running",
    pid: 321,
    startedAt: "2026-11-24T08:00:00.000Z",
    restartCount: 2,
    lastExit: 1,
  },
);

// Daily sweep (what the cloud cron did): about once a day, catch up after a night off, retry a failure hourly.
const hour = 60 * 60 * 1000;
const t0 = Date.parse("2026-12-09T09:00:00.000Z");
assert.equal(dailySweepDue({}, t0), true, "never run → due");
assert.equal(dailySweepDue({ lastSuccessAt: new Date(t0 - 3 * hour).toISOString() }, t0), false, "ran 3 hours ago → not due");
assert.equal(dailySweepDue({ lastSuccessAt: new Date(t0 - 23 * hour).toISOString() }, t0), true, "ran yesterday → due");
assert.equal(dailySweepDue({ lastSuccessAt: new Date(t0 - 30 * hour).toISOString(), lastAttemptAt: new Date(t0 - 0.5 * hour).toISOString() }, t0), false, "failed 30 minutes ago → wait for the hourly retry");
assert.equal(dailySweepDue({ lastSuccessAt: new Date(t0 - 30 * hour).toISOString(), lastAttemptAt: new Date(t0 - 2 * hour).toISOString() }, t0), true, "failed 2 hours ago → retry");

const logRoot = await mkdtemp(path.join(os.tmpdir(), "ajn-sweep-"));
const lines = [];
const log = { write: (line) => lines.push(JSON.parse(line)) };
const sweepConfig = { host: "127.0.0.1", port: 3000, logRoot };
const calls = [];
const fakeFetch = (status) => async (url, init = {}) => {
  calls.push({ url, auth: init.headers?.authorization ?? null });
  if (url.endsWith("/api/healthz")) return new Response("ok", { status: 200 });
  return new Response(JSON.stringify({ ok: status === 200 }), { status });
};
try {
  assert.equal(await runDailySweep({ config: sweepConfig, secret: "s3cret", log, fetchImpl: fakeFetch(200), now: () => t0 }), "completed");
  assert.deepEqual(calls.map((call) => call.url), ["http://127.0.0.1:3000/api/healthz", "http://127.0.0.1:3000/api/cron/smart-notifications"]);
  assert.equal(calls[1].auth, "Bearer s3cret", "the sweep authenticates like the cloud cron");
  const saved = JSON.parse(await readFile(path.join(logRoot, "daily-sweep-last-run.json"), "utf8"));
  assert.equal(saved.lastSuccessAt, new Date(t0).toISOString());
  assert.ok(!JSON.stringify(saved).includes("s3cret") && !lines.some((line) => line.message.includes("s3cret")), "the secret is never written");
  assert.equal(await runDailySweep({ config: sweepConfig, secret: "s3cret", log, fetchImpl: fakeFetch(200), now: () => t0 + hour }), "not-due");
  assert.equal(await runDailySweep({ config: sweepConfig, secret: "s3cret", log, fetchImpl: fakeFetch(500), now: () => t0 + 23 * hour }), "failed");
  assert.equal(lines.at(-1).level, "error", "a failed sweep is logged as an error, not hidden");
  const failed = JSON.parse(await readFile(path.join(logRoot, "daily-sweep-last-run.json"), "utf8"));
  assert.equal(failed.lastSuccessAt, new Date(t0).toISOString(), "a failure keeps the last success");
  assert.equal(failed.last.httpStatus, 500);
  const notReady = async (url) => { if (url.endsWith("/api/healthz")) throw new Error("ECONNREFUSED"); throw new Error("must not sweep"); };
  assert.equal(await runDailySweep({ config: sweepConfig, secret: "s3cret", log, fetchImpl: notReady, now: () => t0 + 26 * hour }), "server-not-ready");
} finally {
  await rm(logRoot, { recursive: true, force: true });
}

// Instagram assistant round: authenticated, and every outcome is a short text without the secret.
const rounds = [];
const round = (reply) => runAssistantRound({
  config: { host: "127.0.0.1", port: 3000 },
  secret: "s3cret",
  fetchImpl: async (url, init) => { rounds.push({ url, auth: init.headers.authorization }); return reply(); },
});
assert.equal(await round(() => Response.json({ ok: true, inbox: { failed: 0 } })), "running");
assert.deepEqual(rounds[0], { url: "http://127.0.0.1:3000/api/cron/ai-customer-service", auth: "Bearer s3cret" });
assert.equal(await round(() => Response.json({ ok: true, inbox: { failed: 1 } })), "running, 1 Instagram account(s) unreadable");
assert.equal(await round(() => Response.json({ error: "x" }, { status: 500 })), "failed (HTTP 500)");
assert.equal(await round(() => { throw new TypeError("ECONNREFUSED s3cret"); }), "failed (TypeError)");

console.log("PASS standalone local server runner is loopback-only, restart-safe and runs the daily sweep");
