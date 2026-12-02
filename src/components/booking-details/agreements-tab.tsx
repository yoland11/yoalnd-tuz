import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, Download, Eye, FileSignature, FileText, GitCompare, Loader2, MessageCircle, PenLine, Printer, Share2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { AGREEMENT_DOC_TYPES, AGREEMENT_STATUS_LABELS, agreementFileName, diffComponents, whatsappLink, whatsappMessage, type AgreementDocType, type ComponentSnapshot } from "@/lib/booking-details";
import { agreementBlocks, type AgreementSnapshot } from "@/lib/booking-agreement-docs";
import { BlankRasterError, blocksPrintHtml, downloadBytes, pdfFile, renderBlocksPdf, sha256Hex } from "@/lib/block-pdf";
import { uploadTaskFile } from "@/lib/large-image-upload";
import { printStandaloneDocument } from "@/lib/pdf";
import { FALLBACK_LOGO_URL, usePublicSettings } from "@/lib/public-settings";
import { adminFetch, apiErrorMessage } from "@/views/admin/_lib";
import { Notice, SectionHead, SignaturePad, detailsKey, formatMoney, uploadImage, type Agreement, type AgreementsResponse, type BookingRef } from "./shared";

type RenderOptions = { grayscale: boolean; compact: boolean };
type Rendered = { bytes: Uint8Array; fileName: string; checksum: string };

async function qrFor(booking: BookingRef) {
  const QRCode = (await import("qrcode")).default;
  // Only a link to the booking inside AJN (login required) — no customer data in the code.
  return QRCode.toDataURL(`${window.location.origin}/admin/bookings/${booking.source}/${booking.id}`, { width: 220, margin: 0, errorCorrectionLevel: "M" });
}
async function barcodesFor(snapshot: AgreementSnapshot) {
  if (snapshot.docType !== "warehouse") return {};
  const JsBarcode = (await import("jsbarcode")).default;
  const out: Record<string, string> = {};
  for (const component of snapshot.components) {
    if (!component.code || out[component.code]) continue;
    try {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      JsBarcode(svg, component.code, { format: "CODE128", height: 26, width: 1, margin: 0, displayValue: false, background: "transparent" });
      svg.setAttribute("style", "max-width:100%;height:26px");
      out[component.code] = new XMLSerializer().serializeToString(svg);
    } catch { /* a code CODE128 cannot encode is printed as text */ }
  }
  return out;
}

function useRenderer(booking: BookingRef) {
  const { data: settings } = usePublicSettings();
  const logo = settings?.logo_url || FALLBACK_LOGO_URL;
  return async (snapshot: AgreementSnapshot, version: number, status: string, options: RenderOptions, signature?: { imageUrl: string; signerName: string; approvedAt: string; approvedByName: string | null } | null): Promise<Rendered> => {
    const [qrDataUrl, barcodes] = await Promise.all([qrFor(booking), barcodesFor(snapshot)]);
    const blocks = agreementBlocks(snapshot, { version, statusLabel: AGREEMENT_STATUS_LABELS[status] ?? status, fontFamily: getComputedStyle(document.body).fontFamily, logoUrl: logo, qrDataUrl, barcodes, signature: signature ?? null });
    const docType = snapshot.docType as AgreementDocType;
    const fileName = agreementFileName(booking.number, docType, version, Boolean(signature));
    const { bytes } = await renderBlocksPdf(blocks, { title: fileName, grayscale: options.grayscale, quality: options.compact ? 0.7 : 0.84, scale: options.compact ? 1.6 : 2, footerText: `${booking.number} · V${String(version).padStart(2, "0")}`, missingImageText: "تعذر تحميل الصورة" });
    return { bytes, fileName, checksum: await sha256Hex(bytes) };
  };
}

type ReadyFile = { bytes: Uint8Array; fileName: string };

/**
 * A finished preview. Drawing takes seconds, and browsers block a tab opened
 * that late as a pop-up, so the file is offered here instead: opening it is a
 * direct link tap, which is never blocked; downloading works on every phone.
 */
