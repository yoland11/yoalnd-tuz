import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "wouter";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarCheck,
  Check,
  Clock3,
  Hand,
  Lock,
  MessageSquareText,
  NotebookPen,
  PlayCircle,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  AI_CS_CLASSIFICATION_LABELS,
  AI_CS_CLASSIFICATIONS,
  AI_CS_MODE_LABELS,
  AI_CS_MODES,
  formatIqd,
  type AiCsConversationRow,
  type AiCsLead,
  type AiCsMessageRow,
} from "@/lib/ai-customer-service";
import { bookingEventTypeLabel } from "@/lib/booking-event-types";
import { adminFetch, apiErrorMessage } from "./_lib";
import { EmptyState } from "./_layout";
import {
  BookingRequestsPanel,
  requestInvoiceHref,
  ReportsPanel,
  SettingsPanel,
  SimulatorPanel,
  TrainingPanel,
  type BookingRequest,
} from "./ai-customer-service-panels";
import { Card, fmtTime, newToken, type Overview } from "./ai-customer-service-ui";
import "./ai-customer-service.css";


type Detail = {
  conversation: AiCsConversationRow;
  contact: { phone: string | null; language: string | null };
  messages: AiCsMessageRow[];
  notes: Array<{ id: number; body: string; staffName: string | null; createdAt: string | null }>;
  lead: AiCsLead | null;
  requests: BookingRequest[];
  customer: { id: number; name: string; phone: string; city: string | null } | null;
  bookings: Array<{ source: string; id: number; trackingCode: string | null; eventDate: string | null; status: string; total: number; title: string }>;
};

const BASE = "/admin/ai-customer-service";
const VIEWS = [
  ["all", "الكل"],
  ["unread", "غير مقروءة"],
  ["ai", "يديرها المساعد"],
  ["staff", "يديرها الموظفون"],
  ["needs_human", "تحتاج تدخل"],
  ["suggested", "ردود مقترحة"],
  ["closed", "مغلقة"],
] as const;

const classTone: Record<string, string> = {
  complaint: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  booking_interest: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  price_inquiry: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  has_booking: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  booking_completed: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
};

