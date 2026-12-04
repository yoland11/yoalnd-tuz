import path from "node:path";

const SAFE_SEGMENT = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

export function assertStorageCategory(category: string): string {
  const normalized = decoded(String(category ?? "")).toLowerCase();
  if (!SAFE_SEGMENT.test(normalized)) throw new Error("Invalid storage category");
  return normalized;
}

export function assertObjectId(objectId: string): string {
  const normalized = decoded(String(objectId ?? ""));
  if (!UUID.test(normalized)) throw new Error("Invalid storage object id");
  return normalized.toLowerCase();
}

export function resolveBelowRoot(root: string, ...segments: string[]): string {
  const rootPath = path.resolve(root);
  const candidate = path.resolve(rootPath, ...segments);
  const relative = path.relative(rootPath, candidate);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error("Storage path escapes configured root");
  return candidate;
}

export function parseLocalRef(ref: string): { category: string; objectId: string } {
  let parsed: URL;
  try {
    parsed = new URL(ref);
  } catch {
    throw new Error("Invalid local storage reference");
  }
  if (parsed.protocol !== "ajn-local:" || parsed.username || parsed.password || parsed.port || parsed.search || parsed.hash)
    throw new Error("Invalid local storage reference");
  return {
    category: assertStorageCategory(parsed.hostname),
    objectId: assertObjectId(parsed.pathname.replace(/^\//, "")),
  };
}
