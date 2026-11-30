import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Boxes, ClipboardList, Copy, Grid3X3, LayoutTemplate, List, Loader2, Minus, MoreHorizontal, PackageCheck, Pencil, Plus, Save, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { BOOKING_SERVICE_GROUPS, PRESET_COLORS, serviceGroupLabel, type BookingServiceGroup } from "@/lib/booking-details";
import { parseShortBookingNumber } from "@/lib/booking-number";
import { AjNApiError, adminFetch, apiErrorMessage } from "@/views/admin/_lib";
import { ImageGroup, Notice, SectionHead, detailsKey, formatMoney, newKey, useComponents, type BookingComponent, type BookingRef, type BookingTemplate, type CatalogItem, type ComponentsResponse } from "./shared";

type Mutation = { path: string; method?: string; body?: unknown };

function useComponentWrite(base: string) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ path, method = "POST", body }: Mutation) => adminFetch<ComponentsResponse & { added?: number; skipped?: string[]; duplicate?: boolean; results?: Array<{ name: string; ok: boolean; message: string; quantity: number }>; count?: number; message?: string }>(`${base}/components${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: (data) => {
      if (data?.components) queryClient.setQueryData(detailsKey(base, "components"), data);
      void queryClient.invalidateQueries({ queryKey: detailsKey(base, "agreements") });
    },
    onError: (error) => toast({ title: "لم تُنفذ العملية", description: apiErrorMessage(error), variant: "destructive" }),
  });
}

const STOCK_BADGE: Record<string, [string, string]> = {
  reserved: ["محجوز للحجز", "bg-status-success/15 text-status-success"],
  available: ["متوفر", "bg-primary/10 text-primary"],
  short: ["غير كافٍ", "bg-destructive/12 text-destructive"],
  unknown: ["—", "bg-muted text-muted-foreground"],
};
function StockBadge({ component }: { component: BookingComponent }) {
  if (!component.productId) return <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-bold text-muted-foreground">يدوي</span>;
  const stock = component.stock;
  const [label, tone] = STOCK_BADGE[stock?.status ?? "unknown"];
  return (
    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold ${tone}`} title={stock ? `المتاح للفترة: ${stock.available}${stock.reservedHere ? ` · محجوز هنا: ${stock.reservedHere}` : ""}` : undefined}>
      {label}{stock && stock.status === "short" ? ` (${stock.available + stock.reservedHere})` : ""}
    </span>
  );
}

function Thumb({ url, name, size = "h-12 w-12" }: { url: string | null; name: string; size?: string }) {
  return url ? <img src={url} alt={name} loading="lazy" className={`${size} flex-none rounded-lg object-cover outline outline-1 -outline-offset-1 outline-black/10`} /> : <span className={`${size} grid flex-none place-items-center rounded-lg border border-dashed border-border text-[10px] text-muted-foreground`}>بدون صورة</span>;
}

