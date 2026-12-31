import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startDatabaseLockGuard } from "./database-lock-guard.mjs";

const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_LOG_FILES = 5;
// The cloud ran /api/cron/smart-notifications once a day. On the shop server the runner does it:
// roughly every 22 hours, checked every 15 minutes, so a machine that was off at night catches up soon after it starts.
const SWEEP_EVERY_MS = 22 * 60 * 60 * 1000;
const SWEEP_RETRY_MS = 60 * 60 * 1000;
const SWEEP_CHECK_MS = 15 * 60 * 1000;
const SWEEP_FIRST_CHECK_MS = 2 * 60 * 1000;
const SWEEP_TIMEOUT_MS = 10 * 60 * 1000;
// The Instagram assistant (AJN_AI_CS_TICK=on): ask for new messages this often; one round never overlaps the next.
const ASSISTANT_EVERY_MS = 20 * 1000;
const ASSISTANT_TIMEOUT_MS = 5 * 60 * 1000;

function value(env, key) {
  return String(env[key] ?? "").trim();
}

function isBelowWin32(root, candidate) {
  const relative = path.win32.relative(path.win32.resolve(root), path.win32.resolve(candidate));
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.win32.sep}`) && !path.win32.isAbsolute(relative);
}

export function createRunnerConfig(env = process.env, cwd = process.cwd()) {
  if (value(env, "AJN_RUNTIME_MODE") !== "local")
    throw new Error("AJN service runner requires AJN_RUNTIME_MODE=local");

  const dataRoot = value(env, "AJN_DATA_ROOT");
  if (!dataRoot || !path.win32.isAbsolute(dataRoot))
    throw new Error("AJN_DATA_ROOT must be an absolute Windows path");

  const host = value(env, "AJN_INTERNAL_HOST") || "127.0.0.1";
  if (host !== "127.0.0.1")
    throw new Error("AJN_INTERNAL_HOST must be 127.0.0.1 in local mode");

  const port = Number.parseInt(value(env, "AJN_INTERNAL_PORT") || "3000", 10);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535)
    throw new Error("AJN_INTERNAL_PORT must be an integer between 1024 and 65535");

  const logRoot = path.win32.normalize(value(env, "AJN_LOG_ROOT") || path.win32.join(dataRoot, "Logs"));
  if (!isBelowWin32(dataRoot, logRoot))
    throw new Error("AJN_LOG_ROOT must remain below AJN_DATA_ROOT");

  const serverEntry = path.resolve(cwd, value(env, "AJN_SERVER_ENTRY") || "server.js");
  return {
    dataRoot: path.win32.normalize(dataRoot),
    host,
    port,
    logRoot,
    serverEntry,
    statusFile: path.win32.join(logRoot, "server-status.json"),
  };
}

export function restartDelayMs(restartCount) {
  const attempt = Math.max(0, Number.isFinite(restartCount) ? Math.floor(restartCount) : 0);
  return Math.min(30_000, 1_000 * (2 ** Math.min(attempt, 5)));
}

export function runnerStatus(input = {}) {
  return {
    state: input.pid ? "running" : "stopped",
    pid: input.pid ?? null,
    startedAt: input.startedAt ?? null,
    restartCount: input.restartCount ?? 0,
    lastExit: input.lastExit ?? null,
  };
}

/** Whether the daily sweep should run now, from its saved state (last success / last attempt). */
export function dailySweepDue(state = {}, now = Date.now()) {
  const success = Date.parse(state?.lastSuccessAt ?? "");
  const attempt = Date.parse(state?.lastAttemptAt ?? "");
  if (Number.isFinite(success) && now - success < SWEEP_EVERY_MS) return false;
  const failedSinceSuccess = Number.isFinite(attempt) && (!Number.isFinite(success) || attempt > success);
  if (failedSinceSuccess && now - attempt < SWEEP_RETRY_MS) return false;
  return true;
}

async function readSweepState(filePath, log) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code !== "ENOENT")
      writeStructured(log, "error", `AJN daily sweep state unreadable, treating it as never run: ${error instanceof Error ? error.message : error}`);
    return {};
  }
}

export async function runDailySweep({ config, secret, log, fetchImpl = fetch, now = () => Date.now() }) {
  const stateFile = path.win32.join(config.logRoot, "daily-sweep-last-run.json");
  const state = await readSweepState(stateFile, log);
  if (!dailySweepDue(state, now())) return "not-due";
  const origin = `http://${config.host}:${config.port}`;
  // Only sweep a server that is up; a server still starting is checked again on the next tick.
  const healthy = await fetchImpl(`${origin}/api/healthz`, { signal: AbortSignal.timeout(10_000) })
    .then((response) => response.ok)
    .catch(() => false);
  if (!healthy) return "server-not-ready";
  const startedAt = new Date(now()).toISOString();
  let httpStatus = null;
  let result = null;
  let failure = null;
  try {
    const response = await fetchImpl(`${origin}/api/cron/smart-notifications`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(SWEEP_TIMEOUT_MS),
    });
    httpStatus = response.status;
    result = (await response.text()).slice(0, 4000);
  } catch (error) {
    failure = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
  const ok = httpStatus === 200;
  const next = {
    lastSuccessAt: ok ? startedAt : state.lastSuccessAt ?? null,
    lastAttemptAt: startedAt,
    last: { startedAt, finishedAt: new Date(now()).toISOString(), ok, httpStatus, error: failure, result },
  };
  const temporary = `${stateFile}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}
`, { encoding: "utf8", flag: "w" });
  await rename(temporary, stateFile);
  writeStructured(log, ok ? "info" : "error", `AJN daily sweep ${ok ? "completed" : "failed"} (HTTP ${httpStatus ?? "none"})${failure ? ` ${failure}` : ""}`);
  return ok ? "completed" : "failed";
}

