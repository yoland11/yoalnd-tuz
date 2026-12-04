import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const [version, appSourceRaw, desktopSourceRaw, outputRaw] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) || !appSourceRaw || !desktopSourceRaw || !outputRaw)
  throw new Error("Usage: build-local-server-bundle.mjs <semver> <standalone-app> <desktop-artifacts> <new-output-directory>");
const appSource = path.resolve(appSourceRaw); const desktopSource = path.resolve(desktopSourceRaw); const output = path.resolve(outputRaw);
const appStatic = path.join(appSource, ".next", "static");
const staticSource = await stat(appStatic).then(
  (entry) => entry.isDirectory() ? appStatic : null,
  (error) => { if (error.code !== "ENOENT") throw error; return null; },
) ?? path.resolve(appSource, "../static");
if (!(await stat(staticSource)).isDirectory()) throw new Error("Next browser assets directory is missing");
if (!(await stat(path.join(appSource, "server.js"))).isFile()) throw new Error("Next standalone server entry is missing");
await mkdir(output, { recursive: false });
const forbidden = new Set(["data", "backups", "storage", "logs", "tmp", "secrets"]);
const filterFor = (sourceRoot) => (source) => !path.relative(sourceRoot, source).toLowerCase().split(path.sep)
  .some((part) => forbidden.has(part) || part === ".env" || part.startsWith(".env."));
const windowsSource = path.resolve("local-server/windows");
// Next standalone output may contain pnpm-created directory symlinks. Dereference
// them so the offline bundle is self-contained and can be copied on Windows
// machines where creating symlinks requires elevated privileges.
const includeAppFile = filterFor(appSource);
const appOutput = path.join(output, "app");
await cp(appSource, appOutput, {
  recursive: true, dereference: true, errorOnExist: true, force: false, preserveTimestamps: true,
  filter: (source) => {
    const topLevel = path.relative(appSource, source).split(path.sep)[0].toLowerCase();
    return !["output", "graphify-out"].includes(topLevel) && includeAppFile(source);
  },
});

// Dereferencing pnpm's package links changes where Node searches for peers.
// Expose only the peers selected by the standalone trace in app/node_modules.
const tracedPeers = new Set([path.join(appSource, "node_modules", ".pnpm", "node_modules")]);
const projectRoot = await realpath(".");
const externalModules = path.join(appSource, ".next", "node_modules");
const externalEntries = await readdir(externalModules).catch((error) => {
  if (error.code !== "ENOENT") throw error;
  return [];
});
for (const name of externalEntries) {
  const real = await realpath(path.join(externalModules, name));
  const relative = path.relative(projectRoot, real);
  const segments = relative.split(path.sep);
  const store = segments.lastIndexOf(".pnpm");
  if (path.isAbsolute(relative) || segments[0] === ".." || store < 0) continue;
  tracedPeers.add(path.join(appSource, ...segments.slice(0, store + 1), "node_modules"));
}
const appModules = path.join(appOutput, "node_modules");
for (const peers of tracedPeers) {
  const peerDirectory = await stat(peers).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (peerDirectory?.isDirectory())
    await cp(peers, appModules, { recursive: true, dereference: true, force: false, filter: filterFor(peers) });
}

if (staticSource !== appStatic)
  await cp(staticSource, path.join(appOutput, ".next", "static"), {
    recursive: true, dereference: true, errorOnExist: true, force: false, filter: filterFor(staticSource),
  });
const publicOutput = path.join(appOutput, "public");
const publicExists = await stat(publicOutput).then(() => true, (error) => {
  if (error.code !== "ENOENT") throw error;
  return false;
});
if (!publicExists && path.basename(appSource) === "standalone") {
  const publicSource = path.resolve(appSource, "../../public");
  const publicDirectory = await stat(publicSource).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (publicDirectory?.isDirectory())
    await cp(publicSource, publicOutput, {
      recursive: true, dereference: true, errorOnExist: true, force: false, filter: filterFor(publicSource),
    });
}
await cp(desktopSource, path.join(output, "desktop"), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, filter: filterFor(desktopSource) });
await cp(windowsSource, path.join(output, "local-server/windows"), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, filter: filterFor(windowsSource) });
const runnerSource = path.resolve("local-server/runner");
await cp(runnerSource, path.join(output, "local-server/runner"), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, filter: filterFor(runnerSource) });
await cp(path.resolve("local-server/templates"), path.join(output, "local-server/templates"), {
  recursive: true, errorOnExist: true, force: false,
});
await cp(path.resolve("scripts/local-server"), path.join(output, "tools/scripts/local-server"), { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, filter: filterFor(path.resolve("scripts/local-server")) });
await mkdir(path.join(output, "tools/src/server"), { recursive: true });
for (const moduleName of ["local-backup.ts", "local-runtime.ts", "local-server-control.ts", "local-reconciliation.ts"]) {
  await cp(path.resolve("src/server", moduleName), path.join(output, "tools/src/server", moduleName), { errorOnExist: true, force: false });
}
const files = [];
async function walk(current) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const absolute = path.join(current, entry.name); const relative = path.relative(output, absolute).split(path.sep).join("/");
    if (entry.isDirectory()) await walk(absolute);
    else if (entry.isFile()) { const data = await readFile(absolute); const details = await stat(absolute); files.push({ path: relative, size: details.size, sha256: createHash("sha256").update(data).digest("hex") }); }
  }
}
await walk(output); files.sort((a, b) => a.path.localeCompare(b.path));
const generatedAt = process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : new Date().toISOString();
const manifest = { schemaVersion: 1, product: "AJN-ERP-LOCAL", version, generatedAt, minimumSchemaVersion: 1, files };
await writeFile(path.join(output, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({ ok: true, version, files: files.length, output }));
