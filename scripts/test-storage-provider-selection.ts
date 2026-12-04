import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LocalStorageProvider, SupabaseStorageProvider, createStorageProvider } from "../src/server/storage";
import { getAjnRuntimeConfig } from "../src/server/local-runtime";

const calls: Array<{ url: string; init?: RequestInit }> = [];
const fetchImpl: typeof fetch = async (input, init) => {
  calls.push({ url: String(input), init });
  return new Response("", { status: 200, headers: { "content-length": "5" } });
};

const cloud = createStorageProvider(
  {
    mode: "cloud",
    storageProvider: "supabase",
    appBaseUrl: "https://erp.example.test",
    databaseUrl: "postgresql://ajn:secret@db.example.test:5432/ajn",
    supabaseUrl: "https://project.supabase.co/",
    supabaseServiceKey: "service-role-secret",
    supabaseBucket: "ajn-uploads",
  },
  { fetchImpl },
);
assert.ok(cloud instanceof SupabaseStorageProvider);

const bytes = Buffer.from("hello");
const stored = await cloud.put({
  category: "documents",
  originalName: "receipt 1.txt",
  mime: "text/plain",
  bytes,
  checksum: createHash("sha256").update(bytes).digest("hex"),
  actor: { id: 7, isAdmin: false, permissions: [] },
  access: { visibility: "private", ownerId: 7 },
});
assert.match(stored.ref, /^ajn-supabase:\/\/ajn-uploads\/documents\/[0-9a-f-]{36}$/);
assert.equal(calls.length, 1);
assert.match(calls[0]!.url, /^https:\/\/project\.supabase\.co\/storage\/v1\/object\/ajn-uploads\/documents\/[0-9a-f-]{36}$/);
const headers = new Headers(calls[0]!.init?.headers);
assert.equal(headers.get("authorization"), "Bearer service-role-secret");
assert.equal(headers.get("apikey"), "service-role-secret");
assert.equal(headers.get("content-type"), "text/plain");
assert.equal(headers.get("x-upsert"), "false");

const compatibilityUpload = await cloud.uploadObject({
  bucket: "private-files",
  path: "research/44/report.pdf",
  mime: "application/pdf",
  bytes: Buffer.from("%PDF-test"),
  upsert: false,
});
assert.equal(compatibilityUpload.status, 200);
assert.equal(
  calls.at(-1)?.url,
  "https://project.supabase.co/storage/v1/object/private-files/research/44/report.pdf",
);
assert.equal(
  cloud.publicObjectUrl("ajn-uploads", "graduation/media/photo.jpg"),
  "https://project.supabase.co/storage/v1/object/public/ajn-uploads/graduation/media/photo.jpg",
);
assert.throws(
  () => cloud.publicObjectUrl("ajn-uploads", "../secret"),
  /invalid storage object path/i,
);

const local = createStorageProvider({
  mode: "local",
  storageProvider: "local",
  appBaseUrl: "https://ajn.local",
  databaseUrl: "postgresql://ajn:secret@127.0.0.1:5432/ajn",
  dataRoot: "C:\\AJN-ERP\\Data",
  storageRoot: "C:\\AJN-ERP\\Data\\Storage",
  backupRoot: "C:\\AJN-ERP\\Data\\Backups",
  logsRoot: "C:\\AJN-ERP\\Data\\Logs",
});
assert.ok(local instanceof LocalStorageProvider);

const aliasConfig = getCloudRuntimeWithLegacyServiceRoleAlias();
assert.equal(aliasConfig.supabaseServiceKey, "legacy-service-role-secret");

assert.throws(
  () => createStorageProvider({ ...cloudConfigWithoutSecret() } as never),
  (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /service-role-secret/);
    return /service key/i.test(error.message);
  },
);

console.log("PASS runtime mode selects a redaction-safe storage provider without changing Supabase upload semantics");

function cloudConfigWithoutSecret() {
  return {
    mode: "cloud" as const,
    storageProvider: "supabase" as const,
    appBaseUrl: "https://erp.example.test",
    databaseUrl: "postgresql://ajn:secret@db.example.test:5432/ajn",
    supabaseUrl: "https://project.supabase.co",
    supabaseBucket: "ajn-uploads",
  };
}

function getCloudRuntimeWithLegacyServiceRoleAlias() {
  return getAjnRuntimeConfig({
    APP_BASE_URL: "https://erp.example.test",
    DATABASE_URL: "postgresql://ajn:secret@db.example.test:5432/ajn",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SERVICE_ROLE: "legacy-service-role-secret",
    SUPABASE_STORAGE_BUCKET: "ajn-uploads",
  });
}
