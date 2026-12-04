import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  copyBackupToExternal,
  createBackup,
  enforceBackupRetention,
  verifyBackup,
} from "../src/server/local-backup";

const root = await mkdtemp(path.join(tmpdir(), "ajn-backup-test-"));
const files = path.join(root, "data", "files");
const backups = path.join(root, "backups");
await mkdir(files, { recursive: true });
await writeFile(path.join(files, "receipt.txt"), "AJN receipt", "utf8");

const dump = async (target: string) => {
  await writeFile(target, "fake custom pg dump", "utf8");
};
const first = await createBackup({
  backupRoot: backups,
  storageRoot: files,
  appVersion: "test-1",
  databaseIdentity: "ajn_test",
  runPgDump: dump,
  now: new Date("2026-11-24T10:00:00.000Z"),
  configuration: { mode: "local", databaseUrl: "postgres://secret", storageRoot: files },
});
assert.equal((await verifyBackup(first.directory)).valid, true);
assert.equal(first.manifest.complete, true);
assert.equal(JSON.stringify(first.manifest.configuration).includes("secret"), false);

await assert.rejects(() => createBackup({
  backupRoot: backups, storageRoot: files, appVersion: "test-1", databaseIdentity: "ajn_test",
  runPgDump: dump, now: new Date("2026-11-24T10:00:00.000Z"), configuration: {},
}), /already exists/i);

await writeFile(path.join(first.directory, "database.dump"), "tampered", "utf8");
assert.equal((await verifyBackup(first.directory)).valid, false);

const incomplete = path.join(backups, "AJN-2026-11-25T000000000Z-incomplete");
await mkdir(incomplete, { recursive: true });
await writeFile(path.join(incomplete, "manifest.json"), "{}", "utf8");
assert.equal((await verifyBackup(incomplete)).valid, false);

const unknown = path.join(backups, "do-not-delete");
await mkdir(unknown, { recursive: true });
await writeFile(path.join(unknown, "owner.txt"), "user", "utf8");
await enforceBackupRetention(backups, { daily: 0, weekly: 0, monthly: 0 });
assert.equal(await readFile(path.join(unknown, "owner.txt"), "utf8"), "user");

const valid = await createBackup({
  backupRoot: backups, storageRoot: files, appVersion: "test-1", databaseIdentity: "ajn_test",
  runPgDump: dump, now: new Date("2026-11-26T10:00:00.000Z"), configuration: {},
});
const usb = path.join(root, "usb");
const copied = await copyBackupToExternal(valid.directory, usb);
assert.equal((await verifyBackup(copied)).valid, true);
await writeFile(path.join(copied, "unlisted.txt"), "injected", "utf8");
assert.equal((await verifyBackup(copied)).valid, false);

const backupSource = await readFile(new URL("../src/server/local-backup.ts", import.meta.url), "utf8");
assert.match(backupSource, /PGPASSWORD/);
assert.doesNotMatch(backupSource, /spawn\(executable, \["--format=custom", "--file", target, databaseUrl\]/);

console.log("PASS local backups are immutable, verified, redacted, retained safely, and USB-copy verified");
