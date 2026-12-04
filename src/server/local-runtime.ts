import path from "node:path";

type Environment = NodeJS.ProcessEnv | Record<string, string | undefined>;

export type CloudRuntimeConfig = {
  mode: "cloud";
  storageProvider: "supabase";
  appBaseUrl: string;
  databaseUrl: string;
  supabaseUrl: string;
  supabaseServiceKey: string;
  supabaseBucket: string;
};

export type LocalRuntimeConfig = {
  mode: "local";
  storageProvider: "local";
  appBaseUrl: string;
  databaseUrl: string;
  dataRoot: string;
  storageRoot: string;
  backupRoot: string;
  logsRoot: string;
};

export type AjnRuntimeConfig = CloudRuntimeConfig | LocalRuntimeConfig;

function value(env: Environment, key: string): string {
  return String(env[key] ?? "").trim();
}

function databaseHost(connectionString: string): string {
  try {
    const parsed = new URL(connectionString);
    if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") return "";
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

function absoluteHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

export class AjnRuntimeConfigurationError extends Error {
  constructor(readonly issues: readonly string[]) {
    super("AJN runtime configuration validation failed");
    this.name = "AjnRuntimeConfigurationError";
  }

  toJSON() {
    return { name: this.name, message: this.message, issues: this.issues };
  }
}

export function getAjnRuntimeConfig(env: Environment = process.env): AjnRuntimeConfig {
  const mode = value(env, "AJN_RUNTIME_MODE") || "cloud";
  const issues: string[] = [];

  if (mode !== "cloud" && mode !== "local") {
    throw new AjnRuntimeConfigurationError(["AJN_RUNTIME_MODE must be cloud or local"]);
  }

  const databaseUrl = value(env, "DATABASE_URL");
  const appBaseUrl = value(env, "APP_BASE_URL");
  if (!databaseUrl) issues.push("DATABASE_URL is required");
  if (!appBaseUrl) issues.push("APP_BASE_URL is required");
  else if (!absoluteHttpsUrl(appBaseUrl)) issues.push("APP_BASE_URL must be an absolute HTTPS URL");

  if (mode === "local") {
    const dataRoot = value(env, "AJN_DATA_ROOT");
    const storageProvider = value(env, "AJN_STORAGE_PROVIDER") || "local";
    if (!dataRoot) issues.push("AJN_DATA_ROOT is required in local mode");
    else if (!path.win32.isAbsolute(dataRoot))
      issues.push("AJN_DATA_ROOT must be an absolute Windows path");
    if (storageProvider !== "local")
      issues.push("AJN_STORAGE_PROVIDER must be local in local mode");

    const host = databaseHost(databaseUrl);
    if (databaseUrl && !host) issues.push("DATABASE_URL must be a valid PostgreSQL URL");
    else if (databaseUrl && !isLoopback(host))
      issues.push("DATABASE_URL must use localhost in local mode");

    if (issues.length) throw new AjnRuntimeConfigurationError([...new Set(issues)]);

    const normalizedRoot = path.win32.normalize(dataRoot);
    return {
      mode: "local",
      storageProvider: "local",
      appBaseUrl,
      databaseUrl,
      dataRoot: normalizedRoot,
      storageRoot: path.win32.normalize(value(env, "AJN_STORAGE_ROOT") || path.win32.join(normalizedRoot, "Storage")),
      backupRoot: path.win32.normalize(value(env, "AJN_BACKUP_ROOT") || path.win32.join(normalizedRoot, "Backups")),
      logsRoot: path.win32.normalize(value(env, "AJN_LOG_ROOT") || path.win32.join(normalizedRoot, "Logs")),
    };
  }

  const storageProvider = value(env, "AJN_STORAGE_PROVIDER") || "supabase";
  if (storageProvider !== "supabase")
    issues.push("AJN_STORAGE_PROVIDER must be supabase in cloud mode");
  const supabaseUrl = value(env, "SUPABASE_URL") || value(env, "NEXT_PUBLIC_SUPABASE_URL");
  const supabaseServiceKey =
    value(env, "SUPABASE_SERVICE_ROLE_KEY") || value(env, "SUPABASE_SERVICE_ROLE");
  const supabaseBucket = value(env, "SUPABASE_STORAGE_BUCKET") || value(env, "SUPABASE_BUCKET");
  if (!supabaseUrl) issues.push("SUPABASE_URL or NEXT_PUBLIC_SUPABASE_URL is required in cloud mode");
  if (!supabaseServiceKey)
    issues.push("SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SERVICE_ROLE is required in cloud mode");
  if (!supabaseBucket) issues.push("SUPABASE_STORAGE_BUCKET or SUPABASE_BUCKET is required in cloud mode");
  if (databaseUrl && !databaseHost(databaseUrl)) issues.push("DATABASE_URL must be a valid PostgreSQL URL");
  if (issues.length) throw new AjnRuntimeConfigurationError([...new Set(issues)]);

  return {
    mode: "cloud",
    storageProvider: "supabase",
    appBaseUrl,
    databaseUrl,
    supabaseUrl,
    supabaseServiceKey,
    supabaseBucket,
  };
}
