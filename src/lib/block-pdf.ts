/**
 * Generic HTML-blocks → A4 PDF, entirely in the browser (works offline on the
 * local server). Each block is rasterised on its own with html2canvas — small
 * canvases phones can handle, Arabic shaped by the browser itself — and laid
 * out on A4 pages with pdf-lib, with page numbers. Blocks never split across
 * pages; long tables are passed as several blocks that each repeat the header.
 */

export const BLOCK_PDF_WIDTH_PX = 718; // A4 content width with 10 mm margins

export class BlankRasterError extends Error {}

type Html2PdfWorker = {
  set: (options: Record<string, unknown>) => Html2PdfWorker;
  from: (element: HTMLElement) => Html2PdfWorker;
  toCanvas: () => Html2PdfWorker;
  get: (key: string) => Promise<HTMLCanvasElement>;
};

function waitForImage(image: HTMLImageElement, timeoutMs: number) {
  if (image.complete && image.naturalWidth > 0) return Promise.resolve(true);
  if (image.complete) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const timer = window.setTimeout(() => resolve(false), timeoutMs);
    image.addEventListener("load", () => { window.clearTimeout(timer); resolve(true); }, { once: true });
    image.addEventListener("error", () => { window.clearTimeout(timer); resolve(false); }, { once: true });
  });
}

function looksBlank(canvas: HTMLCanvasElement) {
  if (!canvas.width || !canvas.height) return true;
  const probe = document.createElement("canvas");
  probe.width = 64;
  probe.height = Math.max(1, Math.round((canvas.height / canvas.width) * 64));
  const context = probe.getContext("2d");
  if (!context) return false;
  context.drawImage(canvas, 0, 0, probe.width, probe.height);
  const { data } = context.getImageData(0, 0, probe.width, probe.height);
  for (let index = 0; index < data.length; index += 4) if (data[index] + data[index + 1] + data[index + 2] < 540) return false;
  return true;
}

/** Economical black-and-white printing: the raster itself becomes grey. */
function toGrayscale(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let index = 0; index < data.length; index += 4) {
    const grey = Math.round(data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114);
    data[index] = grey; data[index + 1] = grey; data[index + 2] = grey;
  }
  context.putImageData(image, 0, 0);
}

function canvasJpeg(canvas: HTMLCanvasElement, quality: number) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then(resolve, reject) : reject(new Error("تعذر تجهيز صفحة من الملف"))), "image/jpeg", quality);
  });
}

export type BlockPdfOptions = {
  title: string;
  grayscale?: boolean;
  /** 0.6–0.92; lower keeps WhatsApp files small. */
  quality?: number;
  scale?: number;
  footerText?: string;
  onProgress?: (done: number, total: number) => void;
  /** Text shown where an image could not be loaded (never an empty frame). */
  missingImageText?: string;
};

