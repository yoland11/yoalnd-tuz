import type { NextRequest } from "next/server";
import { createApiErrorPayload, makeRequestId } from "@/server/write-safety";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = {
  params: Promise<{ path?: string[] }>;
};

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
