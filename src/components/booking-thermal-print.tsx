import { useEffect, useMemo, useState } from "react";
import { Printer } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { bookingThermalLabelCss, printWhenImagesReadyScript } from "@/views/admin/print-helpers";

type BookingLike = {
  id?: number;
  number?: string | null;
  customerName?: string | null;
  phone?: string | null;
  eventDate?: string | null;
  raw?: unknown;
};

export type BookingThermalData = {
  bookingNumber: string;
  coupleName: string;
  eventDate: string;
  phone: string;
  bookingId?: number;
};

const text = (value: unknown) => typeof value === "string" ? value.trim() : value == null ? "" : String(value).trim();
const escapeHtml = (value: unknown) => text(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);

function storedValue(raw: any, keys: string[]) {
  const sources = [raw, raw?.bookingDetails, raw?.booking_details, raw?.customFields, raw?.custom_fields];
  for (const source of sources) for (const key of keys) if (text(source?.[key])) return text(source[key]);
  return "";
}

function eventDate(value: unknown) {
  const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]} / ${match[2]} / ${match[1]}` : text(value) || "غير محدد";
}

export function bookingThermalData(booking: BookingLike): BookingThermalData {
  const raw = booking.raw as any;
  const groom = storedValue(raw, ["groomName", "groom_name", "groom", "groomFullName", "husbandName"]);
  const bride = storedValue(raw, ["brideName", "bride_name", "bride", "brideFullName", "wifeName"]);
  const availableName = [groom, bride].filter(Boolean).join(" & ") || text(booking.customerName) || storedValue(raw, ["customerName", "customer_name", "name"]) || "غير مسجل";
  return {
    bookingId: booking.id,
    bookingNumber: text(booking.number) || storedValue(raw, ["trackingCode", "tracking_code", "invoiceNo", "invoice_no"]) || "غير مسجل",
    coupleName: availableName,
    eventDate: eventDate(booking.eventDate || storedValue(raw, ["eventDate", "event_date", "occasionDate", "occasion_date"])),
    phone: text(booking.phone) || storedValue(raw, ["phone", "primaryPhone", "primary_phone"]) || "غير مسجل",
  };
}

export function bookingThermalPrintHtml(data: BookingThermalData, paperSize: "58mm" | "80mm") {
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>ملصق ${escapeHtml(data.bookingNumber)}</title><style>${bookingThermalLabelCss(paperSize)}</style></head><body><main class="receipt booking-label" data-booking-id="${escapeHtml(data.bookingId)}"><header class="r-head"><div class="r-company">AJN</div><div class="label-title">ملصق الحجز</div></header><hr class="rule"><div class="kv"><span>رقم الفاتورة</span><b class="v booking-no num">${escapeHtml(data.bookingNumber)}</b></div><div class="kv"><span>اسم العرسان</span><b class="v couple">${escapeHtml(data.coupleName)}</b></div><div class="kv"><span>تاريخ المناسبة</span><b class="v event-date num">${escapeHtml(data.eventDate)}</b></div><div class="kv"><span>رقم الهاتف</span><b class="v phone num">${escapeHtml(data.phone)}</b></div><hr class="rule dashed"></main>${printWhenImagesReadyScript()}</body></html>`;
}

function ThermalPreview({ data, paperSize }: { data: BookingThermalData; paperSize: "58mm" | "80mm" }) {
  return <div className="mx-auto w-full rounded-md border border-black bg-white p-3 text-black shadow-sm" style={{ maxWidth: paperSize === "58mm" ? "58mm" : "80mm", fontFamily: "Cairo, Tahoma, Arial, sans-serif" }} dir="rtl"><div className="text-center"><b className="text-xl tracking-[0.12em]">AJN</b><p className="m-0 text-xs font-bold">ملصق الحجز</p></div><hr className="my-2 border-black" /><div className="space-y-2 text-xs font-bold"><div><span className="block text-[10px]">رقم الفاتورة</span><b dir="ltr" className="block text-right">{data.bookingNumber}</b></div><div><span className="block text-[10px]">اسم العرسان</span><b className="block text-sm leading-5">{data.coupleName}</b></div><div><span className="block text-[10px]">تاريخ المناسبة</span><b dir="ltr" className="block text-right">{data.eventDate}</b></div><div><span className="block text-[10px]">رقم الهاتف</span><b dir="ltr" className="block text-right">{data.phone}</b></div></div><hr className="my-2 border-dashed border-black" /></div>;
}

