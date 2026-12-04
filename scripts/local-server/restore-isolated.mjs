import path from "node:path";
import { spawn } from "node:child_process";
import { inspectRestoreCandidate, restoreToIsolation } from "../../src/server/local-server-control.ts";

const value = (name) => {
  const found = process.env[name]?.trim();
  if (!found) throw new Error(`${name} is required`);
  return found;
};
const pgRestore = path.resolve(value("AJN_PG_RESTORE_PATH"));
const createDb = path.resolve(value("AJN_CREATEDB_PATH"));
const dropDb = path.resolve(value("AJN_DROPDB_PATH"));
const verifier = path.resolve(value("AJN_RESTORE_VERIFY_PATH"));
const candidate = await inspectRestoreCandidate(path.resolve(value("AJN_RESTORE_CANDIDATE")), {
  expectedPgMajor: Number(value("AJN_BACKUP_PG_MAJOR")), actualPgMajor: Number(value("AJN_LOCAL_PG_MAJOR")),
  allowVersionMismatch: process.env.AJN_ALLOW_PG_VERSION_MISMATCH === "1",
});
const run = (args) => new Promise((resolve, reject) => {
  const child = spawn(pgRestore, args, { shell: false, windowsHide: true, stdio: "inherit" });
  child.on("error", reject); child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`pg_restore failed (${code})`)));
});
const runDatabaseTool = (executable, database) => new Promise((resolve, reject) => {
  const child = spawn(executable, ["--host", "127.0.0.1", "--username", value("AJN_LOCAL_DB_USER"), database], { shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PGPASSWORD: value("AJN_LOCAL_DB_PASSWORD") } });
  let stderr = ""; child.stderr.on("data", (chunk) => { stderr += String(chunk).slice(0, 4000); });
  child.on("error", reject); child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`database tool failed (${code}): ${stderr}`)));
});
const verify = (database, storageRoot) => new Promise((resolve, reject) => {
  const child = spawn(verifier, ["--database", database, "--storage-root", storageRoot], { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = ""; let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += String(chunk).slice(0, 100000); });
  child.stderr.on("data", (chunk) => { stderr += String(chunk).slice(0, 4000); });
  child.on("error", reject);
  child.on("exit", (code) => {
    if (code !== 0) return reject(new Error(`restore verifier failed (${code}): ${stderr}`));
    try {
      const report = JSON.parse(stdout);
      if (report.ok !== true || report.schema !== true || report.reconciliation !== true) throw new Error("verification report is incomplete");
      resolve(report);
    } catch (error) { reject(error); }
  });
});
await run(["--list", path.join(candidate.backupPath, "database.dump")]);
const report = await restoreToIsolation(candidate, {
  isolationRoot: path.resolve(value("AJN_RESTORE_ISOLATION_ROOT")),
  activeStorageRoot: path.resolve(value("AJN_STORAGE_ROOT")),
  activeDatabase: value("AJN_ACTIVE_DATABASE_NAME"), targetDatabase: value("AJN_RESTORE_DATABASE_NAME"),
  createIsolationDatabase: (database) => runDatabaseTool(createDb, database),
  dropIsolationDatabase: (database) => runDatabaseTool(dropDb, database),
  runPgRestore: (dump, database) => run(["--exit-on-error", "--no-owner", "--dbname", database, dump]),
  runHealthChecks: ({ database, storageRoot }) => verify(database, storageRoot),
});
console.log(JSON.stringify(report));
