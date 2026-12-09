import { NextRequest } from "next/server";
import { createApiErrorPayload, makeRequestId } from "@/server/write-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ path?: string[] }>;
};

/**
 * On the shop's local server, GET responses swap archived cloud links for short-lived signed local links.
 * A form that saves a loaded record whole sends those links back, so they are turned into the original
 * archived links before any handler stores them. Without the archive (or without such links) the request
 * is passed on untouched.
 */
async function restoreArchivedLinks(req: NextRequest): Promise<NextRequest | Response> {
  if (!["POST", "PUT", "PATCH"].includes(req.method) || process.env.AJN_RUNTIME_MODE !== "local" ||
      process.env.AJN_HISTORICAL_ARCHIVE_ENABLED !== "true" ||
      !req.headers.get("content-type")?.toLowerCase().includes("application/json")) return req;
  const text = await req.clone().text();
  if (!text.includes("/api/local-files/") || !text.includes("signature=")) return req;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return req;
  }
  try {
    const [{ getAjnRuntimeConfig }, { readHistoricalArchiveIndex, restoreHistoricalMediaLinks }] = await Promise.all([
      import("@/server/local-runtime"),
      import("@/server/storage/historical-media"),
    ]);
    const runtime = getAjnRuntimeConfig();
    if (runtime.mode !== "local") return req;
    const { value, restored } = restoreHistoricalMediaLinks(data, await readHistoricalArchiveIndex(runtime.storageRoot));
    if (!restored) return req;
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    return new NextRequest(req.url, { method: req.method, headers, body: JSON.stringify(value) });
  } catch (cause) {
    const requestId = makeRequestId(req.headers.get("x-request-id"));
    console.warn("AJN local historical archive link restore failed", {
      requestId, method: req.method, errorType: cause instanceof Error ? cause.name : typeof cause,
    });
    return Response.json(createApiErrorPayload({
      code: "STALE_DATA", status: 503, requestId,
      message: "تعذّر فتح أرشيف المرفقات المحلي، فلم يُحفظ التعديل. أعد المحاولة.",
    }), { status: 503, headers: { "cache-control": "no-store", "x-request-id": requestId } });
  }
}

async function dispatch(req: NextRequest, context: Context) {
  const mode = process.env.AJN_ONLINE_MODE?.trim();
  if (mode && mode !== "direct") {
    const requestId = makeRequestId(req.headers.get("x-request-id"));
    console.warn("AJN online entry refused a direct API request", { requestId, method: req.method });
    return Response.json(createApiErrorPayload({
      code: "NETWORK_ERROR",
      status: 503,
      requestId,
      message: "خدمة الموقع تحتاج اتصالاً بسيرفر المحل. حاول مجدداً عند رجوع الاتصال.",
    }), { status: 503, headers: { "cache-control": "no-store", "x-request-id": requestId } });
  }
  const { path = [] } = await context.params;
  const [{ handleApi, resolveAdminSession }, { withDesktopIdempotency }] = await Promise.all([
    import("@/server/api"),
    import("@/server/desktop-idempotency"),
  ]);
  const restored = await restoreArchivedLinks(req);
  if (restored instanceof Response) return restored;
  req = restored;
  const response = await withDesktopIdempotency(req, path, () => handleApi(req, path));
  if (req.method !== "GET" || process.env.AJN_RUNTIME_MODE !== "local" ||
      process.env.AJN_HISTORICAL_ARCHIVE_ENABLED !== "true" ||
      !["admin", "staff", "media", "products", "services", "koshas", "gallery", "settings", "offers"].includes(path[0])) {
    return response;
  }
  if (!response.ok && (response.status < 300 || response.status >= 400)) return response;
  try {
    const [{ getAjnRuntimeConfig }, { localFileSigningSecret }, { readHistoricalArchiveIndex, rewriteHistoricalMediaResponse }] =
      await Promise.all([
        import("@/server/local-runtime"),
        import("@/server/storage/local-file-serving"),
        import("@/server/storage/historical-media"),
      ]);
    const runtime = getAjnRuntimeConfig();
    if (runtime.mode !== "local") return response;
    const archive = await readHistoricalArchiveIndex(runtime.storageRoot);
    return await rewriteHistoricalMediaResponse(response, archive, localFileSigningSecret(), async () =>
      ["admin", "staff", "media"].includes(path[0]) && Boolean(await resolveAdminSession(req)));
  } catch (cause) {
    const requestId = makeRequestId(req.headers.get("x-request-id"));
    console.warn("AJN local historical archive read failed", {
      requestId, route: path[0], errorType: cause instanceof Error ? cause.name : typeof cause,
    });
    return Response.json(createApiErrorPayload({
      code: "STALE_DATA", status: 503, requestId, message: "تعذّر فتح أرشيف المرفقات المحلي.",
    }), { status: 503, headers: { "cache-control": "no-store", "x-request-id": requestId } });
  }
}

export function GET(req: NextRequest, context: Context) {
  return dispatch(req, context);
}

export function POST(req: NextRequest, context: Context) {
  return dispatch(req, context);
}

export function PUT(req: NextRequest, context: Context) {
  return dispatch(req, context);
}

export function PATCH(req: NextRequest, context: Context) {
  return dispatch(req, context);
}

export function DELETE(req: NextRequest, context: Context) {
  return dispatch(req, context);
}
