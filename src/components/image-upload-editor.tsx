import { useMemo, useRef, useState } from "react";
import type * as React from "react";
import { Camera, Crop, Image as ImageIcon, Lock, Minus, Plus, RotateCcw, SlidersHorizontal, Unlock, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  dataUrlSize,
  dataUrlToFile,
  fileToDataUrl,
  formatBytes,
  inspectImageFile,
  processImageFile,
  type ImageMetadata,
  type ImageObjectFit,
  type ImageProcessOptions,
} from "@/lib/image-tools";
import { IMAGE_COMPRESSION_OPTIONS, SUPPORTED_IMAGE_INPUT_ACCEPT, outputByteTarget, type ImageCompressionMode } from "@/lib/image-upload-config";
import {
  ImageUploadError,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_LOGO_UPLOAD_BYTES,
  imageUploadFolder,
  uploadImageWithVariants,
  uploadProgressLabel,
  validateImageUpload,
  type ImageUploadProgress,
} from "@/lib/large-image-upload";
import type { ImageSettings } from "@/lib/public-settings";

export type ImageEditResult = {
  dataUrl: string;
  metadata: ImageMetadata;
};

type ImageKind = "product" | "product-preview-cutout" | "product-ready-made-preview" | "service" | "gallery" | "logo" | "avatar" | "attachment";

type Preset = {
  id: string;
  label: string;
  ratio: number | null;
  fit: ImageObjectFit;
  width?: number;
  height?: number;
};

const PRESETS: Preset[] = [
  { id: "square", label: "مربع 1:1", ratio: 1, fit: "cover" },
  { id: "wide", label: "أفقي 16:9", ratio: 16 / 9, fit: "cover" },
  { id: "portrait", label: "عمودي 4:5", ratio: 4 / 5, fit: "cover" },
  { id: "banner", label: "بانر 21:9", ratio: 21 / 9, fit: "cover" },
  { id: "logo", label: "لوغو object-contain", ratio: 2, fit: "contain" },
  { id: "product", label: "منتج square", ratio: 1, fit: "cover" },
  { id: "story", label: "ستوري 9:16", ratio: 9 / 16, fit: "cover" },
  { id: "custom", label: "مخصص", ratio: null, fit: "cover" },
];

const DEFAULT_PRESET: Record<ImageKind, string> = {
  product: "product",
  "product-preview-cutout": "custom",
  "product-ready-made-preview": "custom",
  service: "wide",
  gallery: "custom",
  logo: "logo",
  avatar: "square",
  attachment: "custom",
};

type EditorState = {
  width: number;
  height: number;
  objectFit: ImageObjectFit;
  lockRatio: boolean;
  zoom: number;
  offsetX: number;
  offsetY: number;
  preset: string;
};

type SourceInfo = ImageMetadata & {
  dataUrl: string;
  fileName: string;
};

type Props = {
  kind: ImageKind;
  label?: string;
  multiple?: boolean;
  accept?: string;
  allowVideo?: boolean;
  showCameraAction?: boolean;
  currentImage?: string | null;
  currentMetadata?: ImageMetadata | null;
  settings?: Partial<ImageSettings>;
  watermarkText?: string;
  onComplete: (results: ImageEditResult[]) => void | Promise<void>;
  onRemove?: () => void;
  onUploadStateChange?: (uploading: boolean) => void;
};

