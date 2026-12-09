import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseLocalStorageHttpToken, signedLocalStorageHttpPath } from "./local-file-serving";
import { parseLocalRef } from "./path-safety";

const PROJECT = "lmchfjycehhwdqnprhxn";
const SOURCE = `https://${PROJECT}.supabase.co/storage/v1/object/public/ajn-assets/`;
/** Public URL prefix of the retired cloud bucket whose files now live in the local archive. */
export const HISTORICAL_SUPABASE_PUBLIC_PREFIX = SOURCE;
const PUBLIC_FOLDERS = new Set(["products", "product", "gallery", "categories", "koshas", "catering"]);
const PUBLIC_TYPES = /\.(?:webp|jpe?g|png|gif|mp4|webm)$/i;
const INDEX_FILE = "historical-archive-index.json";
const TTL_MILLISECONDS = 20 * 60 * 1000;

type ArchiveTarget = { ref: string; publicMedia: boolean };
type ArchiveManifest = {
  state: string;
  project: string;
  files: { originalKey: string; localRef: string }[];
};

let archiveCache: { file: string; value: ReadonlyMap<string, string> } | undefined;

export async function readHistoricalArchiveIndex(storageRoot: string): Promise<ReadonlyMap<string, string>> {
  const file = path.join(storageRoot, INDEX_FILE);
  if (archiveCache?.file === file) return archiveCache.value;
  const manifest = JSON.parse(await readFile(file, "utf8")) as ArchiveManifest;
  if (manifest.state !== "prepared-private" || manifest.project !== PROJECT || !Array.isArray(manifest.files)) {
    throw new Error("Invalid historical archive manifest");
  }
  const value = new Map<string, string>();
  for (const entry of manifest.files) {
    if (typeof entry.originalKey !== "string" || !entry.originalKey.startsWith("ajn-assets/") ||
        typeof entry.localRef !== "string" || parseLocalRef(entry.localRef).category !== "archive" ||
        value.has(entry.originalKey)) {
      throw new Error("Invalid historical archive entry");
    }
    value.set(entry.originalKey, entry.localRef);
  }
  archiveCache = { file, value };
  return value;
}

/**
 * Files every visitor already sees: the public catalogue folders, the website gallery (older uploads
 * there were stored as .bin), the graduation gallery images and the site logo. Everything else in the
 * archive stays private and needs a staff session.
 */
function isPublicArchiveMedia(segments: string[]): boolean {
  const file = segments.at(-1) ?? "";
  if (PUBLIC_FOLDERS.has(segments[0]) && PUBLIC_TYPES.test(file)) return true;
  if (segments[0] === "gallery" && (PUBLIC_TYPES.test(file) || /\.bin$/i.test(file))) return true;
  if (segments[0] === "graduation" && segments[1] === "gallery" && PUBLIC_TYPES.test(file)) return true;
  return segments[0] === "settings" && segments[1] === "logo" && PUBLIC_TYPES.test(file);
}

function archiveTarget(value: string, archive: ReadonlyMap<string, string>): ArchiveTarget | undefined {
  if (!value.startsWith(SOURCE) || value.includes("?") || value.includes("#")) return undefined;
  let segments: string[];
  try {
    segments = value.slice(SOURCE.length).split("/").map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || /[\/\\\u0000-\u001f]/.test(segment))) return undefined;
  const ref = archive.get(`ajn-assets/${segments.join("/")}`);
  return ref ? { ref, publicMedia: isPublicArchiveMedia(segments) } : undefined;
}

/**
 * Resolve only links already returned by a successful AJN read. The original
 * handlers retain permissions and write/idempotency response contracts.
 */
export async function rewriteHistoricalMediaResponse(
  response: Response,
  archive: ReadonlyMap<string, string>,
  secret: string,
  hasArchiveSession: () => Promise<boolean>,
): Promise<Response> {
  const expires = Date.now() + TTL_MILLISECONDS;
  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location) {
    const target = archiveTarget(location, archive);
    if (!target || (!target.publicMedia && !(await hasArchiveSession()))) return response;
    const headers = new Headers(response.headers);
    headers.set("location", signedLocalStorageHttpPath(target.ref, secret, expires));
    headers.set("cache-control", "private, no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
  if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("application/json")) return response;
  const input = await response.clone().text();
  if (!input.includes(SOURCE)) return response;
  const data: unknown = JSON.parse(input);
  const links = new Map<string, ArchiveTarget>();
  JSON.stringify(data, (_key, value: unknown) => {
    if (typeof value === "string") {
      const target = archiveTarget(value, archive);
      if (target) links.set(value, target);
    }
    return value;
  });
  const privateAllowed = [...links.values()].some((target) => !target.publicMedia) && await hasArchiveSession();
  const substitutions = new Map<string, string>();
  for (const [value, target] of links) {
    if (target.publicMedia || privateAllowed) substitutions.set(value, signedLocalStorageHttpPath(target.ref, secret, expires));
  }
  if (substitutions.size === 0) return response;

  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-store");
  for (const name of ["content-length", "content-encoding", "etag", "last-modified"]) headers.delete(name);
  const output = JSON.stringify(data, (_key, value: unknown) => typeof value === "string" ? substitutions.get(value) ?? value : value);
  return new Response(output, { status: response.status, statusText: response.statusText, headers });
}

const ROUTE_PREFIX = "/api/local-files/";
const refsToKeys = new WeakMap<ReadonlyMap<string, string>, ReadonlyMap<string, string>>();

/** The archive ref a signed local link points at, or undefined for anything else. */
function signedArchiveRef(value: string): string | undefined {
  if (!value.includes(ROUTE_PREFIX) || !value.includes("signature=")) return undefined;
  let url: URL;
  try {
    url = new URL(value, "http://ajn.invalid");
  } catch {
    return undefined;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.pathname.startsWith(ROUTE_PREFIX) ||
      !url.searchParams.has("signature") || !url.searchParams.has("expires")) return undefined;
  try {
    return parseLocalStorageHttpToken(url.pathname.slice(ROUTE_PREFIX.length));
  } catch {
    return undefined;
  }
}

/**
 * The inverse of rewriteHistoricalMediaResponse for request bodies. Forms that load a record and save
 * it whole send the short-lived signed archive links back; storing them would break the picture
 * 20 minutes later. Each exact string that is a signed link to an archived object becomes its original
 * archived link again, which every later read resolves to the local copy. Other values are untouched.
 */
export function restoreHistoricalMediaLinks(input: unknown, archive: ReadonlyMap<string, string>): { value: unknown; restored: number } {
  let byRef = refsToKeys.get(archive);
  if (!byRef) {
    byRef = new Map([...archive].map(([key, ref]) => [ref, key] as const));
    refsToKeys.set(archive, byRef);
  }
  const keys = byRef;
  let restored = 0;
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") {
      const ref = signedArchiveRef(value);
      const key = ref ? keys.get(ref) : undefined;
      if (!key) return value;
      restored += 1;
      return SOURCE + key.slice("ajn-assets/".length).split("/").map(encodeURIComponent).join("/");
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, visit(item)]));
    return value;
  };
  const value = visit(input);
  return { value, restored };
}
