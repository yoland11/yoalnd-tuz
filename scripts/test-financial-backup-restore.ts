import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { createBackup, verifyBackup } from "../src/server/local-backup";
import { inspectRestoreCandidate, restoreToIsolation } from "../src/server/local-server-control";
import { assertSafeTestDatabase } from "./lib/test-database-guard.mjs";

const safe = assertSafeTestDatabase();
const target = new URL(safe.url);
assert.equal(target.hostname, "127.0.0.1");
const pgDump = process.env.AJN_PG_DUMP_PATH;
const pgRestore = process.env.AJN_PG_RESTORE_PATH;
assert.ok(pgDump && pgRestore);
const id = randomUUID().replaceAll("-", "").slice(0, 12);
const sourceName = `ajn_backup_source_test_${id}`;
const restorePrefix = `ajn_backup_restore_test_${id.slice(0, 5)}`;
const directory = await mkdtemp(path.join(tmpdir(), "ajn-financial-backup-test-"));
const storage = path.join(directory, "source-attachments");
const receipt = "AJN isolated receipt fixture";
const admin = new pg.Pool({ connectionString: safe.url });
const owned = new Set<string>();
const exec = promisify(execFile);
function connection(database: string) {
  const url = new URL(target);
  url.pathname = database;
  return url.toString();
}
async function create(database: string) {
  assert.ok(database === sourceName || new RegExp(`^${restorePrefix}_[a-f0-9]{12}$`).test(database));
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
  owned.add(database);
}
async function drop(database: string) {
  assert.ok(owned.has(database));
  await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
  owned.delete(database);
}
const inspectSql = `
  SELECT opening_balance::text, current_balance::text,
    (SELECT sum(debit)::text FROM fixture_entries) AS debits,
    (SELECT sum(credit)::text FROM fixture_entries) AS credits
  FROM fixture_cash WHERE code = 'MASTER'
`;
const source = new pg.Pool({ connectionString: connection(sourceName) });
try {
  await create(sourceName);
  await mkdir(storage);
  await writeFile(path.join(storage, "receipt.txt"), receipt);
  await source.query(`
    CREATE TABLE fixture_cash (code text PRIMARY KEY, opening_balance numeric(16,2), current_balance numeric(16,2));
    CREATE TABLE fixture_entries (id integer PRIMARY KEY, debit numeric(16,2), credit numeric(16,2));
    INSERT INTO fixture_cash VALUES ('MASTER', 700.25, 815.90);
    INSERT INTO fixture_entries VALUES (1, 115.65, 0), (2, 0, 115.65);
  `);
  const before = (await source.query(inspectSql)).rows;
  const backup = await createBackup({
    backupRoot: path.join(directory, "backups"),
    storageRoot: storage,
    appVersion: "finance-test",
    databaseIdentity: sourceName,
    pgDumpPath: pgDump,
    databaseUrl: connection(sourceName),
    configuration: { runtimeMode: "local" },
  });
  assert.equal((await verifyBackup(backup.directory)).valid, true);
  const candidate = await inspectRestoreCandidate(backup.directory, { expectedPgMajor: 17, actualPgMajor: 17 });
  const report = await restoreToIsolation(candidate, {
    isolationRoot: path.join(directory, "restored"),
    activeStorageRoot: storage,
    activeDatabase: sourceName,
    targetDatabase: restorePrefix,
    createIsolationDatabase: create,
    dropIsolationDatabase: drop,
    runPgRestore: async (dump, database) => {
      assert.ok(owned.has(database) && database !== sourceName);
      await exec(pgRestore, ["--exit-on-error", "--no-owner", "--host", "127.0.0.1", "--port", target.port,
        "--username", decodeURIComponent(target.username), "--dbname", database, dump],
      { windowsHide: true, env: { ...process.env, PGHOSTADDR: "127.0.0.1", PGPASSWORD: decodeURIComponent(target.password) } });
    },
    runHealthChecks: async ({ database, storageRoot }) => {
      const restored = new pg.Pool({ connectionString: connection(database) });
      try {
        assert.deepEqual((await restored.query(inspectSql)).rows, before);
        assert.equal(await readFile(path.join(storageRoot, "receipt.txt"), "utf8"), receipt);
        return { ok: true, reconciliation: true };
      } finally {
        await restored.end();
      }
    },
  });
  assert.equal(report.ready, true);
  assert.deepEqual((await source.query(inspectSql)).rows, before);
  console.log("PASS financial dump, manifest and attachment verification, isolated restore, and exact balance/ledger comparison");
} finally {
  await source.end();
  for (const database of owned) await drop(database);
  await admin.end();
}
