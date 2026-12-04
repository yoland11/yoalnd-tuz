import { createRequire } from "node:module";
import path from "node:path";
import { fetchPublishedCatalog, syncPublishedCatalog } from "./product-catalog-sync.mjs";

const origin = "https://alijan-koshat.vercel.app";
try {
  const [appRoot, option] = process.argv.slice(2);
  if (!appRoot || !path.isAbsolute(appRoot) || (option !== "--preview" && option !== "--apply")) {
    throw new Error("Supply an absolute installed AJN app path and --preview or --apply");
  }
  if (process.env.AJN_RUNTIME_MODE !== "local" || process.env.AJN_ENV !== "test" ||
      process.env.ALLOW_TEST_WRITES !== "true" || !process.env.TEST_DATABASE_URL) {
    throw new Error("The catalog pull requires the installed AJN test profile and an explicit test database");
  }
  const target = new URL(process.env.TEST_DATABASE_URL);
  if (target.protocol !== "postgresql:" || target.hostname !== "127.0.0.1" || target.port !== "15432" ||
      !/^\/ajn_workstation_test(?:_[a-f0-9]{12})?$/.test(target.pathname) || target.search || target.hash) {
    throw new Error("The approved catalog target must be the installed localhost AJN workstation test database");
  }
  const catalog = await fetchPublishedCatalog(origin);
  const requireFromApp = createRequire(path.join(appRoot, "package.json"));
  const { Pool } = requireFromApp("pg");
  const pool = new Pool({ connectionString: target.href, max: 1, connectionTimeoutMillis: 5000 });
  try {
    const report = await syncPublishedCatalog(pool, {
      origin, ...catalog, apply: option === "--apply", expectedDataDirectory: "C:\\AJN-ERP\\Data\\PostgreSQL",
    });
    console.log(JSON.stringify({ ok: true, checkedAt: new Date().toISOString(), ...report }));
  } finally {
    await pool.end();
  }
} catch (error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : null;
  const message = error instanceof Error && !code && !/(?:postgres(?:ql)?:\/\/|password|user=)/i.test(error.message)
    ? error.message : "Catalog pull failed. The online catalog and local accounting data were not changed.";
  console.log(JSON.stringify({ ok: false, checkedAt: new Date().toISOString(), code, message }));
  process.exitCode = 1;
}
