import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, Bot, CalendarCheck, CheckCircle2, CircleAlert, FileText, Plus, Save, Send, Sparkles, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import {
  AI_CS_CLASSIFICATION_LABELS,
  AI_CS_KNOWLEDGE_KINDS,
  AI_CS_KNOWLEDGE_LABELS,
  AI_CS_MODE_LABELS,
  AI_CS_MODES,
  formatIqd,
  type AiCsCatalogItem,
  type AiCsChannel,
  type AiCsClassification,
  type AiCsKnowledgeKind,
} from "@/lib/ai-customer-service";
import type { AiCsBookingItem } from "@/lib/ai-cs-booking";
import { BOOKING_EVENT_TYPES, bookingEventTypeLabel } from "@/lib/booking-event-types";
import { adminFetch, apiErrorMessage } from "./_lib";
import { EmptyState } from "./_layout";
import { Card, fmtTime, type Overview } from "./ai-customer-service-ui";

const BASE = "/admin/ai-customer-service";

export type BookingRequest = {
  id: number;
  conversationId: number;
  status: "pending" | "approved" | "rejected" | "cancelled";
  eventDate: string | null;
  eventLocation: string | null;
  items: AiCsBookingItem[];
  lead: { customerName: string | null; phone: string | null; eventType: string | null; eventTime: string | null };
  /** What a real booking still needs; empty = one click away. */
  gaps: string[];
  customerConfirmed: boolean;
  autoBooked: boolean;
  bookingError: string | null;
  bookingNumber: string | null;
  bookingStatus: string | null;
  estimatedTotalIqd: number | null;
  availability: Record<string, any>;
  notes: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  bookingSource: string | null;
  bookingId: number | null;
  trackingUrl: string | null;
  trackingSentAt: string | null;
  version: number;
  createdAt: string | null;
  contactName?: string | null;
};

// ---------------------------------------------------------------------------
// Booking requests
// ---------------------------------------------------------------------------

export const requestInvoiceHref = (r: Pick<BookingRequest, "bookingId" | "bookingSource">) =>
  r.bookingId ? `/admin/invoice/${r.bookingId}?type=${r.bookingSource === "kosha" ? "kosha" : "booking"}` : null;