function PdfReadyDialog({ file, onClose }: { file: ReadyFile | null; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const next = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: "application/pdf" }));
    setUrl(next);
    // A tab opened from the link may still be reading the file when this closes.
    return () => { window.setTimeout(() => URL.revokeObjectURL(next), 60_000); };
  }, [file]);
  return <Dialog open={Boolean(file)} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>المعاينة جاهزة</DialogTitle>
        <DialogDescription>{file ? <><bdi dir="ltr">{file.fileName} · {Math.max(1, Math.round(file.bytes.length / 1024))} KB</bdi>. </> : null}المعاينة لا تُحفظ في أرشيف الحجز.</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button asChild disabled={!url}><a href={url ?? undefined} target="_blank" rel="noopener"><Eye className="h-4 w-4" />فتح المعاينة</a></Button>
        <Button type="button" variant="outline" onClick={() => { if (file) downloadBytes(file.bytes, file.fileName); }}><Download className="h-4 w-4" />تنزيل الملف</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function AgreementsTab({ base, booking }: { base: string; booking: BookingRef }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const render = useRenderer(booking);
  const query = useQuery({ queryKey: detailsKey(base, "agreements"), queryFn: () => adminFetch<AgreementsResponse>(`${base}/agreements`) });
  const [docType, setDocType] = useState<AgreementDocType>("customer");
  const [reason, setReason] = useState("");
  const [terms, setTerms] = useState("");
  const [installation, setInstallation] = useState("");
  const [options, setOptions] = useState<RenderOptions>({ grayscale: false, compact: true });
  const [busy, setBusy] = useState<string | null>(null);
  const [approve, setApprove] = useState<Agreement | null>(null);
  const [share, setShare] = useState<Agreement | null>(null);
  const [compare, setCompare] = useState<[Agreement, Agreement] | null>(null);
  const [ready, setReady] = useState<ReadyFile | null>(null);
  useEffect(() => { if (query.data && !terms) setTerms(query.data.defaultTerms.join("\n")); }, [query.data, terms]);
  const data = query.data;
  const refresh = () => queryClient.invalidateQueries({ queryKey: detailsKey(base, "agreements") });
  const folder = `uploads/bookings/${booking.source}-${booking.id}/agreements`;
  const fail = (error: unknown, title = "تعذّر إنشاء الملف") => {
    if (error instanceof BlankRasterError) toast({ title: "هذا المتصفح لم يستطع رسم الملف", description: "افتحه من حاسوب أو متصفح Chrome محدّث. الملف الحالي فُتح للطباعة.", variant: "destructive" });
    else toast({ title, description: apiErrorMessage(error), variant: "destructive" });
  };

  /** Draws the PDF of an existing version from its own snapshot, uploads it once, records its checksum. */
  const attach = async (agreement: Agreement, snapshot: AgreementSnapshot) => {
    const rendered = await render(snapshot, agreement.versionNo, agreement.status, options);
    const uploaded = await uploadTaskFile(pdfFile(rendered.bytes, rendered.fileName), { folder });
    await adminFetch(`${base}/agreements/${agreement.id}/file`, { method: "POST", body: JSON.stringify({ fileUrl: uploaded.url, fileName: rendered.fileName, checksum: rendered.checksum, size: rendered.bytes.length }) });
    return rendered;
  };

  const preview = async () => {
    setBusy("preview");
    try {
      const snapshot = await adminFetch<AgreementSnapshot>(`${base}/agreements/preview?docType=${docType}&terms=${encodeURIComponent(terms)}&installation=${encodeURIComponent(installation)}`);
      const rendered = await render(snapshot, 0, "draft", options);
      setReady({ bytes: rendered.bytes, fileName: rendered.fileName.replace(/\.pdf$/i, "-PREVIEW.pdf") });
    } catch (error) {
      if (error instanceof BlankRasterError) {
        const snapshot = await adminFetch<AgreementSnapshot>(`${base}/agreements/preview?docType=${docType}`).catch(() => null);
        if (snapshot) printStandaloneDocument(blocksPrintHtml(agreementBlocks(snapshot, { version: 0, statusLabel: "معاينة" }), "معاينة"));
      }
      fail(error, "تعذّرت المعاينة");
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    setBusy("create");
    try {
      const created = await adminFetch<{ agreement: Agreement; snapshot: AgreementSnapshot }>(`${base}/agreements`, { method: "POST", body: JSON.stringify({ docType, reason: reason || null, terms: terms.split("\n").map((line) => line.trim()).filter(Boolean), installationDetails: installation || null }) });
      const rendered = await attach(created.agreement, created.snapshot);
      downloadBytes(rendered.bytes, rendered.fileName);
      setReason("");
      toast({ title: `حُفظت ${rendered.fileName}`, description: "النسخة محفوظة في أرشيف ملفات الحجز ولا يمكن تعديلها." });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const fileFor = async (agreement: Agreement) => {
    const response = await fetch(agreement.signedFileUrl ?? agreement.fileUrl ?? "");
    if (!response.ok) throw new Error("تعذّر فتح الملف المحفوظ");
    return new File([await response.blob()], agreement.signedFileUrl ? agreementFileName(booking.number, agreement.docType, agreement.versionNo, true) : agreement.fileName ?? "booking.pdf", { type: "application/pdf" });
  };

  const regenerate = async (agreement: Agreement) => {
    setBusy(`file-${agreement.id}`);
    try {
      const detail = await adminFetch<{ snapshot: AgreementSnapshot }>(`${base}/agreements/${agreement.id}`);
      await attach(agreement, detail.snapshot);
      toast({ title: "حُفظ ملف النسخة" });
    } catch (error) { fail(error); } finally { setBusy(null); void refresh(); }
  };

  if (query.isLoading) return <div className="ajn-op-tab-panel flex items-center gap-2 p-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div>;
  if (query.isError || !data) return <div className="ajn-op-tab-panel"><Notice tone="danger">{apiErrorMessage(query.error, "تعذّر تحميل ملفات الحجز")} <button type="button" className="font-bold underline" onClick={() => void query.refetch()}>إعادة المحاولة</button></Notice></div>;

  const customerVersions = data.agreements.filter((agreement) => agreement.docType === "customer");
  const approved = customerVersions.find((agreement) => agreement.status === "approved");
  const awaiting = customerVersions.find((agreement) => agreement.status === "awaiting_approval");

  return (
    <div className="ajn-op-tab-panel space-y-5">
      <SectionHead icon={<FileSignature />} kicker="أرشيف ملفات الحجز" title="ملفات PDF والاتفاقات" />
      <div className="grid gap-2 sm:grid-cols-3">
        <StatusCard label="النسخة المعتمدة" value={approved ? `V${String(approved.versionNo).padStart(2, "0")}` : "لا توجد"} hint={approved ? `${approved.signerName ?? ""} · ${approved.approvedAt ? new Date(approved.approvedAt).toLocaleDateString("en-CA") : ""}` : undefined} tone={approved ? "ok" : undefined} />
        <StatusCard label="بانتظار موافقة الزبون" value={awaiting ? `V${String(awaiting.versionNo).padStart(2, "0")}` : "—"} tone={awaiting ? "warn" : undefined} />
        <StatusCard label="عدد النسخ" value={String(data.agreements.length)} />
      </div>
      {data.changedSinceApproval ? <Notice tone="warn"><TriangleAlert className="ml-1 inline h-4 w-4" />تغيّرت مكونات أو مواصفات أو مبالغ الحجز بعد آخر اعتماد. أنشئ نسخة جديدة ليوافق عليها الزبون؛ التوقيع القديم لا يُستخدم للتعديلات.</Notice> : null}

      {data.can.generate ? (
        <section className="space-y-3 rounded-2xl border border-border bg-card p-4">
          <h3 className="font-bold">إنشاء ملف تفاصيل الحجز PDF</h3>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="نوع الملف">
            {AGREEMENT_DOC_TYPES.map((type) => (
              <label key={type.key} className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-sm transition-colors duration-150 ${docType === type.key ? "border-primary bg-primary/5 font-bold" : "border-border"}`}>
                <input type="radio" name="doc-type" checked={docType === type.key} onChange={() => setDocType(type.key)} />{type.label}
              </label>
            ))}
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <label className="space-y-1 text-xs font-bold">سبب إنشاء النسخة / التعديل<Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="مثال: تغيير لون الورد بطلب الزبون" /></label>
            <label className="space-y-1 text-xs font-bold">تفاصيل التركيب والتسليم المتفق عليها<Input value={installation} onChange={(event) => setInstallation(event.target.value)} placeholder="التركيب الساعة 2 ظهراً، الفك بعد منتصف الليل" /></label>
            {docType === "customer" ? <label className="space-y-1 text-xs font-bold lg:col-span-2">شروط الاتفاق (كل شرط في سطر)<Textarea rows={4} value={terms} onChange={(event) => setTerms(event.target.value)} /></label> : null}
          </div>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={options.grayscale} onChange={(event) => setOptions({ ...options, grayscale: event.target.checked })} />طباعة اقتصادية بالأبيض والأسود</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={options.compact} onChange={(event) => setOptions({ ...options, compact: event.target.checked })} />حجم مناسب للواتساب</label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void preview()}>{busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}معاينة PDF</Button>
            <Button type="button" disabled={Boolean(busy)} onClick={() => void create()}>{busy === "create" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}حفظ PDF كنسخة جديدة</Button>
          </div>
          <p className="text-xs text-muted-foreground">يُنشأ الملف على هذا الجهاز بدون أي خدمة خارجية، ويُحفظ في أرشيف الحجز مع بصمة تحقق، ولا يمكن استبداله لاحقاً.</p>
        </section>
      ) : null}

      {AGREEMENT_DOC_TYPES.map((type) => {
        const versions = data.agreements.filter((agreement) => agreement.docType === type.key);
        if (!versions.length) return null;
        return (
          <section key={type.key} className="space-y-2">
            <h3 className="text-sm font-bold">{type.label}</h3>
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
              {versions.map((agreement, index) => {
                const previous = versions[index + 1];
                const latestAwaiting = agreement.status === "awaiting_approval";
                return (
                  <li key={agreement.id} className="flex flex-wrap items-center gap-3 px-3 py-3">
                    <span className="grid h-10 w-12 flex-none place-items-center rounded-lg bg-muted font-bold tabular-nums" dir="ltr">V{String(agreement.versionNo).padStart(2, "0")}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusPill status={agreement.status} />
                        {index === 0 ? <span className="text-xs font-bold text-primary">النسخة الحالية</span> : null}
                        {agreement.versionNo === 1 ? <span className="text-xs text-muted-foreground">النسخة الأولى</span> : null}
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{agreement.createdByName ?? "—"} · <span dir="ltr" className="tabular-nums">{new Date(agreement.createdAt).toLocaleString("en-GB", { hour12: false })}</span>{agreement.reason ? ` · ${agreement.reason}` : ""}</p>
                      {agreement.approvedAt ? <p className="text-xs">اعتمدها <b>{agreement.signerName}</b> بحضور {agreement.approvedByName} · <span dir="ltr" className="tabular-nums">{new Date(agreement.approvedAt).toLocaleString("en-GB", { hour12: false })}</span></p> : null}
                      {agreement.fileChecksum ? <p className="text-[11px] text-muted-foreground">بصمة الملف <span dir="ltr" className="font-mono">{agreement.fileChecksum.slice(0, 12)}…</span>{agreement.fileSize ? ` · ${(agreement.fileSize / 1024).toFixed(0)} KB` : ""}</p> : <p className="text-xs font-bold text-destructive">لم يُحفظ ملف هذه النسخة بعد</p>}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {agreement.fileUrl ? <>
                        <Button type="button" size="sm" variant="outline" onClick={() => window.open(agreement.signedFileUrl ?? agreement.fileUrl!, "_blank", "noopener")}><Download className="h-4 w-4" />تنزيل</Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => window.open(agreement.signedFileUrl ?? agreement.fileUrl!, "_blank", "noopener")}><Printer className="h-4 w-4" />طباعة</Button>
                        {type.key === "customer" ? <Button type="button" size="sm" variant="outline" onClick={() => setShare(agreement)}><MessageCircle className="h-4 w-4" />إرسال للزبون</Button> : null}
                      </> : data.can.generate ? <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void regenerate(agreement)}>{busy === `file-${agreement.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}إنشاء الملف</Button> : null}
                      {previous ? <Button type="button" size="sm" variant="ghost" onClick={() => setCompare([previous, agreement])}><GitCompare className="h-4 w-4" />مقارنة</Button> : null}
                      {latestAwaiting && data.can.approve && agreement.fileUrl ? <Button type="button" size="sm" onClick={() => setApprove(agreement)}><PenLine className="h-4 w-4" />اعتماد الاتفاق</Button> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {!data.agreements.length ? <Notice>لا توجد ملفات لهذا الحجز بعد. أنشئ أول نسخة من الأعلى؛ تُحفظ كل نسخة كملف مستقل لا يتغير.</Notice> : null}

      <ApproveDialog agreement={approve} onClose={() => setApprove(null)} base={base} booking={booking} folder={folder} render={render} onDone={() => void refresh()} />
      <ShareDialog agreement={share} onClose={() => setShare(null)} booking={booking} fileFor={fileFor} />
      <CompareDialog pair={compare} onClose={() => setCompare(null)} base={base} />
      <PdfReadyDialog file={ready} onClose={() => setReady(null)} />
    </div>
  );
}

function StatusCard({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "ok" | "warn" }) {
  return <div className={`rounded-xl border px-3 py-2 ${tone === "ok" ? "border-status-success/40 bg-status-success/5" : tone === "warn" ? "border-status-warning/40 bg-status-warning/5" : "border-border bg-card"}`}><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-bold tabular-nums" dir="auto">{value}</p>{hint ? <p className="truncate text-xs text-muted-foreground">{hint}</p> : null}</div>;
}

function StatusPill({ status }: { status: string }) {
  const tone = status === "approved" ? "bg-status-success/15 text-status-success" : status === "awaiting_approval" ? "bg-status-warning/15 text-status-warning" : status === "superseded" ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${tone}`}>{AGREEMENT_STATUS_LABELS[status] ?? status}</span>;
}

function ApproveDialog({ agreement, onClose, base, booking, folder, render, onDone }: { agreement: Agreement | null; onClose: () => void; base: string; booking: BookingRef; folder: string; render: ReturnType<typeof useRenderer>; onDone: () => void }) {
  const { toast } = useToast();
  const [signer, setSigner] = useState("");
  const [signature, setSignature] = useState<File | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [step, setStep] = useState("");
  useEffect(() => { if (agreement) { setSigner(booking.customerName); setSignature(null); setConfirm(false); setStep(""); } }, [agreement, booking.customerName]);
  const run = useMutation({
    mutationFn: async () => {
      if (!agreement || !signature) throw new Error("التوقيع مطلوب");
      setStep("رفع التوقيع…");
      const signatureUrl = await uploadImage(signature, `${folder}/signatures`);
      setStep("تسجيل الاعتماد…");
      const approved = await adminFetch<{ agreement: Agreement }>(`${base}/agreements/${agreement.id}/approve`, { method: "POST", body: JSON.stringify({ signerName: signer, signatureUrl, confirm: true }) });
      // The signed copy is drawn from the same immutable snapshot, with the signature added.
      setStep("إنشاء النسخة الموقّعة…");
      const detail = await adminFetch<{ snapshot: AgreementSnapshot }>(`${base}/agreements/${agreement.id}`);
      const rendered = await render(detail.snapshot, agreement.versionNo, "approved", { grayscale: false, compact: true }, { imageUrl: signatureUrl, signerName: signer, approvedAt: approved.agreement.approvedAt ?? new Date().toISOString(), approvedByName: approved.agreement.approvedByName });
      const uploaded = await uploadTaskFile(pdfFile(rendered.bytes, rendered.fileName), { folder });
      await adminFetch(`${base}/agreements/${agreement.id}/signed-file`, { method: "POST", body: JSON.stringify({ fileUrl: uploaded.url, checksum: rendered.checksum }) });
      return rendered;
    },
    onSuccess: (rendered) => { toast({ title: "اعتُمد الاتفاق", description: `${rendered.fileName} محفوظ في الأرشيف` }); onDone(); onClose(); },
    onError: (error) => { toast({ title: "لم يكتمل الاعتماد", description: apiErrorMessage(error), variant: "destructive" }); setStep(""); onDone(); },
  });
  return (
    <Dialog open={Boolean(agreement)} onOpenChange={(next) => !next && !run.isPending && onClose()}>
      <DialogContent dir="rtl" className="max-h-[94dvh] w-[min(calc(100%-1rem),40rem)] overflow-y-auto">
        <DialogHeader className="text-right"><DialogTitle>موافقة الزبون واعتماد الاتفاق</DialogTitle><DialogDescription>النسخة V{String(agreement?.versionNo ?? 0).padStart(2, "0")} — يوقّع الزبون على هذا الجهاز. أي تعديل لاحق يحتاج نسخة وتوقيعاً جديدين.</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <label className="space-y-1 text-xs font-bold">اسم الزبون الموقّع<Input value={signer} onChange={(event) => setSigner(event.target.value)} /></label>
          <SignaturePad onConfirm={setSignature} disabled={run.isPending} />
          <label className="flex items-start gap-2 rounded-xl border border-border p-3 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />اطّلع الزبون على تفاصيل النسخة V{String(agreement?.versionNo ?? 0).padStart(2, "0")} (التصميم والقطع والمواصفات والمبالغ والشروط) ووافق عليها صراحة.</label>
          {step ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{step}</p> : null}
        </div>
        <DialogFooter className="flex-row-reverse gap-2 sm:justify-start">
          <Button type="button" disabled={!signer.trim() || !signature || !confirm || run.isPending} onClick={() => run.mutate()}><CheckCircle2 className="h-4 w-4" />اعتماد الاتفاق</Button>
          <Button type="button" variant="outline" disabled={run.isPending} onClick={onClose}>إلغاء</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ShareDialog({ agreement, onClose, booking, fileFor }: { agreement: Agreement | null; onClose: () => void; booking: BookingRef; fileFor: (agreement: Agreement) => Promise<File> }) {
  const { toast } = useToast();
  const message = whatsappMessage({ customerName: booking.customerName, bookingNumber: booking.number, eventDate: booking.eventDate });
  const [busy, setBusy] = useState(false);
  const canShareFiles = typeof navigator !== "undefined" && typeof navigator.canShare === "function";
  const shareFile = async () => {
    if (!agreement) return;
    setBusy(true);
    try {
      const file = await fileFor(agreement);
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: message, title: file.name });
      else toast({ title: "المشاركة المباشرة غير مدعومة هنا", description: "نزّل الملف ثم أرفقه في واتساب." });
    } catch (error) {
      if ((error as DOMException)?.name !== "AbortError") toast({ title: "تعذّرت المشاركة", description: apiErrorMessage(error), variant: "destructive" });
    } finally { setBusy(false); }
  };
  return (
    <Dialog open={Boolean(agreement)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl" className="w-[min(calc(100%-1rem),36rem)]">
        <DialogHeader className="text-right"><DialogTitle>إرسال تفاصيل الحجز للزبون</DialogTitle><DialogDescription>الملف نفسه يُرسل للزبون، فيفتحه دون الدخول لنظام AJN. الإرسال يحتاج إنترنت؛ إنشاء الملف لا يحتاج.</DialogDescription></DialogHeader>
        <Textarea readOnly rows={9} value={message} className="text-sm" />
        <div className="grid gap-2 sm:grid-cols-2">
          {canShareFiles ? <Button type="button" disabled={busy} onClick={() => void shareFile()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4" />}مشاركة ملف PDF</Button> : null}
          <Button type="button" variant="outline" onClick={() => { void navigator.clipboard.writeText(message).then(() => toast({ title: "نُسخت الرسالة" }), () => toast({ title: "تعذّر النسخ", variant: "destructive" })); }}><Copy className="h-4 w-4" />نسخ رسالة واتساب</Button>
          <Button type="button" variant="outline" onClick={async () => { if (!agreement) return; try { const file = await fileFor(agreement); downloadBytes(new Uint8Array(await file.arrayBuffer()), file.name); } catch (error) { toast({ title: "تعذّر التنزيل", description: apiErrorMessage(error), variant: "destructive" }); } }}><Download className="h-4 w-4" />تنزيل ملف PDF</Button>
          <Button type="button" variant="outline" onClick={() => window.open(whatsappLink(booking.phone, message), "_blank", "noopener")}><MessageCircle className="h-4 w-4" />فتح محادثة واتساب</Button>
        </div>
        <p className="text-xs text-muted-foreground">بعد فتح واتساب أرفق الملف المنزَّل ثم اضغط إرسال. لا يُسجَّل الملف كمُرسل تلقائياً لأن واتساب لا يؤكد ذلك للنظام.</p>
      </DialogContent>
    </Dialog>
  );
}

function CompareDialog({ pair, onClose, base }: { pair: [Agreement, Agreement] | null; onClose: () => void; base: string }) {
  const snapshots = useQuery({
    queryKey: ["booking-details", base, "compare", pair?.[0].id, pair?.[1].id],
    enabled: Boolean(pair),
    queryFn: async () => Promise.all(pair!.map((agreement) => adminFetch<{ snapshot: AgreementSnapshot }>(`${base}/agreements/${agreement.id}`).then((result) => result.snapshot))),
  });
  const diff = snapshots.data ? diffComponents(snapshots.data[0].components as unknown as ComponentSnapshot[], snapshots.data[1].components as unknown as ComponentSnapshot[]) : null;
  const before = snapshots.data?.[0].booking.finance;
  const after = snapshots.data?.[1].booking.finance;
  return (
    <Dialog open={Boolean(pair)} onOpenChange={(next) => !next && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92dvh] w-[min(calc(100%-1rem),44rem)] overflow-y-auto">
        <DialogHeader className="text-right"><DialogTitle>مقارنة V{String(pair?.[0].versionNo ?? 0).padStart(2, "0")} ← V{String(pair?.[1].versionNo ?? 0).padStart(2, "0")}</DialogTitle><DialogDescription>القطع المضافة والمحذوفة والمعدّلة بين النسختين.</DialogDescription></DialogHeader>
        {snapshots.isLoading ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />جارٍ التحميل…</div> : null}
        {snapshots.isError ? <Notice tone="danger">{apiErrorMessage(snapshots.error)}</Notice> : null}
        {diff ? (
          <div className="space-y-3 text-sm">
            {!diff.added.length && !diff.removed.length && !diff.modified.length ? <Notice tone="ok">لا توجد فروق في القطع بين النسختين.</Notice> : null}
            {diff.added.length ? <div><h4 className="mb-1 font-bold text-status-success">مضافة ({diff.added.length})</h4><ul className="space-y-1">{diff.added.map((item) => <li key={`a-${item.name}`} className="rounded-lg bg-status-success/10 px-3 py-1.5">+ {item.name} × {item.quantity}</li>)}</ul></div> : null}
            {diff.removed.length ? <div><h4 className="mb-1 font-bold text-destructive">محذوفة ({diff.removed.length})</h4><ul className="space-y-1">{diff.removed.map((item) => <li key={`r-${item.name}`} className="rounded-lg bg-destructive/10 px-3 py-1.5">− {item.name} × {item.quantity}</li>)}</ul></div> : null}
            {diff.modified.length ? <div><h4 className="mb-1 font-bold text-status-warning">معدّلة ({diff.modified.length})</h4><ul className="space-y-1">{diff.modified.map((item) => <li key={item.key} className="rounded-lg bg-status-warning/10 px-3 py-1.5"><b>{item.name}</b>: {item.changes.map((change) => `${change.field} ${change.from || "—"} ← ${change.to || "—"}`).join(" · ")}</li>)}</ul></div> : null}
            {before && after && before.finalPrice !== after.finalPrice ? <Notice tone="warn">السعر النهائي: {formatMoney(before.finalPrice)} ← {formatMoney(after.finalPrice)}</Notice> : null}
          </div>
        ) : null}
        <DialogFooter><Button type="button" variant="outline" onClick={onClose}>إغلاق</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
