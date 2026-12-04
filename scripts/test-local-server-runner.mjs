import assert from "node:assert/strict";
import path from "node:path";
import nextConfig from "../next.config.mjs";
import {
  createRunnerConfig,
  restartDelayMs,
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

console.log("PASS standalone local server runner is loopback-only and restart-safe");
