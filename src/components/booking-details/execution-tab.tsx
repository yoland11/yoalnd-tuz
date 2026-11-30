import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CheckCircle2, Loader2, Minus, Plus, Save, Send, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { EXECUTION_STATUS_LABELS } from "@/lib/booking-details";
import { adminFetch, apiErrorMessage } from "@/views/admin/_lib";
import { ImageGroup, Notice, SectionHead, detailsKey, useComponents, type BookingRef } from "./shared";

type Execution = {
  status: string; photos: Array<{ url: string; caption: string | null }>; missingComponents: Array<{ componentId: number | null; name: string; quantity: number }>;
  replacements: string | null; notes: string | null; completedAt: string | null; submittedByName: string | null; submittedAt: string | null;
  reviewedByName: string | null; reviewedAt: string | null; reviewNote: string | null; agreedImages: string[]; canEdit: boolean; canReview: boolean;
};

const localDateTime = (value: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export function ExecutionTab({ base, booking }: { base: string; booking: BookingRef }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: detailsKey(base, "execution"), queryFn: () => adminFetch<Execution>(`${base}/execution`) });
  const components = useComponents(base);
  const [photos, setPhotos] = useState<string[]>([]);
  const [missing, setMissing] = useState<Map<number, { name: string; quantity: number }>>(new Map());
  const [replacements, setReplacements] = useState("");
  const [notes, setNotes] = useState("");
  const [completedAt, setCompletedAt] = useState("");
  const [review, setReview] = useState<"approve" | "reject" | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const data = query.data;
  useEffect(() => {
    if (!data) return;
    setPhotos(data.photos.map((photo) => photo.url));
    setMissing(new Map(data.missingComponents.filter((item) => item.componentId).map((item) => [item.componentId!, { name: item.name, quantity: item.quantity }])));
    setReplacements(data.replacements ?? "");
    setNotes(data.notes ?? "");
    setCompletedAt(localDateTime(data.completedAt));
  }, [data]);
  const body = () => ({ photos, missingComponents: [...missing.entries()].map(([componentId, item]) => ({ componentId, ...item })), replacements, notes, completedAt: completedAt ? new Date(completedAt).toISOString() : null });
  const write = useMutation({
    mutationFn: ({ path, method, payload }: { path: string; method: string; payload: unknown }) => adminFetch<Execution>(`${base}/execution${path}`, { method, body: JSON.stringify(payload) }),
    onSuccess: (next, variables) => {
      queryClient.setQueryData(detailsKey(base, "execution"), (current: Execution | undefined) => ({ ...(current ?? next), ...next }));
      toast({ title: variables.path === "/submit" ? "أُرسل التوثيق لمراجعة الإدارة" : variables.path === "/review" ? "سُجّل القرار" : "حُفظ التوثيق" });
      setReview(null);
    },
    onError: (error) => toast({ title: "لم تُنفذ العملية", description: apiErrorMessage(error), variant: "destructive" }),
  });
  if (query.isLoading) return <div className="ajn-op-tab-panel flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div>;
  if (query.isError || !data) return <div className="ajn-op-tab-panel"><Notice tone="danger">{apiErrorMessage(query.error, "تعذّر تحميل توثيق التنفيذ")}</Notice></div>;
  const locked = data.status === "approved" || data.status === "submitted";
  const editable = data.canEdit && !locked;
  const statusTone = data.status === "approved" ? "ok" : data.status === "rejected" ? "danger" : data.status === "submitted" ? "warn" : "info";

  return (
    <div className="ajn-op-tab-panel space-y-5">
      <SectionHead icon={<Camera />} kicker="مطابقة التنفيذ مع المتفق عليه" title="توثيق تنفيذ الكوشة">
        {editable ? <>
          <Button type="button" variant="outline" disabled={write.isPending} onClick={() => write.mutate({ path: "", method: "PUT", payload: body() })}><Save className="h-4 w-4" />حفظ</Button>
          <Button type="button" disabled={write.isPending || !photos.length} onClick={() => write.mutate({ path: "/submit", method: "POST", payload: body() })}><Send className="h-4 w-4" />إرسال للمراجعة</Button>
        </> : null}
        {data.canReview && data.status === "submitted" ? <>
          <Button type="button" onClick={() => setReview("approve")}><CheckCircle2 className="h-4 w-4" />اعتماد التنفيذ</Button>
          <Button type="button" variant="outline" onClick={() => setReview("reject")}><XCircle className="h-4 w-4" />إرجاع للتعديل</Button>
        </> : null}
      </SectionHead>
      <Notice tone={statusTone as "ok" | "danger" | "warn" | "info"}>
        <b>{EXECUTION_STATUS_LABELS[data.status] ?? data.status}</b>
        {data.submittedAt ? ` · أرسله ${data.submittedByName} ${new Date(data.submittedAt).toLocaleString("en-GB", { hour12: false })}` : ""}
        {data.reviewedAt ? ` · راجعه ${data.reviewedByName}` : ""}{data.reviewNote ? ` — ${data.reviewNote}` : ""}
      </Notice>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-2 rounded-2xl border border-primary/40 bg-primary/5 p-3">
          <p className="text-sm font-bold">التصميم المعتمد</p>
          {data.agreedImages.length ? <div className="flex flex-wrap gap-2">{data.agreedImages.map((url) => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt="التصميم المعتمد" loading="lazy" className="h-40 rounded-xl object-cover outline outline-1 -outline-offset-1 outline-black/10" /></a>)}</div> : <p className="text-xs text-muted-foreground">لم تُرفع صورة التصميم المعتمد في تبويب «التصميم والمواصفات».</p>}
        </div>
        <div className="rounded-2xl border border-border bg-card p-3">
          <ImageGroup label="صور التنفيذ النهائية" hint="صوّر الكوشة من عدة زوايا" urls={photos} onChange={setPhotos} folder={`uploads/bookings/${booking.source}-${booking.id}/installation`} disabled={!editable} max={60} />
        </div>
      </section>

      <section className="space-y-2 rounded-2xl border border-border bg-card p-3">
        <p className="text-sm font-bold">القطع الناقصة</p>
        {!(components.data?.components.length) ? <p className="text-xs text-muted-foreground">لا توجد مكونات مسجلة لهذا الحجز.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {components.data.components.map((component) => {
              const entry = missing.get(component.id);
              return (
                <li key={component.id} className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm ${entry ? "border-destructive/40 bg-destructive/5" : "border-border"}`}>
                  <span className="min-w-0"><b className="block truncate">{component.name}</b><span className="text-xs text-muted-foreground">المطلوب {component.quantity}</span></span>
                  <div className="inline-flex items-center rounded-lg border border-border bg-background" aria-label={`ناقص من ${component.name}`}>
                    <button type="button" disabled={!editable || !entry} aria-label="إنقاص" onClick={() => setMissing((current) => { const next = new Map(current); const value = (entry?.quantity ?? 0) - 1; if (value <= 0) next.delete(component.id); else next.set(component.id, { name: component.name, quantity: value }); return next; })} className="grid h-8 w-8 place-items-center disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
                    <span className="min-w-7 text-center font-bold tabular-nums">{entry?.quantity ?? 0}</span>
                    <button type="button" disabled={!editable || (entry?.quantity ?? 0) >= component.quantity} aria-label="زيادة" onClick={() => setMissing((current) => new Map(current).set(component.id, { name: component.name, quantity: (entry?.quantity ?? 0) + 1 }))} className="grid h-8 w-8 place-items-center disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="grid gap-3 lg:grid-cols-3">
        <label className="space-y-1 text-xs font-bold">وقت إكمال التركيب<DateField type="datetime-local" value={completedAt} disabled={!editable} onChange={(event) => setCompletedAt(event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold">الاستبدالات الموافق عليها<Textarea rows={2} value={replacements} disabled={!editable} onChange={(event) => setReplacements(event.target.value)} placeholder="استُبدل ستاند الورد الذهبي بالفضي بموافقة الزبون" /></label>
        <label className="space-y-1 text-xs font-bold">ملاحظات<Textarea rows={2} value={notes} disabled={!editable} onChange={(event) => setNotes(event.target.value)} /></label>
      </section>

      <Dialog open={Boolean(review)} onOpenChange={(open) => !open && setReview(null)}>
        <DialogContent dir="rtl">
          <DialogHeader className="text-right"><DialogTitle>{review === "approve" ? "اعتماد تنفيذ الكوشة" : "إرجاع التوثيق للتعديل"}</DialogTitle><DialogDescription>{review === "approve" ? "تُحفظ صور التنفيذ في أرشيف الحجز كما هي." : "اكتب ما يجب تعديله ليصل للموظف."}</DialogDescription></DialogHeader>
          <Textarea rows={3} value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} placeholder={review === "approve" ? "ملاحظة (اختياري)" : "سبب الإرجاع"} />
          <DialogFooter className="flex-row-reverse gap-2 sm:justify-start">
            <Button type="button" disabled={write.isPending || (review === "reject" && !reviewNote.trim())} onClick={() => write.mutate({ path: "/review", method: "POST", payload: { decision: review, note: reviewNote } })}>{write.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}تأكيد</Button>
            <Button type="button" variant="outline" onClick={() => setReview(null)}>إلغاء</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
