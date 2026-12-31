import { db } from "@workspace/db";
import { after, NextResponse, type NextRequest } from "next/server";
import { verifyMetaSignature } from "@/server/ai-cs-meta";
import { ingestInstagramWebhook, processDueJobs } from "@/server/ai-cs-pipeline";
import type { AiCsDatabase } from "@/server/ai-cs-store";
import { makeRequestId, createApiErrorPayload } from "@/server/write-safety";
import { safeServerError } from "@/server/safe-server-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Meta webhook verification handshake (hub.challenge). */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const token = process.env.META_IG_WEBHOOK_VERIFY_TOKEN;
  if (!token) return new Response("Webhook not configured", { status: 503 });
  if (q.get("hub.mode") !== "subscribe" || q.get("hub.verify_token") !== token)
    return new Response("Forbidden", { status: 403 });
  return new Response(q.get("hub.challenge") ?? "", { headers: { "Cache-Control": "no-store" } });
}

/**
 * Instagram messages. The signature is checked against the raw body before
 * anything is parsed; events are stored idempotently and answered by the
 * queue after the 200 response, so Meta never waits for Claude.
 */
export async function POST(req: NextRequest) {
  const requestId = makeRequestId(req.headers.get("x-request-id"));
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > 1048576) return new Response("Too large", { status: 413 });
    if (!verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), process.env.META_IG_APP_SECRET))
      return new Response("Forbidden", { status: 403 });
    const summary = await ingestInstagramWebhook(db as unknown as AiCsDatabase, JSON.parse(raw));
    after(async () => {
      try {
        const { aiCustomerServiceBookingCreator } = await import("@/server/api");
        await processDueJobs(db as unknown as AiCsDatabase, { limit: 10, budgetMs: 40_000, createBooking: aiCustomerServiceBookingCreator(req) });
      } catch (cause) {
        console.error("AJN Instagram queue run failed", { requestId, error: safeServerError(cause) });
      }
    });
    return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    console.error("AJN Instagram webhook failed", { requestId, error: safeServerError(cause) });
    // A 500 makes Meta retry the delivery; stored events are deduplicated.
    return NextResponse.json(createApiErrorPayload({ status: 500, code: "DATABASE_ERROR", requestId }), { status: 500 });
  }
}
