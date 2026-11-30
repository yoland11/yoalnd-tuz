import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ImagePlus, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { uploadImageWithVariants } from "@/lib/large-image-upload";
import type { ComponentSnapshot } from "@/lib/booking-details";
import { adminFetch, apiErrorMessage } from "@/views/admin/_lib";

export type BookingRef = { source: "kosha" | "service"; id: number; number: string; customerName: string; phone: string; eventDate: string | null };
export type StockInfo = { available: number; reservedHere: number; isAsset: boolean; trackingMode: string; status: "available" | "reserved" | "short" | "unknown" } | null;
export type BookingComponent = ComponentSnapshot & { id: number; templateId: number | null; attachments: Array<{ url: string }>; sortOrder: number; createdByName: string | null; createdAt: string; unitCost?: string; stock: StockInfo };
export type ComponentsResponse = { components: BookingComponent[]; totals: { quantity: number; price: string; cost?: string; margin?: string }; canSeeCosts: boolean; canEdit: boolean };
export type CatalogItem = { id: number; name: string; barcode: string | null; price: number; category: string | null; isAsset: boolean; available: number; reserved?: number; trackingMode: string; imageUrl: string | null; colors: string[]; costPrice?: number };
export type BookingTemplate = { id: number; name: string; category: string | null; description: string | null; mainImage: string | null; images: string[]; palette: string[]; components: Array<Partial<ComponentSnapshot>>; specs: Record<string, string>; defaultPrice: string; estimatedCost?: string; installationNotes: string | null; isActive: boolean; updatedAt: string };
export type Agreement = { id: number; docType: "customer" | "crew" | "warehouse"; versionNo: number; status: string; reason: string | null; fileUrl: string | null; fileName: string | null; fileChecksum: string | null; fileSize: number | null; signedFileUrl: string | null; signedChecksum: string | null; signerName: string | null; signatureUrl: string | null; approvedAt: string | null; approvedByName: string | null; createdByName: string | null; createdAt: string };
export type AgreementsResponse = { agreements: Agreement[]; changedSinceApproval: boolean; defaultTerms: string[]; can: { generate: boolean; approve: boolean; seeSignatures: boolean; seeCosts: boolean } };

export const detailsKey = (base: string, part: string) => ["booking-details", base, part] as const;

export function useComponents(base: string) {
  return useQuery({ queryKey: detailsKey(base, "components"), queryFn: () => adminFetch<ComponentsResponse>(`${base}/components`) });
}

export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
export const formatMoney = (value: unknown) => `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(Number(value) || 0)} د.ع`;

/** The workspace's own section header (ajn-op-section-head), so new tabs look native. */
export function SectionHead({ icon, kicker, title, children }: { icon: ReactNode; kicker: string; title: string; children?: ReactNode }) {
  return (
    <div className="ajn-op-section-head">
      <div>{icon}<span><small>{kicker}</small><h2>{title}</h2></span></div>
      {children ? <div className="ajn-op-actions flex flex-wrap gap-2">{children}</div> : null}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "danger" | "ok"; children: ReactNode }) {
  const style = tone === "danger" ? "border-destructive/30 bg-destructive/5 text-destructive" : tone === "warn" ? "border-status-warning/40 bg-status-warning/10 text-foreground" : tone === "ok" ? "border-status-success/30 bg-status-success/10 text-foreground" : "border-border bg-muted/50 text-foreground";
  return <div role={tone === "danger" ? "alert" : "status"} className={`rounded-xl border p-3 text-sm ${style}`}>{children}</div>;
}

export async function uploadImage(file: File, folder: string) {
  const result = await uploadImageWithVariants(file, { folder });
  return result.originalUrl;
}

/** Several images under one heading, each removable; uploads go through the existing pipeline. */
export function ImageGroup({ label, hint, urls, onChange, folder, disabled, max = 30 }: { label: string; hint?: string; urls: string[]; onChange: (next: string[]) => void; folder: string; disabled?: boolean; max?: number }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2">
      <div><p className="text-sm font-bold">{label}</p>{hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}</div>
      <div className="flex flex-wrap gap-2">
        {urls.map((url, index) => (
          <div key={`${url}-${index}`} className="relative">
            <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="" loading="lazy" className="h-24 w-24 rounded-xl object-cover outline outline-1 -outline-offset-1 outline-black/10" /></a>
            {!disabled ? <button type="button" aria-label="إزالة الصورة" onClick={() => onChange(urls.filter((_, i) => i !== index))} className="absolute -left-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-background text-foreground shadow ring-1 ring-border"><X className="h-3.5 w-3.5" /></button> : null}
          </div>
        ))}
        {!disabled && urls.length < max ? (
          <label className="grid h-24 w-24 cursor-pointer place-items-center rounded-xl border border-dashed border-border text-xs font-bold text-muted-foreground transition-colors duration-150 hover:bg-muted/50">
            {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <span className="grid place-items-center gap-1"><ImagePlus className="h-5 w-5" />إضافة</span>}
            <input type="file" accept="image/*" multiple className="sr-only" disabled={busy} onChange={async (event) => {
              const files = Array.from(event.target.files ?? []).slice(0, max - urls.length);
              event.target.value = "";
              if (!files.length) return;
              setBusy(true);
              try {
                const added: string[] = [];
                for (const file of files) added.push(await uploadImage(file, folder));
                onChange([...urls, ...added]);
              } catch (error) {
                toast({ title: "تعذّر رفع الصورة", description: apiErrorMessage(error), variant: "destructive" });
              } finally {
                setBusy(false);
              }
            }} />
          </label>
        ) : null}
      </div>
    </div>
  );
}

/** Touch / pen / mouse signature. Returns a PNG file when confirmed. */
export function SignaturePad({ onConfirm, disabled }: { onConfirm: (file: File | null) => void; disabled?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * event.currentTarget.width, y: ((event.clientY - rect.top) / rect.height) * event.currentTarget.height };
  };
  const clear = () => {
    const canvas = canvasRef.current;
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    setDirty(false);
    setConfirmed(false);
    onConfirm(null);
  };
  return (
    <div className="space-y-2">
      <canvas
        ref={canvasRef}
        width={900}
        height={300}
        aria-label="مساحة توقيع الزبون"
        className={`h-40 w-full touch-none rounded-xl border bg-white ${confirmed ? "border-status-success" : "border-border"}`}
        onPointerDown={(event) => {
          if (disabled || confirmed) return;
          drawing.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          const context = event.currentTarget.getContext("2d")!;
          const p = point(event);
          context.lineWidth = 4;
          context.lineCap = "round";
          context.lineJoin = "round";
          context.strokeStyle = "#111";
          context.beginPath();
          context.moveTo(p.x, p.y);
        }}
        onPointerMove={(event) => {
          if (!drawing.current) return;
          const context = event.currentTarget.getContext("2d")!;
          const p = point(event);
          context.lineTo(p.x, p.y);
          context.stroke();
          setDirty(true);
        }}
        onPointerUp={() => { drawing.current = false; }}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={!dirty || confirmed || disabled} onClick={async () => {
          const canvas = canvasRef.current;
          if (!canvas) return;
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
          if (!blob) return;
          setConfirmed(true);
          onConfirm(new File([blob], "signature.png", { type: "image/png" }));
        }}>تأكيد التوقيع</Button>
        <Button type="button" size="sm" variant="ghost" disabled={!dirty || disabled} onClick={clear}>مسح التوقيع</Button>
        {confirmed ? <span className="self-center text-xs font-bold text-status-success">تم تأكيد التوقيع</span> : null}
      </div>
    </div>
  );
}