export default function AiCustomerServicePage() {
  const search = useSearch();
  const deepLink = Number(new URLSearchParams(search).get("conversation")) || null;
  const [tab, setTab] = useState("inbox");
  const overview = useQuery({
    queryKey: ["ai-cs", "overview"],
    queryFn: () => adminFetch<Overview>(BASE),
    refetchInterval: 15_000,
  });
  const data = overview.data;
  const manage = data?.capabilities.canManage ?? false;

  return (
    <div className="ajn-ai-cs space-y-4" dir="rtl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-11 w-11 place-items-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Bot className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-foreground sm:text-2xl">AJN AI – مركز خدمة الزبائن الذكي</h1>
            <p className="text-sm text-muted-foreground">رسائل إنستغرام، ردود المساعد، طلبات الحجز الأولية وتدريب المساعد — مجموعة علي جان نهاد.</p>
          </div>
        </div>
        {data && <StatusStrip overview={data} />}
      </div>

      {overview.isError && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          {apiErrorMessage(overview.error)}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab} dir="rtl">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-muted/60 p-1">
          <TabsTrigger value="inbox">المحادثات{data?.counts.unread ? ` (${data.counts.unread})` : ""}</TabsTrigger>
          <TabsTrigger value="requests">طلبات الحجز{data?.counts.pending_requests ? ` (${data.counts.pending_requests})` : ""}</TabsTrigger>
          <TabsTrigger value="training">مركز التدريب</TabsTrigger>
          <TabsTrigger value="reports">التقارير</TabsTrigger>
          {manage && <TabsTrigger value="simulator">التجربة الآمنة</TabsTrigger>}
          {manage && <TabsTrigger value="settings">الإعدادات والحسابات</TabsTrigger>}
        </TabsList>
        <TabsContent value="inbox" className="mt-4">
          {data ? <Inbox overview={data} initialId={deepLink} /> : <Skeleton className="h-[60vh] rounded-xl" />}
        </TabsContent>
        <TabsContent value="requests" className="mt-4">
          <BookingRequestsPanel canManage={manage} canBook={manage && (data?.capabilities.canBook ?? false)} autoBooking={data?.settings.autoBooking ?? false} />
        </TabsContent>
        <TabsContent value="training" className="mt-4">
          <TrainingPanel canManage={manage} />
        </TabsContent>
        <TabsContent value="reports" className="mt-4">
          <ReportsPanel />
        </TabsContent>
        {manage && data && (
          <TabsContent value="simulator" className="mt-4">
            <SimulatorPanel channels={data.channels} />
          </TabsContent>
        )}
        {manage && data && (
          <TabsContent value="settings" className="mt-4">
            <SettingsPanel overview={data} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}

function StatusStrip({ overview }: { overview: Overview }) {
  const s = overview.settings;
  const mode = s.aiEnabled ? AI_CS_MODE_LABELS[s.defaultMode].split(" — ")[0] : "متوقف";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1 font-medium ${s.aiEnabled ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
        <Bot className="h-3.5 w-3.5" /> المساعد: {mode}
      </span>
      {s.testMode && (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <AlertTriangle className="h-3.5 w-3.5" /> وضع تجريبي
        </span>
      )}
      <span className="rounded-full border border-border/50 bg-card px-3 py-1 text-muted-foreground">
        تكلفة اليوم ${overview.spent.today.toFixed(2)} / ${s.dailyCapUsd.toFixed(2)}
      </span>
      {overview.counts.needs_human > 0 && (
        <span className="rounded-full bg-red-100 px-3 py-1 font-medium text-red-800 dark:bg-red-950 dark:text-red-200">
          {overview.counts.needs_human} تحتاج تدخل
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

function Inbox({ overview, initialId }: { overview: Overview; initialId: number | null }) {
  const [view, setView] = useState<string>("all");
  const [classification, setClassification] = useState<string>("any");
  const [channel, setChannel] = useState<string>("any");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<number | null>(initialId);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const params = new URLSearchParams({ view });
  if (classification !== "any") params.set("classification", classification);
  if (channel !== "any") params.set("channel", channel);
  if (query) params.set("q", query);
  const list = useQuery({
    queryKey: ["ai-cs", "conversations", params.toString()],
    queryFn: () => adminFetch<{ items: AiCsConversationRow[] }>(`${BASE}/conversations?${params}`),
    refetchInterval: 5_000,
  });

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)] 2xl:grid-cols-[340px_minmax(0,1fr)]">
      <div className={`${selected ? "hidden lg:block" : ""} min-w-0 space-y-3`}>
        <div className="rounded-xl border border-border/40 bg-card p-3 space-y-2">
          <div className="relative">
            <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث باسم الزبون أو الحساب أو الهاتف" className="pr-9" />
          </div>
          <div className="flex flex-wrap gap-1">
            {VIEWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setView(key)}
                className={`rounded-full px-3 py-1 text-xs transition-colors ${view === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-muted/70"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Select value={classification} onValueChange={setClassification}>
              <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="التصنيف" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">كل التصنيفات</SelectItem>
                {AI_CS_CLASSIFICATIONS.map((c) => <SelectItem key={c} value={c}>{AI_CS_CLASSIFICATION_LABELS[c]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger className="h-9 text-xs"><SelectValue placeholder="الحساب" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="any">كل الحسابات</SelectItem>
                {overview.channels.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="overflow-hidden rounded-xl border border-border/40 bg-card">
          {list.isLoading ? (
            <div className="space-y-2 p-3">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
          ) : list.isError ? (
            <p className="p-4 text-sm text-destructive">{apiErrorMessage(list.error)}</p>
          ) : !list.data?.items.length ? (
            <EmptyState message={overview.channels.length ? "لا توجد محادثات بهذا الفلتر" : "أضف حساب إنستغرام من تبويب الإعدادات لبدء استقبال الرسائل"} />
          ) : (
            <ul className="max-h-[70dvh] divide-y divide-border/30 overflow-y-auto">
              {list.data.items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setSelected(c.id)}
                    className={`flex w-full items-start gap-3 p-3 text-right transition-colors hover:bg-muted/40 ${selected === c.id ? "ajn-olive-soft" : ""}`}
                  >
                    <Avatar name={c.contactName || c.contactUsername} url={c.contactAvatar} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-foreground">{c.contactName || (c.contactUsername ? `@${c.contactUsername}` : "زبون إنستغرام")}</p>
                        <span className="shrink-0 text-[11px] text-muted-foreground">{fmtTime(c.lastMessageAt)}</span>
                      </div>
                      <p className="truncate text-xs text-muted-foreground">{c.lastMessagePreview || "—"}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] ${classTone[c.classification] ?? "bg-muted text-muted-foreground"}`}>
                          {AI_CS_CLASSIFICATION_LABELS[c.classification]}
                        </span>
                        {c.needsHuman && <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] text-red-800 dark:bg-red-950 dark:text-red-200">تدخل</span>}
                        {c.pendingSuggestions > 0 && <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[10px] text-primary">رد مقترح</span>}
                        {(c.handler === "staff" || c.aiPaused) && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] text-sky-800 dark:bg-sky-950 dark:text-sky-200">موظف</span>}
                        {c.unreadCount > 0 && <span className="mr-auto rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground">{c.unreadCount}</span>}
                      </div>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className={`${selected ? "" : "hidden lg:block"} min-w-0`}>
        {selected ? (
          <ConversationView id={selected} overview={overview} onBack={() => setSelected(null)} />
        ) : (
          <div className="grid h-full min-h-[22rem] place-items-center rounded-xl border border-dashed border-border/60 bg-card/50 p-6 text-center text-sm text-muted-foreground">
            <div>
              <MessageSquareText className="mx-auto mb-2 h-8 w-8 text-primary" />
              اختر محادثة لعرضها
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Avatar({ name, url }: { name: string | null; url: string | null }) {
  if (url) return <img src={url} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover" loading="lazy" referrerPolicy="no-referrer" />;
  return (
    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary/15 text-sm font-bold text-primary">
      {(name || "؟").replace(/^@/, "").slice(0, 1).toUpperCase()}
    </div>
  );
}

function ConversationView({ id, overview, onBack }: { id: number; overview: Overview; onBack: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const canReply = overview.capabilities.canReply;
  const detail = useQuery({
    queryKey: ["ai-cs", "conversation", id],
    queryFn: () => adminFetch<Detail>(`${BASE}/conversations/${id}`),
    refetchInterval: 4_000,
  });
  const [draft, setDraft] = useState("");
  const [token, setToken] = useState(newToken);
  const [showSide, setShowSide] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const conversation = detail.data?.conversation;
  const lastId = detail.data?.messages.at(-1)?.id;

  useEffect(() => {
    // Scroll the thread itself, never the page, so the header stays in view on phones.
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [lastId]);
  useEffect(() => {
    if (conversation && conversation.unreadCount > 0)
      adminFetch(`${BASE}/conversations/${id}/read`, { method: "POST", body: "{}" })
        .then(() => qc.invalidateQueries({ queryKey: ["ai-cs", "conversations"] }))
        .catch(() => undefined);
  }, [conversation?.unreadCount, id, qc]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["ai-cs", "conversation", id] });
    qc.invalidateQueries({ queryKey: ["ai-cs", "conversations"] });
    qc.invalidateQueries({ queryKey: ["ai-cs", "overview"] });
  };
  const onError = (title: string) => (err: unknown) => toast({ title, description: apiErrorMessage(err), variant: "destructive" });

  const send = useMutation({
    mutationFn: () => adminFetch<{ result: { status: string; reason?: string } }>(`${BASE}/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body: draft, clientToken: token }) }),
    onSuccess: (r) => {
      if (r.result.status === "sent") toast({ title: "تم الإرسال" });
      else toast({ title: "لم تُرسل الرسالة", description: r.result.reason, variant: "destructive" });
      setDraft("");
      setToken(newToken());
      refresh();
    },
    onError: onError("تعذر الإرسال"),
  });
  const control = useMutation({
    mutationFn: (change: Record<string, unknown>) =>
      adminFetch(`${BASE}/conversations/${id}/control`, { method: "POST", body: JSON.stringify({ ...change, version: conversation?.version }) }),
    onSuccess: refresh,
    onError: onError("تعذر حفظ التغيير"),
  });

  if (detail.isLoading) return <Skeleton className="h-[70dvh] rounded-xl" />;
  if (detail.isError || !detail.data || !conversation)
    return <div className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">{apiErrorMessage(detail.error, "تعذر فتح المحادثة")}</div>;
  const d = detail.data;
  const aiActive = !conversation.aiPaused && conversation.handler === "ai" && conversation.effectiveMode !== "manual";

  return (
    <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/40 bg-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border/40 p-3">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={onBack} aria-label="رجوع">
            <ArrowRight className="h-5 w-5" />
          </Button>
          <Avatar name={conversation.contactName || conversation.contactUsername} url={conversation.contactAvatar} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{conversation.contactName || "زبون إنستغرام"}</p>
            <p className="truncate text-xs text-muted-foreground" dir="auto">
              {conversation.contactUsername ? `@${conversation.contactUsername} · ` : ""}{conversation.channelLabel}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] ${conversation.windowOpen ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-muted text-muted-foreground"}`}>
              <Clock3 className="h-3 w-3" /> {conversation.windowOpen ? "نافذة الرد مفتوحة" : "النافذة مغلقة"}
            </span>
            <label className="inline-flex items-center gap-2 rounded-full border border-border/50 px-2.5 py-1 text-[11px]">
              <Bot className="h-3.5 w-3.5 text-primary" /> الذكاء الاصطناعي
              <Switch
                checked={!conversation.aiPaused}
                disabled={!canReply || control.isPending}
                onCheckedChange={(on) => control.mutate({ aiPaused: !on })}
                aria-label="تشغيل أو إيقاف الذكاء الاصطناعي لهذه المحادثة"
              />
            </label>
            <Button variant="outline" size="sm" className="2xl:hidden" onClick={() => setShowSide((v) => !v)}>
              <UserRound className="ml-1 h-4 w-4" /> التفاصيل
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border/30 bg-muted/30 px-3 py-2 text-xs">
          <Select value={conversation.classification} onValueChange={(v) => control.mutate({ classification: v })} disabled={!canReply}>
            <SelectTrigger className="h-8 w-auto min-w-[9rem] text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>{AI_CS_CLASSIFICATIONS.map((c) => <SelectItem key={c} value={c}>{AI_CS_CLASSIFICATION_LABELS[c]}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={conversation.modeOverride ?? "default"} onValueChange={(v) => control.mutate({ modeOverride: v === "default" ? null : v })} disabled={!canReply}>
            <SelectTrigger className="h-8 w-auto min-w-[9rem] text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">وضع الحساب الافتراضي</SelectItem>
              {AI_CS_MODES.map((m) => <SelectItem key={m} value={m}>{AI_CS_MODE_LABELS[m].split(" — ")[0]}</SelectItem>)}
            </SelectContent>
          </Select>
          {conversation.handler === "staff" ? (
            <Button size="sm" variant="outline" className="h-8" disabled={!canReply} onClick={() => control.mutate({ handler: "ai" })}>
              <PlayCircle className="ml-1 h-4 w-4" /> إرجاع للمساعد
            </Button>
          ) : (
            <Button size="sm" variant="outline" className="h-8" disabled={!canReply} onClick={() => control.mutate({ handler: "staff" })}>
              <Hand className="ml-1 h-4 w-4" /> استلام المحادثة
            </Button>
          )}
          {conversation.needsHuman && (
            <Button size="sm" variant="outline" className="h-8" disabled={!canReply} onClick={() => control.mutate({ needsHuman: false })}>
              <Check className="ml-1 h-4 w-4" /> تمت المعالجة
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-8" disabled={!canReply} onClick={() => control.mutate({ status: conversation.status === "open" ? "closed" : "open" })}>
            {conversation.status === "open" ? "إغلاق المحادثة" : "إعادة فتح"}
          </Button>
          <span className="mr-auto text-muted-foreground">
            {aiActive ? <>يرد: <b className="text-primary">المساعد ({AI_CS_MODE_LABELS[conversation.effectiveMode].split(" — ")[0]})</b></> : <>يرد: <b>الموظفون</b></>}
          </span>
        </div>

        {conversation.needsHuman && (
          <div className="flex items-start gap-2 border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> تحتاج تدخل موظف: {conversation.needsHumanReason || "بدون سبب محدد"}
          </div>
        )}

        <div ref={thread} className="ajn-thread space-y-3 overflow-y-auto p-3 sm:p-4">
          {d.messages.map((m) => <MessageBubble key={m.id} message={m} canReply={canReply} onChanged={refresh} />)}
        </div>

        <form
          className="border-t border-border/40 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) send.mutate();
          }}
        >
          {!canReply ? (
            <p className="text-center text-xs text-muted-foreground">صلاحيتك للعرض فقط.</p>
          ) : (
            <div className="flex items-end gap-2">
              <Textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder={conversation.windowOpen ? "اكتب ردك… (إرسالك يوقف المساعد مؤقتاً عن هذه المحادثة)" : overview.settings.humanAgentTag ? "النافذة 24 ساعة مغلقة؛ سيُرسل بوسم HUMAN_AGENT إن كانت خلال 7 أيام" : "نافذة المراسلة مغلقة حتى يراسلنا الزبون"}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && draft.trim()) {
                    e.preventDefault();
                    send.mutate();
                  }
                }}
                className="min-h-[2.75rem] resize-none"
              />
              <Button type="submit" disabled={!draft.trim() || send.isPending} className="h-11 shrink-0">
                <Send className="ml-1 h-4 w-4" /> إرسال
              </Button>
            </div>
          )}
        </form>
      </div>

      <div className={`${showSide ? "grid gap-3 md:grid-cols-2 2xl:block 2xl:space-y-3" : "hidden 2xl:block 2xl:space-y-3"}`}>
        <SidePanel detail={d} canReply={canReply} onChanged={refresh} />
      </div>
    </div>
  );
}

function MessageBubble({ message: m, canReply, onChanged }: { message: AiCsMessageRow; canReply: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.body);
  const [correcting, setCorrecting] = useState(false);
  const [correction, setCorrection] = useState("");
  const inbound = m.direction === "in";
  const onError = (title: string) => (err: unknown) => toast({ title, description: apiErrorMessage(err), variant: "destructive" });
  const approve = useMutation({
    mutationFn: () => adminFetch<{ result: { status: string; reason?: string } }>(`${BASE}/messages/${m.id}/approve`, { method: "POST", body: JSON.stringify(editing && text !== m.body ? { body: text } : {}) }),
    onSuccess: (r) => {
      toast(r.result.status === "sent" ? { title: "تم إرسال الرد" } : { title: "لم يُرسل الرد", description: r.result.reason, variant: "destructive" });
      setEditing(false);
      onChanged();
    },
    onError: onError("تعذر اعتماد الرد"),
  });
  const reject = useMutation({
    mutationFn: () => adminFetch(`${BASE}/messages/${m.id}/reject`, { method: "POST", body: "{}" }),
    onSuccess: onChanged,
    onError: onError("تعذر رفض الرد"),
  });
  const retry = useMutation({
    mutationFn: () => adminFetch(`${BASE}/messages/${m.id}/retry`, { method: "POST", body: "{}" }),
    onSuccess: onChanged,
    onError: onError("تعذرت إعادة الإرسال"),
  });
  const correct = useMutation({
    mutationFn: () => adminFetch(`${BASE}/messages/${m.id}/correction`, { method: "POST", body: JSON.stringify({ correctedBody: correction }) }),
    onSuccess: () => {
      toast({ title: "أُرسل التصحيح لمركز التدريب", description: "يُستخدم بعد اعتماد الإدارة" });
      setCorrecting(false);
      setCorrection("");
    },
    onError: onError("تعذر حفظ التصحيح"),
  });
  const tone = inbound ? "ajn-bubble-in border border-border/40" : m.sender === "ai" ? "ajn-bubble-ai" : "ajn-bubble-staff";
  const who = inbound ? "الزبون" : m.sender === "ai" ? (m.staffName ? `المساعد · اعتمده ${m.staffName}` : "المساعد الذكي") : m.sender === "staff_app" ? "موظف (من تطبيق إنستغرام)" : m.staffName || "موظف";
  const suggested = m.status === "suggested";
  const meta = m.aiMeta as any;
  return (
    <div className={`flex ${inbound ? "justify-start" : "justify-end"}`}>
      <div className={`max-w-[88%] rounded-2xl px-3 py-2 text-sm shadow-sm sm:max-w-[75%] ${tone} ${suggested ? "border-2 border-dashed border-primary/60" : ""} ${["rejected", "skipped"].includes(m.status) ? "opacity-50" : ""}`}>
        <div className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
          {m.sender === "ai" ? <Sparkles className="h-3 w-3 text-primary" /> : null}
          <span>{who}</span>
          <span>·</span>
          <span>{fmtTime(m.sentAt ?? m.createdAt)}</span>
          {!inbound && <StatusChip status={m.status} />}
        </div>
        {m.attachments.map((a, i) =>
          a.type === "image" ? (
            <a key={i} href={a.url} target="_blank" rel="noreferrer">
              <img src={a.url} alt="مرفق" className="mb-1 max-h-56 rounded-lg object-cover" loading="lazy" referrerPolicy="no-referrer" />
            </a>
          ) : (
            <a key={i} href={a.url} target="_blank" rel="noreferrer" className="block text-xs text-primary underline">مرفق ({a.type})</a>
          ),
        )}
        {editing ? (
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={1000} className="bg-background" dir="auto" />
        ) : (
          m.body && <p className="whitespace-pre-wrap break-words leading-relaxed" dir="auto">{m.body}</p>
        )}
        {m.holdReason && (suggested || m.status === "skipped") && (
          <p className="mt-1 flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-300"><Lock className="mt-0.5 h-3 w-3 shrink-0" />{m.holdReason}</p>
        )}
        {m.error && <p className="mt-1 text-[11px] text-destructive">{m.error}</p>}
        {meta?.summary && !inbound && <p className="mt-1 text-[11px] text-muted-foreground">ملخص: {meta.summary}</p>}
        {canReply && suggested && m.body && (
          <div className="mt-2 flex flex-wrap gap-1">
            <Button size="sm" className="h-7" onClick={() => approve.mutate()} disabled={approve.isPending}><Check className="ml-1 h-3.5 w-3.5" />{editing ? "إرسال المعدّل" : "موافقة وإرسال"}</Button>
            <Button size="sm" variant="outline" className="h-7" onClick={() => { setEditing((v) => !v); setText(m.body); }}>{editing ? "إلغاء التعديل" : "تعديل"}</Button>
            <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => reject.mutate()} disabled={reject.isPending}><X className="ml-1 h-3.5 w-3.5" />رفض</Button>
          </div>
        )}
        {canReply && m.status === "failed" && (
          <Button size="sm" variant="outline" className="mt-2 h-7" onClick={() => retry.mutate()} disabled={retry.isPending}><RefreshCw className="ml-1 h-3.5 w-3.5" />إعادة المحاولة</Button>
        )}
        {canReply && m.sender === "ai" && m.status === "sent" && m.body && (
          correcting ? (
            <div className="mt-2 space-y-1">
              <Textarea value={correction} onChange={(e) => setCorrection(e.target.value)} rows={3} placeholder="اكتب الرد الصحيح ليتعلمه المساعد بعد الاعتماد" className="bg-background" />
              <div className="flex gap-1">
                <Button size="sm" className="h-7" disabled={!correction.trim() || correct.isPending} onClick={() => correct.mutate()}>حفظ للتدريب</Button>
                <Button size="sm" variant="ghost" className="h-7" onClick={() => setCorrecting(false)}>إلغاء</Button>
              </div>
            </div>
          ) : (
            <button type="button" className="mt-1 text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => setCorrecting(true)}>تصحيح هذا الرد</button>
          )
        )}
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  suggested: "مقترح",
  approved: "معتمد",
  queued: "قيد الإرسال",
  sent: "أُرسل",
  failed: "فشل",
  rejected: "مرفوض",
  skipped: "لم يُرسل",
};
function StatusChip({ status }: { status: string }) {
  const tone = status === "sent" ? "text-emerald-700 dark:text-emerald-300" : status === "failed" ? "text-destructive" : "text-muted-foreground";
  return <span className={`font-medium ${tone}`}>{STATUS_LABEL[status] ?? status}</span>;
}

function SidePanel({ detail, canReply, onChanged }: { detail: Detail; canReply: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const [note, setNote] = useState("");
  const [customerQ, setCustomerQ] = useState("");
  const lead = detail.lead;
  const customers = useQuery({
    queryKey: ["ai-cs", "customer-search", customerQ],
    queryFn: () => adminFetch<{ items: Array<{ id: number; name: string; phone: string }> }>(`${BASE}/customers?q=${encodeURIComponent(customerQ)}`),
    enabled: customerQ.trim().length >= 2,
  });
  const addNote = useMutation({
    mutationFn: () => adminFetch(`${BASE}/conversations/${detail.conversation.id}/notes`, { method: "POST", body: JSON.stringify({ body: note }) }),
    onSuccess: () => {
      setNote("");
      onChanged();
    },
    onError: (err) => toast({ title: "تعذر حفظ الملاحظة", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const link = useMutation({
    mutationFn: (customerId: number | null) => adminFetch(`${BASE}/conversations/${detail.conversation.id}/link-customer`, { method: "POST", body: JSON.stringify({ customerId }) }),
    onSuccess: () => {
      setCustomerQ("");
      onChanged();
    },
    onError: (err) => toast({ title: "تعذر ربط الزبون", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const fields: Array<[string, string | null]> = lead
    ? [
        ["الاسم", lead.customerName],
        ["المناسبة", lead.eventType ? bookingEventTypeLabel(lead.eventType) : null],
        ["تاريخ المناسبة", lead.eventDate ?? lead.eventDateText],
        ["الوقت", lead.eventTime],
        ["المكان", lead.eventLocation],
        ["الخدمات", lead.services.join("، ") || null],
        ["الميزانية", lead.budgetIqd != null ? formatIqd(lead.budgetIqd) : null],
        ["عدد الضيوف", lead.guests != null ? String(lead.guests) : null],
        ["الهاتف", lead.phone],
      ]
    : [];
  return (
    <>
      <Card title="بيانات الزبون المستخرجة" icon={<Sparkles className="h-4 w-4" />}>
        {fields.some(([, v]) => v) ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {fields.filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium" dir="auto">{v}</dd></div>
            ))}
          </dl>
        ) : (
          <p className="text-xs text-muted-foreground">لم يذكر الزبون تفاصيل بعد. لا نفترض أي معلومة غير مذكورة.</p>
        )}
        <p className="mt-2 border-t border-border/40 pt-2 text-[11px] text-muted-foreground">معرّف إنستغرام: <span dir="ltr" className="select-all font-mono">{detail.conversation.externalUserId}</span></p>
      </Card>

      <Card title="ملف الزبون في النظام" icon={<UserRound className="h-4 w-4" />}>
        {detail.customer ? (
          <div className="space-y-2 text-xs">
            <p className="font-semibold">{detail.customer.name}</p>
            <p className="text-muted-foreground" dir="ltr">{detail.customer.phone}</p>
            {canReply && <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => link.mutate(null)}>إلغاء الربط</Button>}
            <p className="pt-1 font-medium">الحجوزات السابقة</p>
            {detail.bookings.length ? (
              <ul className="space-y-1">
                {detail.bookings.map((b) => (
                  <li key={`${b.source}-${b.id}`} className="rounded-lg bg-muted/50 px-2 py-1">
                    <span className="font-medium">{b.title}</span> · {b.eventDate ?? "بدون تاريخ"} · {b.status} {b.trackingCode ? `· ${b.trackingCode}` : ""}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">لا توجد حجوزات سابقة.</p>
            )}
          </div>
        ) : canReply ? (
          <div className="space-y-2">
            <Input value={customerQ} onChange={(e) => setCustomerQ(e.target.value)} placeholder="ابحث عن الزبون بالاسم أو الهاتف لربطه" className="h-9 text-xs" />
            {customers.data?.items.map((c) => (
              <button key={c.id} type="button" onClick={() => link.mutate(c.id)} className="flex w-full items-center justify-between rounded-lg border border-border/40 px-2 py-1.5 text-xs hover:bg-muted/50">
                <span>{c.name}</span><span dir="ltr" className="text-muted-foreground">{c.phone}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">غير مربوط بزبون.</p>
        )}
      </Card>

      {detail.requests.length > 0 && (
        <Card title="طلبات الحجز الأولية" icon={<CalendarCheck className="h-4 w-4" />}>
          <ul className="space-y-1 text-xs">
            {detail.requests.map((r) => (
              <li key={r.id} className="rounded-lg bg-muted/50 px-2 py-1">
                #{r.id} · {r.eventDate ?? "بدون تاريخ"} · {formatIqd(r.estimatedTotalIqd)} · <b>{r.status === "pending" ? "بانتظار الإدارة" : r.status === "approved" ? `الحجز ${r.bookingNumber ?? ""}` : r.status === "cancelled" ? "ملغي" : "مرفوض"}</b>
                {requestInvoiceHref(r) && <> · <a className="text-primary underline" href={requestInvoiceHref(r)!}>الفاتورة</a></>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="ملاحظات داخلية" icon={<NotebookPen className="h-4 w-4" />}>
        {canReply && (
          <div className="mb-2 flex gap-2">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة لا يراها الزبون" className="h-9 text-xs" />
            <Button size="sm" className="h-9" disabled={!note.trim() || addNote.isPending} onClick={() => addNote.mutate()}>حفظ</Button>
          </div>
        )}
        {detail.notes.length ? (
          <ul className="space-y-1 text-xs">
            {detail.notes.map((n) => (
              <li key={n.id} className="rounded-lg bg-muted/50 px-2 py-1">
                <p className="whitespace-pre-wrap">{n.body}</p>
                <p className="text-[10px] text-muted-foreground">{n.staffName ?? "موظف"} · {fmtTime(n.createdAt)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">لا توجد ملاحظات.</p>
        )}
      </Card>
    </>
  );
}
