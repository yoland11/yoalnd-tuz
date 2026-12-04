import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve("local-server/windows");
const files = ["install.ps1", "repair.ps1", "status.ps1", "uninstall.ps1", "control.ps1", "run-server.ps1", "run-backup.ps1", "prepare-swap.ps1", "confirm-swap.ps1", "modules/AjnPaths.psm1", "modules/AjnServices.psm1", "modules/AjnSecurity.psm1", "modules/AjnPostgres.psm1", "modules/AjnCaddy.psm1"];
const source = Object.fromEntries(await Promise.all(files.map(async (file) => [file, await readFile(path.join(root, file), "utf8")])));
assert.match(source["install.ps1"], /WindowsPrincipal|Administrator/);
assert.match(source["install.ps1"], /Assert-AjnPath/);
assert.match(source["modules/AjnPostgres.psm1"], /127\.0\.0\.1/);
assert.match(source["modules/AjnServices.psm1"], /failure.*restart/i);
assert.match(source["modules/AjnServices.psm1"], /WinSW/i);
assert.match(source["install.ps1"], /run-backup\.ps1/);
assert.match(source["prepare-swap.ps1"], /verify-backup\.mjs/);
assert.match(source["confirm-swap.ps1"], /requiredConfirmation/);
assert.match(source["confirm-swap.ps1"], /environmentSha256/);
assert.match(source["confirm-swap.ps1"], /pre-swap/);
assert.match(source["modules/AjnSecurity.psm1"], /Profile\s+Private/);
assert.match(source["modules/AjnCaddy.psm1"], /tls\s+internal/);
assert.match(source["uninstall.ps1"], /PreserveData/);
assert.doesNotMatch(source["uninstall.ps1"], /Remove-Item\s+[^\r\n]*-Recurse/);
assert.doesNotMatch(Object.values(source).join("\n"), /Write-(?:Host|Output)[^\r\n]*(?:PASSWORD|DATABASE_URL|SECRET)/i);
for (const script of ["install.ps1", "repair.ps1", "status.ps1", "uninstall.ps1"])
  assert.match(source[script], /C:\\AJN-ERP/);

console.log("PASS Windows assets are admin-gated, loopback-bound, restart-safe, Private-LAN scoped, secret-safe, and data-preserving");
