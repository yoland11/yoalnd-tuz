import { spawn } from "node:child_process";
import { access, readFile, rename } from "node:fs/promises";
import net from "node:net";
import path from "node:path";

// After a power cut PostgreSQL on Windows leaves its postmaster.pid lock file behind, holding the old process
// number. This PC runs several PostgreSQL clusters that all start together at boot, and Windows hands out
// nearly the same process numbers every boot. When another cluster's postmaster gets the old number, the shop's
// database refuses to start:
//   FATAL: lock file "postmaster.pid" already exists / HINT: Is another postmaster (PID n) running ...
// and every screen fails until someone restarts the PC. This happened on 2026-12-16.
//
// The guard only acts when the database port refuses connections and the database's Windows service is stopped.
// It then proves the lock file is stale (its process is not a PostgreSQL serving this data directory), moves it
// aside (never deletes it) and starts the service. PostgreSQL still runs its own checks when it starts, and
// still refuses if any old process of that cluster survives.

export const GUARD_GRACE_MS = 60_000;
export const GUARD_CHECK_MS = 60_000;
export const GUARD_MAX_REPAIRS = 3;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function databaseTarget(databaseUrl) {
  let url;
  try { url = new URL(String(databaseUrl ?? "")); } catch { return null; }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
  if (!LOCAL_HOSTS.has(url.hostname)) return null;
  const port = Number.parseInt(url.port || "5432", 10);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  return { host: url.hostname === "localhost" ? "127.0.0.1" : url.hostname.replace(/^\[|\]$/g, ""), port };
}

export function normalizeDir(value) {
  return path.win32.normalize(String(value ?? "").trim().replace(/^"|"$/g, "").replaceAll("/", "\\"))
    .replace(/\\+$/, "").toLowerCase();
}

function isBelow(root, candidate) {
  const base = normalizeDir(root);
  const dir = normalizeDir(candidate);
  return Boolean(base) && dir.startsWith(`${base}\\`) && dir.length > base.length + 1;
}

// postmaster.pid: 1 = postmaster PID, 2 = data directory, 3 = start time, 4 = port, ...
export function parsePostmasterPid(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const pid = Number.parseInt(lines[0] ?? "", 10);
  const port = Number.parseInt(lines[3] ?? "", 10);
  return {
    pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null,
    dataDir: (lines[1] ?? "").trim() || null,
    port: Number.isSafeInteger(port) && port > 0 ? port : null,
  };
}

// The last `port = n` wins, and postgresql.auto.conf (passed last) overrides postgresql.conf.
export function parseConfiguredPort(...configTexts) {
  let port = null;
  for (const text of configTexts) {
    for (const line of String(text ?? "").split(/\r?\n/)) {
      const match = /^\s*port\s*=\s*'?(\d+)'?\s*(?:#.*)?$/i.exec(line);
      if (match) port = Number.parseInt(match[1], 10);
    }
  }
  return port;
}

// "C:\...\pg_ctl.exe" runservice -N "AJN-PG17-Review-..." -D "C:\AJN-ERP\Data\PostgreSQL17-Review-..." -w
export function parsePgServicePath(pathName) {
  const text = String(pathName ?? "");
  if (!/pg_ctl(\.exe)?"?\s+runservice\b/i.test(text)) return null;
  const dir = /\s-D\s+(?:"([^"]+)"|(\S+))/.exec(text);
  return dir ? { dataDir: dir[1] ?? dir[2] } : null;
}

// True when the process holding the lock's number is a PostgreSQL started for this data directory, or when that
// cannot be ruled out (for example its command line is unreadable).
export function lockOwnerMayBeLive(processInfo, dataDir) {
  if (!processInfo) return false;
  const name = String(processInfo.name ?? "").toLowerCase();
  if (name !== "postgres.exe" && name !== "postgres") return false;
  if (processInfo.commandLine == null) return true;
  const commandLine = String(processInfo.commandLine).replaceAll("/", "\\").toLowerCase();
  const dir = normalizeDir(dataDir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // The whole directory name, not a prefix of a longer one (Data\PostgreSQL vs Data\PostgreSQL17-Review-...).
  return new RegExp(`(^|[\\s"'=])${dir}\\\\?(?=$|[\\s"'])`).test(commandLine);
}

export function probePort({ host, port }, timeoutMs = 2_000) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (open) => { socket.destroy(); resolve(open); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += String(chunk).slice(0, 2000); });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve(stdout.trim()) : reject(new Error(`powershell failed (${code}): ${stderr.trim()}`)));
  });
}

function asArray(json) {
  if (!json) return [];
  const value = JSON.parse(json);
  return Array.isArray(value) ? value : [value];
}

