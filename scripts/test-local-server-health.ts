import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBackup } from "../src/server/local-backup";
import {
  getLocalServerHealth,
  LocalServerAuthorizationError,
  LocalServerFeatureDisabledError,
} from "../src/server/local-server-health";

const admin = { id: 1, role: "admin", permissions: ["backup"] };
const localRuntime = {
  mode: "local" as const,
  storageProvider: "local" as const,
  appBaseUrl: "https://ajn.local",
  databaseUrl: "postgresql://ajn:top-secret@127.0.0.1:5432/ajn",
  dataRoot: "C:\\AJN-ERP\\Data",
  storageRoot: "C:\\AJN-ERP\\Data\\Storage",
  backupRoot: "C:\\AJN-ERP\\Data\\Backups",
  logsRoot: "C:\\AJN-ERP\\Data\\Logs",
};

await assert.rejects(
  getLocalServerHealth({ id: 2, role: "manager", permissions: ["backup"] }, { runtime: localRuntime }),
  LocalServerAuthorizationError,
);
await assert.rejects(
  getLocalServerHealth(admin, {
    runtime: {
      mode: "cloud", storageProvider: "supabase", appBaseUrl: "https://erp.test",
      databaseUrl: "postgresql://db", supabaseUrl: "https://project.supabase.co",
      supabaseServiceKey: "secret", supabaseBucket: "assets",
    },
  }),
  LocalServerFeatureDisabledError,
);

const health = await getLocalServerHealth(admin, {
  runtime: localRuntime,
  now: () => new Date("2026-11-24T09:00:00.000Z"),
  uptimeSeconds: () => 3600,
  version: "1.2.3",
  probeDatabase: async () => { throw new Error("postgresql://ajn:top-secret@127.0.0.1/ajn unavailable"); },
  storageStats: async () => ({ usedBytes: 1200, freeBytes: 8800, totalBytes: 10000 }),
  backupSummary: async () => ({ lastBackupAt: "2026-11-24T08:00:00.000Z", status: "ok", fileCount: 2 }),
  activeDevices: async () => [{ id: "session-1", label: "Chrome على Windows", portal: "admin", lastActiveAt: "2026-11-24T08:59:00.000Z" }],
  localAddresses: () => ["https://192.168.1.20", "https://8.8.8.8", "https://127.0.0.1"],
  timeoutMs: 25,
});
assert.equal(health.overallStatus, "degraded");
assert.equal(health.database.status, "down");
assert.equal(health.storage.status, "ok");
assert.deepEqual(health.localAddresses, ["https://192.168.1.20"]);
assert.equal(health.connectedDevices.length, 1);
const serialized = JSON.stringify(health);
assert.doesNotMatch(serialized, /top-secret|C:\\\\AJN-ERP|postgresql:\/\//i);

const timedOut = await getLocalServerHealth(admin, {
  runtime: localRuntime,
  probeDatabase: async () => new Promise<never>(() => undefined),
  timeoutMs: 10,
});
assert.equal(timedOut.database.status, "down");

const scratch = await mkdtemp(path.join(os.tmpdir(), "ajn-backup-health-"));
const backupRoot = path.join(scratch, "Backups");
const storageRoot = path.join(scratch, "Storage");
await mkdir(storageRoot);
await writeFile(path.join(storageRoot, "attachment.txt"), "test attachment");
const { manifest } = await createBackup({
  backupRoot, storageRoot, appVersion: "1.0.4", databaseIdentity: "ajn_test",
  configuration: {}, now: new Date("2026-11-25T08:00:00Z"),
  runPgDump: (target) => writeFile(target, "isolated dump fixture"),
});
const getInstalledStatus = () => getLocalServerHealth(admin, {
  runtime: { ...localRuntime, backupRoot, storageRoot },
  probeDatabase: async () => {}, activeDevices: async () => [],
});
const completed = await getInstalledStatus();
assert.equal(completed.backup.status, "ok", "finds the scheduled backup directory");
assert.equal(completed.backup.lastBackupAt, manifest.createdAt);
assert.equal(completed.backup.fileCount, 2, "database and attachment are counted from the manifest");
const incomplete = path.join(backupRoot, "AJN-20261125T090000000Z");
await mkdir(incomplete);
await writeFile(path.join(incomplete, "database.dump"), "attempt without completion marker");
await writeFile(path.join(backupRoot, "unrelated.txt"), "not a backup");
const recentFailure = await getInstalledStatus();
assert.equal(recentFailure.backup.lastBackupAt, manifest.createdAt, "keeps the last completed backup date");
assert.equal(recentFailure.backup.status, "degraded", "reports a newer incomplete backup");
assert.equal(recentFailure.overallStatus, "degraded");

console.log("PASS local server health is admin-only, bounded, degraded-aware, and redacted");
