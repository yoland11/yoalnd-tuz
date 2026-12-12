import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Link } from "wouter";
import {
  AlertTriangle, CalendarDays, CheckCircle2, ChevronDown, ClipboardCheck, ClipboardList,
  ImageOff, Loader2, Package, PackageSearch, Plus, Printer, Search, ShoppingCart, Trash2, UserRound, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { printStandaloneDocument } from "@/lib/pdf";
import { buildPreparationThermalHtml } from "@/lib/preparation-thermal-print";
import { adminFetch, apiErrorMessage } from "./_lib";
import { EmptyState } from "./_layout";
import { EmployeeSelect } from "@/components/employee-select";
import {preparationGroups,preparationItemNeedsAttention} from "@/lib/booking-preparation-groups";
import {PreparationGroupSummary} from "@/components/preparation-group-summary";
import {PreparationGroupAction,type PreparationGroupDraft} from "@/components/preparation-group-action";
import {PREPARATION_DEPARTMENTS as DEPT,preparationDepartmentLabel as deptLabel} from '@/lib/preparation-departments';
import {Alert,AlertDescription,AlertTitle} from "@/components/ui/alert";
import { PreparationCreateDialog } from "./preparation-create";
import { PreparationItemPicker } from "./preparation-item-picker";

type Rollup = { total: number; ready: number; preparing: number; shortage: number; needsPurchase: number; completed: number; progress: number };
type PrepCard = {
  source: "service" | "kosha" | "store" | "graduation" | "photography" | "rental" | "request";
  id: number; number: string; customerName: string; occasionName?: string | null; eventDate: string | null; location: string | null;
  departments: string[]; rollup: Rollup; detailHref: string; bookingStatus: string | null; supportsPreparation: boolean;
};
type PrepList = { cards: PrepCard[]; summary: { bookings: number; totalItems: number; ready: number; preparing: number; shortage: number; needsPurchase: number; completed: number } };
/** Staff sheets show the preparation note plus both product-line notes. */
const prepItemNotes = (item: { note: string | null; customerNote?: string | null; internalNote?: string | null }) =>
  [item.note, item.customerNote ? `للزبون: ${item.customerNote}` : null, item.internalNote ? `داخلية: ${item.internalNote}` : null].filter(Boolean).join(" · ") || null;

type PrepItem = {
  key: string; kind: "product" | "asset" | "manual"; productId: number | null; name: string; sku: string | null; department: string;
  required: number; totalStock: number; reservedByOthers: number; available: number; shortfall: number; status: string;
  assigneeName: string | null; assigneeId?: number | null; priority: string; deadline: string | null; note: string | null; purchaseRequested: boolean; evidenceCount: number;
  manual?: boolean; infoOnly?: boolean; preparationState?:string|null;stockIssued?:boolean;availabilityKnown?: boolean;
  /** A manual product line of the booking (no stock), and the notes typed on the booking's product lines. */
  unlinked?: boolean; customerNote?: string | null; internalNote?: string | null;
  /** The product's first picture (asked for with ?images=1). */
  imageUrl?: string | null;
};

/** Product picture beside a preparation line; tapping it opens a larger view. Lines without a product get a list mark. */
function PrepItemThumb({ item, onOpen }: { item: PrepItem; onOpen: (image: { src: string; name: string }) => void }) {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [item.imageUrl]);
  const tile = "grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-md border border-border/50 bg-muted/40 text-muted-foreground";
  if (!item.imageUrl || failed)
    return <span className={tile} title={item.productId ? "لا توجد صورة للمنتج" : undefined} aria-hidden="true">{item.productId ? <ImageOff className="h-4 w-4 opacity-60" /> : <ClipboardList className="h-4 w-4 opacity-60" />}</span>;
  return <button type="button" className={`${tile} cursor-zoom-in bg-background transition-[transform,border-color] duration-150 ease-out hover:border-primary/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary active:scale-[0.96]`} onClick={() => onOpen({ src: item.imageUrl!, name: item.name })} aria-label={`تكبير صورة ${item.name}`}><img src={item.imageUrl} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" onError={() => setFailed(true)} /></button>;
}
type PrepDetail = { source: string; id: number; items: PrepItem[]; rollup: Rollup };


