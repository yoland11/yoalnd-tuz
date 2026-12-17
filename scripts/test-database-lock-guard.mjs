import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  GUARD_GRACE_MS, GUARD_MAX_REPAIRS, createDatabaseGuardTick, databaseTarget, lockOwnerMayBeLive,
  parseConfiguredPort, parsePgServicePath, parsePostmasterPid, probePort, repairDatabaseLock,
  startDatabaseLockGuard, windowsSystem,
} from "../local-server/runner/database-lock-guard.mjs";

// 2026-12-16: after a power cut the shop's PostgreSQL (port 55496) refused to start with
// `lock file "postmaster.pid" already exists ... Is another postmaster (PID 8412) running`, because Windows had
// given its old process number to another cluster's postmaster. The guard must bring it back, and must never
// touch a lock that may belong to a running server.

// --- parsing ---------------------------------------------------------------------------------------------
assert.deepEqual(databaseTarget("postgres://u:p@127.0.0.1:55496/ajn"), { host: "127.0.0.1", port: 55496 });
assert.deepEqual(databaseTarget("postgresql://u@localhost/ajn"), { host: "127.0.0.1", port: 5432 });
assert.equal(databaseTarget("postgres://u:p@db.example.com:5432/ajn"), null, "a database on another machine is not ours to repair");
assert.equal(databaseTarget("mysql://127.0.0.1/x"), null);
assert.equal(databaseTarget(""), null);
assert.deepEqual(parsePostmasterPid("8412\nC:/AJN-ERP/Data/PostgreSQL17-Review-x\n1765900000\n55496\n\n127.0.0.1\n"),
  { pid: 8412, dataDir: "C:/AJN-ERP/Data/PostgreSQL17-Review-x", port: 55496 });
assert.deepEqual(parsePostmasterPid(""), { pid: null, dataDir: null, port: null });
assert.equal(parseConfiguredPort("#port = 5432\nport = 5433  # main\n", "port = '55496'\n"), 55496, "postgresql.auto.conf overrides postgresql.conf");
assert.equal(parseConfiguredPort("# nothing\n", null), null);
assert.deepEqual(parsePgServicePath('"C:\\Program Files\\PostgreSQL\\17\\bin\\pg_ctl.exe" runservice -N "AJN-PG17-Review-95df" -D "C:\\AJN-ERP\\Data\\PostgreSQL17-Review-95df" -w'),
  { dataDir: "C:\\AJN-ERP\\Data\\PostgreSQL17-Review-95df" });
assert.equal(parsePgServicePath('"C:\\AJN-ERP\\App\\AJN-ERP.exe"'), null);
const pg16 = { name: "postgres.exe", commandLine: '"C:/AJN-ERP/App/PostgreSQL/bin/postgres.exe" -D "C:\\AJN-ERP\\Data\\PostgreSQL"' };
assert.equal(lockOwnerMayBeLive(pg16, "C:\\AJN-ERP\\Data\\PostgreSQL17-Review-95df"), false, "the 2026-12-16 case: another cluster holds the number");
assert.equal(lockOwnerMayBeLive(pg16, "c:/ajn-erp/data/postgresql/"), true, "its own postmaster is live");
assert.equal(lockOwnerMayBeLive({ name: "postgres.exe", commandLine: '-D "C:\\AJN-ERP\\Data\\PostgreSQL17-Review-95df"' }, "C:\\AJN-ERP\\Data\\PostgreSQL"), false, "a longer folder name is not a match");
assert.equal(lockOwnerMayBeLive({ name: "postgres.exe", commandLine: null }, "C:\\x"), true, "an unreadable command line is treated as live");
assert.equal(lockOwnerMayBeLive({ name: "chrome.exe", commandLine: "chrome" }, "C:\\x"), false);
assert.equal(lockOwnerMayBeLive(null, "C:\\x"), false);

