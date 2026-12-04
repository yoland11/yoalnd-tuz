import path from "node:path";
import { verifyBackup } from "../../src/server/local-backup.ts";
const candidate = process.argv[2];
if (!candidate || !path.isAbsolute(candidate)) throw new Error("Absolute backup path is required");
const result = await verifyBackup(candidate);
console.log(JSON.stringify(result));
if (!result.valid) process.exitCode = 2;