const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  ready: { label: "جاهز", color: "#065f46", bg: "#d1fae5" },
  preparing: { label: "قيد التجهيز", color: "#92400e", bg: "#fef3c7" },
  shortage: { label: "ناقص", color: "#991b1b", bg: "#fee2e2" },
  needs_purchase: { label: "يحتاج شراء", color: "#9a3412", bg: "#ffedd5" },
  reserved_elsewhere: { label: "محجوز لحجز آخر", color: "#92400e", bg: "#fef3c7" },
  damaged: { label: "تالف", color: "#991b1b", bg: "#fee2e2" },
  lost: { label: "مفقود", color: "#991b1b", bg: "#fee2e2" },
  unavailable: { label: "غير متوفر", color: "#6b7280", bg: "#f3f4f6" },
  note: { label: "للعلم", color: "#3730a3", bg: "#e0e7ff" },
  completed: { label: "مكتمل", color: "#065f46", bg: "#d1fae5" },
};
function StatusBadge({ status }: { status: string }) {
  const meta = STATUS_META[status] ?? STATUS_META.unavailable;
  return <span style={{ display: "inline-block", borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 700, color: meta.color, background: meta.bg }}>{meta.label}</span>;
}

function cardStatus(r: Rollup): { label: string; tone: "green" | "amber" | "red" | "muted" } {
  if (r.total === 0) return { label: "لا عناصر", tone: "muted" };
  if (r.needsPurchase > 0) return { label: "يحتاج شراء", tone: "red" };
  if (r.shortage > 0) return { label: "ناقص", tone: "red" };
  if (r.completed === r.total) return { label: "مكتمل", tone: "green" };
  if (r.ready + r.completed === r.total) return { label: "جاهز", tone: "green" };
  return { label: "قيد التجهيز", tone: "amber" };
}
const toneColor: Record<string, string> = { green: "#059669", amber: "#d97706", red: "#dc2626", muted: "#6b7280" };

const todayStr = () => new Date().toISOString().slice(0, 10);
const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

const MANUAL_STATUS_OPTIONS: Array<[string, string]> = [
  ["preparing", "قيد التجهيز"],
  ["ready", "جاهز"],
  ["completed", "مكتمل"],
];