// --- one repair, against real files and a fake Windows -----------------------------------------------------
const scratch = await mkdtemp(path.join(os.tmpdir(), "ajn-lock-guard-"));
try {
  const dataRoot = path.win32.join(scratch, "Data");
  const live = path.win32.join(dataRoot, "PostgreSQL17-Review-95df");
  const other = path.win32.join(dataRoot, "PostgreSQL");
  const outside = path.win32.join(scratch, "Elsewhere");
  for (const dir of [live, other, outside]) await mkdir(dir, { recursive: true });
  await writeFile(path.win32.join(live, "postgresql.conf"), "port = 5432\n");
  await writeFile(path.win32.join(live, "postgresql.auto.conf"), "port = 55496\n");
  await writeFile(path.win32.join(other, "postgresql.conf"), "port = 15432\n");
  await writeFile(path.win32.join(outside, "postgresql.conf"), "port = 55496\n");
  const service = (name, state, dir) => ({ name, state, pathName: `"C:\\pg\\pg_ctl.exe" runservice -N "${name}" -D "${dir}" -w` });
  const writeLock = (pid) => writeFile(path.win32.join(live, "postmaster.pid"), `${pid}\n${live}\n1765900000\n55496\n\n127.0.0.1\n`);
  const lockState = async () => (await readdir(live)).filter((name) => name.startsWith("postmaster.pid")).sort();
  const fake = ({ state = "Stopped", owner = pg16, startsDatabase = true } = {}) => {
    const calls = { started: [], listed: 0 };
    let up = false;
    return {
      calls,
      probe: async () => up,
      system: {
        listPgServices: async () => { calls.listed += 1; return [service("AJN-PG17-Review-95df", state, live), service("AJN-PostgreSQL", "Running", other), service("Outside", "Stopped", outside)]; },
        processInfo: async () => owner,
        startService: async (name) => { calls.started.push(name); if (startsDatabase) up = true; },
      },
    };
  };
  const target = { host: "127.0.0.1", port: 55496 };
  const fast = { waitMs: 4_000, sleep: async () => {}, now: () => new Date("2026-12-16T19:40:00.000Z") };

  let world = fake();
  await writeLock(8412);
  let result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "moved-stale-lock");
  assert.equal(result.stalePid, 8412);
  assert.equal(result.databaseUp, true);
  assert.deepEqual(world.calls.started, ["AJN-PG17-Review-95df"], "only the shop's database service is started");
  assert.deepEqual(await lockState(), ["postmaster.pid.stale-20261216T194000000Z"], "the stale lock is moved aside, never deleted");
  assert.match(await readFile(path.win32.join(live, "postmaster.pid.stale-20261216T194000000Z"), "utf8"), /^8412\n/);

  world = fake({ owner: { name: "postgres.exe", commandLine: `"C:/pg/postgres.exe" -D "${live}"` } });
  await writeLock(9000);
  result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "none");
  assert.match(result.reason, /may still serve this database/);
  assert.deepEqual(world.calls.started, [], "a lock whose postmaster may be running is left alone");
  assert.ok((await lockState()).includes("postmaster.pid"));

  world = fake({ owner: { name: "postgres.exe", commandLine: null } });
  result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "none", "an unreadable owner is never treated as stale");

  world = fake({ state: "Running" });
  result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "none");
  assert.match(result.reason, /is Running/, "a service that is still starting is not interfered with");
  assert.ok((await lockState()).includes("postmaster.pid"));

  world = fake();
  await rm(path.win32.join(live, "postmaster.pid"));
  result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "started-service", "a stopped database without a lock is simply started");
  assert.deepEqual(world.calls.started, ["AJN-PG17-Review-95df"]);

  world = fake();
  world.probe = async () => true;
  result = await repairDatabaseLock({ target, dataRoot, ...world, ...fast });
  assert.equal(result.action, "none");
  assert.equal(world.calls.listed, 0, "nothing is inspected while the database answers");

  world = fake();
  result = await repairDatabaseLock({ target: { host: "127.0.0.1", port: 59999 }, dataRoot, ...world, ...fast });
  assert.match(result.reason, /no AJN database service uses this port/, "services outside the data root are ignored");
  assert.deepEqual(world.calls.started, []);

  // --- the watch loop ------------------------------------------------------------------------------------
  let clock = 0; let repairs = 0; let up = false; const logs = [];
  const tick = createDatabaseGuardTick({
    target, dataRoot, log: (level, text) => logs.push({ level, text }), probe: async () => up, clock: () => clock,
    repair: async () => { repairs += 1; return { action: "none", reason: "lock file is unreadable" }; },
  });
  await tick(); clock += GUARD_GRACE_MS - 1; await tick();
  assert.equal(repairs, 0, "no repair during the first minute: PostgreSQL may still be recovering");
  for (let i = 0; i < 6; i += 1) { clock += 60_000; await tick(); }
  assert.equal(repairs, GUARD_MAX_REPAIRS, "at most three repair attempts while the database stays down");
  assert.equal(logs.length, 1, "a repeated finding is logged once");
  assert.ok(!logs[0].text.includes("postgres://"), "logs never contain the connection string");
  up = true; await tick(); up = false; clock += GUARD_GRACE_MS; await tick(); await tick();
  assert.equal(repairs, GUARD_MAX_REPAIRS, "a new outage starts a new grace period");
  clock += GUARD_GRACE_MS; await tick();
  assert.equal(repairs, GUARD_MAX_REPAIRS + 1, "and gets its own attempts once the grace period passes");

  let probed = 0;
  const probe = async () => { probed += 1; return true; };
  for (const options of [
    { platform: "linux", env: { DATABASE_URL: "postgres://u:p@127.0.0.1:55496/a" } },
    { platform: "win32", env: { DATABASE_URL: "postgres://u:p@127.0.0.1:55496/a", AJN_DB_LOCK_GUARD: "off" } },
    { platform: "win32", env: { DATABASE_URL: "postgres://u:p@db.example.com:5432/a" } },
  ]) startDatabaseLockGuard({ ...options, dataRoot, log: () => {}, probe })();
  assert.equal(probed, 0, "the guard stays off outside Windows, when switched off, and for a remote database");
} finally {
  await rm(scratch, { recursive: true, force: true });
}

