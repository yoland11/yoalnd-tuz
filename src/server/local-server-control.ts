import { randomUUID } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { verifyBackup, type BackupManifest } from "./local-backup";
import { createBackup } from "./local-backup";
import { getAjnRuntimeConfig } from "./local-runtime";

export type RestoreCandidate = {
  id: string;
  backupPath: string;
  manifest: BackupManifest;
  valid: true;
  postgresMajor: number;
};

export type RestoreReport = {
  runId: string;
  candidateId: string;
  targetDatabase: string;
  isolatedStorageRoot: string;
  ready: boolean;
  health: Record<string, unknown>;
};

export type PreparedSwap = {
  preparationId: string;
  candidateId: string;
  report: RestoreReport;
  preRestoreBackupId: string;
  activeAuthorityId: string;
  requiredConfirmation: string;
  preparedAt: string;
};

export async function inspectRestoreCandidate(
  backupPath: string,
  versions: { expectedPgMajor: number; actualPgMajor: number; allowVersionMismatch?: boolean },
): Promise<RestoreCandidate> {
  const checked = await verifyBackup(path.resolve(backupPath));
  if (!checked.valid || !checked.manifest) throw new Error(`Invalid backup manifest: ${checked.errors.join("; ")}`);
  if (versions.expectedPgMajor !== versions.actualPgMajor && !versions.allowVersionMismatch)
    throw new Error(`PostgreSQL version mismatch: backup ${versions.expectedPgMajor}, target ${versions.actualPgMajor}`);
  return {
    id: checked.manifest.backupId,
    backupPath: path.resolve(backupPath),
    manifest: checked.manifest,
    valid: true,
    postgresMajor: versions.expectedPgMajor,
  };
}

export async function restoreToIsolation(
  candidate: RestoreCandidate,
  options: {
    isolationRoot: string;
    activeStorageRoot: string;
    activeDatabase: string;
    targetDatabase: string;
    createIsolationDatabase: (database: string) => Promise<void>;
    dropIsolationDatabase: (database: string) => Promise<void>;
    runPgRestore: (dumpPath: string, targetDatabase: string) => Promise<void>;
    runHealthChecks: (input: { database: string; storageRoot: string }) => Promise<{ ok: boolean } & Record<string, unknown>>;
  },
): Promise<RestoreReport> {
  if (!candidate.valid) throw new Error("Restore candidate is not valid");
  if (options.targetDatabase === options.activeDatabase) throw new Error("Refusing to restore into the active database");
  const isolationBase = path.resolve(options.isolationRoot);
  const activeStorage = path.resolve(options.activeStorageRoot);
  if (isolationBase === activeStorage || isolationBase.startsWith(`${activeStorage}${path.sep}`) || activeStorage.startsWith(`${isolationBase}${path.sep}`))
    throw new Error("Isolation root overlaps active storage");
  const runId = `restore-${Date.now()}-${randomUUID()}`;
  const targetPrefix = options.targetDatabase.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 30) || "ajn_restore";
  const isolatedDatabase = `${targetPrefix}_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  if (isolatedDatabase === options.activeDatabase) throw new Error("Generated isolation database conflicts with active database");
  const runRoot = safeChild(isolationBase, runId);
  const isolatedStorageRoot = path.join(runRoot, "files");
  await mkdir(isolationBase, { recursive: true });
  await mkdir(runRoot, { recursive: false });
  let databaseCreated = false;
  try {
    await options.createIsolationDatabase(isolatedDatabase);
    databaseCreated = true;
    await options.runPgRestore(path.join(candidate.backupPath, "database.dump"), isolatedDatabase);
    await cp(path.join(candidate.backupPath, "files"), isolatedStorageRoot, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    const health = await options.runHealthChecks({ database: isolatedDatabase, storageRoot: isolatedStorageRoot });
    if (!health.ok) throw new Error("Isolated restore health checks failed");
    return { runId, candidateId: candidate.id, targetDatabase: isolatedDatabase, isolatedStorageRoot, ready: true, health };
  } catch (error) {
    // Only the exact run-owned isolation directory is cleaned; active authority is never touched.
    await rm(runRoot, { recursive: true, force: true });
    if (databaseCreated) {
      try { await options.dropIsolationDatabase(isolatedDatabase); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], "Isolated restore failed and its run-owned database cleanup also failed"); }
    }
    throw error;
  }
}

export async function prepareActiveSwap(
  report: RestoreReport,
  input: { preRestoreBackupId: string; activeAuthorityId: string },
): Promise<PreparedSwap> {
  if (!report.ready) throw new Error("Restore report is not ready");
  if (!input.preRestoreBackupId.trim()) throw new Error("A verified pre-restore backup is required");
  if (!input.activeAuthorityId.trim()) throw new Error("Active authority identity is required");
  const preparationId = randomUUID();
  return {
    preparationId, candidateId: report.candidateId, report,
    preRestoreBackupId: input.preRestoreBackupId,
    activeAuthorityId: input.activeAuthorityId,
    requiredConfirmation: `SWAP ${report.candidateId} ${preparationId}`,
    preparedAt: new Date().toISOString(),
  };
}

export function confirmPreparedSwap(prepared: PreparedSwap, typedConfirmation: string) {
  if (typedConfirmation !== prepared.requiredConfirmation) throw new Error("Typed confirmation does not match the prepared candidate");
  return { confirmed: true as const, preparationId: prepared.preparationId, candidateId: prepared.candidateId };
}

function safeChild(root: string, child: string) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, child);
  if (resolved === base || !resolved.startsWith(`${base}${path.sep}`)) throw new Error("Path escapes isolation root");
  return resolved;
}

export async function createLocalManualBackup() {
  const runtime = getAjnRuntimeConfig();
  if (runtime.mode !== "local") throw new Error("Local backup is available only in local mode");
  const pgDumpPath = String(process.env.AJN_PG_DUMP_PATH ?? "").trim();
  if (!pgDumpPath || !path.win32.isAbsolute(pgDumpPath)) throw new Error("AJN_PG_DUMP_PATH must be an absolute Windows path");
  const databaseIdentity = new URL(runtime.databaseUrl).pathname.replace(/^\//, "");
  return createBackup({
    backupRoot: runtime.backupRoot,
    storageRoot: runtime.storageRoot,
    pgDumpPath,
    databaseUrl: runtime.databaseUrl,
    databaseIdentity,
    appVersion: process.env.npm_package_version || "unknown",
    configuration: { mode: runtime.mode, storageProvider: runtime.storageProvider, storageRoot: runtime.storageRoot },
  });
}
