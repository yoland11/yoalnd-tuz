import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  cp, mkdir, open, readFile, readdir, rm, stat, writeFile,
} from "node:fs/promises";
import path from "node:path";

export type BackupManifest = {
  schemaVersion: 1;
  owner: "AJN-ERP";
  backupId: string;
  createdAt: string;
  appVersion: string;
  databaseIdentity: string;
  complete: true;
  files: Array<{ path: string; size: number; sha256: string }>;
  configuration: Record<string, unknown>;
};

export type BackupResult = { directory: string; manifest: BackupManifest };
export type BackupVerification = { valid: boolean; errors: string[]; manifest: BackupManifest | null };
export type BackupRequest = {
  backupRoot: string;
  storageRoot: string;
  appVersion: string;
  databaseIdentity: string;
  configuration: Record<string, unknown>;
  now?: Date;
  pgDumpPath?: string;
  databaseUrl?: string;
  runPgDump?: (target: string) => Promise<void>;
};

const MARKER = "AJN_BACKUP_COMPLETE";

export async function createBackup(input: BackupRequest): Promise<BackupResult> {
  const root = path.resolve(input.backupRoot);
  const storage = path.resolve(input.storageRoot);
  if (root === storage || storage.startsWith(`${root}${path.sep}`))
    throw new Error("Storage root must not be inside the backup root");
  await mkdir(root, { recursive: true });
  const createdAt = (input.now ?? new Date()).toISOString();
  const backupId = `AJN-${createdAt.replace(/[-:.]/g, "")}`;
  const directory = safeChild(root, backupId);
  await mkdir(directory, { recursive: false }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error(`Backup already exists: ${backupId}`);
    throw error;
  });
  try {
    const dumpTarget = path.join(directory, "database.dump");
    if (input.runPgDump) await input.runPgDump(dumpTarget);
    else await runPgDump(input.pgDumpPath, input.databaseUrl, dumpTarget);
    await cp(storage, path.join(directory, "files"), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    const files = await inventory(directory, new Set(["manifest.json", MARKER]));
    const manifest: BackupManifest = {
      schemaVersion: 1, owner: "AJN-ERP", backupId, createdAt,
      appVersion: input.appVersion, databaseIdentity: input.databaseIdentity,
      complete: true, files, configuration: redactConfiguration(input.configuration),
    };
    await writeFile(path.join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    const preflight = await verifyFiles(directory, manifest);
    if (preflight.length) throw new Error(`Backup verification failed: ${preflight.join("; ")}`);
    await writeFile(path.join(directory, MARKER), `${manifest.backupId}\n`, { encoding: "utf8", flag: "wx" });
    const verified = await verifyBackup(directory);
    if (!verified.valid) throw new Error(`Backup completion verification failed: ${verified.errors.join("; ")}`);
    return { directory, manifest };
  } catch (error) {
    // Keep failed sets for diagnosis; without the completion marker they are never considered restorable.
    throw error;
  }
}

export async function verifyBackup(directory: string): Promise<BackupVerification> {
  const errors: string[] = [];
  let manifest: BackupManifest | null = null;
  try {
    manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8")) as BackupManifest;
  } catch { errors.push("manifest missing or invalid"); }
  if (!manifest || manifest.owner !== "AJN-ERP" || manifest.schemaVersion !== 1 || manifest.complete !== true)
    errors.push("manifest ownership or schema invalid");
  if (manifest) {
    try {
      const marker = (await readFile(path.join(directory, MARKER), "utf8")).trim();
      if (marker !== manifest.backupId) errors.push("completion marker mismatch");
    } catch { errors.push("completion marker missing"); }
    errors.push(...await verifyFiles(directory, manifest));
    try {
      const actual = await inventory(directory, new Set(["manifest.json", MARKER]));
      const expected = [...(manifest.files ?? [])].sort((a, b) => a.path.localeCompare(b.path));
      if (JSON.stringify(actual) !== JSON.stringify(expected)) errors.push("backup inventory does not exactly match manifest");
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "backup inventory is invalid");
    }
  }
  return { valid: errors.length === 0, errors, manifest };
}