export function BookingRequestsPanel({ canManage, canBook, autoBooking }: { canManage: boolean; canBook: boolean; autoBooking: boolean }) {
  const [status, setStatus] = useState("pending");
  const [active, setActive] = useState<BookingRequest | null>(null);
  const list = useQuery({
    queryKey: ["ai-cs", "requests", status],
    queryFn: () => adminFetch<{ items: BookingRequest[] }>(`${BASE}/booking-requests?status=${status}`),
    refetchInterval: 15_000,
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {[["pending", "بانتظار الإدارة"], ["approved", "معتمدة"], ["rejected", "مرفوضة"]].map(([key, label]) => (
          <button key={key} type="button" onClick={() => setStatus(key)} className={`rounded-full px-3 py-1 text-xs ${status === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{label}</button>
        ))}
        <p className="mr-auto text-xs text-muted-foreground">{autoBooking ? "الطلب المكتمل الذي وافق عليه الزبون يصير حجزاً مع فاتورة تلقائياً، ويبقى بانتظار تأكيدك." : "المساعد يسجل طلباً أولياً؛ تعتمده أنت بضغطة فيُنشأ الحجز والفاتورة."}</p>
      </div>
      {list.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.isError ? (
        <p className="text-sm text-destructive">{apiErrorMessage(list.error)}</p>
      ) : !list.data?.items.length ? (
        <EmptyState message="لا توجد طلبات" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.data.items.map((r) => (
            <Card key={r.id} title={`طلب #${r.id} — ${r.contactName || "زبون إنستغرام"}`} icon={<CalendarCheck className="h-4 w-4" />}>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">الموبايل</dt><dd dir="ltr" className="text-right">{r.lead.phone ?? "—"}</dd>
                <dt className="text-muted-foreground">المناسبة</dt><dd>{bookingEventTypeLabel(r.lead.eventType)}{r.lead.eventTime ? ` · ${r.lead.eventTime}` : ""}</dd>
                <dt className="text-muted-foreground">التاريخ</dt><dd>{r.eventDate ?? "غير محدد"}</dd>
                <dt className="text-muted-foreground">المكان</dt><dd>{r.eventLocation ?? "غير محدد"}</dd>
                <dt className="text-muted-foreground">التقدير</dt><dd className="font-semibold">{formatIqd(r.estimatedTotalIqd)}</dd>
                <dt className="text-muted-foreground">التوفر</dt>
                <dd>{r.availability?.status === "no_bookings_yet" ? "لا توجد حجوزات بهذا اليوم (أولي)" : r.availability?.status === "has_bookings" ? `يوجد ${(r.availability.serviceBookings ?? 0) + (r.availability.koshaBookings ?? 0)} حجز بهذا اليوم` : "غير محدد"}</dd>
              </dl>
              {r.items.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs">
                  {r.items.map((i) => <li key={i.ref}>• {i.name}{i.quantity > 1 ? ` × ${i.quantity}` : ""} — {formatIqd(i.priceIqd == null ? null : i.priceIqd * i.quantity)}</li>)}
                </ul>
              )}
              {r.status === "pending" && r.customerConfirmed && <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">وافق الزبون على الملخص والسعر.</p>}
              {r.status === "pending" && r.bookingError && !(r.gaps.length && r.bookingError.startsWith("ناقص")) && <p className="mt-2 text-xs text-destructive">{r.bookingError}</p>}
              {r.gaps.length > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">ناقص للحجز: {r.gaps.join("، ")}</p>}
              {r.notes && <p className="mt-2 text-xs text-muted-foreground">{r.notes}</p>}
              {r.status !== "pending" && (
                <p className="mt-2 text-xs">{r.status === "approved" ? `الحجز ${r.bookingNumber ?? `#${r.bookingId}`}${r.autoBooked ? " · سجله المساعد" : ""}${r.bookingStatus === "pending" ? " · بانتظار تأكيد الإدارة" : ""}` : `${r.status === "cancelled" ? "ملغي" : "مرفوض"}${r.decisionNote ? `: ${r.decisionNote}` : ""}`}{r.trackingSentAt ? " · أُرسل رابط التتبع" : ""}</p>
              )}
              <div className="mt-3 flex items-center gap-3">
                {requestInvoiceHref(r) && <a className="inline-flex items-center gap-1 text-xs font-medium text-primary underline" href={requestInvoiceHref(r)!}><FileText className="h-3.5 w-3.5" />الفاتورة</a>}
                <a className="text-xs text-primary underline" href={`/admin/ai-customer-service?conversation=${r.conversationId}`}>فتح المحادثة</a>
                {canManage && r.status === "pending" && <Button size="sm" className="mr-auto h-7" onClick={() => setActive(r)}>اعتماد / رفض</Button>}
              </div>
            </Card>
          ))}
        </div>
      )}
      {active && <DecisionDialog request={active} canBook={canBook} onClose={() => setActive(null)} />}
    </div>
  );
}

function DecisionDialog({ request, canBook, onClose }: { request: BookingRequest; canBook: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [linking, setLinking] = useState(!canBook);
  const [details, setDetails] = useState({
    customerName: request.lead.customerName ?? "",
    phone: request.lead.phone ?? "",
    eventType: request.lead.eventType ?? "",
    eventDate: request.eventDate ?? "",
    eventLocation: request.eventLocation ?? "",
  });
  const [source, setSource] = useState<"service" | "kosha">("service");
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [trackingUrl, setTrackingUrl] = useState("");
  const [sendTracking, setSendTracking] = useState(true);
  const done = () => {
    qc.invalidateQueries({ queryKey: ["ai-cs"] });
    onClose();
  };
  const approve = useMutation({
    mutationFn: () =>
      adminFetch<{ trackingUrl: string | null; sent: any }>(`${BASE}/booking-requests/${request.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ bookingSource: source, trackingCode: code, note, trackingUrl: trackingUrl || undefined, sendTracking, version: request.version }),
      }),
    onSuccess: (r) => {
      toast({ title: "تم اعتماد الطلب", description: r.sent?.status === "sent" ? "أُرسلت رسالة الاعتماد للزبون" : "لم تُرسل رسالة للزبون" });
      done();
    },
    onError: (err) => toast({ title: "تعذر الاعتماد", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const book = useMutation({
    mutationFn: () =>
      adminFetch<{ bookingNumber: string; invoicePath: string; sent: any }>(`${BASE}/booking-requests/${request.id}/book`, {
        method: "POST",
        body: JSON.stringify({ details, sendReceipt: sendTracking, version: request.version }),
      }),
    onSuccess: (r) => {
      toast({
        title: `أُنشئ الحجز ${r.bookingNumber} مع فاتورته`,
        description: !sendTracking ? "لم يُطلب إرسال وصل للزبون" : r.sent?.status === "sent" ? "أُرسل رقم الحجز والمجموع للزبون" : `لم يُرسل الوصل للزبون${r.sent?.reason ? `: ${r.sent.reason}` : ""}`,
      });
      done();
    },
    onError: (err) => {
      toast({ title: "تعذر إنشاء الحجز", description: apiErrorMessage(err), variant: "destructive" });
      // The entered details may already be saved on the request; reload its current version.
      qc.invalidateQueries({ queryKey: ["ai-cs", "requests"] });
      onClose();
    },
  });
  const reject = useMutation({
    mutationFn: () => adminFetch(`${BASE}/booking-requests/${request.id}/reject`, { method: "POST", body: JSON.stringify({ note, version: request.version }) }),
    onSuccess: done,
    onError: (err) => toast({ title: "تعذر الرفض", description: apiErrorMessage(err), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>قرار طلب الحجز #{request.id}</DialogTitle>
          <DialogDescription>
            {linking ? "حجز موجود مسبقاً بمركز الحجوزات؟ اكتب رقم التتبع هنا لربطه بالطلب." : `يُنشأ حجز بحالة «بانتظار التأكيد» مع فاتورة بمبلغ ${formatIqd(request.estimatedTotalIqd)} بدون عربون. راجع البيانات أولاً.`}
          </DialogDescription>
        </DialogHeader>
        {canBook && (
          <button type="button" className="w-fit text-xs text-primary underline" onClick={() => setLinking(!linking)}>{linking ? "إنشاء حجز جديد بدلاً من الربط" : "أو ربط الطلب بحجز موجود"}</button>
        )}
        {!linking && (
          <div className="grid gap-2 sm:grid-cols-2">
            <div><Label className="text-xs">اسم الزبون</Label><Input value={details.customerName} onChange={(e) => setDetails({ ...details, customerName: e.target.value })} /></div>
            <div><Label className="text-xs">رقم الموبايل</Label><Input value={details.phone} onChange={(e) => setDetails({ ...details, phone: e.target.value })} dir="ltr" inputMode="tel" placeholder="07…" /></div>
            <div>
              <Label className="text-xs">نوع المناسبة</Label>
              <Select value={details.eventType} onValueChange={(v) => setDetails({ ...details, eventType: v })}>
                <SelectTrigger><SelectValue placeholder="اختر" /></SelectTrigger>
                <SelectContent>{BOOKING_EVENT_TYPES.map((t) => <SelectItem key={t.key} value={t.key}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div><Label className="text-xs">التاريخ</Label><Input type="date" value={details.eventDate} onChange={(e) => setDetails({ ...details, eventDate: e.target.value })} dir="ltr" /></div>
            <div className="sm:col-span-2"><Label className="text-xs">المكان</Label><Input value={details.eventLocation} onChange={(e) => setDetails({ ...details, eventLocation: e.target.value })} /></div>
            <ul className="space-y-0.5 text-xs sm:col-span-2">
              {request.items.map((i) => <li key={i.ref}>• {i.name}{i.quantity > 1 ? ` × ${i.quantity}` : ""} — {formatIqd(i.priceIqd == null ? null : i.priceIqd * i.quantity)}</li>)}
            </ul>
          </div>
        )}
        <div className="space-y-3">
          {linking && <><div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">نوع الحجز</Label>
              <Select value={source} onValueChange={(v) => setSource(v as any)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="service">حجز خدمة</SelectItem>
                  <SelectItem value="kosha">حجز كوشة</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">رقم التتبع</Label>
              <Input value={code} onChange={(e) => setCode(e.target.value)} placeholder="AJN-..." dir="ltr" />
            </div>
          </div>
          <div>
            <Label className="text-xs">رابط تتبع يدوي (اختياري)</Label>
            <Input value={trackingUrl} onChange={(e) => setTrackingUrl(e.target.value)} placeholder="https://..." dir="ltr" />
          </div></>}
          <div>
            <Label className="text-xs">{linking ? "ملاحظة" : "سبب الرفض (إذا رفضت)"}</Label>
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
          </div>
          <label className="flex items-center gap-2 text-sm"><Switch checked={sendTracking} onCheckedChange={setSendTracking} /> {linking ? "إرسال رابط التتبع أو رقم الحجز للزبون" : "إرسال رقم الحجز والمجموع للزبون"}</label>
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="text-destructive" disabled={reject.isPending} onClick={() => reject.mutate()}><XCircle className="ml-1 h-4 w-4" />رفض</Button>
          {linking ? (
            <Button disabled={!code.trim() || approve.isPending} onClick={() => approve.mutate()}><CheckCircle2 className="ml-1 h-4 w-4" />اعتماد وربط</Button>
          ) : (
            <Button disabled={book.isPending} onClick={() => book.mutate()}><FileText className="ml-1 h-4 w-4" />إنشاء الحجز والفاتورة</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Training centre
// ---------------------------------------------------------------------------

type Knowledge = { id: number; kind: AiCsKnowledgeKind; title: string; question: string | null; content: string; status: "draft" | "approved" | "archived"; createdByName: string | null; approvedByName: string | null; version: number };

export function TrainingPanel({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [kind, setKind] = useState<string>("all");
  const [editing, setEditing] = useState<Partial<Knowledge> | null>(null);
  const list = useQuery({ queryKey: ["ai-cs", "knowledge"], queryFn: () => adminFetch<{ items: Knowledge[] }>(`${BASE}/knowledge`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["ai-cs", "knowledge"] });
  const onError = (title: string) => (err: unknown) => toast({ title, description: apiErrorMessage(err), variant: "destructive" });
  const action = useMutation({
    mutationFn: ({ item, act }: { item: Knowledge; act: "approve" | "archive" }) => adminFetch(`${BASE}/knowledge/${item.id}/${act}`, { method: "POST", body: JSON.stringify({ version: item.version }) }),
    onSuccess: refresh,
    onError: onError("تعذر الحفظ"),
  });
  const items = (list.data?.items ?? []).filter((k) => kind === "all" || k.kind === kind);
  const drafts = (list.data?.items ?? []).filter((k) => k.status === "draft").length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">كل أنواع المعرفة</SelectItem>
            {AI_CS_KNOWLEDGE_KINDS.map((k) => <SelectItem key={k} value={k}>{AI_CS_KNOWLEDGE_LABELS[k]}</SelectItem>)}
          </SelectContent>
        </Select>
        {drafts > 0 && <span className="rounded-full bg-amber-100 px-3 py-1 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">{drafts} بانتظار الاعتماد</span>}
        <Button size="sm" className="mr-auto" onClick={() => setEditing({ kind: "faq", title: "", content: "" })}><Plus className="ml-1 h-4 w-4" />إضافة معرفة</Button>
      </div>
      <p className="text-xs text-muted-foreground">
        المساعد يستخدم المعلومات <b>المعتمدة</b> فقط. الأسعار تُقرأ مباشرة من النظام (الكوشات، الباقات، خدمات المنتجات، الألبومات) ولا تُكتب هنا. إذا لم توجد تعليمات شخصية معتمدة، يستخدم المساعد الشخصية الافتراضية باللهجة العراقية.
      </p>
      {list.isLoading ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : list.isError ? (
        <p className="text-sm text-destructive">{apiErrorMessage(list.error)}</p>
      ) : !items.length ? (
        <EmptyState message="لا توجد معلومات بعد" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {items.map((k) => (
            <Card
              key={k.id}
              title={k.title}
              icon={<Sparkles className="h-4 w-4" />}
              action={<span className={`rounded-full px-2 py-0.5 text-[10px] ${k.status === "approved" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"}`}>{k.status === "approved" ? "معتمد" : "مسودة"}</span>}
            >
              <p className="text-[11px] text-muted-foreground">{AI_CS_KNOWLEDGE_LABELS[k.kind]}{k.createdByName ? ` · ${k.createdByName}` : ""}{k.approvedByName ? ` · اعتمده ${k.approvedByName}` : ""}</p>
              {k.question && <p className="mt-1 text-xs font-medium">س: {k.question}</p>}
              <p className="mt-1 line-clamp-5 whitespace-pre-wrap text-xs">{k.content}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                <Button size="sm" variant="outline" className="h-7" onClick={() => setEditing(k)} disabled={!canManage && k.status === "approved"}>تعديل</Button>
                {canManage && k.status === "draft" && <Button size="sm" className="h-7" onClick={() => action.mutate({ item: k, act: "approve" })}>اعتماد</Button>}
                {canManage && <Button size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => action.mutate({ item: k, act: "archive" })}><Trash2 className="ml-1 h-3.5 w-3.5" />أرشفة</Button>}
              </div>
            </Card>
          ))}
        </div>
      )}
      {editing && <KnowledgeDialog initial={editing} canManage={canManage} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  );
}

function KnowledgeDialog({ initial, canManage, onClose, onSaved }: { initial: Partial<Knowledge>; canManage: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState({ kind: initial.kind ?? "faq", title: initial.title ?? "", question: initial.question ?? "", content: initial.content ?? "" });
  const save = useMutation({
    mutationFn: (approve: boolean) =>
      initial.id
        ? adminFetch(`${BASE}/knowledge/${initial.id}`, { method: "POST", body: JSON.stringify({ ...form, version: initial.version }) })
        : adminFetch(`${BASE}/knowledge`, { method: "POST", body: JSON.stringify({ ...form, approve }) }),
    onSuccess: () => {
      toast({ title: initial.id ? "حُفظ التعديل كمسودة بانتظار الاعتماد" : "تمت الإضافة" });
      onSaved();
      onClose();
    },
    onError: (err) => toast({ title: "تعذر الحفظ", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const showQuestion = ["faq", "correction"].includes(form.kind);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial.id ? "تعديل معرفة" : "إضافة معرفة للمساعد"}</DialogTitle>
          <DialogDescription>كل تعديل يرجع مسودة حتى تعتمده الإدارة.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as AiCsKnowledgeKind })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{AI_CS_KNOWLEDGE_KINDS.map((k) => <SelectItem key={k} value={k}>{AI_CS_KNOWLEDGE_LABELS[k]}</SelectItem>)}</SelectContent>
          </Select>
          <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="العنوان" />
          {showQuestion && <Textarea value={form.question} onChange={(e) => setForm({ ...form, question: e.target.value })} rows={2} placeholder="سؤال الزبون" />}
          <Textarea value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} rows={7} placeholder={form.kind === "persona" ? "تعليمات الشخصية الكاملة…" : form.kind === "banned_phrase" ? "العبارة الممنوعة فقط" : "المحتوى"} />
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={!form.title.trim() || !form.content.trim() || save.isPending} onClick={() => save.mutate(false)}><Save className="ml-1 h-4 w-4" />حفظ كمسودة</Button>
          {canManage && !initial.id && <Button disabled={!form.title.trim() || !form.content.trim() || save.isPending} onClick={() => save.mutate(true)}>حفظ واعتماد</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

type Report = {
  messagesToday: number;
  inbound: number;
  aiSent: number;
  staffSent: number;
  pendingSuggestions: number;
  failedMessages: number;
  newContacts: number;
  conversations: number;
  needsHuman: number;
  conversionRate: number;
  converted: number;
  responseTimes: Array<{ sender: string; replies: number; avgSeconds: number | null }>;
  staffPerformance: Array<{ staffId: number; name: string; replies: number; avgSeconds: number | null }>;
  topServices: Array<{ service: string; count: number }>;
  classifications: Array<{ classification: string; count: number }>;
  usage: { costUsd: number; inputTokens: number; outputTokens: number; calls: number };
  bookingRequests: { pending: number; approved: number; rejected: number };
};

const duration = (s: number | null) => (s == null ? "—" : s < 60 ? `${s} ث` : s < 3600 ? `${Math.round(s / 60)} د` : `${(s / 3600).toFixed(1)} س`);

export function ReportsPanel() {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(today);
  const report = useQuery({ queryKey: ["ai-cs", "reports", from, to], queryFn: () => adminFetch<Report>(`${BASE}/reports?from=${from}&to=${to}`) });
  const r = report.data;
  const ai = r?.responseTimes.find((x) => x.sender === "ai");
  const staff = r?.responseTimes.find((x) => x.sender === "staff");
  const maxService = Math.max(1, ...(r?.topServices.map((s) => s.count) ?? [1]));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div><Label className="text-xs">من</Label><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9" /></div>
        <div><Label className="text-xs">إلى</Label><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9" /></div>
      </div>
      {report.isLoading ? (
        <Skeleton className="h-60 rounded-xl" />
      ) : report.isError || !r ? (
        <p className="text-sm text-destructive">{apiErrorMessage(report.error)}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="رسائل اليوم" value={r.messagesToday} />
            <Stat label="زبائن جدد بالفترة" value={r.newContacts} />
            <Stat label="نسبة التحويل لحجوزات" value={`${r.conversionRate}%`} hint={`${r.converted} من ${r.conversations} محادثة`} />
            <Stat label="تحتاج تدخل بشري" value={r.needsHuman} tone={r.needsHuman ? "warn" : undefined} />
            <Stat label="متوسط رد المساعد" value={duration(ai?.avgSeconds ?? null)} hint={`${ai?.replies ?? 0} رد`} />
            <Stat label="متوسط رد الموظفين" value={duration(staff?.avgSeconds ?? null)} hint={`${staff?.replies ?? 0} رد`} />
            <Stat label="تكلفة Claude" value={`$${r.usage.costUsd.toFixed(2)}`} hint={`${r.usage.calls} طلب · ${(r.usage.inputTokens + r.usage.outputTokens).toLocaleString("en-US")} توكن`} />
            <Stat label="طلبات الحجز" value={r.bookingRequests.pending} hint={`معتمد ${r.bookingRequests.approved} · مرفوض ${r.bookingRequests.rejected}`} />
          </div>
          <div className="grid gap-3 lg:grid-cols-3">
            <Card title="أكثر الخدمات طلباً" icon={<BarChart3 className="h-4 w-4" />}>
              {r.topServices.length ? (
                <ul className="space-y-1.5 text-xs">
                  {r.topServices.map((s) => (
                    <li key={s.service}>
                      <div className="flex justify-between"><span>{s.service}</span><span className="tabular-nums">{s.count}</span></div>
                      <div className="mt-0.5 h-1.5 rounded-full bg-muted"><div className="h-1.5 rounded-full bg-primary" style={{ width: `${(s.count / maxService) * 100}%` }} /></div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-muted-foreground">لا توجد بيانات.</p>}
            </Card>
            <Card title="تصنيف المحادثات المفتوحة" icon={<BarChart3 className="h-4 w-4" />}>
              <ul className="space-y-1 text-xs">
                {r.classifications.map((c) => (
                  <li key={c.classification} className="flex justify-between"><span>{AI_CS_CLASSIFICATION_LABELS[c.classification as AiCsClassification] ?? c.classification}</span><span className="tabular-nums">{c.count}</span></li>
                ))}
              </ul>
            </Card>
            <Card title="أداء الموظفين والمساعد" icon={<BarChart3 className="h-4 w-4" />}>
              <ul className="space-y-1 text-xs">
                <li className="flex justify-between font-medium"><span>المساعد الذكي</span><span>{r.aiSent} رد · {duration(ai?.avgSeconds ?? null)}</span></li>
                {r.staffPerformance.map((s) => (
                  <li key={s.staffId} className="flex justify-between"><span>{s.name}</span><span>{s.replies} رد · {duration(s.avgSeconds)}</span></li>
                ))}
              </ul>
              {r.failedMessages > 0 && <p className="mt-2 text-xs text-destructive">{r.failedMessages} رسالة فشل إرسالها بالفترة</p>}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function Stat({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: "warn" }) {
  return (
    <div className={`rounded-xl border p-3 ${tone === "warn" ? "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40" : "border-border/40 bg-card"}`}>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-bold tabular-nums">{typeof value === "number" ? value.toLocaleString("en-US") : value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sandbox simulator (no Meta send, no customer data)
// ---------------------------------------------------------------------------

type Turn = { role: "customer" | "business"; text: string };

export function SimulatorPanel({ channels }: { channels: AiCsChannel[] }) {
  const { toast } = useToast();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [channelId, setChannelId] = useState<string>(channels[0] ? String(channels[0].id) : "none");
  const [last, setLast] = useState<any>(null);
  const run = useMutation({
    mutationFn: (history: Turn[]) => adminFetch<any>(`${BASE}/simulate`, { method: "POST", body: JSON.stringify({ turns: history, channelId: channelId === "none" ? null : Number(channelId) }) }),
    onSuccess: (r, history) => {
      setLast(r);
      setTurns([...history, { role: "business", text: r.reply }]);
    },
    onError: (err) => toast({ title: "تعذر تشغيل التجربة", description: apiErrorMessage(err), variant: "destructive" }),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card title="محادثة تجريبية آمنة" icon={<Bot className="h-4 w-4" />} action={<Button size="sm" variant="ghost" onClick={() => { setTurns([]); setLast(null); }}>بدء من جديد</Button>}>
        <p className="mb-2 text-xs text-muted-foreground">اكتب كأنك زبون. لا يُرسل أي شيء لإنستغرام ولا تُحفظ المحادثة؛ تُحتسب تكلفة Claude فقط.</p>
        <div className="mb-3 space-y-2 rounded-lg bg-muted/30 p-3 min-h-[14rem]">
          {turns.map((t, i) => (
            <div key={i} className={`flex ${t.role === "customer" ? "justify-start" : "justify-end"}`}>
              <p className={`max-w-[80%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${t.role === "customer" ? "ajn-bubble-in border border-border/40" : "ajn-bubble-ai"}`} dir="auto">{t.text}</p>
            </div>
          ))}
          {run.isPending && <Skeleton className="mr-auto h-12 w-2/3 rounded-2xl" />}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!input.trim()) return;
            const history = [...turns, { role: "customer" as const, text: input.trim() }];
            setTurns(history);
            setInput("");
            run.mutate(history);
          }}
        >
          <Select value={channelId} onValueChange={setChannelId}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">بدون حساب</SelectItem>
              {channels.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="مثال: شكد سعر كوشة الحنة؟" />
          <Button type="submit" disabled={run.isPending || !input.trim()}><Send className="h-4 w-4" /></Button>
        </form>
      </Card>
      <Card title="تحليل آخر رد" icon={<Sparkles className="h-4 w-4" />}>
        {last ? (
          <div className="space-y-2 text-xs">
            <p className={`flex items-center gap-1 font-medium ${last.wouldAutoSend && !last.needsHuman ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}`}>
              {last.wouldAutoSend ? <CheckCircle2 className="h-4 w-4" /> : <CircleAlert className="h-4 w-4" />}
              {last.wouldAutoSend ? "يمكن إرساله تلقائياً" : "سيُحوّل لموافقة موظف"}
            </p>
            {last.guard?.length > 0 && <ul className="list-disc pr-4 text-amber-700 dark:text-amber-300">{last.guard.map((g: string) => <li key={g}>{g}</li>)}</ul>}
            <p>التصنيف: <b>{AI_CS_CLASSIFICATION_LABELS[last.classification as AiCsClassification]}</b> · اللغة: {last.language}</p>
            {last.needsHuman && <p className="text-destructive">يحتاج موظف: {last.needsHumanReason}</p>}
            {last.summary && <p>الملخص: {last.summary}</p>}
            {last.catalogItems?.length > 0 && (
              <div><p className="font-medium">من الكتالوج:</p><ul>{last.catalogItems.map((i: AiCsCatalogItem) => <li key={i.ref}>• {i.name} — {formatIqd(i.priceIqd)}</li>)}</ul></div>
            )}
            {last.booking?.items?.length > 0 && (
              <div>
                <p className="font-medium">الحجز المطلوب: {formatIqd(last.booking.total)}{last.booking.confirmed ? " · وافق الزبون" : ""}</p>
                <ul>{last.booking.items.map((i: AiCsBookingItem) => <li key={i.ref}>• {i.name} × {i.quantity}</li>)}</ul>
                {last.booking.gaps.length > 0 && <p className="text-amber-700 dark:text-amber-300">ناقص للحجز: {last.booking.gaps.join("، ")}</p>}
              </div>
            )}
            {last.availabilityChecks?.length > 0 && <p>فحص التوفر: {last.availabilityChecks.map((c: any) => `${c.date}: ${c.status}`).join("، ")}</p>}
            {last.galleryUrls?.length > 0 && <div className="flex gap-1">{last.galleryUrls.map((u: string) => <img key={u} src={u} alt="" className="h-14 w-14 rounded object-cover" />)}</div>}
            <p className="text-muted-foreground">التكلفة: ${last.usage?.costUsd?.toFixed(4)} · {last.usage?.inputTokens} / {last.usage?.outputTokens} توكن</p>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">لم تُشغَّل تجربة بعد.</p>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings & channels
// ---------------------------------------------------------------------------

export function SettingsPanel({ overview }: { overview: Overview }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState(() => ({ ...overview.settings, testContactIdsText: overview.settings.testContactIds.join("\n"), catalogCategoryIdsText: overview.settings.catalogCategoryIds.join(", ") }));
  const [confirmLive, setConfirmLive] = useState(false);
  const [channel, setChannel] = useState<Partial<AiCsChannel> | null>(null);
  useEffect(() => {
    setForm({ ...overview.settings, testContactIdsText: overview.settings.testContactIds.join("\n"), catalogCategoryIdsText: overview.settings.catalogCategoryIds.join(", ") });
  }, [overview.settings.version]);
  const catalog = useQuery({ queryKey: ["ai-cs", "catalog"], queryFn: () => adminFetch<{ items: AiCsCatalogItem[] }>(`${BASE}/catalog`) });
  const save = useMutation({
    mutationFn: () =>
      adminFetch(`${BASE}/settings`, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          testContactIds: form.testContactIdsText.split(/[\s,]+/).filter(Boolean),
          catalogCategoryIds: form.catalogCategoryIdsText.split(/[\s,]+/).filter(Boolean).map(Number),
          confirmLive,
        }),
      }),
    onSuccess: () => {
      toast({ title: "حُفظت الإعدادات" });
      setConfirmLive(false);
      qc.invalidateQueries({ queryKey: ["ai-cs"] });
    },
    onError: (err) => toast({ title: "تعذر الحفظ", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const processQueue = useMutation({
    mutationFn: () => adminFetch<any>(`${BASE}/process-queue`, { method: "POST", body: "{}" }),
    onSuccess: (r) => toast({ title: "تمت معالجة الطابور", description: `${r.processed} مهمة · أُرسل ${r.sent} · مقترح ${r.suggested} · فشل ${r.failed}` }),
    onError: (err) => toast({ title: "تعذرت المعالجة", description: apiErrorMessage(err), variant: "destructive" }),
  });
  const goingLive = form.aiEnabled && !form.testMode && form.defaultMode === "auto";
  const cfg = overview.config;
  const live = overview.channels.filter((c) => c.enabled);
  const checks: Array<[string, boolean]> = [
    ["ANTHROPIC_API_KEY (Claude API)", cfg.claude],
    ["META_IG_GRAPH_VERSION", cfg.graphVersion],
    // Only accounts Meta calls directly need the webhook secrets; the shop server asks Meta instead.
    ...(live.some((c) => c.inboxMode === "webhook")
      ? ([["META_IG_APP_SECRET (توقيع Webhook)", cfg.webhookSecret], ["META_IG_WEBHOOK_VERIFY_TOKEN", cfg.webhookVerifyToken]] as Array<[string, boolean]>)
      : []),
    ...(live.some((c) => c.inboxMode === "poll")
      ? ([["AJN_AI_CS_TICK=on (قراءة الرسائل والرد كل 20 ثانية)", cfg.scheduler], ["استلام الرسائل يعمل بلا خطأ", live.filter((c) => c.inboxMode === "poll").every((c) => c.lastPollAt && !c.pollError)]] as Array<[string, boolean]>)
      : []),
    ["CRON_SECRET", cfg.cronSecret],
    ["رمز وصول لكل حساب مفعّل", overview.channels.filter((c) => c.enabled).every((c) => c.tokenConfigured) && overview.channels.some((c) => c.enabled)],
  ];
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-4">
        <Card title="تشغيل المساعد" icon={<Bot className="h-4 w-4" />}>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex items-center justify-between gap-3 rounded-lg border border-border/40 p-3 text-sm">
              <span><b>تفعيل المساعد الذكي</b><br /><span className="text-xs text-muted-foreground">عند الإيقاف يعمل المركز يدوياً بالكامل</span></span>
              <Switch checked={form.aiEnabled} onCheckedChange={(v) => setForm({ ...form, aiEnabled: v })} />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-amber-300/60 p-3 text-sm">
              <span><b>الوضع التجريبي</b><br /><span className="text-xs text-muted-foreground">الرد التلقائي لحسابات الاختبار فقط؛ البقية ردود مقترحة</span></span>
              <Switch checked={form.testMode} onCheckedChange={(v) => setForm({ ...form, testMode: v })} />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-lg border border-border/40 p-3 text-sm md:col-span-2">
              <span><b>تسجيل الحجز والفاتورة تلقائياً</b><br /><span className="text-xs text-muted-foreground">لما يوافق الزبون على ملخص كامل بأسعار النظام، يُنشأ حجز بلا عربون «بانتظار التأكيد» مع فاتورته. إذا نقص شي أو صار تعارض يبقى طلباً لك.</span></span>
              <Switch checked={form.autoBooking} onCheckedChange={(v) => setForm({ ...form, autoBooking: v })} />
            </label>
            <div className="space-y-1">
              <Label className="text-xs">وضع التشغيل الافتراضي</Label>
              <Select value={form.defaultMode} onValueChange={(v) => setForm({ ...form, defaultMode: v as any })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{AI_CS_MODES.map((m) => <SelectItem key={m} value={m}>{AI_CS_MODE_LABELS[m]}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">معرّفات حسابات الاختبار (IGSID، سطر لكل حساب)</Label>
              <Textarea value={form.testContactIdsText} onChange={(e) => setForm({ ...form, testContactIdsText: e.target.value })} rows={3} dir="ltr" placeholder="1234567890123456" />
              <p className="text-[11px] text-muted-foreground">تجده في بيانات الزبون داخل المحادثة بعد أن يراسلك حساب الاختبار.</p>
            </div>
          </div>
          {goingLive && (
            <label className="mt-3 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
              <input type="checkbox" checked={confirmLive} onChange={(e) => setConfirmLive(e.target.checked)} className="mt-0.5" />
              أؤكد أن الاختبار نجح، وأوافق على أن يرد المساعد تلقائياً على كل الزبائن الحقيقيين.
            </label>
          )}
        </Card>
        <Card title="الحدود والتكلفة والسلوك" icon={<Sparkles className="h-4 w-4" />}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="الحد اليومي ($)" value={form.dailyCapUsd} onChange={(v) => setForm({ ...form, dailyCapUsd: v })} />
            <Field label="الحد الشهري ($)" value={form.monthlyCapUsd} onChange={(v) => setForm({ ...form, monthlyCapUsd: v })} />
            <div className="space-y-1">
              <Label className="text-xs">نموذج Claude</Label>
              <Input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} dir="ltr" />
            </div>
            <Field label="سعر الإدخال $/مليون توكن" value={form.inputUsdPerMtok} onChange={(v) => setForm({ ...form, inputUsdPerMtok: v })} />
            <Field label="سعر الإخراج $/مليون توكن" value={form.outputUsdPerMtok} onChange={(v) => setForm({ ...form, outputUsdPerMtok: v })} />
            <Field label="إيقاف المساعد بعد رد الموظف (دقيقة)" value={form.staffLockMinutes} onChange={(v) => setForm({ ...form, staffLockMinutes: v })} />
            <Field label="أقصى صور من المعرض بالرد" value={form.maxImagesPerReply} onChange={(v) => setForm({ ...form, maxImagesPerReply: v })} />
            <div className="space-y-1 sm:col-span-2">
              <Label className="text-xs">أرقام أقسام المتجر المضافة للكتالوج (توزيعات، هدايا…)</Label>
              <Input value={form.catalogCategoryIdsText} onChange={(e) => setForm({ ...form, catalogCategoryIdsText: e.target.value })} dir="ltr" placeholder="12, 15" />
            </div>
            <label className="flex items-center justify-between gap-2 rounded-lg border border-border/40 p-2 text-xs sm:col-span-2 lg:col-span-3">
              <span>وسم HUMAN_AGENT: يسمح للموظفين بالرد حتى 7 أيام (فعّله فقط بعد موافقة Meta على الصلاحية)</span>
              <Switch checked={form.humanAgentTag} onCheckedChange={(v) => setForm({ ...form, humanAgentTag: v })} />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => save.mutate()} disabled={save.isPending || (goingLive && !confirmLive)}><Save className="ml-1 h-4 w-4" />حفظ الإعدادات</Button>
            <Button variant="outline" onClick={() => processQueue.mutate()} disabled={processQueue.isPending}>معالجة الطابور الآن</Button>
          </div>
        </Card>
        <Card title="حسابات إنستغرام" icon={<Bot className="h-4 w-4" />} action={<Button size="sm" onClick={() => setChannel({ apiHost: "instagram", enabled: false, modeOverride: null, brandNote: "" })}><Plus className="ml-1 h-4 w-4" />إضافة حساب</Button>}>
          {overview.channels.length ? (
            <ul className="divide-y divide-border/30 text-sm">
              {overview.channels.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="font-medium">{c.label}</span>
                  {c.username && <span className="text-xs text-muted-foreground" dir="ltr">@{c.username}</span>}
                  <span className={`rounded-full px-2 py-0.5 text-[10px] ${c.enabled ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-muted text-muted-foreground"}`}>{c.enabled ? "مفعّل" : "متوقف"}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] ${c.tokenConfigured ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200"}`}>{c.tokenConfigured ? `الرمز ${c.tokenEnv} جاهز` : `أضف ${c.tokenEnv}`}</span>
                  {c.enabled && c.inboxMode === "poll" && <span className="text-[11px] text-muted-foreground">{c.lastPollAt ? `آخر قراءة ${fmtTime(c.lastPollAt)}` : "لم تُقرأ الرسائل بعد"}</span>}
                  {c.pollError && <span className="w-full text-[11px] text-destructive">{c.pollError}</span>}
                  {c.modeOverride && <span className="text-[11px] text-muted-foreground">{AI_CS_MODE_LABELS[c.modeOverride].split(" — ")[0]}</span>}
                  <Button size="sm" variant="outline" className="mr-auto h-7" onClick={() => setChannel(c)}>تعديل</Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">لا توجد حسابات. ابدأ بـ alijan.nehad، ثم Bella Photography وAJN Graduation.</p>
          )}
        </Card>
      </div>
      <div className="space-y-4">
        <Card title="جاهزية الربط" icon={<CheckCircle2 className="h-4 w-4" />}>
          <ul className="space-y-1 text-xs">
            {checks.map(([label, ready]) => (
              <li key={label} className="flex items-center gap-2">{ready ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <CircleAlert className="h-4 w-4 text-amber-600" />}<span dir="auto">{label}</span></li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground">
            {cfg.publicUrl ? "روابط الصور والتتبع تُرسل للزبائن." : "السيرفر محلي بلا رابط عام: الزبون يستلم رقم الحجز والمجموع، وتُرسل فقط صور المعرض التي لها رابط إنترنت."} خطوات Meta في docs/ai-customer-service-setup.md.
          </p>
          {overview.queue.length > 0 && <p className="mt-2 text-[11px]">الطابور: {overview.queue.map((q) => `${q.status}: ${q.n}`).join(" · ")}</p>}
        </Card>
        <Card title="ما يراه المساعد من أسعار" icon={<Sparkles className="h-4 w-4" />}>
          {catalog.isLoading ? <Skeleton className="h-32" /> : catalog.isError ? <p className="text-xs text-destructive">{apiErrorMessage(catalog.error)}</p> : (
            <ul className="max-h-[28rem] space-y-1 overflow-y-auto text-xs">
              {catalog.data?.items.map((i) => <li key={i.ref} className="flex justify-between gap-2"><span className="truncate">[{i.ref}] {i.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{formatIqd(i.priceIqd)}</span></li>)}
            </ul>
          )}
        </Card>
        <p className="text-[11px] text-muted-foreground">آخر تعديل: {fmtTime(overview.settings.updatedAt)}</p>
      </div>
      {channel && <ChannelDialog initial={channel} onClose={() => setChannel(null)} />}
    </div>
  );
}

function Field({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Input type="number" min={0} step="any" value={value} onChange={(e) => onChange(Number(e.target.value))} dir="ltr" />
    </div>
  );
}

function ChannelDialog({ initial, onClose }: { initial: Partial<AiCsChannel>; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({
    label: initial.label ?? "",
    username: initial.username ?? "",
    externalAccountId: initial.externalAccountId ?? "",
    apiHost: initial.apiHost ?? "instagram",
    pageId: initial.pageId ?? "",
    tokenEnv: initial.tokenEnv ?? "META_IG_TOKEN_",
    modeOverride: initial.modeOverride ?? "",
    enabled: initial.enabled ?? false,
    inboxMode: initial.inboxMode ?? "poll",
    brandNote: initial.brandNote ?? "",
  });
  const save = useMutation({
    mutationFn: () =>
      adminFetch(initial.id ? `${BASE}/channels/${initial.id}` : `${BASE}/channels`, {
        method: "POST",
        body: JSON.stringify({ ...form, platform: "instagram", modeOverride: form.modeOverride || null, version: initial.version }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ai-cs"] });
      onClose();
    },
    onError: (err) => toast({ title: "تعذر حفظ الحساب", description: apiErrorMessage(err), variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{initial.id ? "تعديل حساب إنستغرام" : "ربط حساب إنستغرام"}</DialogTitle>
          <DialogDescription>رمز الوصول لا يُحفظ في قاعدة البيانات: ضعه في ملف إعدادات السيرفر واكتب اسم المتغير هنا.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label className="text-xs">الاسم الظاهر</Label><Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="علي جان نهاد" /></div>
          <div className="space-y-1"><Label className="text-xs">اسم المستخدم</Label><Input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} dir="ltr" placeholder="alijan.nehad" /></div>
          <div className="space-y-1"><Label className="text-xs">معرف حساب إنستغرام المهني</Label><Input value={form.externalAccountId} onChange={(e) => setForm({ ...form, externalAccountId: e.target.value })} dir="ltr" placeholder="1784…" /></div>
          <div className="space-y-1"><Label className="text-xs">اسم متغير رمز الوصول</Label><Input value={form.tokenEnv} onChange={(e) => setForm({ ...form, tokenEnv: e.target.value.toUpperCase() })} dir="ltr" placeholder="META_IG_TOKEN_ALIJAN" /></div>
          <div className="space-y-1">
            <Label className="text-xs">طريقة الربط</Label>
            <Select value={form.apiHost} onValueChange={(v) => setForm({ ...form, apiHost: v as any })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="instagram">Instagram Login (graph.instagram.com)</SelectItem>
                <SelectItem value="facebook">عبر صفحة فيسبوك (graph.facebook.com)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">استلام الرسائل</Label>
            <Select value={form.inboxMode} onValueChange={(v) => setForm({ ...form, inboxMode: v as any })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="poll">السيرفر المحلي يقرأها كل 20 ثانية</SelectItem>
                <SelectItem value="webhook">Webhook (يحتاج موقعاً عاماً)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {form.apiHost === "facebook" && <div className="space-y-1"><Label className="text-xs">معرف صفحة فيسبوك</Label><Input value={form.pageId} onChange={(e) => setForm({ ...form, pageId: e.target.value })} dir="ltr" /></div>}
          <div className="space-y-1">
            <Label className="text-xs">وضع التشغيل لهذا الحساب</Label>
            <Select value={form.modeOverride || "default"} onValueChange={(v) => setForm({ ...form, modeOverride: v === "default" ? "" : (v as any) })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">حسب الإعداد العام</SelectItem>
                {AI_CS_MODES.map((m) => <SelectItem key={m} value={m}>{AI_CS_MODE_LABELS[m].split(" — ")[0]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><Switch checked={form.enabled} onCheckedChange={(v) => setForm({ ...form, enabled: v })} /> تفعيل الحساب</label>
          <div className="space-y-1 sm:col-span-2"><Label className="text-xs">وصف الحساب للمساعد (اختياري)</Label><Textarea value={form.brandNote} onChange={(e) => setForm({ ...form, brandNote: e.target.value })} rows={2} placeholder="مثال: حساب التصوير الفوتوغرافي — Bella Photography" /></div>
        </div>
        <DialogFooter>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !form.label.trim() || !form.externalAccountId.trim() || !form.tokenEnv.trim()}><Save className="ml-1 h-4 w-4" />حفظ</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
