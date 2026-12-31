/**
 * Official Meta Instagram Messaging API boundary for AJN AI customer service.
 * Parsing is pure (unit tested); sending and inbox polling use the Graph API
 * with a token read from the environment variable each channel names. No token
 * is ever stored in the database or logged.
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
  /** Shown to staff when Instagram gives no text (a photo or voice note read by polling). */
  placeholder?: string;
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
        eventKey: eventKey(messageId),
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
    throw new MetaInstagramError(503, "META_IG_NOT_CONFIGURED", "حدد META_IG_GRAPH_VERSION (مثل v27.0) في ملف إعدادات السيرفر");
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

// ---------------------------------------------------------------------------
// Inbox polling (Conversations API) — for a server the internet cannot reach
// ---------------------------------------------------------------------------

/** Meta allows two Conversations API calls per second for one account. */
export const POLL_CALL_GAP_MS = 550;
export const ATTACHMENT_PLACEHOLDER = "[مرفق: صورة أو صوت أو فيديو — يظهر في تطبيق إنستغرام]";

/** The dedupe key of one message, the same for a webhook delivery and a poll. */
export const eventKey = (messageId: string) => `ig:${messageId}`.slice(0, 220);

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Meta returns Unix seconds or ISO text depending on the host. */
export function metaTime(value: unknown): Date | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null;
  const date = n != null ? new Date(n < 1e12 ? n * 1000 : n) : new Date(str(value).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date : null;
}

/** One read-only Graph session for a channel, spaced to respect Meta's limit. */
export function instagramReader(channel: ChannelCredentials, options: { fetcher?: typeof fetch; gapMs?: number } = {}) {
  const base = `https://${channel.apiHost === "facebook" ? "graph.facebook.com" : "graph.instagram.com"}/${graphVersion()}`;
  const accessToken = token(channel);
  const owner = channel.apiHost === "facebook" && channel.pageId ? encodeURIComponent(channel.pageId) : "me";
  const fetcher = options.fetcher ?? fetch;
  const gap = options.gapMs ?? POLL_CALL_GAP_MS;
  let last = 0;
  async function get(path: string): Promise<any> {
    const pause = last + gap - Date.now();
    if (pause > 0) await wait(pause);
    last = Date.now();
    let response: Response;
    try {
      response = await fetcher(`${base}/${path}`, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(15_000), cache: "no-store" });
    } catch {
      throw new MetaInstagramError(502, "META_IG_UNREACHABLE", "تعذر الاتصال بإنستغرام؛ تأكد من الإنترنت", true);
    }
    const data: any = await response.json().catch(() => null);
    if (response.ok && data && typeof data === "object") return data;
    const metaCode = Number(data?.error?.code);
    if (metaCode === 190 || response.status === 401)
      throw new MetaInstagramError(401, "META_IG_TOKEN_EXPIRED", `انتهت صلاحية رمز إنستغرام (${channel.tokenEnv}) أو أُلغي؛ ولّد رمزاً جديداً وضعه في ملف إعدادات السيرفر`);
    if (metaCode === 10 || metaCode === 200 || response.status === 403)
      throw new MetaInstagramError(403, "META_IG_PERMISSION", "رمز إنستغرام بلا صلاحية قراءة الرسائل (instagram_business_manage_messages)");
    throw new MetaInstagramError(
      response.ok ? 502 : response.status,
      "META_IG_READ_FAILED",
      `رفض إنستغرام قراءة الرسائل (HTTP ${response.status}${Number.isFinite(metaCode) ? ` / ${metaCode}` : ""})`,
      response.ok || response.status >= 500 || response.status === 429 || [1, 2, 4, 17, 32, 613].includes(metaCode),
    );
  }
  return {
    async me(): Promise<{ ids: string[]; username: string | null }> {
      const data = await get(channel.apiHost === "facebook" ? `${encodeURIComponent(channel.externalAccountId)}?fields=id,username` : "me?fields=id,user_id,username");
      return { ids: [str(data.user_id), str(data.id)].filter(Boolean), username: str(data.username).toLowerCase() || null };
    },
    /** Conversations changed at or after `since`, oldest first. */
    async conversationsSince(since: Date): Promise<Array<{ id: string; updatedAt: Date }>> {
      const found: Array<{ id: string; updatedAt: Date }> = [];
      let after = "";
      for (let page = 0; page < 5; page++) {
        const data = await get(`${owner}/conversations?platform=instagram&fields=id,updated_time&limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`);
        if (!Array.isArray(data.data)) throw new MetaInstagramError(502, "META_IG_READ_FAILED", "استجابة إنستغرام لا تحتوي قائمة المحادثات", true);
        const list = data.data.map((c: any) => ({ id: str(c?.id), updatedAt: metaTime(c?.updated_time) })).filter((c: any) => c.id && c.updatedAt);
        const recent = list.filter((c: any) => c.updatedAt >= since);
        found.push(...recent);
        after = str(data.paging?.cursors?.after);
        // Meta lists the newest first; a page with nothing recent ends the search.
        if (!after || !recent.length) break;
      }
      return found.sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime());
    },
    /** Ids of the latest messages (Meta details only the most recent 20), oldest first. */
    async messageIds(conversationId: string): Promise<Array<{ id: string; createdAt: Date }>> {
      const data = await get(`${encodeURIComponent(conversationId)}?fields=messages`);
      const list: any[] = Array.isArray(data.messages?.data) ? data.messages.data : [];
      return list
        .map((m) => ({ id: str(m?.id), createdAt: metaTime(m?.created_time) }))
        .filter((m): m is { id: string; createdAt: Date } => !!m.id && !!m.createdAt)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(-20);
    },
    message(messageId: string): Promise<any> {
      return get(`${encodeURIComponent(messageId)}?fields=id,created_time,from,to,message`);
    },
  };
}

/** Turn one Conversations API message into the same event a webhook delivers. */
export function polledMessageEvent(data: any, account: { externalAccountId: string; ids: string[]; username: string | null }, fallbackTime: Date): InboundInstagramEvent | null {
  const messageId = str(data?.id);
  const from = { id: str(data?.from?.id), username: str(data?.from?.username).toLowerCase() };
  const to = Array.isArray(data?.to?.data) ? data.to.data : [];
  if (!messageId || !from.id) return null;
  const isEcho = from.id === account.externalAccountId || account.ids.includes(from.id) || (!!account.username && from.username === account.username);
  const customerId = isEcho ? str(to[0]?.id) : from.id;
  if (!customerId || customerId === account.externalAccountId) return null;
  const text = str(data?.message).slice(0, 4000);
  return {
    eventKey: eventKey(messageId),
    accountId: account.externalAccountId,
    customerId,
    messageId: messageId.slice(0, 200),
    text,
    attachments: [],
    isEcho,
    timestamp: metaTime(data?.created_time) ?? fallbackTime,
    ...(text ? {} : { placeholder: ATTACHMENT_PLACEHOLDER }),
  };
}
