import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LOG_BYTES = 10 * 1024 * 1024;
const MAX_LOG_FILES = 5;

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

  const stop = async (signal = "SIGTERM") => {
    stopping = true;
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
      env: { ...env, NODE_ENV: "production", HOSTNAME: config.host, PORT: String(config.port) },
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

  log.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runService().catch((error) => {
    console.error("AJN local service runner failed", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
