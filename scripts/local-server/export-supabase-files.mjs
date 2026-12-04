import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const inventoryPath = path.resolve(process.argv[2] || "");
const stagingRoot = path.resolve(process.argv[3] || "");
const baseUrl = process.env.AJN_MIGRATION_STORAGE_URL?.trim();
const readToken = process.env.AJN_MIGRATION_STORAGE_READ_TOKEN?.trim();
if (!process.argv[2] || !process.argv[3] || !baseUrl || !readToken) throw new Error("Inventory, staging root, storage URL, and read token are required");
if (process.env.AJN_MIGRATION_STORAGE_ACCESS !== "read-only") throw new Error("Historical export requires a read-only storage credential");
const inventory = JSON.parse(await readFile(inventoryPath, "utf8"));
if (!Array.isArray(inventory?.objects)) throw new Error("Inventory must contain an objects array");
await mkdir(stagingRoot, { recursive: true });
const exported = [];
for (const item of inventory.objects) {
  const key = String(item.key || "").replaceAll("\\", "/");
  if (!key || key.startsWith("/") || key.split("/").includes("..")) throw new Error(`Unsafe object key: ${key}`);
  const target = path.resolve(stagingRoot, key);
  if (!target.startsWith(`${stagingRoot}${path.sep}`)) throw new Error(`Object escapes staging root: ${key}`);
  const response = await fetch(new URL(`/storage/v1/object/authenticated/${key.split("/").map(encodeURIComponent).join("/")}`, baseUrl), { headers: { authorization: `Bearer ${readToken}` } });
  if (!response.ok) throw new Error(`Object export failed (${response.status}): ${key}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (item.size != null && Number(item.size) !== data.length) throw new Error(`Content length mismatch: ${key}`);
  const sha256 = createHash("sha256").update(data).digest("hex");
  if (item.sha256 && item.sha256 !== sha256) throw new Error(`Checksum mismatch: ${key}`);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data, { flag: "wx" });
  exported.push({ key, localReference: key, size: data.length, sha256, contentType: response.headers.get("content-type") });
}
await writeFile(path.join(stagingRoot, "export-manifest.json"), `${JSON.stringify({ schemaVersion: 1, sourceInventory: path.basename(inventoryPath), objects: exported }, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({ ok: true, exported: exported.length }));