// --- optional: the real failure with two real PostgreSQL clusters ---------------------------------------------
const realIndex = process.argv.indexOf("--real");
if (realIndex === -1) {
  console.log("PASS database lock guard: stale postmaster.pid moved aside and the service started; live or unreadable locks, running services and other folders left alone (real two-cluster reproduction: run with --real <PostgreSQL 16 bin> <PostgreSQL 17 bin>)");
  process.exit(0);
}

// As on the shop PC: the shop's database is PostgreSQL 17 (B); the process that got its old number is a
// PostgreSQL 16 postmaster (A). PostgreSQL 17 refuses to start in that case.
const [binA, binB] = [process.argv[realIndex + 1], process.argv[realIndex + 2]];
if (process.platform !== "win32" || ![binA, binB].every((bin) => bin && existsSync(path.join(bin, "pg_ctl.exe"))))
  throw new Error("--real needs Windows, a PostgreSQL 16 bin folder and a PostgreSQL 17 bin folder");
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer().listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); }).on("error", reject);
});
// stdio "ignore": a started postmaster inherits pg_ctl's handles, so piped output would never reach end-of-file.
const pgCtl = (bin, ...args) => spawnSync(path.join(bin, "pg_ctl.exe"), args, { stdio: "ignore", windowsHide: true, timeout: 90_000 });
const step = (text) => console.error(`[real] ${text}`);
const realRoot = await mkdtemp(path.join(os.tmpdir(), "ajn-lock-guard-real-"));
const dataRoot = path.win32.join(realRoot, "Data");
const clusterA = path.win32.join(dataRoot, "PostgreSQL");
const clusterB = path.win32.join(dataRoot, "PostgreSQL17-Review-test");
try {
  const ports = { A: await freePort(), B: await freePort() };
  for (const [dir, port, bin] of [[clusterA, ports.A, binA], [clusterB, ports.B, binB]]) {
    execFileSync(path.join(bin, "initdb.exe"), ["-D", dir, "-U", "guardtest", "--auth=trust", "--no-sync", "-E", "UTF8"], { stdio: "ignore", windowsHide: true });
    await writeFile(path.win32.join(dir, "postgresql.auto.conf"), `port = ${port}\nlisten_addresses = '127.0.0.1'\nlogging_collector = off\n`);
  }
  const start = (dir) => pgCtl(dir === clusterA ? binA : binB, "start", "-w", "-t", "30", "-D", dir, "-l", `${dir}.log`);
  step("starting A (PostgreSQL 16) and B (PostgreSQL 17)");
  assert.equal(start(clusterA).status, 0, "cluster A starts");
  assert.equal(start(clusterB).status, 0, "cluster B starts");
  const pidA = parsePostmasterPid(await readFile(path.win32.join(clusterA, "postmaster.pid"), "utf8")).pid;
  const pidB = parsePostmasterPid(await readFile(path.win32.join(clusterB, "postmaster.pid"), "utf8")).pid;

  step(`A postmaster ${pidA}, B postmaster ${pidB}; cutting B's power`);
  // Power cut for B: its postmaster dies without cleaning up, so postmaster.pid stays.
  execFileSync("taskkill.exe", ["/F", "/T", "/PID", String(pidB)], { stdio: "ignore", windowsHide: true });
  for (let i = 0; i < 40 && await probePort({ host: "127.0.0.1", port: ports.B }, 500); i += 1) await new Promise((r) => setTimeout(r, 250));
  assert.ok(existsSync(path.win32.join(clusterB, "postmaster.pid")), "the crash left postmaster.pid behind");
  // Next boot: Windows hands B's old number to A's postmaster.
  const lockB = await readFile(path.win32.join(clusterB, "postmaster.pid"), "utf8");
  await writeFile(path.win32.join(clusterB, "postmaster.pid"), lockB.replace(/^\d+/, String(pidA)));
  await new Promise((r) => setTimeout(r, 3_000));
  step(`B's lock now names ${pidA}; A answers: ${await probePort({ host: "127.0.0.1", port: ports.A })}; starting B again`);
  const refused = start(clusterB);
  step(`B start exit ${refused.status}`);
  assert.notEqual(refused.status, 0, "B now refuses to start");
  assert.match(await readFile(`${clusterB}.log`, "utf8"), /lock file "postmaster\.pid" already exists/, "with the exact error seen on 2026-12-16");

  step("running the guard");
  const result = await repairDatabaseLock({
    target: { host: "127.0.0.1", port: ports.B },
    dataRoot,
    system: {
      listPgServices: async () => [
        { name: "AJN-Test-A", state: "Running", pathName: `"${binA}\\pg_ctl.exe" runservice -N "AJN-Test-A" -D "${clusterA}" -w` },
        { name: "AJN-Test-B", state: "Stopped", pathName: `"${binB}\\pg_ctl.exe" runservice -N "AJN-Test-B" -D "${clusterB}" -w` },
      ],
      processInfo: windowsSystem.processInfo,
      startService: async () => { const run = start(clusterB); if (run.status !== 0) throw new Error(`pg_ctl start exited ${run.status}`); },
    },
    waitMs: 30_000,
  });
  assert.equal(result.action, "moved-stale-lock", JSON.stringify(result));
  assert.equal(result.stalePid, pidA);
  assert.equal(result.databaseUp, true, "B answers again");
  assert.ok(await probePort({ host: "127.0.0.1", port: ports.A }), "A was never touched");
  assert.equal(parsePostmasterPid(await readFile(path.win32.join(clusterA, "postmaster.pid"), "utf8")).pid, pidA);
  const again = await repairDatabaseLock({ target: { host: "127.0.0.1", port: ports.B }, dataRoot, system: windowsSystem });
  assert.equal(again.action, "none", "nothing more to do once it answers");
  console.log(`PASS database lock guard (real): B refused to start with the 2026-12-16 error; the guard read PID ${pidA} as cluster A's postmaster, moved B's lock aside, started B, and A kept running`);
} finally {
  pgCtl(binB, "stop", "-m", "fast", "-w", "-D", clusterB);
  pgCtl(binA, "stop", "-m", "fast", "-w", "-D", clusterA);
  await new Promise((r) => setTimeout(r, 1_000));
  // Never let a cleanup error hide the result above.
  await rm(realRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch((error) => console.error(`cleanup left ${realRoot}: ${error.code}`));
}