export function PreparationDetail({ card }: { card: Pick<PrepCard,"source"|"id"> }) {
  const queryClient = useQueryClient();
  const standalone = card.source === "request";
  const base = standalone ? `/admin/preparation/requests/${card.id}` : `/admin/booking-operations/${card.source}/${card.id}`;
  const detail = useQuery<PrepDetail>({
    queryKey: ["admin", "preparation-detail", card.source, card.id],
    queryFn: async () => {const value=await adminFetch<PrepDetail>(standalone ? `${base}?images=1` : `${base}/preparation?images=1`);if(!Array.isArray(value?.items))throw Error("بيانات قائمة التجهيز غير صالحة؛ أعد تحميلها");return value},
    staleTime: 10_000,
  });
  const staff = useQuery<{ eligibleStaff: Array<{ id: number; name: string; photoUrl?: string | null; department?: string | null; jobTitle?: string | null }> }>({
    queryKey: ["admin", "preparation-staff", card.source, card.id],
    queryFn: () => adminFetch(standalone ? "/admin/preparation/eligible-staff" : `${base}/staff-assignment`),
    staleTime: 60_000,
  });
  const staffList = staff.data?.eligibleStaff ?? [];
  const staffName = (id: number) => staffList.find((s) => s.id === id)?.name ?? "";
  const [selected, setSelected] = useState<string[]>([]);
  const [missingGroups,setMissingGroups]=useState<Set<string>>(new Set()),[groupDraft,setGroupDraft]=useState<PreparationGroupDraft|null>(null),[groupBusy,setGroupBusy]=useState(false);
  const auth=useQuery<{user:{id:number;role:string;permissions:string[]}}>({queryKey:["admin","auth","preparation-groups"],queryFn:()=>adminFetch("/admin/auth/me"),staleTime:60_000});
  const canManage=!!auth.data?.user&&(["admin","manager","main_admin","super_admin","main_manager"].includes(auth.data.user.role)||auth.data.user.permissions?.some(p=>["bookings","preparation_manage","preparation_assign"].includes(p)));

  const refresh = () => { void detail.refetch(); void queryClient.invalidateQueries({ queryKey: ["admin", "preparation"] });void queryClient.invalidateQueries({queryKey:["admin","booking-workspace"]});void queryClient.invalidateQueries({queryKey:["admin","booking-center"]}); };
  const update = useMutation({
    mutationFn: (payload: Record<string, unknown>) => {
      if (standalone) {
        const itemId = Number(String(payload.key ?? "").replace(/^request:/, ""));
        if (!Number.isSafeInteger(itemId) || itemId < 1) throw new Error("رقم العنصر غير صالح");
        return adminFetch(`${base}/items/${itemId}`, { method: "PATCH", body: JSON.stringify({ status: payload.status, assigneeId: payload.assigneeId }) });
      }
      return adminFetch(`${base}/preparation`, { method: "PATCH", body: JSON.stringify(payload) });
    },
    onSuccess: refresh,
    onError: error => toast.error("تعذّر تحديث العنصر",{description:apiErrorMessage(error)}),
  });
  const bulk = useMutation({
    mutationFn: (payload: Record<string, unknown>) => adminFetch(`${base}/preparation`, { method: "POST", body: JSON.stringify(payload) }),
    onSuccess: () => { setSelected([]); refresh(); toast.success("تم التحديث الجماعي"); },
    onError: error => toast.error("تعذّر التحديث الجماعي",{description:apiErrorMessage(error)}),
  });
  const addItem = useMutation({
    mutationFn: (payload: Record<string, unknown>) => adminFetch(`${base}/preparation`, { method: "POST", body: JSON.stringify({ action: "add-manual", ...payload }) }),
    onSuccess: () => { setShowAdd(false); refresh(); toast.success("تمت إضافة العنصر"); },
    onError: () => toast.error("تعذّرت إضافة العنصر"),
  });
  const removeItem = useMutation({
    mutationFn: (key: string) => adminFetch(`${base}/preparation`, { method: "DELETE", body: JSON.stringify({ key }) }),
    onSuccess: () => { refresh(); toast.success("تم حذف العنصر"); },
    onError: () => toast.error("تعذّر حذف العنصر"),
  });
  const [showAdd, setShowAdd] = useState(false);
  const [preview, setPreview] = useState<{ src: string; name: string } | null>(null);

  if (detail.isLoading) return <div className="p-3"><Skeleton className="h-24 w-full" /></div>;
  if (detail.isError) return <Alert variant="destructive"><AlertTitle>تعذّر تحميل عناصر التجهيز</AlertTitle><AlertDescription>{apiErrorMessage(detail.error)}<Button variant="outline" onClick={()=>void detail.refetch()}>إعادة المحاولة</Button></AlertDescription></Alert>;
  const items = detail.data?.items ?? [];
  const groups = preparationGroups(items);
  const toggle = (key: string) => setSelected((current) => current.includes(key) ? current.filter((k) => k !== key) : [...current, key]);
  const cell = "rounded-md border border-border/40 bg-background px-2 py-1 text-xs";

  return (
    <div className="flex flex-col gap-3 border-t border-border/30 bg-background/30 p-3">
      <p className="text-sm text-muted-foreground">النسبة تعكس التجهيز المسجّل، لا مجرد توفر المخزون. التأكيد لا يصرف مخزوناً ولا يغيّر الحسابات.</p>
      {auth.isError?<Alert variant="destructive"><AlertTitle>تعذر التحقق من صلاحية تجهيز المجموعات</AlertTitle><AlertDescription>{apiErrorMessage(auth.error)}<Button variant="outline" onClick={()=>void auth.refetch()}>إعادة التحقق</Button></AlertDescription></Alert>:null}
      {standalone ? null : <PreparationGroupAction endpoint={`${base}/preparation`} actorId={auth.data?.user.id} canManage={canManage} draft={groupDraft} onClose={()=>setGroupDraft(null)} onDone={refresh} onBusyChange={setGroupBusy} labelForDepartment={deptLabel}/>}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-primary"><ClipboardList className="h-3.5 w-3.5" /> عناصر التجهيز <span className="text-muted-foreground">({items.length})</span></div>
        {!standalone ? <Button size="sm" variant={showAdd ? "secondary" : "outline"} onClick={() => setShowAdd((v) => !v)}>{showAdd ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />} {showAdd ? "إغلاق" : "إضافة عنصر"}</Button> : null}
      </div>
      {showAdd ? <div className={addItem.isPending ? "pointer-events-none opacity-60" : ""}><PreparationItemPicker onAdd={(item) => addItem.mutate(item)} /></div> : null}
      {items.length === 0 ? <p className="rounded-lg border border-dashed border-border/40 p-4 text-center text-xs text-muted-foreground">لا توجد عناصر تجهيز بعد. أضِف عنصرًا من زر «إضافة عنصر» — من منتج، أصل، أو مجرد ملاحظة للعلم.</p> : null}
      {!standalone && selected.length ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
          <strong>تم تحديد {selected.length}</strong>
          <select defaultValue="" className={cell} disabled={bulk.isPending} onChange={(e) => { if (e.target.value) bulk.mutate({ keys: selected, status: e.target.value }); e.target.value = ""; }}>
            <option value="">تغيير الحالة…</option>{MANUAL_STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <EmployeeSelect employees={staffList} value="" placeholder="تعيين موظف…" aria-label="تعيين موظف للعناصر المحددة" disabled={bulk.isPending || staff.isError || !staffList.length} onValueChange={(value) => { const id = Number(value); if (id) bulk.mutate({ keys: selected, assigneeId: id, assigneeName: staffName(id) }); }} />
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>إلغاء التحديد</Button>
        </div>
      ) : null}
      {staff.isError ? <div role="alert" className="text-xs text-destructive">تعذر تحميل الموظفين. <Button type="button" size="sm" variant="ghost" onClick={() => void staff.refetch()}>إعادة المحاولة</Button></div> : null}
      {groups.map(group => {const dept=group.department,onlyMissing=missingGroups.has(dept),deptItems=onlyMissing?group.items.filter(preparationItemNeedsAttention):group.items;return (
        <div key={dept}>
          {standalone ? <h3 className="mb-1 text-xs font-bold text-muted-foreground">{deptLabel(dept)}</h3> : <PreparationGroupSummary group={group} label={deptLabel(dept)} busy={groupBusy||update.isPending||bulk.isPending} canManage={canManage} onlyMissing={onlyMissing} onSelect={()=>setSelected(current=>[...new Set([...current,...group.items.filter(i=>!i.infoOnly).map(i=>i.key)])])} onToggleMissing={()=>setMissingGroups(current=>{const next=new Set(current);if(next.has(dept))next.delete(dept);else next.add(dept);return next})} onAction={command=>setGroupDraft({department:dept,command,label:deptLabel(dept),keys:group.items.filter(i=>!i.infoOnly&&(command!=="start"||!["ready","completed"].includes(i.preparationState??""))).map(i=>i.key)})}/>}
          {onlyMissing&&!deptItems.length?<p className="text-sm text-muted-foreground">لا توجد نواقص مسجلة في هذه المجموعة.</p>:null}
          <div className="overflow-x-auto rounded-lg border border-border/30">
            <table className="w-full min-w-[760px] text-right text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr><th className="w-8 p-2"></th>{["العنصر", "مطلوب", "متاح", "الحالة", "الحالة يدويًا", "المسؤول"].map((h) => <th key={h} className="p-2 font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {deptItems.map((item) => (
                  <tr key={item.key} className="border-t border-border/20">
                    <td className="p-2">{item.infoOnly || standalone ? null : <input type="checkbox" checked={selected.includes(item.key)} onChange={() => toggle(item.key)} aria-label={`تحديد ${item.name}`} />}</td>
                    <td className="p-2"><div className="flex min-w-[12rem] items-center gap-2.5"><PrepItemThumb item={item} onOpen={setPreview} /><div className="min-w-0"><div className="flex items-center gap-1.5"><span className="font-medium text-foreground">{item.name}</span>{item.manual ? <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0 text-[9px] font-bold text-primary">{item.infoOnly ? "للعلم" : "يدوي"}</span> : null}{item.unlinked ? <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0 text-[9px] font-bold text-primary">إضافة يدوية</span> : null}</div>{item.sku ? <div className="font-mono text-[10px] text-muted-foreground" dir="ltr">{item.sku}</div> : null}{item.note ? <div className="mt-0.5 text-[10px] text-muted-foreground">{item.note}</div> : null}{item.customerNote ? <div className="mt-0.5 line-clamp-2 whitespace-pre-line break-words text-[10px] text-foreground" title={item.customerNote}><b>للزبون:</b> {item.customerNote}</div> : null}{item.internalNote ? <div className="mt-0.5 line-clamp-2 whitespace-pre-line break-words text-[10px] text-foreground" title={item.internalNote}><b>داخلية:</b> {item.internalNote}</div> : null}</div></div></td>
                    <td className="p-2 tabular-nums">{item.required}</td>
                    <td className="p-2 tabular-nums">{item.unlinked ? <span className="text-muted-foreground">غير مرتبط بالمخزون</span> : item.manual && !item.availabilityKnown ? <span className="text-muted-foreground">—</span> : <>{item.available}<span className="text-muted-foreground"> / {item.totalStock}</span>{item.manual ? <small className="block text-muted-foreground">للعلم فقط</small> : null}</>}</td>
                    <td className="p-2">
                      <StatusBadge status={item.status} />{item.shortfall > 0 ? <span className="mr-1 text-[11px] text-status-danger">({item.shortfall})</span> : null}
                      {!standalone && (item.status === "needs_purchase" || item.status === "shortage") ? (
                        item.purchaseRequested ? (
                          <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-700"><ShoppingCart className="h-2.5 w-2.5" /> طلب شراء قيد المعالجة</div>
                        ) : (
                          <Button variant="ghost" type="button" disabled={update.isPending} onClick={() => { update.mutate({ key: item.key, itemName: item.name, purchaseRequested: true }); window.open("/admin/inventory-alerts", "_blank", "noopener"); }} className="mt-1 flex items-center gap-1 rounded-md border border-orange-400 px-2 py-0.5 text-[11px] font-semibold text-orange-700"><ShoppingCart className="h-3 w-3" /> طلب شراء</Button>
                        )
                      ) : null}
                    </td>
                    <td className="p-2">
                      <select value={MANUAL_STATUS_OPTIONS.some(([v]) => v === item.status) ? item.status : ""} className={cell} disabled={update.isPending} onChange={(e) => e.target.value && update.mutate({ key: item.key, itemName: item.name, department: item.department, status: e.target.value })}>
                        <option value="">تلقائي</option>{(standalone ? MANUAL_STATUS_OPTIONS.filter(([v]) => ["preparing", "ready", "completed"].includes(v)) : MANUAL_STATUS_OPTIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </td>
                    <td className="p-2">
                      <div className="flex items-center gap-1">
                        <EmployeeSelect employees={staffList} value={item.assigneeId ? String(item.assigneeId) : ""} placeholder={item.assigneeName || "بدون مسؤول"} emptyLabel="بدون مسؤول" aria-label={`المسؤول عن ${item.name}`} className="min-w-0 flex-1" disabled={update.isPending || staff.isError || !staffList.length} onValueChange={(value) => { const id = Number(value); update.mutate({ key: item.key, itemName: item.name, department: item.department, assigneeId: id || null, assigneeName: id ? staffName(id) : null }); }} />
                        {item.manual && !standalone ? <Button variant="ghost" type="button" title="حذف العنصر" aria-label="حذف العنصر" disabled={removeItem.isPending} onClick={() => removeItem.mutate(item.key)} className="shrink-0 rounded-md border border-border/40 p-1 text-status-danger hover:bg-status-danger/10"><Trash2 className="h-3.5 w-3.5" /></Button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )})}
      <Dialog open={Boolean(preview)} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <DialogContent className="w-[min(calc(100%-2rem),36rem)] gap-3">
          <DialogHeader><DialogTitle>{preview?.name}</DialogTitle><DialogDescription className="sr-only">صورة المنتج بالحجم الكامل</DialogDescription></DialogHeader>
          {preview ? <img src={preview.src} alt={preview.name} className="block max-h-[min(70dvh,36rem)] w-full rounded-lg border border-border bg-muted/40 object-contain" /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function PreparationPrintActions({ busy, onPrint }: { busy: boolean; onPrint: (format: "a4" | "80mm") => void }) {
  return (
    <div role="group" aria-label="طباعة قائمة التجهيز" className="grid grid-cols-2 gap-2">
      <Button type="button" size="sm" variant="outline" className="w-full gap-1.5" disabled={busy} onClick={() => onPrint("a4")}><Printer className="h-3.5 w-3.5" /> طباعة A4</Button>
      <Button type="button" size="sm" variant="outline" className="w-full gap-1.5" disabled={busy} onClick={() => onPrint("80mm")}><Printer className="h-3.5 w-3.5" /> طباعة 80 حراري</Button>
    </div>
  );
}

export default function PreparationPage() {
  const query = useQuery<PrepList>({ queryKey: ["admin", "preparation"], queryFn: () => adminFetch("/admin/preparation"), staleTime: 15_000 });
  const [createOpen, setCreateOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [department, setDepartment] = useState("");
  const [quick, setQuick] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const cards = query.data?.cards ?? [];
  const summary = query.data?.summary;
  const departments = useMemo(() => [...new Set(cards.flatMap((c) => c.departments))], [cards]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const today = todayStr();
    const tomorrow = addDays(1);
    const weekEnd = addDays(7);
    return cards.filter((card) => {
      if (q && ![card.number, card.customerName, card.occasionName ?? "", card.location ?? ""].join(" ").toLowerCase().includes(q)) return false;
      if (department && !card.departments.includes(department)) return false;
      if (quick === "today" && card.eventDate?.slice(0, 10) !== today) return false;
      if (quick === "tomorrow" && card.eventDate?.slice(0, 10) !== tomorrow) return false;
      if (quick === "week" && !(card.eventDate && card.eventDate.slice(0, 10) >= today && card.eventDate.slice(0, 10) <= weekEnd)) return false;
      if (quick === "overdue" && !(card.eventDate && card.eventDate.slice(0, 10) < today && card.rollup.progress < 100)) return false;
      if (quick === "shortage" && !(card.rollup.shortage > 0 || card.rollup.needsPurchase > 0)) return false;
      if (quick === "ready" && card.rollup.progress !== 100) return false;
      return true;
    });
  }, [cards, search, department, quick]);

  const [printingId, setPrintingId] = useState<string | null>(null);
  async function printCard(card: PrepCard, format: "a4" | "80mm") {
    const cardKey = `${card.source}-${card.id}`;
    setPrintingId(cardKey);
    try {
      const detail = await adminFetch<PrepDetail>(card.source === "request" ? `/admin/preparation/requests/${card.id}` : `/admin/booking-operations/${card.source}/${card.id}/preparation`);
      if (!Array.isArray(detail.items)) throw new Error("تعذّر قراءة عناصر تجهيز الحجز");
      const items = detail.items;
      if (format === "80mm") {
        printStandaloneDocument(buildPreparationThermalHtml({
          bookingNumber: card.number,
          documentType: card.source === "request" ? "request" : "booking",
          occasionName: card.occasionName,
          customerName: card.customerName,
          eventDate: card.eventDate?.slice(0, 10) || null,
          location: card.location,
          items: items.map((item) => ({
            department: deptLabel(item.department),
            name: item.name,
            code: item.sku,
            required: item.required,
            available: (item.manual && !item.availabilityKnown) || item.unlinked ? null : item.available,
            status: STATUS_META[item.status]?.label ?? item.status,
            assigneeName: item.assigneeName,
            note: prepItemNotes(item),
          })),
        }), 320);
        return;
      }
      const columns: ReportColumn<PrepItem>[] = [
        { key: "department", header: "القسم", width: 12, priority: "high", value: (r) => deptLabel(r.department) },
        { key: "name", header: "العنصر", width: 20, priority: "high", value: (r) => (r.sku ? `${r.name} — ${r.sku}` : r.name) },
        { key: "required", header: "الكمية", width: 8, kind: "number", align: "center", priority: "high" },
        { key: "available", header: "المتاح (للعلم)", width: 8, align: "center", priority: "medium", value: (r) => (r.manual && !r.availabilityKnown) || r.unlinked ? "—" : r.available },
        { key: "status", header: "الحالة", width: 12, align: "center", priority: "high", value: (r) => STATUS_META[r.status]?.label ?? r.status },
        { key: "assigneeName", header: "المسؤول", width: 12, priority: "medium", value: (r) => r.assigneeName || "—" },
        { key: "note", header: "ملاحظات", width: 16, priority: "low", value: (r) => prepItemNotes(r) || "" },
      ];
      const rollup = detail.rollup;
      await exportReport<PrepItem>({
        options: {
          title: card.source === "request" ? "قائمة تجهيز حسب الطلب" : "قائمة تجهيز الحجز",
          subtitle: `${card.number} · ${card.customerName}${card.location ? ` · ${card.location}` : ""}`,
          orientation: "landscape",
          meta: [{ label: "تاريخ المناسبة", value: card.eventDate?.slice(0, 10) || "—" }, ...(card.source === "request" && card.occasionName ? [{ label: "المناسبة", value: card.occasionName }] : [])],
          footerNote: `العناصر: ${rollup.total} · جاهز: ${rollup.ready + rollup.completed} · ناقص: ${rollup.shortage} · يحتاج شراء: ${rollup.needsPurchase} · قائمة تجهيز · نظام AJN`,
          emptyText: card.source === "request" ? "لا توجد عناصر تجهيز مرتبطة بهذا الطلب" : "لا توجد عناصر تجهيز مرتبطة بهذا الحجز",
        },
        columns,
        rows: items,
        filename: `قائمة-تجهيز-${card.number}.pdf`,
        mode: "print",
      });
    } catch (error) {
      toast.error(apiErrorMessage(error, "تعذّرت طباعة قائمة التجهيز"));
    } finally {
      setPrintingId(null);
    }
  }

  const cardsList: Array<[string, string | number, string, typeof Package]> = [
    ["إجمالي التجهيزات", summary?.totalItems ?? "—", "#111827", ClipboardList],
    ["جاهز", summary?.ready ?? "—", "#059669", CheckCircle2],
    ["قيد التجهيز", summary?.preparing ?? "—", "#d97706", Loader2],
    ["ناقص", summary?.shortage ?? "—", "#dc2626", AlertTriangle],
    ["يحتاج شراء", summary?.needsPurchase ?? "—", "#ea580c", ShoppingCart],
    ["مكتمل", summary?.completed ?? "—", "#059669", ClipboardCheck],
  ];
  const quickFilters: Array<[string, string]> = [
    ["today", "اليوم"], ["tomorrow", "غداً"], ["week", "هذا الأسبوع"], ["overdue", "متأخر"], ["shortage", "ناقص"], ["ready", "جاهز"],
  ];

  return (
    <div dir="rtl" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="flex items-center gap-2 text-2xl font-bold text-foreground"><PackageSearch className="h-6 w-6 text-primary" /> قائمة التجهيز</h1>
        <p className="mt-1 text-sm text-muted-foreground">متابعة وتجهيز متطلبات الحجوزات والطلبات الخاصة قبل التنفيذ</p></div>
        <Button type="button" className="min-h-11 rounded-xl" onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> تجهيز حسب الطلب</Button>
      </div>
      <PreparationCreateDialog open={createOpen} onOpenChange={setCreateOpen} onSaved={(key) => { setExpanded(key); void query.refetch(); }} />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {cardsList.map(([label, value, color, Icon]) => (
          <div key={label} className="rounded-2xl border border-border/40 bg-card p-3">
            <div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">{label}</p><Icon className="h-4 w-4" style={{ color }} /></div>
            <p className="mt-1 text-2xl font-bold" style={{ color }}>{query.isLoading ? "…" : value}</p>
          </div>
        ))}
      </div>

      <div className="rounded-2xl border border-border/40 bg-card p-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <label className="relative block"><Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="البحث عن حجز أو زبون…" className="w-full rounded-lg border border-border/40 bg-background py-2 pr-10 pl-3 text-sm" /></label>
          <select value={department} onChange={(e) => setDepartment(e.target.value)} className="rounded-lg border border-border/40 bg-background px-3 py-2 text-sm"><option value="">كل الأقسام</option>{departments.map((d) => <option key={d} value={d}>{deptLabel(d)}</option>)}</select>
          <div className="flex items-center text-xs text-muted-foreground">{filtered.length} من {cards.length} قائمة تجهيز</div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          {quickFilters.map(([value, label]) => (
            <Button variant="ghost" key={value} type="button" onClick={() => setQuick(quick === value ? "" : value)} className={`rounded-full border px-3 py-1.5 text-xs transition ${quick === value ? "border-primary bg-primary text-primary-foreground" : "border-border/50 bg-background text-muted-foreground hover:border-primary/50"}`}>{label}</Button>
          ))}
        </div>
      </div>

      {query.isLoading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-40 w-full rounded-2xl" />)}</div>
      ) : query.isError ? (
        <div role="alert" className="rounded-2xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive">
          <p>تعذّر تحميل قائمة التجهيز: {apiErrorMessage(query.error, "خطأ في الاتصال")}</p>
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => void query.refetch()}>إعادة المحاولة</Button>
        </div>
      ) : !filtered.length ? (
        <EmptyState message="لا توجد قوائم تجهيز مطابقة" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((card) => {
            const cardKey = `${card.source}-${card.id}`;
            const status = card.bookingStatus === "cancelled" || card.bookingStatus === "canceled"
              ? { label: "ملغي", tone: "muted" as const }
              : card.supportsPreparation ? cardStatus(card.rollup) : { label: "في مركز الحجوزات", tone: "muted" as const };
            const done = card.rollup.ready + card.rollup.completed;
            return (
              <article key={cardKey} className="flex flex-col overflow-hidden rounded-2xl border border-border/40 bg-card">
                <div className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs text-muted-foreground" dir="ltr">{card.number}</div>
                      <h3 className="mt-0.5 text-base font-bold text-foreground">{card.customerName}</h3>
                      {card.source === "request" ? <p className="text-xs font-medium text-primary">تجهيز حسب الطلب{card.occasionName ? ` · ${card.occasionName}` : ""}</p> : null}
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><CalendarDays className="h-3 w-3" /> {card.eventDate?.slice(0, 10) || "الموعد غير محدد"}{card.location ? ` · ${card.location}` : ""}</p>
                    </div>
                    <span style={{ display: "inline-block", borderRadius: 999, padding: "3px 12px", fontSize: 12, fontWeight: 700, color: "#fff", background: toneColor[status.tone] }}>{status.label}</span>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-1">{card.departments.map((d) => <span key={d} className="rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">{deptLabel(d)}</span>)}</div>
                  {card.supportsPreparation ? <div className="mt-3">
                    <div className="h-2.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full transition-[width]" style={{ width: `${card.rollup.progress}%`, background: toneColor[status.tone] }} /></div>
                    <p className="mt-1 text-xs text-muted-foreground">{done} من {card.rollup.total} عنصر جاهز · {card.rollup.progress}%</p>
                  </div> : <p className="mt-3 text-xs text-muted-foreground">تفاصيل هذا النوع تُدار من صفحة الحجز.</p>}
                </div>
                <div className="mt-auto space-y-2 border-t border-border/30 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {card.supportsPreparation ? <Button size="sm" variant="outline" onClick={() => setExpanded(expanded === cardKey ? null : cardKey)}><ChevronDown className={`h-3.5 w-3.5 transition ${expanded === cardKey ? "rotate-180" : ""}`} /> عرض التجهيز</Button> : null}
                    {card.source !== "request" ? <Button size="sm" variant="ghost" asChild><Link href={card.detailHref}>فتح الحجز</Link></Button> : null}
                    {card.supportsPreparation ? <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setExpanded(expanded === cardKey ? null : cardKey)}><UserRound className="h-3.5 w-3.5" /> تعيين موظف</Button> : null}
                  </div>
                  {card.supportsPreparation ? <PreparationPrintActions busy={printingId === cardKey} onPrint={(format) => void printCard(card, format)} /> : null}
                </div>
                {card.supportsPreparation && expanded === cardKey ? <PreparationDetail card={card} /> : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