export const windowsSystem = {
  async listPgServices() {
    const rows = asArray(await runPowerShell(
      "Get-CimInstance Win32_Service | Where-Object { $_.PathName -match 'pg_ctl' } | Select-Object Name, State, PathName | ConvertTo-Json -Compress",
    ));
    return rows.map((row) => ({ name: row.Name, state: row.State, pathName: row.PathName }));
  },
  async processInfo(pid) {
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    const rows = asArray(await runPowerShell(
      `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object Name, CommandLine | ConvertTo-Json -Compress`,
    ));
    return rows.length ? { name: rows[0].Name, commandLine: rows[0].CommandLine ?? null } : null;
  },
  async startService(name) {
    if (!/^[A-Za-z0-9_.-]+$/.test(String(name))) throw new Error("unexpected service name");
    await runPowerShell(`Start-Service -Name '${name}'`);
  },
};

const readText = (file) => readFile(file, "utf8").catch(() => null);
const exists = (file) => access(file).then(() => true, () => false);

// One repair attempt. Returns what was found and done; never throws for an expected situation.
export async function repairDatabaseLock({
  target, dataRoot, system = windowsSystem, probe = probePort, now = () => new Date(),
  waitMs = 60_000, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (await probe(target)) return { action: "none", reason: "database port answers" };
  const services = [];
  for (const service of await system.listPgServices()) {
    const parsed = parsePgServicePath(service.pathName);
    if (!parsed || !isBelow(dataRoot, parsed.dataDir)) continue;
    const dataDir = parsed.dataDir;
    const lockFile = path.win32.join(dataDir, "postmaster.pid");
    const lock = parsePostmasterPid(await readText(lockFile));
    const configured = parseConfiguredPort(
      await readText(path.win32.join(dataDir, "postgresql.conf")),
      await readText(path.win32.join(dataDir, "postgresql.auto.conf")),
    );
    if ((lock.port ?? configured) === target.port) services.push({ ...service, dataDir, lockFile, lock });
  }
  if (services.length !== 1)
    return { action: "none", reason: services.length ? "several database services use this port" : "no AJN database service uses this port" };

  const [service] = services;
  if (String(service.state).toLowerCase() !== "stopped")
    return { action: "none", reason: `database service ${service.name} is ${service.state}`, service: service.name };

  let movedTo = null;
  if (await exists(service.lockFile)) {
    if (service.lock.pid === null)
      return { action: "none", reason: "lock file is unreadable", service: service.name };
    if (lockOwnerMayBeLive(await system.processInfo(service.lock.pid), service.dataDir))
      return { action: "none", reason: `process ${service.lock.pid} may still serve this database`, service: service.name };
    movedTo = `${service.lockFile}.stale-${now().toISOString().replace(/[-:.]/g, "")}`;
    await rename(service.lockFile, movedTo);
  }
  await system.startService(service.name);
  for (let waited = 0; waited < waitMs; waited += 2_000) {
    if (await probe(target)) break;
    await sleep(2_000);
  }
  const up = await probe(target);
  return {
    action: movedTo ? "moved-stale-lock" : "started-service",
    service: service.name,
    stalePid: movedTo ? service.lock.pid : null,
    movedTo: movedTo ? path.win32.basename(movedTo) : null,
    databaseUp: up,
  };
}

// One check of the watch loop: after GUARD_GRACE_MS of refused connections it tries a repair, at most
// GUARD_MAX_REPAIRS times until the database answers again.
export function createDatabaseGuardTick({ target, dataRoot, log, system = windowsSystem, probe = probePort, clock = () => Date.now(), repair = repairDatabaseLock }) {
  let downSince = null; let repairs = 0; let running = false; let lastReason = "";
  return async function tick() {
    if (running) return;
    running = true;
    try {
      if (await probe(target)) { downSince = null; repairs = 0; lastReason = ""; return; }
      downSince ??= clock();
      if (clock() - downSince < GUARD_GRACE_MS || repairs >= GUARD_MAX_REPAIRS) return;
      repairs += 1;
      const result = await repair({ target, dataRoot, system, probe });
      if (result.action !== "none" || result.reason !== lastReason)
        log("warn", JSON.stringify({ event: "database_lock_guard", port: target.port, attempt: repairs, ...result }));
      lastReason = result.reason ?? "";
    } catch (error) {
      log("error", JSON.stringify({ event: "database_lock_guard", port: target.port, error: error instanceof Error ? error.message : String(error) }));
    } finally {
      running = false;
    }
  };
}

// Watches the database while the server runs. Returns a stop function. Off outside Windows, for a database that
// is not on this PC, or with AJN_DB_LOCK_GUARD=off.
export function startDatabaseLockGuard({ env, dataRoot, log, system = windowsSystem, probe = probePort, platform = process.platform }) {
  const target = databaseTarget(env.DATABASE_URL);
  if (platform !== "win32" || String(env.AJN_DB_LOCK_GUARD ?? "").trim() === "off" || !target || !dataRoot) return () => {};
  const tick = createDatabaseGuardTick({ target, dataRoot, log, system, probe });
  const first = setTimeout(() => { void tick(); }, 5_000);
  const timer = setInterval(() => { void tick(); }, GUARD_CHECK_MS);
  return () => { clearTimeout(first); clearInterval(timer); };
}
