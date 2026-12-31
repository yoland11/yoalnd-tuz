import { db } from "@workspace/db";
import { NextResponse, type NextRequest } from "next/server";
import { pollInstagramInboxes, processDueJobs } from "@/server/ai-cs-pipeline";
import type { AiCsDatabase } from "@/server/ai-cs-store";
import { makeRequestId, createApiErrorPayload } from "@/server/write-safety";
import { safeServerError } from "@/server/safe-server-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * One assistant round: read new Instagram messages, then answer and retry what
 * is queued. The shop server's runner calls it every few seconds with
 * Authorization: Bearer CRON_SECRET.
 */
export async function GET(req: NextRequest) {
  const requestId = makeRequestId(req.headers.get("x-request-id"));
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json(createApiErrorPayload({ status: 503, code: "UNKNOWN_ERROR", requestId, message: "خدمة Cron غير مهيأة" }), { status: 503 });
  if ((req.headers.get("authorization") ?? "") !== `Bearer ${secret}`)
    return NextResponse.json(createApiErrorPayload({ status: 401, code: "AUTH_REQUIRED", requestId }), { status: 401 });
  try {
    const inbox = await pollInstagramInboxes(db as unknown as AiCsDatabase);
    // Loaded here so this route does not pull the whole API into its own bundle.
    const { aiCustomerServiceBookingCreator } = await import("@/server/api");
    const summary = await processDueJobs(db as unknown as AiCsDatabase, { limit: 25, budgetMs: 50_000, createBooking: aiCustomerServiceBookingCreator(req) });
    return NextResponse.json({ ok: true, ...summary, inbox }, { headers: { "Cache-Control": "no-store" } });
  } catch (cause) {
    console.error("AJN AI customer service cron failed", { requestId, error: safeServerError(cause) });
    return NextResponse.json(createApiErrorPayload({ status: 500, code: "DATABASE_ERROR", requestId }), { status: 500 });
  }
}
