import { isIPv4 } from "node:net";
import type { DesktopRuntimeMode, QueueCutoverStatus } from "./contracts.js";

type Environment = Record<string, string | undefined>;
type QueueOperation = { status: string; entityType: string; createdAt: string };

const FINANCIAL_ENTITIES = new Set([
  "فاتورة مبيعات", "فاتورة شراء", "سند قبض", "سند صرف", "حركة مالية",
  "حركة الصندوق الرئيسي", "مصروف", "موافقة إدارية", "تحويل مخزني",
  "حجز كوشة", "طلب تصوير", "إيجار", "حجز خدمة", "طلب متجر",
]);

export function resolveDesktopRuntime(env: Environment, development: boolean, packagedLocalUrl?: string) {
  const localUrl = development ? undefined : packagedLocalUrl;
  const mode = (localUrl !== undefined ? "local-authority" : env.AJN_DESKTOP_MODE || "cloud-client") as DesktopRuntimeMode;
  if (mode !== "cloud-client" && mode !== "local-authority")
    throw new Error("AJN_DESKTOP_MODE must be cloud-client or local-authority");
  const fallback = mode === "local-authority"
    ? "https://ajn.local/admin/dashboard"
    : development
      ? "http://127.0.0.1:3000/admin/dashboard"
      : "https://alijan-koshat.vercel.app/admin/dashboard";
  const appUrl = localUrl ?? (env.AJN_DESKTOP_URL || fallback);
  const parsed = new URL(appUrl);
  if (parsed.username || parsed.password)
    throw new Error("Desktop URL credentials are not allowed");
  if (mode === "local-authority" && (parsed.protocol !== "https:" || !isLocalHost(parsed.hostname)))
    throw new Error("Local authority requires a local HTTPS origin");
  return { mode, appUrl: parsed.toString(), origin: parsed.origin };
}

export function evaluateQueueCutover(
  operations: readonly QueueOperation[],
  reconciledAt: string | null,
): QueueCutoverStatus {
  const unresolved = operations.filter((operation) =>
    ["pending_sync", "syncing", "failed", "conflict"].includes(operation.status),
  );
  const financial = unresolved.filter((operation) => FINANCIAL_ENTITIES.has(operation.entityType));
  const reconciledTime = reconciledAt ? new Date(reconciledAt).getTime() : Number.NaN;
  const unreconciled = financial.filter((operation) => {
    const created = new Date(operation.createdAt).getTime();
    return !Number.isFinite(reconciledTime) || !Number.isFinite(created) || created > reconciledTime;
  });
  return {
    allowed: unreconciled.length === 0,
    totalUnresolved: unresolved.length,
    pendingFinancial: unreconciled.length,
    entityTypes: [...new Set(unreconciled.map((operation) => operation.entityType))].sort(),
    reconciledAt: Number.isFinite(reconciledTime) ? new Date(reconciledTime).toISOString() : null,
  };
}

function isLocalHost(host: string): boolean {
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".local")) return true;
  if (!isIPv4(host)) return false;
  const [first, second] = host.split(".").map(Number);
  return first === 10 || (first === 192 && second === 168) || (first === 172 && second >= 16 && second <= 31);
}
