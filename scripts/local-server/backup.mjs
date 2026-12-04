import path from "node:path";
import { createBackup, enforceBackupRetention, verifyBackup } from "../../src/server/local-backup.ts";

const required = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const backupRoot = path.resolve(required("AJN_BACKUP_ROOT"));
const storageRoot = path.resolve(required("AJN_STORAGE_ROOT"));
const pgDumpPath = path.resolve(required("AJN_PG_DUMP_PATH"));
const databaseUrl = required("DATABASE_URL");
const databaseIdentity = new URL(databaseUrl).pathname.replace(/^\//, "");
if (!databaseIdentity) throw new Error("DATABASE_URL must name a database");

const result = await createBackup({
  backupRoot,
  storageRoot,
  pgDumpPath,
  databaseUrl,
  databaseIdentity,
  appVersion: process.env.AJN_APP_VERSION || "unknown",
  configuration: { runtimeMode: process.env.AJN_RUNTIME_MODE || "local", storageRoot },
});
const verification = await verifyBackup(result.directory);
if (!verification.valid) throw new Error(`Backup verification failed: ${verification.errors.join("; ")}`);
await enforceBackupRetention(backupRoot);
console.log(JSON.stringify({ ok: true, backupId: result.manifest.backupId, createdAt: result.manifest.createdAt }));
