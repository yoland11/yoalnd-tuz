import os from "node:os";
import { constants, type Dirent } from "node:fs";
import { access, lstat, opendir, readFile, readdir, stat, statfs } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { getAjnRuntimeConfig, type AjnRuntimeConfig, type LocalRuntimeConfig } from "./local-runtime";
import type { BackupManifest } from "./local-backup";

export type LocalServerActor = { id: number; role: string; permissions: readonly string[] };
export type ProbeStatus = "ok" | "degraded" | "down" | "unknown";

export type LocalServerHealth = {
  generatedAt: string;
  overallStatus: "healthy" | "degraded";
  runtimeMode: "local";
  application: { status: "online"; version: string; uptimeSeconds: number };
  database: { status: ProbeStatus; latencyMs: number | null; message: string };
  storage: { status: ProbeStatus; usedBytes: number | null; freeBytes: number | null; totalBytes: number | null; message: string };
  backup: { status: ProbeStatus; lastBackupAt: string | null; fileCount: number; message: string };
  localAddresses: string[];
  connectedDevices: Array<{ id: string; label: string; portal: string | null; lastActiveAt: string }>;
};

type StorageStats = { usedBytes: number; freeBytes: number; totalBytes: number };
type BackupSummary = { lastBackupAt: string | null; status: ProbeStatus; fileCount: number };
type ActiveDevice = LocalServerHealth["connectedDevices"][number];

export type LocalServerHealthDependencies = {
  runtime?: AjnRuntimeConfig;
  now?: () => Date;
  uptimeSeconds?: () => number;
  version?: string;
  probeDatabase?: () => Promise<void>;
  storageStats?: (runtime: LocalRuntimeConfig) => Promise<StorageStats>;
  backupSummary?: (runtime: LocalRuntimeConfig) => Promise<BackupSummary>;
  activeDevices?: () => Promise<ActiveDevice[]>;
  localAddresses?: (runtime: LocalRuntimeConfig) => string[];
  timeoutMs?: number;
};

export class LocalServerAuthorizationError extends Error {
  constructor() { super("Administrator access is required"); this.name = "LocalServerAuthorizationError"; }
}

export class LocalServerFeatureDisabledError extends Error {
  constructor() { super("Local server management is available only in local mode"); this.name = "LocalServerFeatureDisabledError"; }
}

