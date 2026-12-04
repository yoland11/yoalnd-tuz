import assert from "node:assert/strict";
import {
  AjnRuntimeConfigurationError,
  getAjnRuntimeConfig,
} from "../src/server/local-runtime";
import { productionEnvironmentIssues } from "../src/server/production-env";

const longSecret = "s".repeat(48);

function cloudEnv(overrides: Record<string, string> = {}) {
  return {
    DATABASE_URL: "postgresql://ajn:secret@db.example.net:5432/ajn",
    APP_BASE_URL: "https://ajn.example.net",
    SUPABASE_URL: "https://storage.example.net",
    SUPABASE_SERVICE_ROLE_KEY: longSecret,
    SUPABASE_STORAGE_BUCKET: "ajn-assets",
    ...overrides,
  };
}

function localEnv(overrides: Record<string, string> = {}) {
  return {
    AJN_RUNTIME_MODE: "local",
    AJN_STORAGE_PROVIDER: "local",
    AJN_DATA_ROOT: "C:\\AJN-ERP\\Data",
    DATABASE_URL: "postgresql://ajn_local:secret@127.0.0.1:5432/ajn_local",
    APP_BASE_URL: "https://ajn.local",
    ...overrides,
  };
}

function expectConfigurationError(
  env: Record<string, string>,
  expectedIssue: RegExp,
) {
  let thrown: unknown;
  try {
    getAjnRuntimeConfig(env);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof AjnRuntimeConfigurationError);
  assert.match(thrown.issues.join("\n"), expectedIssue);
  return thrown;
}

{
  const config = getAjnRuntimeConfig(cloudEnv());
  assert.equal(config.mode, "cloud", "cloud remains the safe default");
  assert.equal(config.storageProvider, "supabase");
  assert.equal(config.appBaseUrl, "https://ajn.example.net");
}

{
  const config = getAjnRuntimeConfig(localEnv());
  assert.equal(config.mode, "local");
  assert.equal(config.dataRoot, "C:\\AJN-ERP\\Data");
  assert.equal(config.storageRoot, "C:\\AJN-ERP\\Data\\Storage");
  assert.equal(config.backupRoot, "C:\\AJN-ERP\\Data\\Backups");
  assert.equal(config.logsRoot, "C:\\AJN-ERP\\Data\\Logs");
}

expectConfigurationError(
  localEnv({ AJN_DATA_ROOT: "Data" }),
  /AJN_DATA_ROOT must be an absolute Windows path/,
);
expectConfigurationError(
  localEnv({ DATABASE_URL: "postgresql://ajn:secret@db.example.net:5432/ajn" }),
  /DATABASE_URL must use localhost in local mode/,
);
expectConfigurationError(
  localEnv({ AJN_STORAGE_PROVIDER: "supabase" }),
  /AJN_STORAGE_PROVIDER must be local in local mode/,
);

{
  const secret = "do-not-leak-this-database-password";
  const error = expectConfigurationError(
    localEnv({ DATABASE_URL: `postgresql://ajn:${secret}@db.example.net:5432/ajn` }),
    /DATABASE_URL must use localhost in local mode/,
  );
  assert.ok(!JSON.stringify(error).includes(secret), "configuration errors redact secret values");
}

{
  const issues = productionEnvironmentIssues({
    NODE_ENV: "production",
    AJN_ENV: "production",
    DATABASE_URL: `postgresql://ajn:${longSecret}@127.0.0.1:5432/ajn`,
    SESSION_SECRET: longSecret,
    AUTH_SECRET: longSecret,
    APP_BASE_URL: "https://localhost",
    CRON_SECRET: longSecret,
    SUPABASE_URL: "https://storage.example.net",
    SUPABASE_SERVICE_ROLE_KEY: longSecret,
    SUPABASE_STORAGE_BUCKET: "ajn-assets",
    SUPABASE_CUSTOMER_PRIVATE_BUCKET: "ajn-private",
    ULTRAMSG_INSTANCE_ID: "instance-1",
    ULTRAMSG_TOKEN: "token-1",
    RATE_LIMIT_BACKEND: "postgres",
  });
  assert.ok(issues.includes("DATABASE_URL must not use localhost in production"));
  assert.ok(issues.includes("APP_BASE_URL must not use localhost in production"));
}

console.log("PASS local runtime configuration is explicit, local-only, and fail-closed");
