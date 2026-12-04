import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { reconcileSnapshots } from "../../src/server/local-reconciliation.ts";

const [sourcePath, targetPath, filesManifestPath, reportPath] = process.argv.slice(2).map((value) => path.resolve(value || ""));
if (!process.argv[5]) throw new Error("Source snapshot, target snapshot, files manifest, and report path are required");
const source = JSON.parse(await readFile(sourcePath, "utf8"));
const target = JSON.parse(await readFile(targetPath, "utf8"));
const files = JSON.parse(await readFile(filesManifestPath, "utf8"));
const report = reconcileSnapshots(source, target, new Set((files.objects || []).map((item) => item.localReference)));
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({ ok: report.ok, report: reportPath }));
if (!report.ok) process.exitCode = 2;
