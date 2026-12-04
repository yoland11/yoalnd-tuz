import path from "node:path";
import type { AjnRuntimeConfig } from "../local-runtime";
import type { AjnStorageProvider } from "./contracts";
import { LocalStorageProvider } from "./local-provider";
import { SupabaseStorageProvider } from "./supabase-provider";

export * from "./contracts";
export { LocalStorageProvider } from "./local-provider";
export { SupabaseStorageProvider, SupabaseStorageError } from "./supabase-provider";
export {
  localFileSigningSecret,
  isLocalStorageHttpPath,
  localStorageHttpPath,
  parseLocalStorageHttpToken,
  signedLocalStorageHttpPath,
  verifySignedLocalStorageRequest,
} from "./local-file-serving";

export function createStorageProvider(
  config: AjnRuntimeConfig,
  dependencies: { fetchImpl?: typeof fetch } = {},
): AjnStorageProvider {
  if (config.mode === "local" && config.storageProvider === "local") {
    return new LocalStorageProvider({
      storageRoot: config.storageRoot,
      tempRoot: path.join(config.dataRoot, "Temp", "Uploads"),
    });
  }
  if (config.mode === "cloud" && config.storageProvider === "supabase") {
    return createSupabaseStorageProvider(config, dependencies);
  }
  throw new Error("Selected storage provider is not registered");
}

export function createSupabaseStorageProvider(
  config: AjnRuntimeConfig,
  dependencies: { fetchImpl?: typeof fetch } = {},
): SupabaseStorageProvider {
  if (config.mode !== "cloud" || config.storageProvider !== "supabase")
    throw new Error("Supabase storage is unavailable outside cloud mode");
  return new SupabaseStorageProvider({
    url: config.supabaseUrl,
    serviceKey: config.supabaseServiceKey,
    bucket: config.supabaseBucket,
    fetchImpl: dependencies.fetchImpl,
  });
}