export function ImageUploadEditor({
  kind,
  label = "رفع صورة",
  multiple = false,
  accept = SUPPORTED_IMAGE_INPUT_ACCEPT,
  allowVideo = false,
  showCameraAction = false,
  currentImage,
  currentMetadata,
  settings,
  watermarkText,
  onComplete,
  onRemove,
  onUploadStateChange,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const [queue, setQueue] = useState<File[]>([]);
  const [source, setSource] = useState<SourceInfo | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [progress, setProgress] = useState(0);
  const [transfer, setTransfer] = useState<ImageUploadProgress | null>(null);
  const [error, setError] = useState("");
  const [compressionMode, setCompressionMode] = useState<ImageCompressionMode>("auto");
  const [processingStage, setProcessingStage] = useState("");
  const [closing, setClosing] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);

  const maxSize = maxSizeForKind(kind, settings);
  const maxUploadBytes = kind === "logo" ? MAX_LOGO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
  const isAvatar = kind === "avatar";

  const cropRatio = useMemo(() => {
    if (!editor?.width || !editor?.height) return "free";
    return `${editor.width}:${editor.height}`;
  }, [editor?.height, editor?.width]);

  async function receiveFiles(files: FileList | File[] | null) {
    const picked = Array.from(files ?? []);
    if (picked.length === 0) return;
    setError("");
    const oversized = picked.find((file) => file.size > maxUploadBytes);
    if (oversized) {
      setError("حجم الصورة أكبر من الحد المسموح (100 ميغابايت).");
      return;
    }
    const imageFiles = picked.filter((file) =>
      file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif|tiff?|svg)$/i.test(file.name),
    );
    const unsupported = picked.find((file) => !imageFiles.includes(file) && !(allowVideo && file.type.startsWith("video/")));
    if (unsupported) {
      setError(allowVideo ? "نوع الملف غير مدعوم. استخدم صورة WebP/PNG/JPG أو فيديو." : "نوع الملف غير مدعوم. استخدم صورة WebP/PNG/JPG فقط.");
      return;
    }

    const videos = allowVideo ? picked.filter((file) => file.type.startsWith("video/")) : [];
    if (videos.length > 0) {
      setProgress(20);
      const results: ImageEditResult[] = [];
      for (let index = 0; index < videos.length; index++) {
        const dataUrl = await fileToDataUrl(videos[index]);
        results.push({
          dataUrl,
          metadata: {
            originalSize: videos[index].size,
            originalType: videos[index].type,
            processedSize: videos[index].size,
            processedType: videos[index].type,
            objectFit: "cover",
            updatedAt: new Date().toISOString(),
          },
        });
        setProgress(Math.round(((index + 1) / videos.length) * 100));
      }
      onComplete(results);
      setTimeout(() => setProgress(0), 500);
    }

    const images = imageFiles;
    if (images.length === 0) return;
    try {
      await Promise.all(images.map((file) => validateImageUpload(file, maxUploadBytes)));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر التحقق من ملف الصورة.");
      return;
    }
    const nextQueue = multiple ? images : [images[0]];
    setQueue(nextQueue);
    await loadForEdit(nextQueue[0]);
  }

  async function loadForEdit(file: File) {
    try {
      setProgress(10);
      const info = await inspectImageFile(file);
      if (!info.width || !info.height) {
        throw new Error("الملف تالف أو غير صالح كشعار.");
      }
      const sourceInfo = { ...info, fileName: file.name };
      setSource(sourceInfo);
      setEditor(initialEditor(kind, sourceInfo, maxSize, settings));
      setClosing(false);
      setProgress(0);
    } catch {
      setProgress(0);
      setError("تعذر قراءة الصورة. جرّب صورة أخرى.");
    }
  }

  function setPreset(id: string) {
    if (!source) return;
    const preset = PRESETS.find((item) => item.id === id) ?? PRESETS[0];
    setEditor((state) => {
      const next = state ?? initialEditor(kind, source, maxSize, settings);
      const dims = dimensionsForPreset(preset, source, maxSize);
      return {
        ...next,
        ...dims,
        preset: id,
        objectFit: preset.fit,
        lockRatio: preset.ratio !== null,
        zoom: 1,
        offsetX: 0,
        offsetY: 0,
      };
    });
  }

  function changeWidth(width: number) {
    setEditor((state) => {
      if (!state) return state;
      const nextWidth = clampDimension(width);
      if (!state.lockRatio || state.height <= 0) return { ...state, width: nextWidth, preset: "custom" };
      const ratio = state.width / state.height || 1;
      return { ...state, width: nextWidth, height: clampDimension(Math.round(nextWidth / ratio)), preset: "custom" };
    });
  }

  function changeHeight(height: number) {
    setEditor((state) => {
      if (!state) return state;
      const nextHeight = clampDimension(height);
      if (!state.lockRatio || state.width <= 0) return { ...state, height: nextHeight, preset: "custom" };
      const ratio = state.width / state.height || 1;
      return { ...state, height: nextHeight, width: clampDimension(Math.round(nextHeight * ratio)), preset: "custom" };
    });
  }

  async function applyEdits() {
    if (!source || !editor || queue.length === 0) return;
    setError("");
    setProgress(15);
    setTransfer(null);
    setProcessingStage("جاري تجهيز الصورة وضغطها...");
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    onUploadStateChange?.(true);
    const results: ImageEditResult[] = [];
    try {
      for (let index = 0; index < queue.length; index++) {
        const file = queue[index];
        const inspected = index === 0 ? source : { ...(await inspectImageFile(file)), fileName: file.name };
        let dataUrl: string;
        try {
          dataUrl = await processImageFile(file, {
            ...processingOptions(editor, cropRatio, settings, watermarkText),
            compressionMode,
            maxBytes: outputByteTarget(kind),
            preserveTransparency: /png|webp|svg/i.test(file.type),
          });
        } catch {
          throw new ImageUploadError("تعذر ضغط الصورة");
        }
        let size: number;
        let edited: File;
        try {
          size = await dataUrlSize(dataUrl);
          edited = await dataUrlToFile(dataUrl, `${file.name.replace(/\.[^.]+$/, "")}-edited.${dataUrl.startsWith("data:image/png") ? "png" : "webp"}`);
          if (edited.size <= 0) throw new Error("empty image file");
        } catch {
          throw new ImageUploadError("تعذر إنشاء ملف الصورة");
        }
        setProcessingStage("جاري رفع النسخة المحسّنة...");
        let stored: Awaited<ReturnType<typeof uploadImageWithVariants>>;
        try {
          stored = await uploadImageWithVariants(edited, {
            folder: imageUploadFolder(kind),
            maxBytes: outputByteTarget(kind),
            outputMaxBytes: outputByteTarget(kind),
            maxSize: Math.max(editor.width, editor.height),
            compressionMode,
            preserveTransparency: /png|webp/i.test(edited.type),
            signal: controller.signal,
            onProgress: setTransfer,
          });
        } catch (cause) {
          if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
          // Show the real reason (the server's answer or the connection message), not one fixed line.
          if (cause instanceof ImageUploadError) throw cause;
          console.error("Image upload failed", cause);
          throw new ImageUploadError("تعذر رفع الصورة");
        }
        const displayValue = size > outputByteTarget(kind) ? stored.largeUrl : dataUrl;
        results.push({
          dataUrl: displayValue,
          metadata: {
            originalWidth: inspected.originalWidth,
            originalHeight: inspected.originalHeight,
            originalSize: inspected.originalSize,
            originalType: inspected.originalType,
            width: editor.width,
            height: editor.height,
            processedSize: size,
            processedType: displayValue.match(/^data:([^;,]+)/)?.[1] ?? edited.type ?? "image/webp",
            compressionMode,
            animationFlattened: inspected.animationFlattened,
            cropRatio,
            objectFit: editor.objectFit,
            cropZoom: editor.zoom,
            cropOffsetX: editor.offsetX,
            cropOffsetY: editor.offsetY,
            preset: editor.preset,
            ...stored,
            updatedAt: new Date().toISOString(),
          },
        });
        setProgress(Math.round(((index + 1) / queue.length) * 100));
      }
      try {
        await onComplete(results);
      } catch {
        // Do not replace a working server-backed image when settings persistence fails.
        throw new ImageUploadError("تعذر حفظ الصورة في الإعدادات");
      }
    } catch (cause) {
      setProgress(0);
      setTransfer(null);
      setProcessingStage("");
      if (cause instanceof DOMException && cause.name === "AbortError") setError("تم إلغاء رفع الصورة. يمكنك إعادة المحاولة دون فقدان التقدم.");
      else setError(cause instanceof ImageUploadError ? cause.message : "تعذر رفع الصورة. حاول مرة أخرى.");
      return;
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      onUploadStateChange?.(false);
    }
    setClosing(true);
    setTimeout(() => {
      closeEditor(false);
      setProgress(0);
      setProcessingStage("");
      setClosing(false);
    }, 180);
  }

  function reset() {
    if (!source) return;
    setEditor(initialEditor(kind, source, maxSize, settings));
  }

  function pointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!editor || editor.objectFit !== "cover") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, ox: editor.offsetX, oy: editor.offsetY };
  }

  function pointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || !editor || editor.objectFit !== "cover") return;
    const rect = previewRef.current?.getBoundingClientRect();
    const scaleX = editor.width / Math.max(1, rect?.width ?? editor.width);
    const scaleY = editor.height / Math.max(1, rect?.height ?? editor.height);
    setEditor({
      ...editor,
      offsetX: Math.round(drag.ox + (event.clientX - drag.x) * scaleX),
      offsetY: Math.round(drag.oy + (event.clientY - drag.y) * scaleY),
    });
  }

  function pointerUp() {
    dragRef.current = null;
  }

  function closeEditor(confirmIfDirty = true) {
    if (confirmIfDirty && source && !window.confirm("إغلاق نافذة الصورة؟ سيتم تجاهل التعديلات غير المحفوظة.")) return;
    uploadAbortRef.current?.abort();
    if (source?.dataUrl.startsWith("blob:")) URL.revokeObjectURL(source.dataUrl);
    setQueue([]);
    setSource(null);
    setEditor(null);
    setClosing(false);
  }

  const previewStyle = editor
    ? ({ aspectRatio: `${editor.width} / ${editor.height}` } as React.CSSProperties)
    : undefined;

  return (
    <div className="space-y-3">
      {currentImage && !source && (
        <div className="rounded-xl border border-border/30 bg-background/40 p-3">
          <div className="flex items-start gap-3">
            <div className={`h-20 w-24 overflow-hidden border border-border/30 bg-card ${isAvatar ? "rounded-full" : "rounded-lg"}`}>
              <img
                src={currentImage}
                alt=""
                className="h-full w-full"
                style={{ objectFit: currentMetadata?.objectFit ?? (kind === "logo" ? "contain" : "cover") }}
              />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">الصورة الحالية</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {currentMetadata?.width && currentMetadata?.height ? `${currentMetadata.width} × ${currentMetadata.height}` : "بدون بيانات أبعاد محفوظة"}
                {currentMetadata?.objectFit ? ` · ${currentMetadata.objectFit}` : ""}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="ghost" type="button" onClick={() => inputRef.current?.click()} className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs text-primary hover:bg-primary/20">
                  استبدال الصورة
                </Button>
                {onRemove && (
                  <Button variant="ghost" type="button" onClick={onRemove} className="rounded-lg border border-status-danger/25 bg-status-danger/10 px-3 py-1.5 text-xs text-status-danger hover:bg-status-danger/20">
                    حذف
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <label
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void receiveFiles(event.dataTransfer.files);
        }}
        className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border/40 bg-background/40 px-4 py-5 text-sm text-foreground hover:border-primary/50"
      >
        <Upload className="h-4 w-4 text-primary" />
        {label}
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          onChange={(event) => void receiveFiles(event.target.files)}
          className="hidden"
        />
      </label>

      {showCameraAction ? (
        <>
          <Button variant="ghost"
            type="button"
            onClick={() => cameraInputRef.current?.click()}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border/40 bg-background/55 px-4 py-3 text-sm text-foreground hover:border-primary/50"
          >
            <Camera className="h-4 w-4 text-primary" /> التقاط صورة بالكاميرا
          </Button>
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(event) => void receiveFiles(event.target.files)}
            className="hidden"
          />
        </>
      ) : null}

      {error && <p className="rounded-lg border border-status-danger/20 bg-status-danger/10 px-3 py-2 text-xs text-status-danger">{error}</p>}

      {error && source && queue.length > 0 && (
        <Button type="button" size="sm" variant="outline" onClick={() => void applyEdits()}><RotateCcw className="ml-1 h-3.5 w-3.5" />إعادة المحاولة</Button>
      )}

      {processingStage && <p className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-primary" aria-live="polite">{processingStage}</p>}

      {progress > 0 && (
        <div className="h-2 overflow-hidden rounded-full border border-border/20 bg-background">
          <div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${progress}%` }} />
        </div>
      )}

      {transfer && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs" aria-live="polite">
          <div className="mb-2 flex items-center justify-between gap-3"><span className="font-medium text-foreground">{transfer.phase === "original" ? "رفع الصورة الأصلية" : transfer.phase === "optimizing" ? "إنشاء النسخ المحسنة" : "اكتمل الرفع"}</span><span className="text-primary">{transfer.percent}%</span></div>
          <div className="h-1.5 overflow-hidden rounded-full bg-primary/15"><div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${transfer.percent}%` }} /></div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-muted-foreground"><span>{uploadProgressLabel(transfer)}</span>{uploadAbortRef.current && transfer.phase !== "complete" ? <Button type="button" size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => uploadAbortRef.current?.abort()}><X className="ml-1 h-3.5 w-3.5" />إلغاء الرفع</Button> : null}</div>
        </div>
      )}

      {source && editor && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center overflow-hidden bg-black/70 p-3 backdrop-blur-sm sm:p-5"
          dir="rtl"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeEditor(true);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="تعديل الصورة"
            onMouseDown={(event) => event.stopPropagation()}
            className={`flex max-h-[92dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border/40 bg-card shadow-2xl transition-all duration-200 ${closing ? "scale-[0.98] opacity-0" : "scale-100 opacity-100"}`}
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/30 bg-background/55 px-4 py-3 sm:px-5">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-foreground sm:text-base">تعديل الصورة</h3>
                <p className="truncate text-[11px] text-muted-foreground">{source.fileName} · {queue.length > 1 ? `${queue.length} صور` : "صورة واحدة"}</p>
              </div>
              <Button size="iconSm" variant="ghost"
                type="button"
                onClick={() => closeEditor(true)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border/35 bg-card text-muted-foreground transition-colors hover:border-status-danger/35 hover:bg-status-danger/10 hover:text-status-danger"
                aria-label="إغلاق"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-5">
              <div className="grid min-w-0 grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
                <div className="min-w-0 space-y-4">
                  <div className="rounded-2xl border border-border/25 bg-background/45 p-3 sm:p-4">
                    <div
                      ref={previewRef}
                      onPointerDown={pointerDown}
                      onPointerMove={pointerMove}
                      onPointerUp={pointerUp}
                      onPointerCancel={pointerUp}
                      className={`relative mx-auto w-full max-w-3xl overflow-hidden border border-primary/35 bg-card shadow-inner transition-shadow hover:shadow-primary/10 ${isAvatar ? "rounded-full" : "rounded-xl"} ${editor.objectFit === "cover" ? "cursor-move touch-none" : ""}`}
                      style={previewStyle}
                    >
                      <img
                        src={source.dataUrl}
                        alt=""
                        draggable={false}
                        className="h-full w-full select-none"
                        style={{
                          objectFit: editor.objectFit,
                          transform: editor.objectFit === "cover" ? `translate(${editor.offsetX / 12}px, ${editor.offsetY / 12}px) scale(${editor.zoom})` : undefined,
                          transition: dragRef.current ? "none" : "transform 120ms ease",
                          willChange: editor.objectFit === "cover" ? "transform" : undefined,
                        }}
                      />
                      <div className={`pointer-events-none absolute inset-3 border border-white/55 shadow-[0_0_0_999px_rgba(0,0,0,0.08)] ${isAvatar ? "rounded-full" : "rounded-lg"}`} />
                      <span className="absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-lg bg-black/60 px-2.5 py-1 text-[11px] text-white backdrop-blur-sm">
                        <Crop className="h-3 w-3" /> {editor.width}×{editor.height}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-[11px] text-muted-foreground sm:grid-cols-3">
                    <Info label="الأبعاد الأصلية" value={`${source.originalWidth ?? 0}×${source.originalHeight ?? 0}`} />
                    <Info label="حجم الملف" value={formatBytes(source.originalSize)} />
                    <Info label="الصيغة" value={source.originalType?.replace("image/", "").toUpperCase() || "IMAGE"} />
                    <Info label="أبعاد الإخراج" value={`${editor.width}×${editor.height}`} />
                    <Info label="صيغة الإخراج" value={/png|webp|svg/i.test(source.originalType ?? "") ? "WebP / PNG" : "WebP / JPEG"} />
                    <Info label="حد الحجم الناتج" value={`≤ ${formatBytes(outputByteTarget(kind))}`} />
                    <Info label="جودة الإخراج" value={IMAGE_COMPRESSION_OPTIONS.find((option) => option.value === compressionMode)?.label ?? "تلقائي"} />
                  </div>
                </div>

                <div className="min-w-0 space-y-4">
                  <Panel title="جودة الصورة وحجمها">
                    <label className="block text-xs text-muted-foreground" htmlFor="image-compression-mode">اختر الجودة المطلوبة</label>
                    <select id="image-compression-mode" value={compressionMode} onChange={(event) => setCompressionMode(event.target.value as ImageCompressionMode)} className="mt-2 h-10 w-full rounded-lg border border-border/35 bg-card px-3 text-sm text-foreground">
                      {IMAGE_COMPRESSION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <p className="mt-2 text-[11px] leading-5 text-muted-foreground">يحافظ PNG/WebP الشفاف على الشفافية. تُحوّل صور GIF إلى لقطة ثابتة، ولا تُرفع الصورة الأصلية غير المضغوطة.</p>
                  </Panel>
                  <Panel title="الأبعاد الجاهزة">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-2">
                      {PRESETS.map((preset) => (
                        <Button variant="ghost"
                          key={preset.id}
                          type="button"
                          onClick={() => setPreset(preset.id)}
                          className={`min-h-[78px] rounded-xl border px-2 py-2 text-center text-[11px] transition-colors ${
                            editor.preset === preset.id
                              ? "border-primary bg-primary/10 text-primary shadow-[0_0_0_1px_rgba(201,168,76,0.18)]"
                              : "border-border/35 bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground"
                          }`}
                        >
                          <PresetIcon preset={preset} active={editor.preset === preset.id} />
                          <span className="mt-1 block leading-4">{preset.label}</span>
                        </Button>
                      ))}
                    </div>
                  </Panel>

                  <Panel title="القياسات">
                    <div className="space-y-3">
                      <Stepper label="العرض" value={editor.width} min={96} max={3200} onChange={changeWidth} />
                      <Stepper label="الارتفاع" value={editor.height} min={96} max={3200} onChange={changeHeight} />
                      <Button variant="ghost"
                        type="button"
                        onClick={() => setEditor({ ...editor, lockRatio: !editor.lockRatio })}
                        className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-lg border border-border/35 bg-card px-3 py-2 text-xs text-foreground transition-colors hover:border-primary/40"
                      >
                        {editor.lockRatio ? <Lock className="h-3.5 w-3.5 text-primary" /> : <Unlock className="h-3.5 w-3.5 text-muted-foreground" />}
                        {editor.lockRatio ? "النسبة مقفلة" : "قفل النسبة"}
                      </Button>
                    </div>
                  </Panel>

                  <Panel title="طريقة العرض">
                    <div className="grid grid-cols-3 gap-1.5">
                      {(["cover", "contain", "fill"] as ImageObjectFit[]).map((fit) => (
                        <Button variant="ghost"
                          type="button"
                          key={fit}
                          onClick={() => setEditor({ ...editor, objectFit: fit, zoom: fit === "cover" ? editor.zoom : 1 })}
                          className={`min-h-10 rounded-lg border px-2 py-2 text-[11px] transition-colors ${
                            editor.objectFit === fit
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border/35 bg-card text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {fit}
                        </Button>
                      ))}
                    </div>
                    <p className="mt-2 text-[11px] leading-5 text-muted-foreground">
                      cover يملأ الإطار، contain يحافظ على الصورة كاملة، fill يمددها داخل القياس.
                    </p>
                  </Panel>

                  {editor.objectFit === "cover" && (
                    <Panel title="القص والتحريك">
                      <div className="space-y-2">
                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                          <SlidersHorizontal className="h-3.5 w-3.5" /> التقريب: {editor.zoom.toFixed(2)}x
                        </label>
                        <input
                          type="range"
                          min={1}
                          max={3}
                          step={0.05}
                          value={editor.zoom}
                          onChange={(event) => setEditor({ ...editor, zoom: Number(event.target.value) })}
                          className="w-full accent-primary"
                        />
                      </div>
                    </Panel>
                  )}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t border-border/30 bg-background/60 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-5">
              {transfer || error ? <div className="w-full rounded-lg bg-muted/50 px-3 py-2 text-xs" aria-live="polite"><div className="flex items-center justify-between gap-2"><span className={error ? "text-destructive" : "text-muted-foreground"}>{error || (transfer ? uploadProgressLabel(transfer) : "")}</span>{uploadAbortRef.current && !error ? <Button type="button" size="sm" variant="ghost" className="h-7 text-destructive" onClick={() => uploadAbortRef.current?.abort()}><X className="ml-1 h-3.5 w-3.5" />إلغاء</Button> : error ? <Button type="button" size="sm" variant="ghost" onClick={() => void applyEdits()}><RotateCcw className="ml-1 h-3.5 w-3.5" />إعادة المحاولة</Button> : null}</div>{transfer ? <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-primary/15"><div className="h-full bg-primary transition-[width] duration-300" style={{ width: `${transfer.percent}%` }} /></div> : null}</div> : null}
              <p className="text-[11px] text-muted-foreground">اسحب الصورة داخل الإطار ثم احفظ النتيجة.</p>
              <div className="flex gap-2">
                <Button variant="ghost" type="button" onClick={reset} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border/35 bg-card px-3 py-2 text-xs text-foreground hover:border-primary/40">
                  <RotateCcw className="h-3.5 w-3.5" /> Reset
                </Button>
                <Button type="button" onClick={() => void applyEdits()} className="min-h-10 flex-1 gap-2 sm:flex-none">
                  <ImageIcon className="h-4 w-4" /> حفظ الصورة
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border/25 bg-card px-3 py-2">
      <p>{label}</p>
      <p className="mt-1 truncate font-medium text-foreground">{value}</p>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border/25 bg-background/45 p-3">
      <h4 className="mb-2 text-xs font-medium text-foreground">{title}</h4>
      {children}
    </section>
  );
}

function PresetIcon({ preset, active }: { preset: Preset; active: boolean }) {
  const ratio = preset.ratio ?? 1.35;
  const width = ratio >= 1 ? 34 : Math.max(18, Math.round(34 * ratio));
  const height = ratio >= 1 ? Math.max(14, Math.round(34 / ratio)) : 34;
  return (
    <span className={`mx-auto flex h-9 w-12 items-center justify-center rounded-lg border ${active ? "border-primary/60 bg-primary/10" : "border-border/35 bg-background/60"}`}>
      <span
        className={`block rounded-sm border ${active ? "border-primary bg-primary/20" : "border-muted-foreground/40 bg-muted-foreground/10"}`}
        style={{ width, height }}
      />
    </span>
  );
}

function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }) {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <label className="text-xs text-muted-foreground">{label}</label>
        <div className="flex items-center gap-1">
          <Button size="iconSm" variant="ghost" type="button" onClick={() => onChange(value - 32)} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/30 text-muted-foreground hover:text-foreground" aria-label={`تقليل ${label}`}>
            <Minus className="h-3 w-3" />
          </Button>
          <span title={`${label}: ${value}px`} className="w-20 rounded-md border border-border/30 bg-card px-2 py-1.5 text-center text-xs text-foreground">{value}px</span>
          <Button size="iconSm" variant="ghost" type="button" onClick={() => onChange(value + 32)} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border/30 text-muted-foreground hover:text-foreground" aria-label={`زيادة ${label}`}>
            <Plus className="h-3 w-3" />
          </Button>
        </div>
      </div>
      <input type="range" min={min} max={max} step={16} value={value} onChange={(event) => onChange(Number(event.target.value))} className="w-full accent-primary" />
    </div>
  );
}

function maxSizeForKind(kind: ImageKind, settings?: Partial<ImageSettings>): number {
  if (kind === "product") return Number(settings?.productMaxSize ?? 1600);
  if (kind === "service") return Number(settings?.serviceMaxSize ?? 1600);
  if (kind === "gallery") return Number(settings?.galleryMaxSize ?? 1800);
  if (kind === "logo") return Number(settings?.logoMaxSize ?? 600);
  if (kind === "avatar") return 512;
  return 1600;
}

function initialEditor(kind: ImageKind, source: ImageMetadata, maxSize: number, settings?: Partial<ImageSettings>): EditorState {
  const configuredPreset = settings?.cropRatio && settings.cropRatio !== "free"
    ? presetFromRatio(settings.cropRatio)
    : DEFAULT_PRESET[kind];
  const defaultPreset = kind === "gallery" || kind === "attachment" ? configuredPreset : DEFAULT_PRESET[kind];
  const preset = PRESETS.find((item) => item.id === defaultPreset) ?? PRESETS[0];
  const dims = dimensionsForPreset(preset, source, maxSize);
  return {
    width: dims.width,
    height: dims.height,
    objectFit: kind === "logo" ? "contain" : preset.fit,
    lockRatio: preset.ratio !== null,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    preset: preset.id,
  };
}

function presetFromRatio(ratio: string): string {
  if (ratio === "1:1") return "square";
  if (ratio === "16:9") return "wide";
  if (ratio === "4:5") return "portrait";
  if (ratio === "21:9") return "banner";
  if (ratio === "9:16") return "story";
  return "custom";
}

function dimensionsForPreset(preset: Preset, source: ImageMetadata, maxSize: number) {
  const sourceWidth = Number(source.originalWidth || source.width || maxSize);
  const sourceHeight = Number(source.originalHeight || source.height || maxSize);
  const safeMax = clampDimension(maxSize || 1600, 96, 3200);
  if (preset.id === "custom" || !preset.ratio) {
    const scale = Math.min(1, safeMax / Math.max(sourceWidth, sourceHeight));
    return {
      width: clampDimension(Math.round(sourceWidth * scale)),
      height: clampDimension(Math.round(sourceHeight * scale)),
    };
  }
  if (preset.id === "logo") {
    return { width: clampDimension(safeMax), height: clampDimension(Math.round(safeMax / 2)) };
  }
  if (preset.ratio >= 1) {
    return { width: clampDimension(safeMax), height: clampDimension(Math.round(safeMax / preset.ratio)) };
  }
  return { width: clampDimension(Math.round(safeMax * preset.ratio)), height: clampDimension(safeMax) };
}

function processingOptions(
  editor: EditorState,
  cropRatio: string,
  settings?: Partial<ImageSettings>,
  watermarkText?: string,
): ImageProcessOptions {
  return {
    ...(settings ?? {}),
    targetWidth: editor.width,
    targetHeight: editor.height,
    objectFit: editor.objectFit,
    cropZoom: editor.zoom,
    cropOffsetX: editor.offsetX,
    cropOffsetY: editor.offsetY,
    cropRatio,
    maxSize: Math.max(editor.width, editor.height),
    watermarkText,
  };
}

function clampDimension(value: number, min = 96, max = 3200): number {
  const safe = Number.isFinite(value) ? value : min;
  return Math.max(min, Math.min(max, Math.round(safe)));
}