export function ComponentsTab({ base, booking }: { base: string; booking: BookingRef }) {
  const query = useComponents(base);
  const write = useComponentWrite(base);
  const { toast } = useToast();
  const [dialog, setDialog] = useState<null | "catalog" | "manual" | "templates" | "save-template" | "copy">(null);
  const [editing, setEditing] = useState<BookingComponent | null>(null);
  const [removing, setRemoving] = useState<BookingComponent | null>(null);
  const data = query.data;
  const canEdit = Boolean(data?.canEdit);
  const groups = useMemo(() => {
    const map = new Map<string, BookingComponent[]>();
    for (const component of data?.components ?? []) map.set(component.serviceGroup, [...(map.get(component.serviceGroup) ?? []), component]);
    return BOOKING_SERVICE_GROUPS.filter((group) => map.has(group.key)).map((group) => ({ ...group, items: map.get(group.key)! }));
  }, [data?.components]);
  const short = (data?.components ?? []).filter((component) => component.stock?.status === "short");
  const assetsToReserve = (data?.components ?? []).filter((component) => component.stock?.isAsset && component.stock.status !== "reserved");

  const move = (group: BookingComponent[], index: number, delta: number) => {
    const ids = group.map((component) => component.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    write.mutate({ path: "/reorder", body: { ids } });
  };
  const setQuantity = (component: BookingComponent, quantity: number) => {
    if (quantity <= 0) return;
    write.mutate({ path: `/${component.id}`, method: "PATCH", body: { quantity } });
  };

  return (
    <div className="ajn-op-tab-panel space-y-4">
      <SectionHead icon={<Boxes />} kicker="الخدمات والتجهيزات المتفق عليها" title="تفاصيل ومكونات الحجز">
        {canEdit ? <>
          <Button type="button" onClick={() => setDialog("catalog")}><Grid3X3 className="h-4 w-4" />اختيار من الكتالوج</Button>
          <Button type="button" variant="outline" onClick={() => setDialog("manual")}><Plus className="h-4 w-4" />إضافة قطعة</Button>
          <Button type="button" variant="outline" onClick={() => setDialog("templates")}><LayoutTemplate className="h-4 w-4" />اختيار قالب جاهز</Button>
          <DropdownMenu dir="rtl">
            <DropdownMenuTrigger asChild><Button type="button" variant="outline" aria-label="إجراءات أخرى"><MoreHorizontal className="h-4 w-4" />المزيد</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              <DropdownMenuItem onSelect={() => setDialog("save-template")} disabled={!data?.components.length}><Save className="h-4 w-4" />حفظ الحجز كقالب جديد</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog("copy")}><Copy className="h-4 w-4" />نسخ تفاصيل حجز سابق</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!assetsToReserve.length || write.isPending} onSelect={() => write.mutate({ path: "/reserve", body: {} }, {
                onSuccess: (result) => {
                  const failed = result.results?.filter((item) => !item.ok) ?? [];
                  toast({ title: failed.length ? `حُجز ${(result.results?.length ?? 0) - failed.length} وتعذّر ${failed.length}` : "تم حجز الأصول للفترة", description: failed.map((item) => `${item.name}: ${item.message}`).join(" · ") || undefined, variant: failed.length ? "destructive" : undefined });
                },
              })}><PackageCheck className="h-4 w-4" />حجز الأصول من المخزن ({assetsToReserve.length})</DropdownMenuItem>
              <DropdownMenuItem disabled={!data?.components.length || write.isPending} onSelect={() => write.mutate({ path: "/preparation", body: {} }, {
                onSuccess: (result) => toast({ title: result.added ? `أُضيف ${result.count} عنصر لقائمة التجهيز` : result.message ?? "قائمة التجهيز محدّثة مسبقاً بهذه القطع" }),
              })}><ClipboardList className="h-4 w-4" />إنشاء قائمة التجهيز من المكونات</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </> : null}
      </SectionHead>

      {query.isLoading ? <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div> : null}
      {query.isError ? <Notice tone="danger">{apiErrorMessage(query.error, "تعذّر تحميل مكونات الحجز")} <button type="button" className="font-bold underline" onClick={() => void query.refetch()}>إعادة المحاولة</button></Notice> : null}

      {data ? (
        <>
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:grid-cols-4">
            <Summary label="عدد القطع" value={String(data.totals.quantity)} />
            <Summary label="الخدمات" value={String(groups.length)} />
            {data.canSeeCosts ? <Summary label="إجمالي التكلفة" value={formatMoney(data.totals.cost)} /> : null}
            {data.canSeeCosts ? <Summary label="إجمالي سعر البيع" value={formatMoney(data.totals.price)} /> : <Summary label="تحتاج حجز مخزن" value={String(assetsToReserve.length)} />}
          </div>
          {short.length ? <Notice tone="danger">الكمية غير كافية لفترة الحجز في: {short.map((component) => component.name).join("، ")}. اختر بديلاً من الكتالوج أو قلّل العدد.</Notice> : null}
          {!data.components.length ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center">
              <Boxes className="mx-auto h-8 w-8 text-muted-foreground" />
              <p className="mt-2 font-bold">لم تُضف مكونات لهذا الحجز بعد</p>
              <p className="mt-1 text-sm text-muted-foreground">اختر القطع من الكتالوج المصوّر، أو طبّق قالباً جاهزاً، أو أضف قطعة يدوية.</p>
              {canEdit ? <div className="mt-4 flex flex-wrap justify-center gap-2"><Button type="button" onClick={() => setDialog("catalog")}><Grid3X3 className="h-4 w-4" />اختيار من الكتالوج</Button><Button type="button" variant="outline" onClick={() => setDialog("templates")}><LayoutTemplate className="h-4 w-4" />اختيار قالب جاهز</Button></div> : null}
            </div>
          ) : groups.map((group) => (
            <section key={group.key} className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-bold"><span className="h-4 w-1 rounded-full bg-primary" />{group.label}<span className="rounded-full bg-muted px-2 text-xs tabular-nums text-muted-foreground">{group.items.reduce((sum, item) => sum + item.quantity, 0)}</span></h3>
              <div className="hidden overflow-x-auto rounded-2xl border border-border bg-card md:block">
                <table className="w-full min-w-[760px] text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>{["الصورة", "اسم القطعة", "اللون", "القياس", "العدد", "الملاحظات", "التوفر", ...(data.canSeeCosts ? ["التكلفة / البيع"] : []), ""].map((head, index) => <th key={head || index} className="whitespace-nowrap px-3 py-2.5 text-right font-bold">{head}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {group.items.map((component, index) => (
                      <tr key={component.id} className={component.showInCustomerPdf ? "" : "bg-muted/30"}>
                        <td className="px-3 py-2"><Thumb url={component.imageUrl} name={component.name} /></td>
                        <td className="px-3 py-2">
                          <span className="block font-bold">{component.name}</span>
                          <span className="block text-xs text-muted-foreground">{[component.code, component.category].filter(Boolean).join(" · ") || (component.productId ? "من المخزون" : "قطعة يدوية")}</span>
                          {!component.showInCustomerPdf ? <span className="mt-0.5 inline-block rounded bg-muted px-1.5 text-[10px] font-bold text-muted-foreground">مخفية عن ملف الزبون</span> : null}
                        </td>
                        <td className="px-3 py-2"><ColorText value={component.color} /></td>
                        <td className="px-3 py-2 tabular-nums">{component.size || "—"}</td>
                        <td className="px-3 py-2">
                          {canEdit ? (
                            <div className="inline-flex items-center rounded-lg border border-border" role="group" aria-label={`عدد ${component.name}`}>
                              <button type="button" aria-label="إنقاص" disabled={write.isPending || component.quantity <= 1} onClick={() => setQuantity(component, component.quantity - 1)} className="grid h-8 w-8 place-items-center disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
                              <span className="min-w-8 text-center font-bold tabular-nums">{component.quantity}</span>
                              <button type="button" aria-label="زيادة" disabled={write.isPending} onClick={() => setQuantity(component, component.quantity + 1)} className="grid h-8 w-8 place-items-center"><Plus className="h-3.5 w-3.5" /></button>
                            </div>
                          ) : <b className="tabular-nums">{component.quantity}</b>}
                        </td>
                        <td className="max-w-[16rem] px-3 py-2 text-xs">
                          {component.customerNote ? <p className="line-clamp-2">{component.customerNote}</p> : null}
                          {component.internalNote ? <p className="line-clamp-2 text-muted-foreground">داخلي: {component.internalNote}</p> : null}
                          {!component.customerNote && !component.internalNote ? <span className="text-muted-foreground">—</span> : null}
                        </td>
                        <td className="px-3 py-2"><StockBadge component={component} /></td>
                        {data.canSeeCosts ? <td className="whitespace-nowrap px-3 py-2 text-xs tabular-nums"><span className="block text-muted-foreground">{formatMoney(Number(component.unitCost ?? 0) * component.quantity)}</span><b className="block">{formatMoney(Number(component.unitPrice) * component.quantity)}</b></td> : null}
                        <td className="px-2 py-2">{canEdit ? <RowMenu component={component} index={index} count={group.items.length} onEdit={() => setEditing(component)} onRemove={() => setRemoving(component)} onMove={(delta) => move(group.items, index, delta)} onDuplicate={() => write.mutate({ path: `/${component.id}/duplicate`, body: {} })} onToggle={(field) => write.mutate({ path: `/${component.id}`, method: "PATCH", body: { [field]: !component[field] } })} /> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className="space-y-2 md:hidden">
                {group.items.map((component, index) => (
                  <li key={component.id} className="flex gap-3 rounded-2xl border border-border bg-card p-3">
                    <Thumb url={component.imageUrl} name={component.name} size="h-16 w-16" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="min-w-0"><b className="block">{component.name}</b><span className="block text-xs text-muted-foreground">{[component.color, component.size].filter(Boolean).join(" · ") || "—"}</span></span>
                        {canEdit ? <RowMenu component={component} index={index} count={group.items.length} onEdit={() => setEditing(component)} onRemove={() => setRemoving(component)} onMove={(delta) => move(group.items, index, delta)} onDuplicate={() => write.mutate({ path: `/${component.id}/duplicate`, body: {} })} onToggle={(field) => write.mutate({ path: `/${component.id}`, method: "PATCH", body: { [field]: !component[field] } })} /> : null}
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <StockBadge component={component} />
                        {canEdit ? (
                          <div className="inline-flex items-center rounded-lg border border-border">
                            <button type="button" aria-label="إنقاص" disabled={write.isPending || component.quantity <= 1} onClick={() => setQuantity(component, component.quantity - 1)} className="grid h-9 w-9 place-items-center disabled:opacity-40"><Minus className="h-4 w-4" /></button>
                            <span className="min-w-8 text-center font-bold tabular-nums">{component.quantity}</span>
                            <button type="button" aria-label="زيادة" disabled={write.isPending} onClick={() => setQuantity(component, component.quantity + 1)} className="grid h-9 w-9 place-items-center"><Plus className="h-4 w-4" /></button>
                          </div>
                        ) : <b className="tabular-nums">× {component.quantity}</b>}
                      </div>
                      {component.customerNote ? <p className="mt-1 text-xs">{component.customerNote}</p> : null}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      ) : null}

      <CatalogDialog open={dialog === "catalog"} onClose={() => setDialog(null)} base={base} />
      <ComponentDialog open={dialog === "manual" || Boolean(editing)} component={editing} onClose={() => { setDialog(null); setEditing(null); }} base={base} canSeeCosts={Boolean(data?.canSeeCosts)} />
      <TemplatesDialog open={dialog === "templates"} onClose={() => setDialog(null)} base={base} />
      <SaveTemplateDialog open={dialog === "save-template"} onClose={() => setDialog(null)} base={base} booking={booking} components={data?.components ?? []} />
      <CopyDialog open={dialog === "copy"} onClose={() => setDialog(null)} base={base} />
      <Dialog open={Boolean(removing)} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent dir="rtl">
          <DialogHeader className="text-right"><DialogTitle>حذف «{removing?.name}»؟</DialogTitle><DialogDescription>تُحذف القطعة من تفاصيل الحجز. النسخ السابقة من ملفات الاتفاق تبقى كما هي.</DialogDescription></DialogHeader>
          <DialogFooter className="flex-row-reverse gap-2 sm:justify-start">
            <Button type="button" variant="destructive" disabled={write.isPending} onClick={() => removing && write.mutate({ path: `/${removing.id}`, method: "DELETE" }, { onSuccess: () => setRemoving(null) })}><Trash2 className="h-4 w-4" />حذف</Button>
            <Button type="button" variant="outline" onClick={() => setRemoving(null)}>إلغاء</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return <div className="rounded-xl border border-border bg-card px-3 py-2"><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-bold tabular-nums">{value}</p></div>;
}

function ColorText({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">—</span>;
  const hex = value.match(/#[0-9a-f]{3,8}/i)?.[0] ?? PRESET_COLORS.find((color) => color.name === value.trim())?.hex;
  return <span className="inline-flex items-center gap-1.5">{hex ? <span className="h-3.5 w-3.5 flex-none rounded ring-1 ring-black/15" style={{ background: hex }} /> : null}{value}</span>;
}

function RowMenu({ component, index, count, onEdit, onRemove, onMove, onDuplicate, onToggle }: { component: BookingComponent; index: number; count: number; onEdit: () => void; onRemove: () => void; onMove: (delta: number) => void; onDuplicate: () => void; onToggle: (field: "showInCustomerPdf" | "showPriceInPdf") => void }) {
  return (
    <DropdownMenu dir="rtl">
      <DropdownMenuTrigger asChild><Button type="button" size="icon" variant="ghost" aria-label={`إجراءات ${component.name}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52">
        <DropdownMenuItem onSelect={onEdit}><Pencil className="h-4 w-4" />تعديل / استبدال</DropdownMenuItem>
        <DropdownMenuItem onSelect={onDuplicate}><Copy className="h-4 w-4" />تكرار الصف</DropdownMenuItem>
        <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(-1)}><ArrowUp className="h-4 w-4" />نقل للأعلى</DropdownMenuItem>
        <DropdownMenuItem disabled={index >= count - 1} onSelect={() => onMove(1)}><ArrowDown className="h-4 w-4" />نقل للأسفل</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onToggle("showInCustomerPdf")}>{component.showInCustomerPdf ? "إخفاء من ملف الزبون" : "إظهار في ملف الزبون"}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onToggle("showPriceInPdf")}>{component.showPriceInPdf ? "إخفاء السعر في ملف الزبون" : "إظهار السعر في ملف الزبون"}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive" onSelect={onRemove}><Trash2 className="h-4 w-4" />حذف</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function GroupSelect({ value, onChange, id }: { value: BookingServiceGroup; onChange: (value: BookingServiceGroup) => void; id: string }) {
  return (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value as BookingServiceGroup)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm">
      {BOOKING_SERVICE_GROUPS.map((group) => <option key={group.key} value={group.key}>{group.label}</option>)}
    </select>
  );
}

const PAGE = 24;

/** The visual catalog: real product images, date-aware availability, many pieces in one go. */
function CatalogDialog({ open, onClose, base }: { open: boolean; onClose: () => void; base: string }) {
  const { toast } = useToast();
  const write = useComponentWrite(base);
  const [group, setGroup] = useState<BookingServiceGroup>("kosha");
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [category, setCategory] = useState("");
  const [assetsOnly, setAssetsOnly] = useState(false);
  const [availableOnly, setAvailableOnly] = useState(false);
  const [view, setView] = useState<"grid" | "list">("grid");
  const [offset, setOffset] = useState(0);
  const [picked, setPicked] = useState<Map<number, { item: CatalogItem; quantity: number }>>(new Map());
  const keyRef = useRef(newKey());
  useEffect(() => { if (open) { setPicked(new Map()); keyRef.current = newKey(); setOffset(0); } }, [open]);
  useEffect(() => { const timer = window.setTimeout(() => setDebounced(q.trim()), 250); return () => window.clearTimeout(timer); }, [q]);
  useEffect(() => setOffset(0), [debounced, category, assetsOnly]);
  const params = new URLSearchParams({ q: debounced, limit: String(PAGE), offset: String(offset), categories: "1", ...(category ? { category } : {}), ...(assetsOnly ? { assets: "1" } : {}) });
  const catalog = useQuery({ queryKey: ["booking-details", base, "catalog", params.toString()], queryFn: () => adminFetch<{ data: CatalogItem[]; total: number; categories?: string[] }>(`${base}/catalog?${params}`), enabled: open, placeholderData: keepPreviousData });
  const items = (catalog.data?.data ?? []).filter((item) => !availableOnly || item.available > 0);
  const totalPicked = [...picked.values()].reduce((sum, entry) => sum + entry.quantity, 0);
  const setPick = (item: CatalogItem, quantity: number) => setPicked((current) => {
    const next = new Map(current);
    if (quantity <= 0) next.delete(item.id); else next.set(item.id, { item, quantity });
    return next;
  });
  const submit = () => write.mutate({ path: "", body: { requestKey: keyRef.current, items: [...picked.values()].map(({ item, quantity }) => ({ productId: item.id, quantity, serviceGroup: group, color: item.colors[0] ?? null })) } }, {
    onSuccess: (result) => {
      toast({ title: result.duplicate ? "أُضيفت هذه القطع مسبقاً" : `أُضيف ${result.added ?? 0} قطعة`, description: result.skipped?.length ? `موجودة مسبقاً في الحجز: ${result.skipped.join("، ")} — غيّر العدد من الجدول` : undefined });
      onClose();
    },
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl" className="flex max-h-[94dvh] w-[min(calc(100%-1rem),72rem)] flex-col gap-3 overflow-hidden p-4 sm:p-5">
        <DialogHeader className="text-right"><DialogTitle>كتالوج القطع</DialogTitle><DialogDescription>الأعداد المتاحة محسوبة لفترة هذا الحجز (التجهيز والنقل والتركيب والإرجاع).</DialogDescription></DialogHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <GroupSelect id="catalog-group" value={group} onChange={setGroup} />
          <div className="relative min-w-[12rem] flex-1"><Search className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" /><Input aria-label="بحث في الكتالوج" className="pr-9" value={q} onChange={(event) => setQ(event.target.value)} placeholder="اسم القطعة أو الرمز" /></div>
          <select aria-label="الفئة" value={category} onChange={(event) => setCategory(event.target.value)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm"><option value="">كل الفئات</option>{(catalog.data?.categories ?? []).map((name) => <option key={name} value={name}>{name}</option>)}</select>
          <label className="flex items-center gap-1.5 text-xs font-bold"><input type="checkbox" checked={availableOnly} onChange={(event) => setAvailableOnly(event.target.checked)} />المتوفر فقط</label>
          <label className="flex items-center gap-1.5 text-xs font-bold"><input type="checkbox" checked={assetsOnly} onChange={(event) => setAssetsOnly(event.target.checked)} />أصول الكوشات فقط</label>
          <div className="flex rounded-lg border border-border" role="group" aria-label="طريقة العرض">
            <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")} className={`grid h-9 w-9 place-items-center rounded-lg ${view === "grid" ? "bg-muted" : ""}`} aria-label="شبكة"><Grid3X3 className="h-4 w-4" /></button>
            <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")} className={`grid h-9 w-9 place-items-center rounded-lg ${view === "list" ? "bg-muted" : ""}`} aria-label="قائمة"><List className="h-4 w-4" /></button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {catalog.isLoading ? <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ تحميل الكتالوج…</div> : null}
          {catalog.isError ? <Notice tone="danger">{apiErrorMessage(catalog.error, "تعذّر تحميل الكتالوج")}</Notice> : null}
          {catalog.data && !items.length ? <p className="p-6 text-center text-sm text-muted-foreground">لا توجد قطع مطابقة</p> : null}
          <div className={view === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] sm:gap-3" : "space-y-2"}>
            {items.map((item) => {
              const chosen = picked.get(item.id);
              const quantity = chosen?.quantity ?? 0;
              const out = item.available <= 0;
              const stepper = (
                <div className="inline-flex items-center rounded-lg border border-border bg-background">
                  <button type="button" aria-label={`إنقاص ${item.name}`} disabled={!quantity} onClick={() => setPick(item, quantity - 1)} className="grid h-8 w-8 place-items-center disabled:opacity-40"><Minus className="h-3.5 w-3.5" /></button>
                  <span className="min-w-7 text-center text-sm font-bold tabular-nums">{quantity}</span>
                  <button type="button" aria-label={`زيادة ${item.name}`} disabled={!out && quantity >= item.available && item.isAsset} onClick={() => setPick(item, quantity + 1)} className="grid h-8 w-8 place-items-center disabled:opacity-40"><Plus className="h-3.5 w-3.5" /></button>
                </div>
              );
              return view === "grid" ? (
                <article key={item.id} className={`flex flex-col overflow-hidden rounded-2xl border bg-card transition-[border-color,box-shadow] duration-150 ${quantity ? "border-primary ring-1 ring-primary/30" : "border-border"}`}>
                  <div className="relative aspect-square bg-muted">
                    {item.imageUrl ? <img src={item.imageUrl} alt={item.name} loading="lazy" className="h-full w-full object-cover" /> : <span className="grid h-full place-items-center text-xs text-muted-foreground">بدون صورة</span>}
                    <span className={`absolute left-2 top-2 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums shadow-sm ${out ? "bg-destructive text-white" : "bg-background/95 text-foreground"}`}>{out ? "غير متوفر" : `متاح ${item.available}`}</span>
                  </div>
                  <div className="flex flex-1 flex-col gap-1 p-2.5">
                    <b className="line-clamp-2 text-sm leading-snug">{item.name}</b>
                    <span className="text-[11px] text-muted-foreground">{[item.barcode, item.category].filter(Boolean).join(" · ") || "—"}</span>
                    {item.colors.length ? <span className="truncate text-[11px]">{item.colors.slice(0, 3).join("، ")}</span> : null}
                    <div className="mt-auto flex items-center justify-between gap-1 pt-1">
                      {quantity ? stepper : <Button type="button" size="sm" className="w-full" onClick={() => setPick(item, 1)}><Plus className="h-4 w-4" />إضافة</Button>}
                    </div>
                  </div>
                </article>
              ) : (
                <div key={item.id} className={`flex items-center gap-3 rounded-xl border p-2 ${quantity ? "border-primary bg-primary/5" : "border-border bg-card"}`}>
                  <Thumb url={item.imageUrl} name={item.name} />
                  <div className="min-w-0 flex-1"><b className="block truncate text-sm">{item.name}</b><span className="block text-xs text-muted-foreground">{[item.barcode, item.category, item.colors[0]].filter(Boolean).join(" · ")}</span></div>
                  <span className={`whitespace-nowrap text-xs font-bold tabular-nums ${out ? "text-destructive" : ""}`}>{out ? "غير متوفر" : `متاح ${item.available}`}</span>
                  {quantity ? stepper : <Button type="button" size="sm" variant="outline" onClick={() => setPick(item, 1)}><Plus className="h-4 w-4" />إضافة</Button>}
                </div>
              );
            })}
          </div>
          {catalog.data && catalog.data.total > PAGE ? (
            <nav className="mt-3 flex items-center justify-between text-sm" aria-label="صفحات الكتالوج">
              <span className="tabular-nums text-muted-foreground">{offset + 1}–{Math.min(offset + PAGE, catalog.data.total)} من {catalog.data.total}</span>
              <div className="flex gap-2"><Button type="button" size="sm" variant="outline" disabled={!offset} onClick={() => setOffset((value) => Math.max(0, value - PAGE))}>السابق</Button><Button type="button" size="sm" variant="outline" disabled={offset + PAGE >= catalog.data.total} onClick={() => setOffset((value) => value + PAGE)}>التالي</Button></div>
            </nav>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-sm">{picked.size ? <><b className="tabular-nums">{totalPicked}</b> قطعة من <b className="tabular-nums">{picked.size}</b> صنف → {serviceGroupLabel(group)}</> : <span className="text-muted-foreground">اختر القطع والأعداد، ثم أضفها مرة واحدة</span>}</span>
          <div className="flex gap-2"><Button type="button" variant="outline" onClick={onClose}>إغلاق</Button><Button type="button" disabled={!picked.size || write.isPending} onClick={submit}>{write.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}إضافة إلى الحجز</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type ComponentForm = { serviceGroup: BookingServiceGroup; name: string; code: string; color: string; size: string; quantity: string; unitPrice: string; unitCost: string; specs: string; customerNote: string; internalNote: string; image: string[]; attachments: string[]; showInCustomerPdf: boolean; showPriceInPdf: boolean };

function ComponentDialog({ open, component, onClose, base, canSeeCosts }: { open: boolean; component: BookingComponent | null; onClose: () => void; base: string; canSeeCosts: boolean }) {
  const write = useComponentWrite(base);
  const [form, setForm] = useState<ComponentForm | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const keyRef = useRef(newKey());
  useEffect(() => {
    if (!open) return;
    keyRef.current = newKey();
    setErrors({});
    setForm({
      serviceGroup: (component?.serviceGroup as BookingServiceGroup) ?? "kosha", name: component?.name ?? "", code: component?.code ?? "", color: component?.color ?? "", size: component?.size ?? "",
      quantity: String(component?.quantity ?? 1), unitPrice: component?.unitPrice ?? "", unitCost: component?.unitCost ?? "", specs: component?.specs ?? "", customerNote: component?.customerNote ?? "",
      internalNote: component?.internalNote ?? "", image: component?.imageUrl ? [component.imageUrl] : [], attachments: (component?.attachments ?? []).map((file) => file.url),
      showInCustomerPdf: component?.showInCustomerPdf ?? true, showPriceInPdf: component?.showPriceInPdf ?? false,
    });
  }, [open, component]);
  if (!form) return null;
  const set = <K extends keyof ComponentForm>(key: K, value: ComponentForm[K]) => setForm((current) => (current ? { ...current, [key]: value } : current));
  const save = () => {
    const body = {
      serviceGroup: form.serviceGroup, name: form.name, code: form.code || null, color: form.color || null, size: form.size || null, quantity: form.quantity,
      unitPrice: form.unitPrice || "0", ...(canSeeCosts ? { unitCost: form.unitCost || "0" } : {}), specs: form.specs || null, customerNote: form.customerNote || null, internalNote: form.internalNote || null,
      imageUrl: form.image[0] ?? null, attachments: form.attachments, showInCustomerPdf: form.showInCustomerPdf, showPriceInPdf: form.showPriceInPdf,
    };
    write.mutate(component ? { path: `/${component.id}`, method: "PATCH", body } : { path: "", body: { ...body, requestKey: keyRef.current, allowDuplicates: true } }, {
      onSuccess: () => onClose(),
      onError: (error) => setErrors(error instanceof AjNApiError ? error.fieldErrors ?? {} : {}),
    });
  };
  const field = (key: keyof ComponentForm, label: string, props: Record<string, unknown> = {}) => (
    <label className="space-y-1 text-xs font-bold">{label}<Input value={String(form[key] ?? "")} onChange={(event) => set(key, event.target.value as never)} {...props} />{errors[key] ? <span className="block text-destructive">{errors[key]}</span> : null}</label>
  );
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92dvh] w-[min(calc(100%-1rem),44rem)] overflow-y-auto">
        <DialogHeader className="text-right"><DialogTitle>{component ? `تعديل «${component.name}»` : "إضافة قطعة يدوية"}</DialogTitle><DialogDescription>{component?.productId ? "القطعة مرتبطة بالمخزون؛ يمكن تعديل مواصفاتها لهذا الحجز فقط." : "قطعة بدون رصيد مخزني — تظهر في الملفات ولا تُحجز من المخزن."}</DialogDescription></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-bold">الخدمة<GroupSelect id="component-group" value={form.serviceGroup} onChange={(value) => set("serviceGroup", value)} /></label>
          {field("name", "اسم القطعة *")}
          {field("code", "الرمز")}
          {field("size", "القياس")}
          <div className="space-y-1 text-xs font-bold sm:col-span-2">اللون
            <div className="flex flex-wrap items-center gap-1.5">
              <Input className="w-40" value={form.color} onChange={(event) => set("color", event.target.value)} placeholder="ذهبي أو #C9A227" />
              {PRESET_COLORS.map((color) => <button key={color.hex} type="button" title={color.name} aria-label={color.name} onClick={() => set("color", color.name)} className={`h-7 w-7 rounded-full ring-1 ring-black/15 transition-transform duration-150 active:scale-95 ${form.color === color.name ? "outline outline-2 outline-offset-2 outline-primary" : ""}`} style={{ background: color.hex }} />)}
            </div>
          </div>
          {field("quantity", "العدد *", { type: "number", min: 1, inputMode: "decimal" })}
          {field("unitPrice", "سعر البيع للوحدة", { inputMode: "decimal", dir: "ltr", className: "text-right" })}
          {canSeeCosts ? field("unitCost", "تكلفة الوحدة (داخلي)", { inputMode: "decimal", dir: "ltr", className: "text-right" }) : null}
          <label className="space-y-1 text-xs font-bold sm:col-span-2">المواصفات المتفق عليها<Textarea rows={2} value={form.specs} onChange={(event) => set("specs", event.target.value)} /></label>
          <label className="space-y-1 text-xs font-bold">ملاحظات تظهر للزبون<Textarea rows={2} value={form.customerNote} onChange={(event) => set("customerNote", event.target.value)} /></label>
          <label className="space-y-1 text-xs font-bold">ملاحظات داخلية للكادر<Textarea rows={2} value={form.internalNote} onChange={(event) => set("internalNote", event.target.value)} /></label>
          <div className="sm:col-span-2"><ImageGroup label="صورة القطعة" urls={form.image} onChange={(next) => set("image", next.slice(-1))} folder="uploads/bookings/components" max={1} /></div>
          <div className="sm:col-span-2"><ImageGroup label="مرفقات اختيارية" urls={form.attachments} onChange={(next) => set("attachments", next)} folder="uploads/bookings/components" max={10} /></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.showInCustomerPdf} onChange={(event) => set("showInCustomerPdf", event.target.checked)} />تظهر في ملف الزبون</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.showPriceInPdf} onChange={(event) => set("showPriceInPdf", event.target.checked)} />إظهار سعرها في ملف الزبون</label>
        </div>
        <DialogFooter className="flex-row-reverse gap-2 sm:justify-start">
          <Button type="button" disabled={write.isPending || !form.name.trim() || !(Number(form.quantity) > 0)} onClick={save}>{write.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}حفظ</Button>
          <Button type="button" variant="outline" onClick={onClose}>إلغاء</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TemplatesDialog({ open, onClose, base }: { open: boolean; onClose: () => void; base: string }) {
  const { toast } = useToast();
  const write = useComponentWrite(base);
  const [replacing, setReplacing] = useState<BookingTemplate | null>(null);
  const templates = useQuery({ queryKey: ["booking-templates"], queryFn: () => adminFetch<{ templates: BookingTemplate[]; canManage: boolean }>("/admin/booking-templates"), enabled: open });
  const apply = (template: BookingTemplate, mode: "add" | "replace") => write.mutate({ path: "/apply-template", body: { templateId: template.id, mode, requestKey: newKey() } }, {
    onSuccess: (result) => { toast({ title: `طُبّق القالب «${template.name}»`, description: `أُضيفت ${result.added ?? 0} قطعة${result.skipped?.length ? `، وتُركت ${result.skipped.length} موجودة مسبقاً` : ""}` }); setReplacing(null); onClose(); },
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92dvh] w-[min(calc(100%-1rem),60rem)] overflow-y-auto">
        <DialogHeader className="text-right"><DialogTitle>قوالب الكوشات الجاهزة</DialogTitle><DialogDescription>تُنسخ قطع القالب إلى الحجز، ويمكن تعديلها دون أن يتغير القالب الأصلي. القطع الموجودة مسبقاً لا تتكرر.</DialogDescription></DialogHeader>
        {templates.isLoading ? <div className="flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div> : null}
        {templates.isError ? <Notice tone="danger">{apiErrorMessage(templates.error)}</Notice> : null}
        {templates.data && !templates.data.templates.length ? <Notice>لا توجد قوالب بعد. صمّم حجزاً ثم اختر «حفظ الحجز كقالب جديد» من قائمة «المزيد».</Notice> : null}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">
          {templates.data?.templates.map((template) => (
            <article key={template.id} className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="aspect-[4/3] bg-muted">{template.mainImage ? <img src={template.mainImage} alt={template.name} loading="lazy" className="h-full w-full object-cover" /> : <span className="grid h-full place-items-center text-xs text-muted-foreground">بدون صورة</span>}</div>
              <div className="space-y-2 p-3">
                <div><b className="block">{template.name}</b><span className="text-xs text-muted-foreground">{[template.category, `${template.components.length} قطعة`, Number(template.defaultPrice) ? formatMoney(template.defaultPrice) : null].filter(Boolean).join(" · ")}</span></div>
                {template.palette.length ? <div className="flex gap-1">{template.palette.map((color) => <span key={color} title={color} className="h-4 w-4 rounded-full ring-1 ring-black/15" style={{ background: color.match(/#[0-9a-f]{3,8}/i)?.[0] ?? PRESET_COLORS.find((preset) => preset.name === color)?.hex ?? "#ddd" }} />)}</div> : null}
                {template.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{template.description}</p> : null}
                <div className="flex gap-2">
                  <Button type="button" size="sm" disabled={write.isPending} onClick={() => apply(template, "add")}><Plus className="h-4 w-4" />إضافة إلى الحجز</Button>
                  <Button type="button" size="sm" variant="outline" disabled={write.isPending} onClick={() => setReplacing(template)}>استبدال القالب</Button>
                </div>
              </div>
            </article>
          ))}
        </div>
        <Dialog open={Boolean(replacing)} onOpenChange={(next) => !next && setReplacing(null)}>
          <DialogContent dir="rtl">
            <DialogHeader className="text-right"><DialogTitle>استبدال القالب بـ «{replacing?.name}»؟</DialogTitle><DialogDescription>تُحذف القطع التي جاءت من قوالب سابقة، وتبقى القطع المضافة يدوياً أو من الكتالوج.</DialogDescription></DialogHeader>
            <DialogFooter className="flex-row-reverse gap-2 sm:justify-start"><Button type="button" disabled={write.isPending} onClick={() => replacing && apply(replacing, "replace")}>استبدال</Button><Button type="button" variant="outline" onClick={() => setReplacing(null)}>إلغاء</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}

function SaveTemplateDialog({ open, onClose, base, booking, components }: { open: boolean; onClose: () => void; base: string; booking: BookingRef; components: BookingComponent[] }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: "", category: "", description: "", defaultPrice: "", withDesign: true });
  useEffect(() => { if (open) setForm({ name: "", category: "", description: "", defaultPrice: "", withDesign: true }); }, [open]);
  const save = useMutation({
    mutationFn: async () => {
      const design = form.withDesign ? await adminFetch<{ specs: Record<string, string>; images: Record<string, string[]> }>(`${base}/design`) : { specs: {}, images: {} as Record<string, string[]> };
      const palette = ["primaryColor", "secondaryColor", "flowerColor", "lightingColor"].map((key) => design.specs[key]).filter(Boolean);
      return adminFetch("/admin/booking-templates", { method: "POST", body: JSON.stringify({
        name: form.name, category: form.category || null, description: form.description || null, defaultPrice: form.defaultPrice || 0,
        mainImage: design.images.main?.[0] ?? components.find((component) => component.imageUrl)?.imageUrl ?? null, images: [...(design.images.main ?? []).slice(1), ...(design.images.references ?? [])].slice(0, 12),
        palette, specs: design.specs, installationNotes: design.specs.installationInstructions ?? null, sourceBooking: `${booking.source}:${booking.id}`,
        components: components.map(({ id: _id, stock: _stock, templateId: _template, attachments: _attachments, sortOrder: _sort, createdAt: _created, createdByName: _by, ...rest }) => rest),
      }) });
    },
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["booking-templates"] }); toast({ title: `حُفظ القالب «${form.name}»` }); onClose(); },
    onError: (error) => toast({ title: "لم يُحفظ القالب", description: apiErrorMessage(error), variant: "destructive" }),
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl">
        <DialogHeader className="text-right"><DialogTitle>حفظ الحجز كقالب جديد</DialogTitle><DialogDescription>يُحفظ {components.length} صنف بأعدادها ومواصفاتها، مع التصميم والألوان إن اخترت.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <label className="space-y-1 text-xs font-bold">اسم القالب *<Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="الكوشة الملكية" /></label>
          <label className="space-y-1 text-xs font-bold">الفئة<Input value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} placeholder="عرس، حنة، خطوبة…" /></label>
          <label className="space-y-1 text-xs font-bold">سعر البيع الافتراضي<Input inputMode="decimal" dir="ltr" className="text-right" value={form.defaultPrice} onChange={(event) => setForm({ ...form, defaultPrice: event.target.value })} /></label>
          <label className="space-y-1 text-xs font-bold">الوصف<Textarea rows={2} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.withDesign} onChange={(event) => setForm({ ...form, withDesign: event.target.checked })} />تضمين التصميم والمواصفات والصور</label>
        </div>
        <DialogFooter className="flex-row-reverse gap-2 sm:justify-start"><Button type="button" disabled={!form.name.trim() || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}حفظ القالب</Button><Button type="button" variant="outline" onClick={onClose}>إلغاء</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CopyDialog({ open, onClose, base }: { open: boolean; onClose: () => void; base: string }) {
  const { toast } = useToast();
  const write = useComponentWrite(base);
  const [number, setNumber] = useState("");
  useEffect(() => { if (open) setNumber(""); }, [open]);
  const parsed = parseShortBookingNumber(number);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl">
        <DialogHeader className="text-right"><DialogTitle>نسخ تفاصيل حجز سابق</DialogTitle><DialogDescription>اكتب رقم الحجز السابق كما يظهر في مركز الحجوزات (مثل K-12 أو B-158). تُنسخ القطع فقط، ولا تتكرر الموجودة.</DialogDescription></DialogHeader>
        <label className="space-y-1 text-xs font-bold">رقم الحجز السابق<Input dir="ltr" className="text-right" value={number} onChange={(event) => setNumber(event.target.value)} placeholder="K-12" />{number && !parsed ? <span className="block text-destructive">رقم غير صحيح</span> : null}</label>
        <DialogFooter className="flex-row-reverse gap-2 sm:justify-start">
          <Button type="button" disabled={!parsed || write.isPending} onClick={() => parsed && write.mutate({ path: "/copy-from", body: { source: parsed.source, bookingId: parsed.id, requestKey: newKey() } }, { onSuccess: (result) => { toast({ title: `نُسخت ${result.added ?? 0} قطعة` }); onClose(); } })}>{write.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Copy className="h-4 w-4" />}نسخ</Button>
          <Button type="button" variant="outline" onClick={onClose}>إلغاء</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