/** `open`/`onOpenChange` let a menu item open the dialog; `hideTrigger` then drops the button. */
export function BookingThermalPrintAction({ booking, size = "sm", variant = "outline", className, open: openProp, onOpenChange, hideTrigger = false }: { booking: BookingLike; size?: ButtonProps["size"]; variant?: ButtonProps["variant"]; className?: string; open?: boolean; onOpenChange?: (open: boolean) => void; hideTrigger?: boolean }) {
  const [localOpen, setLocalOpen] = useState(false);
  const open = openProp ?? localOpen;
  const setOpen = (next: boolean) => {
    setLocalOpen(next);
    onOpenChange?.(next);
  };
  const [paperSize, setPaperSize] = useState<"58mm" | "80mm">("58mm");
  const data = useMemo(() => bookingThermalData(booking), [booking]);
  const print = () => {
    const popup = window.open("", "_blank", "popup,width=420,height=620");
    if (!popup) { window.alert("تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى."); return; }
    popup.document.write(bookingThermalPrintHtml(data, paperSize));
    popup.document.close();
  };
  return <>{hideTrigger ? null : <Button type="button" size={size} variant={variant} className={className} onClick={() => setOpen(true)}><Printer className="h-4 w-4" /> طباعة ملصق</Button>}<Dialog open={open} onOpenChange={setOpen}><DialogContent dir="rtl" className="max-w-md"><DialogHeader><DialogTitle>معاينة طباعة الحجز</DialogTitle><DialogDescription>ملصق تعريفي فقط؛ لا يتضمن أسعاراً أو دفعات.</DialogDescription></DialogHeader><div className="flex justify-center gap-2" role="group" aria-label="مقاس ورق الطباعة"><Button type="button" size="sm" variant={paperSize === "58mm" ? "default" : "outline"} onClick={() => setPaperSize("58mm")}>58mm</Button><Button type="button" size="sm" variant={paperSize === "80mm" ? "default" : "outline"} onClick={() => setPaperSize("80mm")}>80mm</Button></div><div className="max-h-[52dvh] overflow-auto rounded-lg bg-muted/40 p-5"><ThermalPreview data={data} paperSize={paperSize} /></div><DialogFooter><Button type="button" variant="outline" onClick={() => setOpen(false)}>إلغاء</Button><Button type="button" onClick={print}><Printer className="h-4 w-4" /> طباعة</Button></DialogFooter></DialogContent></Dialog></>;
}

/** One product line of the booking, as printed on its sticker (no prices). */
export type BookingProductStickerLine = {
  productName: string;
  variantLabel?: string | null;
  color?: string | null;
  size?: string | null;
  quantity: number;
  customerNote?: string | null;
  kind?: string | null;
  barcode?: string | null;
  noteOnSticker?: boolean;
};

const stickerVariant = (line: BookingProductStickerLine) => text(line.variantLabel) || [text(line.color), text(line.size)].filter(Boolean).join(" / ");

