import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Palette, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { DESIGN_IMAGE_KINDS, DESIGN_SPEC_FIELDS, PRESET_COLORS } from "@/lib/booking-details";
import { adminFetch, apiErrorMessage } from "@/views/admin/_lib";
import { ImageGroup, Notice, SectionHead, detailsKey, type BookingRef } from "./shared";

type Design = { specs: Record<string, string>; images: Record<string, string[]>; updatedByName: string | null; updatedAt: string | null; canEdit: boolean };

const hexOf = (value: string) => value.match(/#[0-9a-f]{6}/i)?.[0] ?? PRESET_COLORS.find((color) => color.name === value.trim())?.hex ?? "#ffffff";

export function DesignTab({ base, booking }: { base: string; booking: BookingRef }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: detailsKey(base, "design"), queryFn: () => adminFetch<Design>(`${base}/design`) });
  const [specs, setSpecs] = useState<Record<string, string>>({});
  const [images, setImages] = useState<Record<string, string[]>>({});
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (query.data && !dirty) { setSpecs(query.data.specs); setImages(query.data.images); }
  }, [query.data, dirty]);
  const save = useMutation({
    mutationFn: () => adminFetch<Design>(`${base}/design`, { method: "PUT", body: JSON.stringify({ specs, images }) }),
    onSuccess: (data) => {
      queryClient.setQueryData(detailsKey(base, "design"), data);
      void queryClient.invalidateQueries({ queryKey: detailsKey(base, "agreements") });
      setDirty(false);
      toast({ title: "حُفظ التصميم والمواصفات" });
    },
    onError: (error) => toast({ title: "لم يُحفظ التصميم", description: apiErrorMessage(error), variant: "destructive" }),
  });
  const canEdit = Boolean(query.data?.canEdit);
  const setSpec = (key: string, value: string) => { setSpecs((current) => ({ ...current, [key]: value })); setDirty(true); };
  const folder = `uploads/bookings/${booking.source}-${booking.id}/design`;

  if (query.isLoading) return <div className="ajn-op-tab-panel flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div>;
  if (query.isError) return <div className="ajn-op-tab-panel"><Notice tone="danger">{apiErrorMessage(query.error, "تعذّر تحميل التصميم")} <button type="button" className="font-bold underline" onClick={() => void query.refetch()}>إعادة المحاولة</button></Notice></div>;

  return (
    <div className="ajn-op-tab-panel space-y-5">
      <SectionHead icon={<Palette />} kicker="ما اتفقنا عليه مع الزبون" title="التصميم والمواصفات">
        {canEdit ? <Button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}حفظ التصميم</Button> : null}
      </SectionHead>
      {dirty ? <Notice tone="warn">لديك تعديلات غير محفوظة.</Notice> : query.data?.updatedAt ? <p className="text-xs text-muted-foreground">آخر تحديث بواسطة {query.data.updatedByName ?? "—"} · <span dir="ltr" className="tabular-nums">{new Date(query.data.updatedAt).toLocaleString("en-GB", { hour12: false })}</span></p> : null}

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {DESIGN_IMAGE_KINDS.map((kind) => (
          <div key={kind.key} className={`rounded-2xl border p-3 ${kind.key === "main" ? "border-primary/40 bg-primary/5" : "border-border bg-card"}`}>
            <ImageGroup label={kind.label} hint={kind.hint} urls={images[kind.key] ?? []} folder={folder} disabled={!canEdit} max={kind.key === "main" ? 6 : 30}
              onChange={(next) => { setImages((current) => ({ ...current, [kind.key]: next })); setDirty(true); }} />
          </div>
        ))}
      </section>

      <section className="grid gap-3 rounded-2xl border border-border bg-card p-4 sm:grid-cols-2">
        {DESIGN_SPEC_FIELDS.map((field) => {
          const value = specs[field.key] ?? "";
          if (field.kind === "textarea")
            return <label key={field.key} className="space-y-1 text-xs font-bold sm:col-span-2">{field.label}<Textarea rows={2} value={value} disabled={!canEdit} onChange={(event) => setSpec(field.key, event.target.value)} /></label>;
          if (field.kind === "color")
            return (
              <div key={field.key} className="space-y-1 text-xs font-bold">
                <label htmlFor={`spec-${field.key}`}>{field.label}</label>
                <div className="flex items-center gap-2">
                  <input aria-label={`اختيار ${field.label}`} type="color" value={hexOf(value)} disabled={!canEdit} onChange={(event) => setSpec(field.key, event.target.value.toUpperCase())} className="h-10 w-12 cursor-pointer rounded-lg border border-input bg-background p-1" />
                  <Input id={`spec-${field.key}`} value={value} disabled={!canEdit} onChange={(event) => setSpec(field.key, event.target.value)} placeholder="ذهبي أو #C9A227" />
                </div>
                {canEdit ? <div className="flex flex-wrap gap-1 pt-1">{PRESET_COLORS.map((color) => <button key={color.hex} type="button" title={color.name} aria-label={`${field.label}: ${color.name}`} onClick={() => setSpec(field.key, color.name)} className={`h-6 w-6 rounded-full ring-1 ring-black/15 transition-transform duration-150 active:scale-95 ${value === color.name ? "outline outline-2 outline-offset-2 outline-primary" : ""}`} style={{ background: color.hex }} />)}</div> : null}
              </div>
            );
          return <label key={field.key} className="space-y-1 text-xs font-bold">{field.label}<Input value={value} disabled={!canEdit} onChange={(event) => setSpec(field.key, event.target.value)} /></label>;
        })}
      </section>
    </div>
  );
}
