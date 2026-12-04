import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBackup } from "../src/server/local-backup.ts";
import {
  confirmPreparedSwap,
  inspectRestoreCandidate,
  prepareActiveSwap,
  restoreToIsolation,
} from "../src/server/local-server-control.ts";

const root = await mkdtemp(path.join(tmpdir(), "ajn-restore-test-"));
const storage = path.join(root, "source-files");
await mkdir(storage, { recursive: true });
await writeFile(path.join(storage, "photo.jpg"), "photo");
const backup = await createBackup({
  backupRoot: path.join(root, "backups"), storageRoot: storage, appVersion: "1", databaseIdentity: "ajn_source",
  configuration: {}, now: new Date("2026-11-24T12:00:00Z"), runPgDump: (target) => writeFile(target, "dump"),
});
const candidate = await inspectRestoreCandidate(backup.directory, { expectedPgMajor: 16, actualPgMajor: 16 });
assert.equal(candidate.valid, true);
await assert.rejects(() => inspectRestoreCandidate(backup.directory, { expectedPgMajor: 16, actualPgMajor: 15 }), /version/i);

const activeStorage = path.join(root, "active");
await mkdir(activeStorage, { recursive: true });
await assert.rejects(() => restoreToIsolation(candidate, {
  isolationRoot: activeStorage, activeStorageRoot: activeStorage, activeDatabase: "ajn_prod", targetDatabase: "ajn_restore_1",
  createIsolationDatabase: async () => {}, dropIsolationDatabase: async () => {},
  runPgRestore: async () => {}, runHealthChecks: async () => ({ ok: true }),
}), /active storage/i);
await assert.rejects(() => restoreToIsolation(candidate, {
  isolationRoot: path.join(root, "isolation"), activeStorageRoot: activeStorage, activeDatabase: "ajn_prod", targetDatabase: "ajn_prod",
  createIsolationDatabase: async () => {}, dropIsolationDatabase: async () => {},
  runPgRestore: async () => {}, runHealthChecks: async () => ({ ok: true }),
}), /active database/i);

const isolationRoot = path.join(root, "isolation");
const report = await restoreToIsolation(candidate, {
  isolationRoot, activeStorageRoot: activeStorage, activeDatabase: "ajn_prod", targetDatabase: "ajn_restore_1",
  createIsolationDatabase: async () => {}, dropIsolationDatabase: async () => {},
  runPgRestore: async () => {}, runHealthChecks: async () => ({ ok: true }),
});
assert.equal(report.ready, true);
await assert.rejects(() => prepareActiveSwap(report, { preRestoreBackupId: "", activeAuthorityId: "shop-1" }), /pre-restore backup/i);
const prepared = await prepareActiveSwap(report, { preRestoreBackupId: "AJN-pre", activeAuthorityId: "shop-1" });
assert.throws(() => confirmPreparedSwap(prepared, "wrong"), /confirmation/i);
assert.equal(confirmPreparedSwap(prepared, prepared.requiredConfirmation).confirmed, true);

const sentinel = path.join(activeStorage, "sentinel.txt");
await writeFile(sentinel, "active");
let droppedFailedDatabase = false;
await assert.rejects(() => restoreToIsolation(candidate, {
  isolationRoot: path.join(root, "failed-isolation"), activeStorageRoot: activeStorage, activeDatabase: "ajn_prod", targetDatabase: "ajn_restore_2",
  createIsolationDatabase: async () => {}, dropIsolationDatabase: async () => { droppedFailedDatabase = true; },
  runPgRestore: async () => { throw new Error("simulated restore failure"); }, runHealthChecks: async () => ({ ok: true }),
}), /simulated restore failure/);
assert.equal(await readFile(sentinel, "utf8"), "active");
assert.equal(droppedFailedDatabase, true);

console.log("PASS restore is isolated, version-gated, backup-gated, confirmation-bound, and leaves active authority untouched");