/** Only the customer note can reach a sticker, and only when asked; the internal note never does. */
export function bookingProductStickerHtml(data: BookingThermalData, line: BookingProductStickerLine, paperSize: "58mm" | "80mm", options: { withNote: boolean }) {
  const variant = stickerVariant(line);
  const note = options.withNote ? text(line.customerNote) : "";
  const css = `${bookingThermalLabelCss(paperSize)}
    .product-label .product-name { font-size:1.3em; line-height:1.35; font-weight:900; overflow-wrap:anywhere; }
    .product-label .qty { font-size:1.15em; }
    .product-label .note { white-space:pre-wrap; border:1px solid #000; border-radius:4px; padding:4px 6px; font-weight:700; overflow-wrap:anywhere; }`;
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>ملصق ${escapeHtml(line.productName)}</title><style>${css}</style></head><body><main class="receipt booking-label product-label" data-booking-id="${escapeHtml(data.bookingId)}"><header class="r-head"><div class="r-company">AJN</div><div class="label-title">ملصق منتج الحجز</div></header><hr class="rule"><div class="kv"><span>المنتج</span><b class="v product-name">${escapeHtml(line.productName)}</b></div>${variant ? `<div class="kv"><span>اللون / القياس</span><b class="v">${escapeHtml(variant)}</b></div>` : ""}<div class="kv"><span>العدد</span><b class="v qty num">${escapeHtml(line.quantity)}</b></div>${line.barcode ? `<div class="kv"><span>الباركود</span><b class="v num" dir="ltr">${escapeHtml(line.barcode)}</b></div>` : ""}<hr class="rule dashed"><div class="kv"><span>رقم الفاتورة</span><b class="v booking-no num">${escapeHtml(data.bookingNumber)}</b></div><div class="kv"><span>اسم العرسان</span><b class="v">${escapeHtml(data.coupleName)}</b></div><div class="kv"><span>تاريخ المناسبة</span><b class="v event-date num">${escapeHtml(data.eventDate)}</b></div>${note ? `<hr class="rule dashed"><div class="kv"><span>ملاحظة</span><div class="v note">${escapeHtml(note)}</div></div>` : ""}</main>${printWhenImagesReadyScript()}</body></html>`;
}

/** Sticker of one product line: 58/80 mm, the customer note only when the user ticks it. */
export function BookingProductStickerDialog({ booking, line, onOpenChange }: { booking: BookingLike; line: BookingProductStickerLine | null; onOpenChange: (open: boolean) => void }) {
  const [paperSize, setPaperSize] = useState<"58mm" | "80mm">("58mm");
  const [withNote, setWithNote] = useState(false);
  // Each opened line starts from its own saved choice.
  useEffect(() => { setWithNote(Boolean(line?.noteOnSticker && text(line?.customerNote))); }, [line]);
  const data = useMemo(() => bookingThermalData(booking), [booking]);
  const hasNote = Boolean(text(line?.customerNote));
  const print = () => {
    if (!line) return;
    const popup = window.open("", "_blank", "popup,width=420,height=620");
    if (!popup) { window.alert("تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة ثم حاول مرة أخرى."); return; }
    popup.document.write(bookingProductStickerHtml(data, line, paperSize, { withNote }));
    popup.document.close();
  };
  const variant = line ? stickerVariant(line) : "";
  return <Dialog open={line !== null} onOpenChange={onOpenChange}><DialogContent dir="rtl" className="max-w-md"><DialogHeader><DialogTitle>طباعة استيكر المنتج</DialogTitle><DialogDescription>ملصق تعريفي للمنتج بلا أسعار. الملاحظة الداخلية لا تُطبع على الاستيكر.</DialogDescription></DialogHeader>
    <div className="flex justify-center gap-2" role="group" aria-label="مقاس ورق الطباعة"><Button type="button" size="sm" variant={paperSize === "58mm" ? "default" : "outline"} onClick={() => setPaperSize("58mm")}>58mm</Button><Button type="button" size="sm" variant={paperSize === "80mm" ? "default" : "outline"} onClick={() => setPaperSize("80mm")}>80mm</Button></div>
    <label className={`flex items-center gap-2 text-sm ${hasNote ? "" : "opacity-60"}`}><input type="checkbox" className="h-4 w-4 accent-current" checked={withNote && hasNote} disabled={!hasNote} onChange={(event) => setWithNote(event.target.checked)} />إظهار ملاحظة الزبون على الاستيكر{hasNote ? null : <span className="text-xs text-muted-foreground">(لا توجد ملاحظة للزبون)</span>}</label>
    <div className="max-h-[48dvh] overflow-auto rounded-lg bg-muted/40 p-5">{line ? <div className="mx-auto w-full rounded-md border border-black bg-white p-3 text-black shadow-sm" style={{ maxWidth: paperSize === "58mm" ? "58mm" : "80mm", fontFamily: "Cairo, Tahoma, Arial, sans-serif" }} dir="rtl"><div className="text-center"><b className="text-xl tracking-[0.12em]">AJN</b><p className="m-0 text-xs font-bold">ملصق منتج الحجز</p></div><hr className="my-2 border-black" /><div className="space-y-2 text-xs font-bold"><div><span className="block text-[10px]">المنتج</span><b className="block break-words text-sm leading-5">{line.productName}</b></div>{variant ? <div><span className="block text-[10px]">اللون / القياس</span><b className="block">{variant}</b></div> : null}<div><span className="block text-[10px]">العدد</span><b className="block tabular-nums">{line.quantity}</b></div><hr className="my-2 border-dashed border-black" /><div><span className="block text-[10px]">رقم الفاتورة</span><b dir="ltr" className="block text-right">{data.bookingNumber}</b></div><div><span className="block text-[10px]">اسم العرسان</span><b className="block leading-5">{data.coupleName}</b></div><div><span className="block text-[10px]">تاريخ المناسبة</span><b dir="ltr" className="block text-right">{data.eventDate}</b></div>{withNote && hasNote ? <><hr className="my-2 border-dashed border-black" /><div><span className="block text-[10px]">ملاحظة</span><p className="m-0 whitespace-pre-wrap break-words rounded border border-black px-1.5 py-1">{line.customerNote}</p></div></> : null}</div></div> : null}</div>
    <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button><Button type="button" onClick={print} disabled={!line}><Printer className="h-4 w-4" /> طباعة</Button></DialogFooter></DialogContent></Dialog>;
}
