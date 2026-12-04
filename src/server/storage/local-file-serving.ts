import { createHmac, timingSafeEqual } from "node:crypto";
import { parseLocalRef } from "./path-safety";

const ROUTE_PREFIX = "/api/local-files/";

export function localFileSigningSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.AUTH_SECRET || env.SESSION_SECRET || env.NEXTAUTH_SECRET || "";
  if (secret.length < 32) throw new Error("A strong local file signing secret is required");
  return secret;
}

export function localStorageHttpPath(ref: string): string {
  parseLocalRef(ref);
  return `${ROUTE_PREFIX}${Buffer.from(ref, "utf8").toString("base64url")}`;
}

export function parseLocalStorageHttpToken(token: string): string {
  if (!token || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error("Invalid local storage token");
  let ref: string;
  try {
    ref = Buffer.from(token, "base64url").toString("utf8");
    parseLocalRef(ref);
  } catch {
    throw new Error("Invalid local storage token");
  }
  return ref;
}

export function isLocalStorageHttpPath(value: string): boolean {
  if (!value.startsWith(ROUTE_PREFIX) || value.includes("?") || value.includes("#")) return false;
  try {
    parseLocalStorageHttpToken(value.slice(ROUTE_PREFIX.length));
    return true;
  } catch {
    return false;
  }
}

export function signedLocalStorageHttpPath(ref: string, secret: string, expiresAt: number): string {
  const path = localStorageHttpPath(ref);
  const token = path.slice(ROUTE_PREFIX.length);
  const expires = Math.floor(expiresAt);
  if (!secret || !Number.isSafeInteger(expires) || expires <= 0)
    throw new Error("Invalid local storage signing configuration");
  const signature = createHmac("sha256", secret)
    .update(`${token}.${expires}`)
    .digest("base64url");
  return `${path}?expires=${expires}&signature=${signature}`;
}

export function verifySignedLocalStorageRequest(url: URL, secret: string, now = Date.now()): string {
  const token = url.pathname.slice(ROUTE_PREFIX.length);
  const expires = Number(url.searchParams.get("expires"));
  const signature = url.searchParams.get("signature") || "";
  if (!Number.isSafeInteger(expires) || expires <= now)
    throw new Error("Expired local storage signature");
  const expected = createHmac("sha256", secret)
    .update(`${token}.${expires}`)
    .digest("base64url");
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expected);
  if (
    actualBytes.length !== expectedBytes.length ||
    !timingSafeEqual(actualBytes, expectedBytes)
  )
    throw new Error("Invalid local storage signature");
  return parseLocalStorageHttpToken(token);
}