/** One assistant round. Returns its outcome as text, so the caller logs only when it changes. */
export async function runAssistantRound({ config, secret, fetchImpl = fetch }) {
  let response;
  try {
    response = await fetchImpl(`http://${config.host}:${config.port}/api/cron/ai-customer-service`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(ASSISTANT_TIMEOUT_MS),
    });
  } catch (error) {
    return `failed (${error instanceof Error ? error.name : "request error"})`;
  }
  const result = await response.json().catch(() => null);
  if (response.status !== 200) return `failed (HTTP ${response.status})`;
  // Account problems (expired token, no internet) are explained to staff in the assistant's settings page.
  return result?.inbox?.failed ? `running, ${result.inbox.failed} Instagram account(s) unreadable` : "running";
}

async function rotateLog(filePath) {
  const info = await stat(filePath).catch(() => null);
  if (!info || info.size < MAX_LOG_BYTES) return;
  for (let index = MAX_LOG_FILES - 1; index >= 1; index -= 1) {
    const source = `${filePath}.${index}`;
    const target = `${filePath}.${index + 1}`;
    await rename(source, target).catch(() => undefined);
  }
  await rename(filePath, `${filePath}.1`);
}

function writeStructured(stream, level, chunk) {
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  for (const message of lines) {
    stream.write(`${JSON.stringify({ timestamp: new Date().toISOString(), level, message })}\n`);
  }
}

async function writeStatus(filePath, state) {
  const temporary = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(runnerStatus(state), null, 2)}\n`, { encoding: "utf8", flag: "w" });
  await rename(temporary, filePath);
}

export async function runService(options = {}) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const config = createRunnerConfig(env, cwd);
  await mkdir(config.logRoot, { recursive: true });
  const logFile = path.win32.join(config.logRoot, "server.jsonl");
  await rotateLog(logFile);
  const log = createWriteStream(logFile, { flags: "a", encoding: "utf8" });

  let stopping = false;
  let child = null;
  let restartCount = 0;
  let lastExit = null;

  // The sweep authenticates like the cloud cron did. Without a configured CRON_SECRET the runner uses a
  // random one for this process only: it is handed to the server it starts and never written anywhere.
  const sweepEnabled = value(env, "AJN_DAILY_SWEEP") !== "off";
  const sweepSecret = value(env, "CRON_SECRET") || randomBytes(32).toString("hex");
  let sweeping = false;
  const sweepTick = () => {
    if (stopping || sweeping || !sweepEnabled) return;
    sweeping = true;
    runDailySweep({ config, secret: sweepSecret, log })
      .catch((error) => writeStructured(log, "error", `AJN daily sweep could not run: ${error instanceof Error ? error.message : error}`))
      .finally(() => { sweeping = false; });
  };
  const firstSweep = setTimeout(sweepTick, SWEEP_FIRST_CHECK_MS);
  const sweepTimer = setInterval(sweepTick, SWEEP_CHECK_MS);
  let assistantBusy = false;
  let assistantState = "";
  const assistantTimer = value(env, "AJN_AI_CS_TICK") !== "on" ? null : setInterval(() => {
    if (stopping || assistantBusy || !child) return;
    assistantBusy = true;
    runAssistantRound({ config, secret: sweepSecret })
      .then((state) => {
        if (state !== assistantState) writeStructured(log, state === "running" ? "info" : "error", `AJN Instagram assistant ${state}`);
        assistantState = state;
      })
      .finally(() => { assistantBusy = false; });
  }, ASSISTANT_EVERY_MS);
  // Brings the database back after a power cut left a stale postmaster.pid (see database-lock-guard.mjs).
  const stopDatabaseGuard = (options.startDatabaseGuard ?? startDatabaseLockGuard)({
    env, dataRoot: config.dataRoot, log: (level, text) => writeStructured(log, level, text),
  });

  const stop = async (signal = "SIGTERM") => {
    stopping = true;
    clearTimeout(firstSweep);
    clearInterval(sweepTimer);
    clearInterval(assistantTimer);
    stopDatabaseGuard();
    if (child && !child.killed) child.kill(signal);
    await writeStatus(config.statusFile, { restartCount, lastExit });
  };

  process.once("SIGINT", () => { void stop("SIGINT"); });
  process.once("SIGTERM", () => { void stop("SIGTERM"); });

  while (!stopping) {
    const startedAt = new Date().toISOString();
    child = spawn(process.execPath, [config.serverEntry], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, CRON_SECRET: sweepSecret, NODE_ENV: "production", HOSTNAME: config.host, PORT: String(config.port) },
    });
    child.stdout.on("data", (chunk) => writeStructured(log, "info", chunk));
    child.stderr.on("data", (chunk) => writeStructured(log, "error", chunk));
    await writeStatus(config.statusFile, { pid: child.pid, startedAt, restartCount, lastExit });

    lastExit = await new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve(code ?? signal ?? "unknown"));
      child.once("error", (error) => {
        writeStructured(log, "error", error instanceof Error ? error.message : String(error));
        resolve("spawn_error");
      });
    });
    child = null;
    await writeStatus(config.statusFile, { restartCount, lastExit });
    if (stopping) break;
    await new Promise((resolve) => setTimeout(resolve, restartDelayMs(restartCount)));
    restartCount += 1;
  }

  clearTimeout(firstSweep);
  clearInterval(sweepTimer);
  clearInterval(assistantTimer);
  stopDatabaseGuard();
  log.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runService().catch((error) => {
    console.error("AJN local service runner failed", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
