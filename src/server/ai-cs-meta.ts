/**
 * Official Meta Instagram Messaging API boundary for AJN AI customer service.
 * Parsing is pure (unit tested); sending uses the Graph API with a token read
 * from the environment variable each channel names. No token is ever stored
 * in the database or logged.
 */
import { verifyMetaSignature } from "./event-messaging-provider";

export { verifyMetaSignature };

export class MetaInstagramError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = "MetaInstagramError";
  }
}

export type InboundInstagramEvent = {
  /** Idempotency key for the webhook event (message id when present). */
  eventKey: string;
  accountId: string;
  /** The customer (IGSID) — for echoes this is the recipient. */
  customerId: string;
  messageId: string;
  text: string;
  attachments: Array<{ type: string; url: string }>;
  isEcho: boolean;
  timestamp: Date;
};

const str = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

/**
 * Normalise an Instagram webhook body into message events. Reads, reactions,
 * postbacks without text and unknown fields are ignored on purpose.
 */
export function parseInstagramWebhook(body: unknown): InboundInstagramEvent[] {
  const root = body as any;
  if (!root || typeof root !== "object" || !["instagram", "page"].includes(root.object) || !Array.isArray(root.entry))
    return [];
  const events: InboundInstagramEvent[] = [];
  for (const entry of root.entry) {
    const accountId = str(entry?.id);
    if (!accountId || !Array.isArray(entry?.messaging)) continue;
    for (const item of entry.messaging) {
      const message = item?.message;
      if (!message || typeof message !== "object") continue;
      if (message.is_deleted || message.is_unsupported) continue;
      const messageId = str(message.mid);
      if (!messageId) continue;
      const isEcho = message.is_echo === true;
      const customerId = isEcho ? str(item?.recipient?.id) : str(item?.sender?.id);
      if (!customerId || customerId === accountId) continue;
      const attachments = Array.isArray(message.attachments)
        ? message.attachments
            .map((a: any) => ({ type: str(a?.type) || "file", url: str(a?.payload?.url) }))
            .filter((a: { url: string }) => /^https:\/\//.test(a.url))
            .slice(0, 10)
        : [];
      const text = str(message.text).slice(0, 4000);
      if (!text && !attachments.length) continue;
      const ms = Number(item?.timestamp);
      events.push({
        eventKey: `ig:${messageId}`.slice(0, 220),
        accountId,
        customerId,
        messageId: messageId.slice(0, 200),
        text,
        attachments,
        isEcho,
        timestamp: Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date(),
      });
    }
  }
  return events;
}

export type ChannelCredentials = {
  apiHost: "instagram" | "facebook";
  externalAccountId: string;
  pageId: string | null;
  tokenEnv: string;
};

function graphVersion() {
  const version = process.env.META_IG_GRAPH_VERSION?.trim();
  if (!version || !/^v\d+\.\d+$/.test(version))
    throw new MetaInstagramError(503, "META_IG_NOT_CONFIGURED", "حدد META_IG_GRAPH_VERSION (مثل v23.0) في متغيرات البيئة");
  return version;
}

export function channelTokenConfigured(tokenEnv: string): boolean {
  return /^[A-Z][A-Z0-9_]{2,79}$/.test(tokenEnv) && !!process.env[tokenEnv]?.trim();
}

function token(channel: ChannelCredentials) {
  const value = /^[A-Z][A-Z0-9_]{2,79}$/.test(channel.tokenEnv) ? process.env[channel.tokenEnv]?.trim() : undefined;
  if (!value)
    throw new MetaInstagramError(503, "META_IG_TOKEN_MISSING", `رمز الوصول غير مضبوط في المتغير ${channel.tokenEnv}`);
  return value;
}

export function sendEndpoint(channel: ChannelCredentials, version: string): string {
  if (channel.apiHost === "facebook") {
    if (!channel.pageId) throw new MetaInstagramError(422, "META_IG_PAGE_MISSING", "حدد معرف صفحة فيسبوك المرتبطة بالحساب");
    return `https://graph.facebook.com/${version}/${encodeURIComponent(channel.pageId)}/messages`;
  }
  return `https://graph.instagram.com/${version}/${encodeURIComponent(channel.externalAccountId)}/messages`;
}

export type OutboundPayload =
  | { kind: "text"; text: string }
  | { kind: "image"; url: string };

export function buildSendBody(recipientId: string, payload: OutboundPayload, tag: "HUMAN_AGENT" | null) {
  return {
    recipient: { id: recipientId },
    message:
      payload.kind === "text"
        ? { text: payload.text.slice(0, 1000) }
        : { attachment: { type: "image", payload: { url: payload.url } } },
    ...(tag ? { messaging_type: "MESSAGE_TAG", tag } : {}),
  };
}

export async function sendInstagramMessage(
  channel: ChannelCredentials,
  recipientId: string,
  payload: OutboundPayload,
  tag: "HUMAN_AGENT" | null,
  fetcher: typeof fetch = fetch,
): Promise<{ messageId: string }> {
  const version = graphVersion();
  const url = sendEndpoint(channel, version);
  const accessToken = token(channel);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(buildSendBody(recipientId, payload, tag)),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
  } catch {
    throw new MetaInstagramError(502, "META_IG_UNREACHABLE", "تعذر الاتصال بـ Meta لإرسال الرسالة", true);
  }
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const metaCode = Number(data?.error?.code);
    const retryable = response.status >= 500 || response.status === 429 || [1, 2, 4, 17, 32, 613].includes(metaCode);
    const windowClosed = metaCode === 10 || data?.error?.error_subcode === 2018278 || data?.error?.error_subcode === 2534022;
    throw new MetaInstagramError(
      response.status,
      windowClosed ? "META_IG_WINDOW_CLOSED" : "META_IG_SEND_FAILED",
      windowClosed
        ? "رفض Meta الإرسال لأن نافذة المراسلة مغلقة"
        : `رفض Meta الإرسال (HTTP ${response.status}${Number.isFinite(metaCode) ? ` / ${metaCode}` : ""})`,
      retryable && !windowClosed,
    );
  }
  const messageId = str(data?.message_id);
  if (!messageId) throw new MetaInstagramError(502, "META_IG_INVALID_RESPONSE", "استجابة Meta لا تحتوي معرف الرسالة", true);
  return { messageId };
}

export async function fetchInstagramProfile(
  channel: ChannelCredentials,
  userId: string,
  fetcher: typeof fetch = fetch,
): Promise<{ name: string | null; username: string | null; avatarUrl: string | null } | null> {
  try {
    const version = graphVersion();
    const host = channel.apiHost === "facebook" ? "graph.facebook.com" : "graph.instagram.com";
    const response = await fetcher(
      `https://${host}/${version}/${encodeURIComponent(userId)}?fields=name,username,profile_pic`,
      { headers: { Authorization: `Bearer ${token(channel)}` }, signal: AbortSignal.timeout(8_000), cache: "no-store" },
    );
    if (!response.ok) return null;
    const data: any = await response.json();
    return {
      name: str(data?.name).slice(0, 200) || null,
      username: str(data?.username).slice(0, 80) || null,
      avatarUrl: /^https:\/\//.test(str(data?.profile_pic)) ? str(data.profile_pic) : null,
    };
  } catch {
    // The profile is decorative; a missing name never blocks the message.
    return null;
  }
}