export async function copyBackupToExternal(source: string, externalRoot: string): Promise<string> {
  const verified = await verifyBackup(source);
  if (!verified.valid || !verified.manifest) throw new Error("Source backup is not valid");
  const root = path.resolve(externalRoot);
  await mkdir(root, { recursive: true });
  const target = safeChild(root, verified.manifest.backupId);
  await cp(source, target, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
  const copied = await verifyBackup(target);
  if (!copied.valid) throw new Error(`External backup verification failed: ${copied.errors.join("; ")}`);
  return target;
}

export async function enforceBackupRetention(
  backupRoot: string,
  policy: { daily: number; weekly: number; monthly: number } = { daily: 14, weekly: 8, monthly: 12 },
): Promise<string[]> {
  const root = path.resolve(backupRoot);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const valid: Array<{ directory: string; manifest: BackupManifest; time: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("AJN-")) continue;
    const directory = safeChild(root, entry.name);
    const checked = await verifyBackup(directory);
    if (checked.valid && checked.manifest)
      valid.push({ directory, manifest: checked.manifest, time: Date.parse(checked.manifest.createdAt) });
  }
  valid.sort((a, b) => b.time - a.time);
  const keep = new Set<string>();
  valid.slice(0, Math.max(0, policy.daily)).forEach((item) => keep.add(item.directory));
  keepBuckets(valid, keep, "week", policy.weekly);
  keepBuckets(valid, keep, "month", policy.monthly);
  const removed: string[] = [];
  for (const item of valid) {
    if (keep.has(item.directory)) continue;
    await rm(item.directory, { recursive: true, force: false });
    removed.push(item.directory);
  }
  return removed;
}

function keepBuckets(items: Array<{ directory: string; time: number }>, keep: Set<string>, kind: "week" | "month", limit: number) {
  const buckets = new Set<string>();
  for (const item of items) {
    const date = new Date(item.time);
    const key = kind === "month"
      ? `${date.getUTCFullYear()}-${date.getUTCMonth()}`
      : `${date.getUTCFullYear()}-${Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 1)) / 604800000)}`;
    if (buckets.has(key) || buckets.size >= Math.max(0, limit)) continue;
    buckets.add(key); keep.add(item.directory);
  }
}

async function runPgDump(executable: string | undefined, databaseUrl: string | undefined, target: string) {
  if (!executable || !path.isAbsolute(executable)) throw new Error("An absolute pg_dump executable path is required");
  if (!databaseUrl) throw new Error("Database URL is required");
  const connection = new URL(databaseUrl);
  if (connection.protocol !== "postgres:" && connection.protocol !== "postgresql:") throw new Error("Database URL must use PostgreSQL");
  const database = connection.pathname.replace(/^\//, "");
  if (!database || !connection.hostname || !connection.username) throw new Error("Database URL must include host, user, and database");
  const args = [
    "--format=custom", "--file", target,
    "--host", connection.hostname,
    "--port", connection.port || "5432",
    "--username", decodeURIComponent(connection.username),
    "--dbname", decodeURIComponent(database),
    "--no-password",
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, PGPASSWORD: decodeURIComponent(connection.password) },
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += String(chunk).slice(0, 2000); });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`pg_dump failed (${code}): ${stderr}`)));
  });
}

async function inventory(root: string, excluded: Set<string>) {
  const output: BackupManifest["files"] = [];
  async function walk(current: string) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (excluded.has(relative)) continue;
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) {
        const details = await stat(absolute);
        output.push({ path: relative, size: details.size, sha256: await sha256(absolute) });
      } else throw new Error(`unsupported or symbolic entry: ${relative}`);
    }
  }
  await walk(root);
  return output.sort((a, b) => a.path.localeCompare(b.path));
}

async function verifyFiles(root: string, manifest: BackupManifest) {
  const errors: string[] = [];
  for (const file of manifest.files ?? []) {
    let absolute: string;
    try { absolute = safeChild(root, file.path); } catch { errors.push(`unsafe path: ${file.path}`); continue; }
    try {
      const details = await stat(absolute);
      if (!details.isFile() || details.size !== file.size) errors.push(`size mismatch: ${file.path}`);
      else if (await sha256(absolute) !== file.sha256) errors.push(`hash mismatch: ${file.path}`);
    } catch { errors.push(`missing file: ${file.path}`); }
  }
  return errors;
}

async function sha256(file: string) {
  const handle = await open(file, "r");
  const hash = createHash("sha256");
  try { for await (const chunk of handle.createReadStream()) hash.update(chunk); }
  finally { await handle.close(); }
  return hash.digest("hex");
}

function safeChild(root: string, child: string) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, child);
  if (resolved === base || !resolved.startsWith(`${base}${path.sep}`)) throw new Error("Path escapes configured root");
  return resolved;
}

function redactConfiguration(input: Record<string, unknown>) {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (/(url|password|secret|token|key|credential)/i.test(key)) output[key] = "[REDACTED]";
    else if (/(root|path|directory)/i.test(key)) output[key] = path.basename(String(value));
    else output[key] = value;
  }
  return output;
}