/** Renders the blocks to PDF bytes. Throws BlankRasterError when the browser cannot rasterise. */
export async function renderBlocksPdf(blocks: string[], options: BlockPdfOptions): Promise<{ bytes: Uint8Array; pages: number }> {
  if (typeof window === "undefined") throw new Error("إنشاء الملف متاح من المتصفح فقط");
  const staging = document.createElement("div");
  staging.setAttribute("aria-hidden", "true");
  staging.style.cssText = `position:fixed;left:-20000px;top:0;width:${BLOCK_PDF_WIDTH_PX}px;pointer-events:none;background:#fff;`;
  for (const html of blocks) {
    const block = document.createElement("div");
    block.innerHTML = html;
    staging.appendChild(block);
  }
  document.body.appendChild(staging);
  try {
    const images = Array.from(staging.querySelectorAll<HTMLImageElement>("img"));
    const loaded = await Promise.all(images.map((image) => waitForImage(image, 25_000)));
    images.forEach((image, index) => {
      if (loaded[index]) return;
      if (image.hasAttribute("data-optional")) { image.remove(); return; }
      const notice = document.createElement("div");
      notice.textContent = options.missingImageText ?? "تعذر تحميل الصورة";
      notice.style.cssText = "padding:10px 4px;font-size:10px;color:#9a1b1b;text-align:center;border:1px dashed #d9b3b3;border-radius:6px";
      image.replaceWith(notice);
    });
    await (document.fonts?.ready?.catch(() => undefined) ?? Promise.resolve());
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

    const [{ PDFDocument, StandardFonts, rgb }, html2pdfModule, { preparePdfClone }] = await Promise.all([import("pdf-lib"), import("html2pdf.js"), import("@/lib/pdf")]);
    const factory = ((html2pdfModule as any).default ?? html2pdfModule) as () => Html2PdfWorker;
    if (typeof factory !== "function") throw new Error("مكتبة PDF غير جاهزة؛ أعد المحاولة");
    const pdf = await PDFDocument.create();
    pdf.setTitle(options.title);
    pdf.setCreator("AJN ERP");
    pdf.setProducer("AJN ERP");
    const pageSize: [number, number] = [595.28, 841.89];
    const margin = 28.35;
    const footer = 16;
    const gap = 8;
    const contentWidth = pageSize[0] - margin * 2;
    const contentHeight = pageSize[1] - margin * 2 - footer;
    let page = pdf.addPage(pageSize);
    let y = pageSize[1] - margin;
    let placed = 0;
    const quality = Math.min(0.92, Math.max(0.6, options.quality ?? 0.82));
    const elements = Array.from(staging.children) as HTMLElement[];
    for (const [index, element] of elements.entries()) {
      const canvas = await factory()
        .set({
          margin: 0,
          jsPDF: { unit: "mm", format: [190, 297], orientation: "portrait" },
          html2canvas: { scale: options.scale ?? 2, useCORS: true, allowTaint: false, backgroundColor: "#ffffff", logging: false, imageTimeout: 25_000, onclone: preparePdfClone },
        })
        .from(element)
        .toCanvas()
        .get("canvas");
      if (looksBlank(canvas)) throw new BlankRasterError("blank");
      if (options.grayscale) toGrayscale(canvas);
      const image = await pdf.embedJpg(await canvasJpeg(canvas, quality));
      let width = contentWidth;
      let height = (canvas.height / canvas.width) * contentWidth;
      if (height > contentHeight) {
        width *= contentHeight / height;
        height = contentHeight;
      }
      if (placed > 0 && y - height < margin + footer) {
        page = pdf.addPage(pageSize);
        y = pageSize[1] - margin;
        placed = 0;
      }
      page.drawImage(image, { x: (pageSize[0] - width) / 2, y: y - height, width, height });
      y -= height + gap;
      placed += 1;
      options.onProgress?.(index + 1, elements.length);
    }
    // Page numbers in Latin digits (the standard PDF font has no Arabic glyphs).
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const pages = pdf.getPages();
    pages.forEach((item, index) => {
      const label = `${index + 1} / ${pages.length}${options.footerText ? `   ·   ${options.footerText}` : ""}`;
      item.drawText(label, { x: pageSize[0] / 2 - font.widthOfTextAtSize(label, 8) / 2, y: margin / 2, size: 8, font, color: rgb(0.45, 0.45, 0.45) });
    });
    return { bytes: await pdf.save(), pages: pages.length };
  } finally {
    staging.remove();
  }
}

/** The same blocks as one printable A4 document (fallback when rasterising fails). */
export function blocksPrintHtml(blocks: string[], title: string) {
  const body = blocks.map((block) => `<div style="break-inside:avoid;page-break-inside:avoid;margin:0 0 8px">${block}</div>`).join("");
  const safeTitle = title.replace(/[<>&"]/g, "");
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${safeTitle}</title>
    <style>@page{size:A4;margin:10mm}html,body{margin:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style>
    </head><body><div style="width:${BLOCK_PDF_WIDTH_PX}px;margin:0 auto">${body}</div></body></html>`;
}

export async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function pdfFile(bytes: Uint8Array, fileName: string) {
  return new File([bytes as BlobPart], fileName, { type: "application/pdf" });
}

export function downloadBytes(bytes: Uint8Array, fileName: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