async function bounded<T>(label: string, timeoutMs: number, operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} probe timed out`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function getLocalServerHealth(
  actor: LocalServerActor,
  dependencies: LocalServerHealthDependencies = {},
): Promise<LocalServerHealth> {
  if (actor.role !== "admin") throw new LocalServerAuthorizationError();
  const runtime = dependencies.runtime ?? getAjnRuntimeConfig();
  if (runtime.mode !== "local") throw new LocalServerFeatureDisabledError();
  const now = dependencies.now?.() ?? new Date();
  const timeoutMs = Math.max(10, Math.min(10_000, dependencies.timeoutMs ?? 2_500));

  const databaseStarted = performance.now();
  let database: LocalServerHealth["database"];
  try {
    await bounded("database", timeoutMs, dependencies.probeDatabase ?? defaultDatabaseProbe);
    database = { status: "ok", latencyMs: Math.round(performance.now() - databaseStarted), message: "متصلة" };
  } catch {
    database = { status: "down", latencyMs: null, message: "تعذر الاتصال بقاعدة البيانات المحلية" };
  }

  let storage: LocalServerHealth["storage"];
  try {
    const stats = await bounded("storage", timeoutMs, () =>
      (dependencies.storageStats ?? defaultStorageStats)(runtime),
    );
    storage = { status: "ok", ...stats, message: "متاح" };
  } catch {
    storage = { status: "down", usedBytes: null, freeBytes: null, totalBytes: null, message: "تعذر فحص التخزين المحلي" };
  }

  let backup: LocalServerHealth["backup"];
  try {
    const summary = await bounded("backup", timeoutMs, () =>
      (dependencies.backupSummary ?? defaultBackupSummary)(runtime),
    );
    backup = {
      ...summary,
      message: summary.status === "degraded" ? "آخر محاولة نسخ لم تكتمل"
        : summary.status === "down" ? "تعذر العثور على نسخة احتياطية مكتملة"
        : summary.lastBackupAt ? "تم العثور على نسخة احتياطية" : "لا توجد نسخة احتياطية بعد",
    };
  } catch {
    backup = { status: "unknown", lastBackupAt: null, fileCount: 0, message: "تعذر قراءة حالة النسخ الاحتياطي" };
  }

  let connectedDevices: ActiveDevice[] = [];
  try {
    connectedDevices = await bounded("devices", timeoutMs, dependencies.activeDevices ?? defaultActiveDevices);
  } catch {
    connectedDevices = [];
  }

  const degraded = database.status !== "ok" || storage.status !== "ok" || backup.status === "down" || backup.status === "degraded";
  return {
    generatedAt: now.toISOString(),
    overallStatus: degraded ? "degraded" : "healthy",
    runtimeMode: "local",
    application: {
      status: "online",
      version: dependencies.version ?? process.env.npm_package_version ?? "0.0.0",
      uptimeSeconds: Math.max(0, Math.floor((dependencies.uptimeSeconds ?? process.uptime)())),
    },
    database,
    storage,
    backup,
    localAddresses: (dependencies.localAddresses ?? defaultLocalAddresses)(runtime)
      .filter(isSafeLanUrl)
      .slice(0, 8),
    connectedDevices: connectedDevices.slice(0, 50),
  };
}

async function defaultDatabaseProbe() {
  await db.execute(sql`select 1`);
}

async function directoryBytes(root: string): Promise<number> {
  let total = 0;
  let visited = 0;
  const pending = [root];
  while (pending.length && visited < 100_000) {
    const directory = pending.pop()!;
    const handle = await opendir(directory);
    for await (const entry of handle) {
      visited += 1;
      const item = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(item);
      else if (entry.isFile()) total += (await stat(item)).size;
      if (visited >= 100_000) break;
    }
  }
  return total;
}

async function defaultStorageStats(runtime: LocalRuntimeConfig): Promise<StorageStats> {
  await access(runtime.storageRoot, constants.R_OK | constants.W_OK);
  const [disk, usedBytes] = await Promise.all([statfs(runtime.storageRoot), directoryBytes(runtime.storageRoot)]);
  const totalBytes = Number(disk.blocks) * Number(disk.bsize);
  const freeBytes = Number(disk.bavail) * Number(disk.bsize);
  return { usedBytes, freeBytes, totalBytes };
}

async function defaultBackupSummary(runtime: LocalRuntimeConfig): Promise<BackupSummary> {
  let entries;
  try {
    entries = await readdir(runtime.backupRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { lastBackupAt: null, status: "unknown", fileCount: 0 };
  }
  const candidates = entries
    .filter((entry) => entry.isDirectory() && /^AJN-\d{8}T\d{9}Z$/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();

  for (const [index, id] of candidates.entries()) {
    const directory = path.join(runtime.backupRoot, id);
    const manifestPath = path.join(directory, "manifest.json");
    const markerPath = path.join(directory, "AJN_BACKUP_COMPLETE");
    // Backups are hashed by the backup job and restore verifier. The dashboard
    // polls frequently, so only inspect the completion marker and dump metadata.
    try {
      const [manifestInfo, markerInfo, dumpInfo] = await Promise.all([
        lstat(manifestPath), lstat(markerPath), lstat(path.join(directory, "database.dump")),
      ]);
      if (!manifestInfo.isFile() || !markerInfo.isFile() || !dumpInfo.isFile() || !dumpInfo.size) continue;
      const marker = (await readFile(markerPath, "utf8")).trim();
      if (marker !== id) continue;
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as BackupManifest | null;
      if (!manifest || manifest.owner !== "AJN-ERP" || manifest.schemaVersion !== 1 || manifest.complete !== true ||
        manifest.backupId !== id || !Array.isArray(manifest.files)) continue;
      const completedAt = new Date(manifest.createdAt);
      if (!Number.isFinite(completedAt.getTime()) || `AJN-${completedAt.toISOString().replace(/[-:.]/g, "")}` !== id) continue;
      const dump = manifest.files.find((file) => file?.path === "database.dump");
      if (dump?.size !== dumpInfo.size) continue;
      return { lastBackupAt: completedAt.toISOString(), status: index === 0 ? "ok" : "degraded", fileCount: manifest.files.length };
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return { lastBackupAt: null, status: candidates.length ? "down" : "unknown", fileCount: 0 };
}

async function defaultActiveDevices(): Promise<ActiveDevice[]> {
  const result = await db.execute(sql`
    select session_id, portal, user_agent, coalesce(last_active_at, created_at) as last_active_at
    from admin_sessions
    where revoked_at is null and expires_at > now()
      and coalesce(last_active_at, created_at) > now() - interval '15 minutes'
    order by coalesce(last_active_at, created_at) desc
    limit 50
  `);
  const rows = ((result as any)?.rows ?? result ?? []) as any[];
  return rows.map((row) => ({
    id: String(row.session_id ?? "unknown"),
    label: safeDeviceLabel(row.user_agent),
    portal: row.portal ? String(row.portal).slice(0, 24) : null,
    lastActiveAt: new Date(row.last_active_at).toISOString(),
  }));
}

function safeDeviceLabel(userAgent: unknown): string {
  const ua = String(userAgent ?? "");
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "متصفح";
  const device = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Macintosh/.test(ua) ? "macOS" : "جهاز";
  return `${browser} على ${device}`;
}

function defaultLocalAddresses(runtime: LocalRuntimeConfig): string[] {
  const base = new URL(runtime.appBaseUrl);
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || !isPrivateIpv4(entry.address)) continue;
      const url = new URL(base.toString());
      url.hostname = entry.address;
      addresses.push(url.origin);
    }
  }
  return [...new Set(addresses)];
}

function isPrivateIpv4(host: string): boolean {
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  const match = /^172\.(\d{1,2})\./.exec(host);
  return !!match && Number(match[1]) >= 16 && Number(match[1]) <= 31;
}

function isSafeLanUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && isPrivateIpv4(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}
