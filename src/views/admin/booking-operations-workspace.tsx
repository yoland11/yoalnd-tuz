import { lazy,Suspense,useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { EmployeeAvatar } from "@/components/employee-avatar";
import { IssueWorkOrderButton } from "@/components/work-commands/create-order-dialog";
import { KoshaEquipmentImport } from "./kosha-equipment-import";
import { BookingResourceWindowPanel } from "./booking-resource-window-panel";
import { BookingConflictReportPanel } from "./booking-conflict-report-panel";
import { useWarehouseOptions } from "@/components/warehouse-select";
import { BookingAttendancePanel } from "@/components/booking-attendance-panel";
import { QuantityBookingAssetDialog, type QuantityBookingTarget } from "./quantity-booking-asset-dialog";
import { BookingReadinessPanel, BookingReadinessStatus, type ReadinessDisplay } from "@/components/booking-readiness-panel";
import { BookingLoadingPanel } from "@/components/booking-loading-panel";
import { BookingProfitabilityPanel } from "@/components/booking-profitability-panel";
import { LayoutList as ComponentsTabIcon, Palette as DesignTabIcon, FileSignature as AgreementsTabIcon, ImageUp as ExecutionTabIcon } from "lucide-react";
import { ComponentsTab } from "@/components/booking-details/components-tab";
import { DesignTab } from "@/components/booking-details/design-tab";
import { AgreementsTab } from "@/components/booking-details/agreements-tab";
import { ExecutionTab } from "@/components/booking-details/execution-tab";
import type { BookingRef } from "@/components/booking-details/shared";
import { PhotographyProductionPanel } from "./photography-production-shared";
import { EmployeeSelect } from "@/components/employee-select";
import { BookingTransportPlanEditor } from "@/components/booking-transport-plan-editor";
import { TransportReceiptDialog, type TransportReceiptReference } from "@/components/transport-receipt-dialog";
import type { TransportPlanView } from "@/lib/booking-transport-plan";
import { servicesWithTransport } from "@/lib/booking-transport";
const BookingPreparationDetail=lazy(()=>import("./preparation").then(module=>({default:module.PreparationDetail})));
import { employeeMatchesSearch } from "@/lib/employee-identity";
import { bookingStockShortageMessage } from "@/lib/booking-stock-shortage-message";
import { bookingTotalWithProductCharge, workspaceProductLineAmount } from "@/lib/booking-workspace-pricing";
import {
  AlertTriangle,
  ArchiveRestore,
  Banknote,
  Camera,
  Barcode,
  Building2,
  Boxes,
  CalendarDays,
  Check,
  CheckCircle2,
  ExternalLink,
  ChevronDown,
  ChevronLeft,
  CircleDollarSign,
  ClipboardCheck,
  Clock3,
  FileText,
  Gauge,
  History,
  Landmark,
  ListChecks,
  Loader2,
  MapPin,
  MoreHorizontal,
  MessageCircle,
  PackageCheck,
  PackageOpen,
  PackagePlus,
  Copy,
  Link2,
  StickyNote,
  Pencil,
  Percent,
  Plus,
  ImageOff,
  Printer,
  QrCode,
  Receipt,
  ReceiptText,
  RotateCcw,
  Search,
  ShieldAlert,
  ShoppingBag,
  Sparkles,
  Tag,
  TriangleAlert,
  Trash2,
  Truck,
  UserRound,
  Users,
  Warehouse,
  CalendarClock,
  Wrench,
  Crown,
  Speaker,
  Flower2,
  Gift,
  GraduationCap,
  MonitorPlay,
  PartyPopper,
  Phone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LinkedEquipmentRentals } from "@/components/equipment-rental-panels";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, AjNApiError, apiErrorMessage, compressImageFile, fetchAdminMe, formatCurrency, hasPerm } from "./_lib";
import { printStandaloneDocument } from "@/lib/pdf";

type TransportValue = { mode: "ajn" | "customer" | null; fee: number; vehicleId: number | null; driverId: number | null; note: string | null; inTotal?: boolean };
type DispatchVehicle = { id: number; name: string; plateNumber?: string | null };
type GroupAttendee = { id: string; name: string; phone: string | null; amount: number; note: string | null; receiptNo: string; collected?: boolean; financialTxId?: number | null; postedAt?: string | null; createdByName?: string; createdAt: string };
import { BookingProductStickerDialog, BookingThermalPrintAction } from "@/components/booking-thermal-print";
import { ImageGroup } from "@/components/booking-details/shared";
import { useBookingThermalReceiptPrint } from "@/components/booking-thermal-receipt";
import { AccountSummaryCard, PAYMENT_STATUS_LABELS, effectivePaymentStatus } from "./payment-collection";
import { CustomerFinancialSummary } from "./customer-financial-summary";
import { BookingGroupPhotos } from "@/components/booking-group-photos";
import { BookingKoshaPhoto } from "@/components/booking-kosha-photo";
import { BookingReferencePhotos } from "@/components/booking-reference-photos";
import { BookingShareDialog } from "@/components/booking-share-dialog";
import { bookingSharePhotos } from "@/lib/booking-share";
import { bookingWorkspacePhotos } from "@/lib/booking-workspace-photos";
import { BookingEventTypeBadge } from "@/components/booking-event-type";
import { bookingGraduationHref, normalizeBookingEventType, readBookingEventType } from "@/lib/booking-event-types";
import type { BookedKoshaPhoto } from "@/lib/booking-kosha-photo";
import "./booking-operations-workspace.css";

export type BookingOperationsBooking = {
  source: "service" | "kosha";
  id: number;
  number: string;
  customerId?: number | null;
  customerName: string;
  phone: string;
  eventDate: string;
  eventTime: string;
  eventType?: unknown;
  hall: string;
  status: string;
  total: number;
  paid: number;
  remaining: number;
  paymentStatus: string;
  services: Array<{ type: string; status: string; amount?: number; notes?: string }>;
  notes?: string;
  raw: any;
};

type OverviewData = {
  bookedKosha?: BookedKoshaPhoto | null;
  readiness: number;
  bookingStage: string;
  warehouseStage: string;
  warehouseHistory: Array<{ stage: string; employeeName: string; at: string; scannedCode?: string | null; note?: string | null }>;
  counts: { products: number; assets: number; tasks: number; completedTasks: number; documents: number; alerts: number };
  readinessParts: Record<string, number>;
  alerts: Array<{ type: string; severity: "high" | "medium" | "low"; title: string; tab: string }>;
  recentActivity: TimelineRow[];
};

/** One products-tab line: a store product (stock) or a manual line (no stock, «إضافة يدوية»). */
type ProductLine = {
  id: number;
  lineId?: string;
  kind?: "catalog" | "manual";
  linked?: boolean;
  imageUrl?: string | null;
  productId: number | null;
  variantId: number | null;
  productName: string;
  variantLabel: string | null;
  color: string | null;
  size?: string | null;
  quantity: number;
  unitPrice: number;
  discount: number;
  total: number;
  warehouseId?: number | null;
  note?: string | null;
  /** May appear on customer documents (agreement, invoice, sticker on request). */
  customerNote?: string | null;
  /** Staff only; never on customer documents. */
  internalNote?: string | null;
  noteOnSticker?: boolean;
  savedProductId?: number | null;
  status: string;
  available: number | null;
  reserved: number | null;
  barcode?: string | null;
  category?: string | null;
  /** Set when the product draws on another product's stock. */
  stockOwnerName?: string | null;
  variants?: CatalogItem["variants"];
};

type CatalogItem = {
  id: number;
  name: string;
  barcode?: string | null;
  price: number;
  category?: string | null;
  isRental: boolean;
  isAsset: boolean;
  profileStatus?: string | null;
  totalStock: number;
  reserved: number;
  available: number;
  variants: Array<{ id: number; color?: string | null; size?: string | null; available: number; reserved: number; stock: number }>;
  trackingMode?: "individual" | "quantity";
  unitOfMeasure?: string | null;
  stockOwnerName?: string | null;
  imageUrl?: string | null;
};

type AssetRow = {
  productId: number;
  custodyId?: number | null;
  name: string;
  assetCode: string;
  serialNumber?: string | null;
  barcode?: string | null;
  qrToken?: string | null;
  warehouse?: string | null;
  location?: string | null;
  quantity: number;
  available: number;
  reserved: number;
  out: number;
  returned: number;
  responsibleStaffName?: string | null;
  checkoutAt?: string | null;
  returnedAt?: string | null;
  damaged: number;
  missing: number;
  stage: string;
  status: string;
  usageCount: number;
  usageHours: number;
  healthScore: number;
  purchaseValue: number;
  currentValue: number;
  depreciationAmount: number;
  remainingValue: number;
  depreciationMethod: string;
  automaticDepreciation: boolean;
  lastBooking?: string | null;
  lastCustomer?: string | null;
  lastInspection?: string | null;
  nextMaintenanceDate?: string | null;
  maintenanceRequired: boolean;
  problem: string;
  description?: string | null;
  estimatedCost: number;
  // Quantity-based assets (one master record, many identical units).
  trackingMode?: "individual" | "quantity";
  unit?: string | null;
  totalQuantity?: number;
  inWarehouse?: number;
  prepared?: number;
  checkedOutTotal?: number;
  outstanding?: number;
  returnedGood?: number;
  availableAfterBooking?: number;
};

type TimelineRow = { id: number; type: string; title: string; body?: string | null; actorName?: string; createdAt: string; metadata?: Record<string, any> };
type AssignableStaff = { id: number; name: string; role?: string | null; department?: string | null; photoUrl?: string | null; jobTitle?: string | null };
type StaffAssignmentData = { types: string[]; assignedStaff: AssignableStaff[]; eligibleStaff: AssignableStaff[] };
type BranchData = {
  data: Array<{ id: number; name: string; code?: string | null; isActive?: boolean }>;
  assignments: Array<{ branchId: number; entityType: string; entityId: number }>;
};

const BOOKING_STEPS = [
  ["booked", "تم الحجز"],
  ["preparing", "قيد التجهيز"],
  ["ready", "جاهز للخروج"],
  ["assets_out", "خرجت المعدات"],
  ["event_active", "المناسبة جارية"],
  ["returned", "تمت العودة"],
  ["inspection", "فحص المعدات"],
  ["completed", "مغلق"],
] as const;

const WAREHOUSE_STEPS = [
  ["reserved", "محجوز"],
  ["picked", "تم التجهيز"],
  ["loaded", "تم التحميل"],
  ["out", "خرج من المستودع"],
  ["returned", "تمت الإعادة"],
  ["inspection", "قيد الفحص"],
  ["completed", "مكتمل"],
] as const;

const TAB_LABELS: Array<[string, string, typeof Boxes]> = [
  ["rentals", "الإيجارات المرتبطة", Boxes],
  ["overview", "نظرة عامة", Gauge],
  ["components", "تفاصيل ومكونات الحجز", ComponentsTabIcon],
  ["design", "التصميم والمواصفات", DesignTabIcon],
  ["products", "المنتجات", ShoppingBag],
  ["assets", "الأصول", PackageCheck],
  ["warehouse", "المستودع", Warehouse],
  ["depreciation", "الإهلاك", ArchiveRestore],
  ["inventory", "حركات المخزون", Boxes],
  ["finance", "الملخص المالي", CircleDollarSign],
  ["transport", "النقل", Truck],
  ["profitability", "ربحية الحجز", CircleDollarSign],
  ["tasks", "المهام", ListChecks],
  ["attendance", "الحضور", CalendarClock],
  ["documents", "المستندات", FileText],
  ["agreements", "ملفات PDF والاتفاقات", AgreementsTabIcon],
  ["execution", "توثيق التنفيذ", ExecutionTabIcon],
  ["group-photos", "لقطات جماعية", Camera],
  ["activity", "النشاط والتايملاين", History],
];

// The tabs people open daily stay in view; the rest sit under «المزيد».
const PRIMARY_TABS = new Set(["overview", "components", "products", "assets", "warehouse", "finance", "agreements", "tasks", "documents"]);

const SERVICE_LABELS: Record<string, string> = { kosha: "الكوشة", photography: "التصوير", sound: "الصوت", flowers: "الورد", gifts: "الهدايا والتوزيعات", graduation: "التخرج", led: "شاشات LED", transportation: "النقل", decorations: "الديكور" };
const SERVICE_ICONS: Record<string, typeof Truck> = { kosha: Crown, photography: Camera, sound: Speaker, flowers: Flower2, gifts: Gift, graduation: GraduationCap, led: MonitorPlay, transportation: Truck, decorations: PartyPopper };
const SERVICE_STATUS_LABELS: Record<string, string> = { waiting: "بانتظار البدء", preparing: "قيد التجهيز", ready: "جاهز", dispatched: "تم الإرسال", installed: "تم التركيب", running: "قيد التنفيذ", finished: "منتهٍ", returned: "تم الإرجاع", cancelled: "ملغي" };
const serviceLabel = (type: string) => SERVICE_LABELS[type] ?? type;

const STAGE_LABELS: Record<string, string> = Object.fromEntries([...BOOKING_STEPS, ...WAREHOUSE_STEPS]);
const ASSET_STAGE_LABELS: Record<string, string> = { linked: "مضاف", reserved: "محجوز", picked: "مجهز", out: "خارج المستودع", returned: "مرتجع", inspection: "قيد الفحص", completed: "مكتمل" };

function money(value: number) {
  return <span className="tabular-nums">{formatCurrency(Number(value || 0))}</span>;
}

function readableDate(value?: string | null) {
  if (!value) return "غير محدد";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value).slice(0, 10) : date.toLocaleDateString("ar-IQ-u-nu-latn", { year: "numeric", month: "short", day: "numeric" });
}

function toneFor(value: string) {
  if (["completed", "paid", "active", "returned", "ready", "consumed", "executed"].includes(value)) return "success";
  if (["damaged", "missing", "lost", "cancelled", "shortage", "rejected"].includes(value)) return "danger";
  if (["preparing", "reserved", "picked", "pending", "inspection", "maintenance", "reversed", "draft"].includes(value)) return "warning";
  if (["out", "loaded", "assets_out", "event_active"].includes(value)) return "info";
  return "neutral";
}

// Financial-approval status/type labels for the unified booking ledger.
const FINANCIAL_STATUS_LABELS: Record<string, string> = {
  draft: "مسودة",
  pending: "بانتظار الموافقة",
  executed: "معتمد ومنفّذ",
  rejected: "مرفوض",
  reversed: "معكوس",
  cancelled: "ملغي",
};

function ledgerTypeLabel(row: any): string {
  if (row?.reversalReason || row?.reversedTransactionId || String(row?.transactionType ?? "").includes("reversal"))
    return "عكس / تصحيح";
  if (row?.sourceType === "booking_penalty") return "غرامة";
  if (row?.sourceType === "group_photo") return "لقطات جماعية";
  if (row?.sourceType === "receipt_voucher") return "سند قبض";
  if (row?.sourceType === "sales_invoice") return "دفعة الفاتورة";
  if (row?.sourceType === "installment_payment" || row?.sourceType === "installment_contract") return "قسط الفاتورة";
  if (row?.direction === "revenue") return row?.sourceEvent === "payment" ? "دفعة / قبض" : "قبض";
  return "صرف";
}

/** A sound booking made from a sales invoice: its money and services follow the invoice. */
export function bookingSalesInvoice(booking: Pick<BookingOperationsBooking, "source" | "raw">): { id: number; reference: string } | null {
  if (booking.source !== "service") return null;
  const fields = booking.raw?.customFields ?? {};
  if (fields.sourceType !== "sales_invoice" && fields.bookingSource !== "sales_invoice") return null;
  const id = Number(fields.salesInvoiceId ?? fields.sourceId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { id, reference: String(fields.salesInvoiceReference || fields.originalOrderReference || `#${id}`) };
}

function bookingPaymentLabel(booking: Pick<BookingOperationsBooking, "total" | "paid" | "remaining">) {
  return PAYMENT_STATUS_LABELS[effectivePaymentStatus(booking.total, booking.paid, booking.remaining)];
}

function OperationStatus({ value, label }: { value: string; label?: string }) {
  return <span className={`ajn-op-status is-${toneFor(value)}`}>{label ?? STAGE_LABELS[value] ?? ASSET_STAGE_LABELS[value] ?? value}</span>;
}

function QueryState({ loading, error, empty, children }: { loading: boolean; error?: unknown; empty?: boolean; children: React.ReactNode }) {
  if (loading) return <div className="ajn-op-skeleton"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>;
  if (error) return <div className="ajn-op-empty"><ShieldAlert /><h3>تعذر تحميل البيانات</h3><p>{(error as Error)?.message || "تحقق من الاتصال ثم أعد المحاولة."}</p></div>;
  if (empty) return <div className="ajn-op-empty"><PackageOpen /><h3>لا توجد بيانات مرتبطة بعد</h3><p>أضف أول سجل من الإجراءات المتاحة في هذا التبويب.</p></div>;
  return <>{children}</>;
}

function ConfirmAction({ open, title, description, actionLabel, busy, danger, onOpenChange, onConfirm }: { open: boolean; title: string; description: string; actionLabel: string; busy?: boolean; danger?: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => void }) {
  return <AlertDialog open={open} onOpenChange={onOpenChange}><AlertDialogContent dir="rtl"><AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>الرجوع</AlertDialogCancel><AlertDialogAction className={danger ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : "ajn-op-primary"} disabled={busy} onClick={(event) => { event.preventDefault(); onConfirm(); }}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{actionLabel}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>;
}

function StaffAssignmentControl({ base, queryKey, booking }: { base: string; queryKey: unknown[]; booking: BookingOperationsBooking }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [staffSearch, setStaffSearch] = useState("");
  const query = useQuery<StaffAssignmentData>({ queryKey: [...queryKey, "staff-assignment"], queryFn: () => adminFetch(`${base}/staff-assignment`) });
  useEffect(() => {
    if (open) setSelected(query.data?.assignedStaff.map((staff) => staff.id) ?? []);
  }, [open, query.data]);
  const mutation = useMutation({
    mutationFn: () => adminFetch(`${base}/staff-assignment`, { method: "PATCH", body: JSON.stringify({ assignedStaffIds: selected }) }),
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["admin", "booking-center"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "booking-workspace"] });
      toast({ title: "تم تحديث فريق الحجز", description: "سيظهر الحجز فوراً للموظفين المعيّنين." });
    },
    onError: (error: any) => toast({ title: "تعذر تحديث فريق الحجز", description: error?.message, variant: "destructive" }),
  });
  const assigned = query.data?.assignedStaff ?? [];
  const toggle = (staffId: number) => setSelected((current) => current.includes(staffId) ? current.filter((id) => id !== staffId) : [...current, staffId]);
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button variant="outline" className="ajn-op-chip ajn-op-assign-trigger" onClick={() => setOpen(true)} disabled={query.isLoading}>
      {assigned.length ? <span className="ajn-op-chip-avatars">{assigned.slice(0, 3).map((staff) => <EmployeeAvatar key={staff.id} name={staff.name} photoUrl={staff.photoUrl} size={32} />)}</span> : <Users />}
      <span className="ajn-op-chip-text"><small>فريق الحجز</small><b>{assigned.length ? assigned.map((staff) => staff.name).join("، ") : "تعيين الموظفين"}</b></span>
      <Pencil className="ajn-op-chip-edit" aria-hidden="true" />
    </Button>
    <DialogContent dir="rtl" className="ajn-op-staff-dialog">
      <DialogHeader><DialogTitle>تعيين فريق الحجز</DialogTitle><DialogDescription>اختر موظفاً واحداً أو أكثر من المخولين لخدمات هذا الحجز. لا ينشئ التعيين مهاماً مكررة.</DialogDescription></DialogHeader>
      <div className="ajn-op-assignment-context">{booking.services.map((service) => serviceLabel(service.type)).join(" · ")} <span>·</span> {booking.number}</div>
      <Input aria-label="بحث عن موظف" placeholder="ابحث باسم الموظف أو القسم..." value={staffSearch} onChange={(event) => setStaffSearch(event.target.value)} />
      {query.isError ? <div role="alert" className="text-sm text-destructive">تعذر تحميل فريق الحجز. <Button type="button" variant="ghost" onClick={() => void query.refetch()}>إعادة المحاولة</Button></div> : null}
      <div className="ajn-op-staff-picker" aria-label="الموظفون المخولون">
        {query.isLoading ? <Skeleton className="h-28" /> : query.isError ? null : query.data?.eligibleStaff.length ? query.data.eligibleStaff.filter((staff) => employeeMatchesSearch(staff, staffSearch)).map((staff) => {
          const checked = selected.includes(staff.id);
          return <label key={staff.id} className={checked ? "is-selected" : ""}>
            <input type="checkbox" checked={checked} onChange={() => toggle(staff.id)} />
            <EmployeeAvatar name={staff.name} photoUrl={staff.photoUrl} size={40} />
            <span><b>{staff.name}</b><small>{[staff.role, staff.department].filter(Boolean).join(" · ") || "موظف مخول"}</small></span>
            <CheckCircle2 aria-hidden="true" />
          </label>;
        }) : <div className="ajn-op-empty compact"><Users /><h3>لا يوجد موظف مخول لهذه الخدمة</h3><p>راجع قسم الموظف وصلاحياته ثم أعد المحاولة.</p></div>}
      </div>
      {!query.isError && query.data?.eligibleStaff.length && !query.data.eligibleStaff.some((staff) => employeeMatchesSearch(staff, staffSearch)) ? <p className="text-sm text-muted-foreground">لا توجد نتائج مطابقة.</p> : null}
      <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button><Button className="ajn-op-primary" disabled={mutation.isPending || query.isLoading || query.isError} onClick={() => mutation.mutate()}>{mutation.isPending ? "جارٍ الحفظ..." : selected.length ? `حفظ ${selected.length} موظف` : "إزالة كل الموظفين"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

function BookingBranchControl({ booking }: { booking: BookingOperationsBooking }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const entityType = booking.source === "kosha" ? "kosha_booking" : "service_order";
  const query = useQuery<BranchData>({
    queryKey: ["admin", "enterprise", "branches", entityType, booking.id],
    queryFn: () => adminFetch("/admin/enterprise/branches"),
  });
  const current = query.data?.assignments.find((row) => row.entityType === entityType && row.entityId === booking.id);
  const [branchId, setBranchId] = useState("");
  useEffect(() => {
    if (open) setBranchId(current?.branchId ? String(current.branchId) : "");
  }, [open, current?.branchId]);
  const mutation = useMutation({
    mutationFn: () => adminFetch("/admin/enterprise/branches/assign", {
      method: "POST",
      body: JSON.stringify({ branchId: Number(branchId), entityType, entityId: booking.id }),
    }),
    onSuccess: () => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: ["admin", "enterprise", "branches"] });
      queryClient.invalidateQueries({ queryKey: ["admin", "booking-center"] });
      toast({ title: "تم تحديث فرع الحجز" });
    },
    onError: (error: any) => toast({ title: "تعذر تحديث الفرع", description: error?.message, variant: "destructive" }),
  });
  const currentBranch = query.data?.data.find((row) => row.id === current?.branchId);
  return <Dialog open={open} onOpenChange={setOpen}>
    <Button variant="outline" className="ajn-op-chip" onClick={() => setOpen(true)} disabled={query.isLoading || Boolean(query.error)}><Building2 /><span className="ajn-op-chip-text"><small>الفرع</small><b>{currentBranch?.name || "تحديد الفرع"}</b></span><Pencil className="ajn-op-chip-edit" aria-hidden="true" /></Button>
    <DialogContent dir="rtl">
      <DialogHeader><DialogTitle>فرع الحجز</DialogTitle><DialogDescription>يرتبط الفرع بالحجز نفسه دون نسخ السجل أو تغيير رقمه.</DialogDescription></DialogHeader>
      <div className="space-y-2"><Label htmlFor="booking-branch">الفرع</Label><select id="booking-branch" value={branchId} onChange={(event) => setBranchId(event.target.value)} className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"><option value="">اختر الفرع</option>{query.data?.data.filter((branch) => branch.isActive !== false || branch.id === current?.branchId).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}{branch.code ? ` · ${branch.code}` : ""}</option>)}</select></div>
      <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={() => setOpen(false)}>إلغاء</Button><Button className="ajn-op-primary" disabled={!branchId || mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "جارٍ الحفظ..." : "حفظ الفرع"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** What this booking includes, department by department, and the way to add more. */
function BookingServicesSection({ booking, onAdd, transport, children }: { booking: BookingOperationsBooking; onAdd?: () => void; transport?: { mode?: unknown; fee?: unknown } | null; children?: React.ReactNode }) {
  // The «النقل» line follows the transport card (undefined while it loads).
  const services = servicesWithTransport(booking.services, transport);
  return <section className="ajn-op-services" aria-labelledby="ajn-op-services-title">
    <div className="ajn-op-services-head">
      <h2 id="ajn-op-services-title">خدمات الحجز <span>{services.length}</span></h2>
      {onAdd ? <Button variant="outline" size="sm" onClick={onAdd}><Plus /> إضافة خدمة</Button> : bookingSalesInvoice(booking) ? <small className="ajn-op-services-source">من فاتورة المبيعات <span dir="ltr">{bookingSalesInvoice(booking)!.reference}</span></small> : null}
    </div>
    {services.length ? <ul className="ajn-op-service-list">{services.map((service) => {
      const Icon = SERVICE_ICONS[service.type] ?? Sparkles;
      return <li key={service.type}>
        <span className="ajn-op-service-icon"><Icon /></span>
        <span className="ajn-op-service-text"><b>{serviceLabel(service.type)}</b>{service.notes ? <small>{service.notes}</small> : null}</span>
        {Number(service.amount) > 0 ? <span className="ajn-op-service-amount">{money(Number(service.amount))}</span> : null}
        <OperationStatus value={service.status} label={SERVICE_STATUS_LABELS[service.status] ?? service.status} />
      </li>;
    })}</ul> : <p className="ajn-op-services-empty">ما مضافة خدمات لهذا الحجز بعد.</p>}
    {children}
  </section>;
}

export function BookingOperationsWorkspace({ booking, onEdit, onAddServices }: { booking: BookingOperationsBooking; onEdit?: () => void; onAddServices?: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const base = `/admin/booking-operations/${booking.source}/${booking.id}`;
  // What the booking-details tabs need to print and share documents.
  const detailsBooking: BookingRef = { source: booking.source, id: booking.id, number: booking.number, customerName: booking.customerName, phone: booking.phone, eventDate: booking.eventDate || null };
  const eventType = booking.eventType ?? readBookingEventType(booking.source, booking.raw);
  const key = ["admin", "booking-operations", booking.source, booking.id];
  const [tab, setTab] = useState("overview");
  const [confirm, setConfirm] = useState<{ kind: "booking" | "warehouse"; stage: string; label: string } | null>(null);
  const [labelOpen, setLabelOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [transportReceipt, setTransportReceipt] = useState<TransportReceiptReference|null>(null);
  const printReceipt = useBookingThermalReceiptPrint();
  const preparation = usePreparationListPrint(base, booking);

  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get("tab");
    if (value && TAB_LABELS.some(([id]) => id === value)) setTab(value);
    if (new URLSearchParams(window.location.search).get("share") === "1") setShareOpen(true);
  }, []);

  const changeTab = (value: string) => {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  };
  // The receipt dialog's «فتح بطاقة النقل»: same page, so switch the tab here.
  const openTransportCard = () => {
    changeTab("transport");
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => document.getElementById("ajn-transport-card")?.scrollIntoView({ block: "start" })));
  };

  const overview = useQuery<OverviewData>({ queryKey: [...key, "overview"], queryFn: () => adminFetch(`${base}/overview`) });
  const shareProducts = useQuery<{ items: ProductLine[] }>({ queryKey: [...key, "share-products"], enabled: shareOpen, queryFn: async () => { const result = await adminFetch<{ items: ProductLine[] }>(`${base}/products?photos=1`); if (!Array.isArray(result.items)) throw Error("تعذر قراءة المواد المحجوزة"); return result; } });
  const referencePhotos = bookingWorkspacePhotos(booking.source, booking.raw, overview.data?.bookedKosha?.imageUrl);
  const sharePhotos = useMemo(() => bookingSharePhotos({ ...booking, bookedItems: shareProducts.data?.items }, overview.data?.bookedKosha), [booking, overview.data?.bookedKosha, shareProducts.data?.items]);
  const readinessQuery = useQuery<ReadinessDisplay>({ queryKey: [...key,"readiness"], queryFn: () => adminFetch(`${base}/readiness`), refetchInterval:30_000 });
  const transportation = useQuery<{ transportation: Partial<TransportValue> | null; transportPlan:TransportPlanView; dispatchVehicle?: DispatchVehicle | null }>({ queryKey: [...key, "transportation"], queryFn: () => adminFetch(`${base}/transportation`) });
  const attendees = useQuery<{ attendees: GroupAttendee[] }>({ queryKey: [...key, "group-attendees"], queryFn: () => adminFetch(`${base}/group-attendees`) });
  const addAttendee = useMutation({
    mutationFn: (payload: { name: string; phone: string | null; amount: number; note: string | null }) => adminFetch(`${base}/group-attendees`, { method: "POST", body: JSON.stringify({ action: "add-attendee", ...payload }) }),
    onSuccess: () => { attendees.refetch(); toast({ title: "تمت إضافة المشارك" }); },
    onError: (error: any) => toast({ title: "تعذر إضافة المشارك", description: error?.message, variant: "destructive" }),
  });
  const removeAttendee = useMutation({
    mutationFn: (id: string) => adminFetch(`${base}/group-attendees`, { method: "DELETE", body: JSON.stringify({ id }) }),
    onSuccess: () => { attendees.refetch(); toast({ title: "تم حذف المشارك" }); },
    onError: (error: any) => toast({ title: "تعذر حذف المشارك", description: error?.message, variant: "destructive" }),
  });
  const collectAttendee = useMutation({
    mutationFn: ({ id, collected }: { id: string; collected: boolean }) => adminFetch(`${base}/group-attendees`, { method: "PATCH", body: JSON.stringify({ id, collected }) }),
    onSuccess: () => attendees.refetch(),
    onError: (error: any) => toast({ title: "تعذر تحديث حالة التحصيل", description: error?.message, variant: "destructive" }),
  });
  const postCollected = useMutation({
    mutationFn: () => adminFetch<{ posted: number }>(`${base}/group-attendees`, { method: "POST", body: JSON.stringify({ action: "post-collected" }) }),
    onSuccess: (r: any) => { attendees.refetch(); queryClient.invalidateQueries({ queryKey: ["admin", "master-cash"] }); toast({ title: r?.posted ? `تم ترحيل ${r.posted} مشارك للصندوق — بانتظار اعتماد المدير` : "لا مبالغ محصّلة جديدة للترحيل" }); },
    onError: (error: any) => toast({ title: "تعذر الترحيل للصندوق", description: error?.message, variant: "destructive" }),
  });
  const printAttendeeReceipt = (a: GroupAttendee) => {
    const html = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${a.receiptNo}</title><style>@page{size:80mm auto;margin:4mm}body{font-family:Tahoma,Arial,sans-serif;color:#111;margin:0}.r{width:72mm;font-size:12px}.c{text-align:center}.h{font-weight:800;font-size:15px}.line{border-top:1px dashed #999;margin:6px 0}.row{display:flex;justify-content:space-between;gap:8px;margin:3px 0}b{font-weight:700}</style></head><body><div class="r"><div class="c h">مجموعة علي جان نهاد</div><div class="c">وصل تصوير — لقطات جماعية</div><div class="line"></div><div class="row"><span>رقم الوصل</span><b>${a.receiptNo}</b></div><div class="row"><span>الحجز</span><b>${booking.number}</b></div><div class="row"><span>الاسم</span><b>${(a.name || "").replace(/[<>&]/g, "")}</b></div>${a.phone ? `<div class="row"><span>الهاتف</span><b>${a.phone}</b></div>` : ""}<div class="row"><span>المبلغ</span><b>${formatCurrency(Number(a.amount || 0))}</b></div><div class="row"><span>التاريخ</span><b>${new Date(a.createdAt).toLocaleString("ar-IQ-u-nu-latn")}</b></div>${a.note ? `<div class="line"></div><div>${a.note.replace(/[<>&]/g, "")}</div>` : ""}<div class="line"></div><div class="c">شكراً لكم</div></div></body></html>`;
    try { printStandaloneDocument(html, 320); } catch { toast({ title: "تعذّرت الطباعة", variant: "destructive" }); }
  };
  const printAttendeesSheet = (list: GroupAttendee[]) => {
    if (!list.length) { toast({ title: "لا مشاركون للطباعة" }); return; }
    const esc = (v: unknown) => String(v ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] || c));
    const total = list.reduce((s, a) => s + Number(a.amount || 0), 0);
    const collected = list.reduce((s, a) => s + (a.collected ? Number(a.amount || 0) : 0), 0);
    const rows = list.map((a, i) => `<tr><td>${i + 1}</td><td class="mono">${esc(a.receiptNo)}</td><td>${esc(a.name)}</td><td class="mono" dir="ltr">${esc(a.phone || "—")}</td><td class="num">${formatCurrency(Number(a.amount || 0))}</td><td>${a.collected ? "✔ محصّل" : "—"}</td></tr>`).join("");
    const html = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>كشف المشاركين ${esc(booking.number)}</title><style>@page{size:A4;margin:12mm}body{font-family:Tahoma,Arial,sans-serif;color:#111;font-size:12px}.h{font-weight:800;font-size:16px}.sub{color:#555;margin:2px 0 10px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:right}th{background:#f1f5f9}.num{white-space:nowrap;direction:ltr;text-align:left}.mono{font-family:monospace;font-size:11px}tfoot td{font-weight:800;background:#f8fafc}.c{text-align:center}</style></head><body><div class="c h">مجموعة علي جان نهاد</div><div class="c sub">كشف المشاركين — لقطات جماعية · حجز ${esc(booking.number)} · ${esc(booking.customerName)}</div><table><thead><tr><th>#</th><th>الوصل</th><th>الاسم</th><th>الهاتف</th><th>المبلغ</th><th>التحصيل</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td colspan="4">الإجمالي (${list.length} مشارك)</td><td class="num">${formatCurrency(total)}</td><td></td></tr><tr><td colspan="4">المحصّل</td><td class="num">${formatCurrency(collected)}</td><td></td></tr><tr><td colspan="4">المتبقّي</td><td class="num">${formatCurrency(total - collected)}</td><td></td></tr></tfoot></table></body></html>`;
    try { printStandaloneDocument(html, 794); } catch { toast({ title: "تعذّرت الطباعة", variant: "destructive" }); }
  };
  const workflow = useMutation({
    mutationFn: ({ kind, stage }: { kind: "booking" | "warehouse"; stage: string }) => adminFetch(`${base}/${kind === "booking" ? "workflow" : "warehouse"}`, { method: "PATCH", body: JSON.stringify({ stage, confirmation: true }) }),
    onSuccess: (_, input) => {
      setConfirm(null);
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: ["admin", "booking-workspace"] });
      toast({ title: input.kind === "booking" ? "تم تحديث مسار الحجز" : "تم تحديث مسار المستودع" });
    },
    onError: (error: any) => toast({ title: "تعذر تنفيذ الإجراء", description: error?.message, variant: "destructive" }),
  });

  const invoiceUrl = `/admin/invoice/${booking.id}?type=${booking.source === "kosha" ? "kosha" : "booking"}`;
  const paymentUrl = booking.source === "kosha" ? `/admin/kosha-bookings?booking=${booking.id}` : `/admin/orders?serviceOrder=${booking.id}`;
  const department = booking.raw?.departmentName || booking.raw?.department || booking.services[0]?.type || "تنظيم المناسبات";
  const responsibleTeam = booking.raw?.teamName || booking.raw?.assignedTeam || booking.raw?.assignedStaffName || "فريق العمليات";
  const transportationMode = transportation.data?.transportation?.mode ?? (booking.source === "kosha" ? booking.raw?.transportationMode : null) ?? null;
  const transportationFee = Number(transportation.data?.transportation?.fee ?? (booking.source === "kosha" ? booking.raw?.transportationFee : 0) ?? 0);
  const transportationLabel = transportationMode === "ajn"
    ? `النقل بواسطة AJN${transportationFee > 0 ? ` — ${formatCurrency(transportationFee)}` : ""}`
    : transportationMode === "customer" ? "النقل من مسؤولية الزبون" : null;

  // Read-only projection of the booking's authoritative values for the dedicated
  // 80mm thermal receipt. No recomputation — total/paid/remaining/status are used
  // exactly as the booking-operations source provides them.
  const thermalReceiptData = {
    bookingNumber: booking.number,
    contractNumber:
      booking.raw?.customFields?.contractNumber ??
      booking.raw?.contractNumber ??
      booking.raw?.customFields?.contractNo ??
      null,
    customerName: booking.customerName,
    phone: booking.phone,
    service: booking.services.map((service) => serviceLabel(service.type)).filter(Boolean).join(" · "),
    eventDate: booking.eventDate,
    eventTime: booking.eventTime,
    location: booking.hall,
    total: booking.total,
    paid: booking.paid,
    remaining: booking.remaining,
    paymentStatus: booking.paymentStatus,
    notes: booking.notes ?? null,
  };

  return <div className="ajn-booking-operations" dir="rtl">
    <div className="ajn-op-back"><Button variant="ghost" asChild><Link href="/admin/bookings"><ChevronLeft className="h-4 w-4" /> مركز الحجوزات</Link></Button><span>مساحة تشغيل موحدة · البيانات من وحدات AJN الأصلية</span></div>

    <header className="ajn-op-head">
      <div className="ajn-op-head-top">
        <div className="ajn-op-head-identity">
          <div className="ajn-op-head-tags"><span className="ajn-op-number" dir="ltr">{booking.number}</span><OperationStatus value={overview.data?.bookingStage ?? booking.status} /><BookingEventTypeBadge value={eventType} />{normalizeBookingEventType(eventType) === "graduation" ? <Link href={bookingGraduationHref(booking.raw)} className="text-xs font-medium text-primary underline underline-offset-4">إدارة التخرج</Link> : null}</div>
          <h1>{booking.customerName}</h1>
          <p className="ajn-op-head-meta">
            <span><CalendarDays />{readableDate(booking.eventDate)}{booking.eventTime ? ` · ${booking.eventTime}` : ""}</span>
            <span><MapPin />{booking.hall || "الموقع غير محدد"}</span>
            <span><Users />{responsibleTeam}</span>
            {booking.phone ? <a href={`tel:${booking.phone}`} dir="ltr"><Phone />{booking.phone}</a> : null}
            {transportationLabel ? <span><Truck />{transportationLabel}</span> : null}
          </p>
        </div>
        <div className="ajn-op-header-actions">
          <Button className="ajn-op-primary" onClick={() => changeTab("finance")}><Banknote /> تسجيل دفعة</Button>
          <DropdownMenu dir="rtl">
            <DropdownMenuTrigger asChild><Button variant="outline"><Plus /> إضافة <ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="ajn-op-add-menu">
              {onAddServices ? <DropdownMenuItem onSelect={onAddServices}><span className="is-store"><Sparkles /></span><span><b>خدمة للحجز</b><small>كوشة أو صوت أو هدايا أو تصوير، بنفس طريقة بداية الحجز.</small></span><ChevronLeft /></DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => changeTab("products")}><span className="is-store"><ShoppingBag /></span><span><b>منتج من المتجر</b><small>اختر المنتجات والمتغيرات واحجز الكمية من المخزون.</small></span><ChevronLeft /></DropdownMenuItem>
              <DropdownMenuItem onSelect={() => changeTab("assets")}><span className="is-asset"><PackageCheck /></span><span><b>أصل من الأصول</b><small>اربط المعدات وتحقق من التوفر وحالة الأصل.</small></span><ChevronLeft /></DropdownMenuItem>
              <DropdownMenuItem onSelect={() => changeTab("transport")}><span className="is-asset"><Truck /></span><span><b>خدمة نقل</b><small>النقل بواسطة AJN أو من مسؤولية الزبون، ورحلات النقل.</small></span><ChevronLeft /></DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => changeTab("tasks")}><ListChecks /> مهمة</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => changeTab("documents")}><FileText /> مستند</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {onEdit ? <Button variant="outline" onClick={onEdit}><Pencil /> تعديل</Button> : null}
          <DropdownMenu dir="rtl">
            <DropdownMenuTrigger asChild><Button variant="outline" disabled={preparation.loading}>{preparation.loading ? <Loader2 className="animate-spin" /> : <Printer />} {preparation.loading ? "جارٍ التجهيز…" : "طباعة"} <ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="ajn-op-more-menu ajn-op-print-menu">
              <DropdownMenuLabel className="ajn-op-menu-label">ورق A4</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => window.print()}><Printer /> طباعة الصفحة</DropdownMenuItem>
              <DropdownMenuItem asChild><Link href={invoiceUrl}><ReceiptText /> إصدار فاتورة</Link></DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="ajn-op-menu-label">الطابعة الحرارية</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setLabelOpen(true)}><Tag /> طباعة ملصق</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => printReceipt(thermalReceiptData)}><Receipt /> وصل الحجز</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setTransportReceipt({source:booking.source,id:booking.id})}><Truck /> طباعة وصل نقل 80mm</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="ajn-op-menu-label">قائمة التجهيز</DropdownMenuLabel>
              <DropdownMenuCheckboxItem checked={preparation.withImages} onCheckedChange={(checked) => preparation.setWithImages(checked === true)} onSelect={(event) => event.preventDefault()}>إظهار صور المنتجات</DropdownMenuCheckboxItem>
              <DropdownMenuItem onSelect={() => void preparation.printFor(null)}><ClipboardCheck /> كل الأقسام</DropdownMenuItem>
              {preparation.departments.map((department) => <DropdownMenuItem key={department.key} onSelect={() => void preparation.printFor(department)}><ClipboardCheck /> {department.label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
          <IssueWorkOrderButton defaults={{ booking: { type: booking.source === "kosha" ? "kosha_booking" : "service_order", id: booking.id }, customerId: booking.customerId ?? null, customerName: booking.customerName, contextLabel: `الحجز ${booking.number} · ${booking.customerName}` }} />
          <DropdownMenu dir="rtl"><DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="المزيد"><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="ajn-op-more-menu"><DropdownMenuItem onSelect={() => setShareOpen(true)}><MessageCircle /> إرسال التفاصيل وصور المحجوزات</DropdownMenuItem><DropdownMenuItem onSelect={() => changeTab("group-photos")}><Camera /> لقطات جماعية</DropdownMenuItem><DropdownMenuItem onSelect={() => changeTab("activity")}><History /> سجل النشاط</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
        </div>
      </div>
      <div className="ajn-op-head-bottom">
        <Button variant="ghost" type="button" className="ajn-op-money" onClick={() => changeTab("finance")} aria-label="فتح الملخص المالي">
          <span><small>الإجمالي</small><b>{money(booking.total)}</b></span>
          <span><small>المدفوع</small><b className="is-positive">{money(booking.paid)}</b></span>
          <span><small>المتبقي</small><b className={booking.remaining > 0 ? "is-negative" : "is-positive"}>{money(booking.remaining)}</b></span>
          <span className="ajn-op-money-status"><small>{bookingPaymentLabel(booking)}</small><i aria-hidden="true"><em style={{ width: `${booking.total > 0 ? Math.max(0, Math.min(100, Math.round((booking.paid / booking.total) * 100))) : 0}%` }} /></i></span>
        </Button>
        <div className="ajn-op-header-assign"><BookingBranchControl booking={booking} /><StaffAssignmentControl base={base} queryKey={key} booking={booking} /></div>
      </div>
    </header>
    <BookingThermalPrintAction booking={booking} open={labelOpen} onOpenChange={setLabelOpen} hideTrigger />
    <TransportReceiptDialog reference={transportReceipt} onClose={() => setTransportReceipt(null)} onOpenTransport={openTransportCard} />
    {shareOpen ? <BookingShareDialog key={`${booking.source}:${booking.id}`} booking={{ ...booking, bookedItems: shareProducts.data?.items }} photos={sharePhotos} photosLoading={overview.isPending || shareProducts.isPending} photosError={overview.error || shareProducts.error} onRetryPhotos={() => { void overview.refetch(); void shareProducts.refetch(); }} onClose={() => { setShareOpen(false); const url = new URL(window.location.href); url.searchParams.delete("share"); window.history.replaceState({}, "", `${url.pathname}${url.search}`); }} /> : null}

    {booking.source === "kosha" || booking.services.some(service => service.type === "kosha") || overview.data?.bookedKosha ? <BookingKoshaPhoto kosha={overview.data?.bookedKosha} loading={overview.isLoading} error={overview.error} onRetry={() => void overview.refetch()} /> : null}
    {referencePhotos.length || !overview.data?.bookedKosha ? <BookingReferencePhotos photos={referencePhotos} onEdit={booking.source === "service" ? onEdit : undefined} /> : null}

    <BookingServicesSection booking={booking} onAdd={onAddServices} transport={transportation.isSuccess ? transportation.data.transportation ?? null : undefined}>
      {booking.source === "service" && booking.services.some((service) => service.type === "photography") ? <PhotographyProductionPanel bookingId={booking.id} /> : null}
    </BookingServicesSection>

    <section className="ajn-op-workflows">
      <WorkflowRail title="مسار الحجز" icon={CalendarDays} steps={BOOKING_STEPS} current={overview.data?.bookingStage ?? "booked"} onStep={(stage, label) => setConfirm({ kind: "booking", stage, label })} />
      <WorkflowRail title="مسار المستودع" icon={Warehouse} steps={WAREHOUSE_STEPS} current={overview.data?.warehouseStage ?? "reserved"} onStep={(stage, label) => setConfirm({ kind: "warehouse", stage, label })} />
    </section>

    {overview.data?.alerts?.length ? <Button variant="ghost" className="ajn-op-alert" onClick={() => changeTab(overview.data!.alerts[0].tab)}><TriangleAlert /><strong>{overview.data.alerts[0].title}</strong><span>{overview.data.alerts.length > 1 ? `و${overview.data.alerts.length - 1} تنبيهات أخرى` : "فتح التفاصيل"}</span><ChevronLeft /></Button> : <div className="flex items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm" role="status"><ClipboardCheck className="h-4 w-4 shrink-0"/><span>راجع فحص الجاهزية قبل التنفيذ؛ عدم وجود تنبيه مسجّل لا يعني اكتمال المتطلبات.</span></div>}

    <div className="ajn-op-workspace-grid"><main><Tabs dir="rtl" value={tab} onValueChange={changeTab} className="ajn-op-tabs">
      <div className="ajn-op-tabs-bar"><TabsList>{TAB_LABELS.filter(([value]) => PRIMARY_TABS.has(value) || value === tab).map(([value, label, Icon]) => <TabsTrigger key={value} value={value}><Icon /> {label}{overview.data && value in overview.data.counts && <em>{(overview.data.counts as any)[value]}</em>}</TabsTrigger>)}</TabsList><DropdownMenu dir="rtl"><DropdownMenuTrigger asChild><Button variant="ghost" className="ajn-op-tabs-more"><MoreHorizontal /> المزيد</Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="ajn-op-more-menu">{TAB_LABELS.filter(([value]) => !PRIMARY_TABS.has(value)).map(([value, label, Icon]) => <DropdownMenuItem key={value} onSelect={() => changeTab(value)}><Icon /> {label}{overview.data && value in overview.data.counts && <em>{(overview.data.counts as any)[value]}</em>}</DropdownMenuItem>)}</DropdownMenuContent></DropdownMenu></div>
      <TabsContent value="overview"><OperationsSummary data={overview.data} booking={booking} onTab={changeTab} readiness={readinessQuery.isError ? undefined : readinessQuery.data} /><OverviewTab data={overview.data} loading={overview.isLoading} error={overview.error} booking={booking} onTab={changeTab} readiness={readinessQuery.data} readinessLoading={readinessQuery.isFetching} readinessError={readinessQuery.error} onReadinessRetry={()=>void readinessQuery.refetch()} /></TabsContent>
      <TabsContent value="products"><ProductsTab base={base} queryKey={key} booking={booking} /></TabsContent>
      <TabsContent value="assets"><AssetsTab base={base} queryKey={key} onSaved={()=>{void queryClient.invalidateQueries({queryKey:["admin","booking-workspace",booking.source,booking.id]});void queryClient.invalidateQueries({queryKey:["admin","booking-center"]});void queryClient.invalidateQueries({queryKey:["admin","enterprise","daily-operations"]});}} /></TabsContent>
      <TabsContent value="warehouse"><WarehouseTab base={base} queryKey={key} overview={overview.data} onStage={(stage, label) => setConfirm({ kind: "warehouse", stage, label })} /></TabsContent>
      <TabsContent value="depreciation"><DepreciationTab base={base} queryKey={key} /></TabsContent>
      <TabsContent value="inventory"><InventoryTab base={base} queryKey={key} /></TabsContent>
      <TabsContent value="finance"><FinanceTab base={base} queryKey={key} booking={booking} invoiceUrl={invoiceUrl} paymentUrl={paymentUrl} /></TabsContent>
      <TabsContent value="transport"><BookingTransportPlanEditor reference={{source:booking.source,id:booking.id}} onPrint={setTransportReceipt} sectionId="ajn-transport-card" /></TabsContent>
      <TabsContent value="profitability"><BookingProfitabilityPanel endpoint={`${base}/profitability`} queryKey={key}/></TabsContent>
      <TabsContent value="attendance"><BookingAttendancePanel source={booking.source} bookingId={booking.id} eventDate={booking.eventDate ?? null} /></TabsContent>
      <TabsContent value="tasks"><TasksTab base={base} queryKey={key} entityType={booking.source === "kosha" ? "kosha_booking" : "service_order"} entityId={booking.id} /></TabsContent>
      <TabsContent value="documents"><DocumentsTab base={base} queryKey={key} entityType={booking.source === "kosha" ? "kosha_booking" : "service_order"} entityId={booking.id} /></TabsContent>
      <TabsContent value="components"><ComponentsTab base={base} booking={detailsBooking} /></TabsContent>
      <TabsContent value="design"><DesignTab base={base} booking={detailsBooking} /></TabsContent>
      <TabsContent value="agreements"><AgreementsTab base={base} booking={detailsBooking} /></TabsContent>
      <TabsContent value="execution"><ExecutionTab base={base} booking={detailsBooking} /></TabsContent>
      <TabsContent value="group-photos"><div className="ajn-op-tab-stack">
    <GroupAttendeesCard attendees={attendees.data?.attendees ?? []} adding={addAttendee.isPending} removingId={removeAttendee.isPending ? (removeAttendee.variables as string) : null} onAdd={(payload) => addAttendee.mutate(payload)} onRemove={(id) => removeAttendee.mutate(id)} onCollect={(id, collected) => collectAttendee.mutate({ id, collected })} onPrint={printAttendeeReceipt} onPrintSheet={printAttendeesSheet} onPostCollected={() => postCollected.mutate()} posting={postCollected.isPending} />
      {booking.source === "service" ? <BookingGroupPhotos bookingId={booking.id} /> : null}</div></TabsContent>
      <TabsContent value="rentals"><LinkedEquipmentRentals source={booking.source} bookingId={booking.id} /></TabsContent>
      <TabsContent value="activity"><ActivityTab base={base} queryKey={key} /></TabsContent>
    </Tabs></main></div>


    <ConfirmAction open={Boolean(confirm)} onOpenChange={(open) => !open && setConfirm(null)} title={confirm?.kind === "booking" ? `نقل الحجز إلى «${confirm?.label}»؟` : `نقل المستودع إلى «${confirm?.label}»؟`} description={confirm?.kind === "booking" ? "سيتحقق النظام من المخزون والأصول والمهام والحالة المالية، ثم يسجل المستخدم والوقت في السجل والتايملاين." : "قد يؤدي هذا الإجراء إلى صرف المخزون أو التحقق من إرجاع الأصول حسب المرحلة المختارة."} actionLabel={confirm?.label ?? "تأكيد"} danger={confirm?.stage === "cancelled"} busy={workflow.isPending} onConfirm={() => confirm && workflow.mutate({ kind: confirm.kind, stage: confirm.stage })} />
  </div>;
}

function GroupAttendeesCard({ attendees, adding, removingId, onAdd, onRemove, onCollect, onPrint, onPrintSheet, onPostCollected, posting }: { attendees: GroupAttendee[]; adding: boolean; removingId: string | null; onAdd: (p: { name: string; phone: string | null; amount: number; note: string | null }) => void; onRemove: (id: string) => void; onCollect: (id: string, collected: boolean) => void; onPrint: (a: GroupAttendee) => void; onPrintSheet: (list: GroupAttendee[]) => void; onPostCollected: () => void; posting: boolean }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("");
  const total = attendees.reduce((s, a) => s + Number(a.amount || 0), 0);
  const collectedTotal = attendees.reduce((s, a) => s + (a.collected ? Number(a.amount || 0) : 0), 0);
  const unpostedCollected = attendees.filter((a) => a.collected && Number(a.amount || 0) > 0 && !a.financialTxId);
  const inputCls = "min-w-0 rounded-md border border-border/40 bg-background px-2.5 py-2 text-sm";
  const submit = () => {
    if (!name.trim()) return;
    onAdd({ name: name.trim(), phone: phone.trim() || null, amount: Number(amount) || 0, note: null });
    setName(""); setPhone(""); setAmount("");
  };
  return (
    <section className="rounded-2xl border border-border/40 bg-card p-4" dir="rtl">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><Camera className="h-4 w-4 text-primary" /><h2 className="text-sm font-bold text-foreground">لقطات جماعية — المشاركون</h2><span className="text-xs text-muted-foreground">({attendees.length})</span>{attendees.length ? <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onPrintSheet(attendees)}><Printer className="h-3.5 w-3.5" /> كشف</Button> : null}{unpostedCollected.length ? <Button size="sm" className="h-7 px-2 text-xs" disabled={posting} onClick={onPostCollected}>{posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Banknote className="h-3.5 w-3.5" />} ترحيل المحصّل للصندوق ({unpostedCollected.length})</Button> : null}</div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          <span>الإجمالي: <b className="text-foreground">{formatCurrency(total)}</b></span>
          <span>محصّل: <b className="text-emerald-600">{formatCurrency(collectedTotal)}</b></span>
          <span>متبقٍّ: <b className="text-amber-600">{formatCurrency(total - collectedTotal)}</b></span>
        </div>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">كل شخص يأخذ صورته يُضاف هنا ضمن نفس الحجز ويستلم وصلاً خاصاً به — بدل فتح حجز منفصل لكل صورة.</p>
      <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_1fr_auto]">
        <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} placeholder="اسم المشارك" className={inputCls} />
        <input value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^0-9+]/g, ""))} placeholder="الهاتف (اختياري)" className={inputCls} dir="ltr" />
        <input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} onKeyDown={(e) => { if (e.key === "Enter") submit(); }} placeholder="المبلغ" className={inputCls} />
        <Button size="sm" disabled={adding} onClick={submit}>{adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} إضافة</Button>
      </div>
      {attendees.length ? (
        <div className="mt-3 overflow-x-auto rounded-lg border border-border/30">
          <table className="w-full min-w-[520px] text-right text-xs">
            <thead className="bg-muted/40 text-muted-foreground"><tr>{["الوصل", "الاسم", "الهاتف", "المبلغ", "التحصيل", ""].map((h) => <th key={h} className="p-2 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{attendees.map((a) => (
              <tr key={a.id} className={`border-t border-border/20 ${a.collected ? "bg-emerald-500/[0.06]" : ""}`}>
                <td className="p-2 font-mono text-[10px] text-muted-foreground" dir="ltr">{a.receiptNo}</td>
                <td className="p-2 font-medium text-foreground">{a.name}</td>
                <td className="p-2" dir="ltr">{a.phone || "—"}</td>
                <td className="p-2 tabular-nums">{formatCurrency(Number(a.amount || 0))}</td>
                <td className="p-2">{a.financialTxId ? <span className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary" title="مُرحّل للصندوق الرئيسي بانتظار الاعتماد"><Banknote className="h-3 w-3" /> مُرحّل للصندوق</span> : <Button variant="ghost" type="button" onClick={() => onCollect(a.id, !a.collected)} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors ${a.collected ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700" : "border-border/50 bg-background text-muted-foreground hover:border-emerald-500/40"}`}>{a.collected ? <><Check className="h-3 w-3" /> محصّل</> : "غير محصّل"}</Button>}</td>
                <td className="p-2"><div className="flex justify-end gap-1"><Button variant="ghost" type="button" title="طباعة وصل" aria-label="طباعة وصل" onClick={() => onPrint(a)} className="rounded-md border border-border/40 p-1 hover:bg-muted"><Printer className="h-3.5 w-3.5" /></Button><Button variant="ghost" type="button" title={a.financialTxId ? "مُرحّل للصندوق — اعكسه من الصندوق أولاً" : "حذف"} aria-label="حذف" disabled={removingId === a.id || !!a.financialTxId} onClick={() => onRemove(a.id)} className="rounded-md border border-border/40 p-1 text-destructive hover:bg-destructive/10 disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /></Button></div></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="mt-3 rounded-lg border border-dashed border-border/40 p-3 text-center text-xs text-muted-foreground">لا مشاركون بعد. أضِف أول شخص من الأعلى.</p>}
    </section>
  );
}

function OperationsSummary({ data, booking, onTab, readiness }: { data?: OverviewData; booking: BookingOperationsBooking; onTab: (tab: string) => void; readiness?: ReadinessDisplay }) {
  const percentage=(category:string)=>readiness?.categories[category] ? `${readiness.categories[category].percentage}%` : "غير مفحوص";
  const items = [
    { label: "فحوص المعدات", value: percentage("equipment"), tone: "green", icon: ShoppingBag, tab: "assets" },
    { label: "تأكيد الفريق", value: percentage("staff"), tone: "purple", icon: Users, tab: "tasks" },
    { label: "فحوص النقل", value: percentage("transport"), tone: "blue", icon: Truck, tab: "overview" },
    { label: "التنبيهات", value: data ? String(data.counts.alerts) : "غير مفحوص", tone: data?.counts.alerts ? "red" : "amber", icon: TriangleAlert, tab: data?.alerts[0]?.tab || "overview" },
  ];
  return <section className="ajn-op-command-summary" aria-label="ملخص عمليات الحجز">{items.map(({ label, value, tone, icon: Icon, tab }) => <Button variant="ghost" key={label} type="button" className={`is-${tone}`} onClick={() => onTab(tab)}><span><Icon /></span><div><small>{label}</small><strong>{value}</strong></div><ChevronLeft /></Button>)}</section>;
}

function BookingSidebar({ booking, data, invoiceUrl, paymentUrl, onTab, department, responsibleTeam, readiness }: { booking: BookingOperationsBooking; data?: OverviewData; invoiceUrl: string; paymentUrl: string; onTab: (tab: string) => void; department: string; responsibleTeam: string; readiness?:ReadinessDisplay }) {
  return <aside className="ajn-op-sidebar" aria-label="ملخص الحجز الجانبي">
    <section><div className="ajn-op-side-title"><UserRound /><h2>معلومات العميل</h2></div><dl><div><dt>العميل</dt><dd>{booking.customerName}</dd></div><div><dt>رقم الهاتف</dt><dd dir="ltr">{booking.phone || "—"}</dd></div><div><dt>رقم الحجز</dt><dd>{booking.number}</dd></div></dl></section>
    <section><div className="ajn-op-side-title"><CalendarDays /><h2>معلومات الحجز</h2></div><dl><div><dt>التاريخ</dt><dd>{readableDate(booking.eventDate)}</dd></div><div><dt>الموقع</dt><dd>{booking.hall || "غير محدد"}</dd></div><div><dt>القسم</dt><dd>{department}</dd></div><div><dt>الفريق</dt><dd>{responsibleTeam}</dd></div></dl></section>
    <div className="ajn-op-side-readiness"><div><small>فحوص الجاهزية التشغيلية</small><BookingReadinessStatus readiness={readiness}/><span>من سجل التجهيز والفريق والنقل، وليست من قيمة الدفعات.</span></div></div>
  </aside>;
}

function nextStep(steps: ReadonlyArray<readonly [string, string]>, current?: string) {
  const index = Math.max(0, steps.findIndex(([value]) => value === current));
  return steps[index + 1] ?? null;
}

function WorkflowRail({ title, icon: Icon, steps, current, onStep }: { title: string; icon: typeof Warehouse; steps: ReadonlyArray<readonly [string, string]>; current: string; onStep: (stage: string, label: string) => void }) {
  const currentIndex = Math.max(0, steps.findIndex(([value]) => value === current));
  return <div className="ajn-op-flow"><div className="ajn-op-flow-title"><Icon /><strong>{title}</strong><OperationStatus value={current} /></div><div className="ajn-op-flow-steps">{steps.map(([value, label], index) => <Button variant="ghost" key={value} type="button" className={index < currentIndex ? "is-done" : index === currentIndex ? "is-current" : ""} onClick={() => onStep(value, label)} aria-current={index === currentIndex ? "step" : undefined}><i>{index < currentIndex ? <Check /> : index + 1}</i><span>{label}</span></Button>)}</div></div>;
}

function OverviewTab({ data, loading, error, booking, onTab, readiness, readinessLoading, readinessError, onReadinessRetry }: { data?: OverviewData; loading: boolean; error?: unknown; booking: BookingOperationsBooking; onTab: (tab: string) => void; readiness?: ReadinessDisplay; readinessLoading:boolean; readinessError?:unknown; onReadinessRetry:()=>void }) {
  return <QueryState loading={loading} error={error}><div className="ajn-op-overview"><BookingReadinessPanel readiness={readiness} loading={readinessLoading} error={readinessError} onRetry={onReadinessRetry} /><section className="ajn-op-timeline-panel"><div className="ajn-op-section-head"><div><Clock3 /><span><small>آخر التحديثات</small><h2>السجل الزمني</h2></span></div><Button variant="ghost" size="sm" onClick={() => onTab("activity")}>عرض الكل</Button></div><Timeline rows={data?.recentActivity ?? []} /></section><section className="ajn-op-summary-strip"><div><span>المهام</span><b>{data?.counts.completedTasks ?? 0} / {data?.counts.tasks ?? 0}</b></div><div><span>المستندات</span><b>{data?.counts.documents ?? 0}</b></div></section></div></QueryState>;
}


/** Product picture, or a quiet placeholder when the product has none or it fails to load. */
function ProductThumb({ src, name, onOpen }: { src?: string | null; name: string; onOpen?: (src: string) => void }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  if (!src || failed) return <span className="ajn-op-thumb is-empty" title="لا توجد صورة للمنتج"><ImageOff aria-hidden="true" /></span>;
  const image = <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />;
  return onOpen
    ? <button type="button" className="ajn-op-thumb is-button" onClick={() => onOpen(src)} aria-label={`تكبير صورة ${name}`}>{image}</button>
    : <span className="ajn-op-thumb">{image}</span>;
}

function ProductImagePreview({ image, onClose }: { image: { src: string; name: string } | null; onClose: () => void }) {
  return <Dialog open={Boolean(image)} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="w-[min(calc(100%-2rem),36rem)] gap-3">
      <DialogHeader><DialogTitle>{image?.name}</DialogTitle><DialogDescription className="sr-only">صورة المنتج بالحجم الكامل</DialogDescription></DialogHeader>
      {image ? <img src={image.src} alt={image.name} className="block max-h-[min(70dvh,36rem)] w-full rounded-lg border border-border bg-muted/40 object-contain" /> : null}
    </DialogContent>
  </Dialog>;
}

const newProductLineId = () => (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
  ? crypto.randomUUID()
  : `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);
const isManualLine = (line: ProductLine) => line.kind === "manual" || line.productId == null;
const productLineRowKey = (line: ProductLine, index: number) => line.lineId ?? `${line.productId}:${line.variantId ?? 0}:${line.id}:${index}`;
const lineHasNotes = (line: ProductLine) => Boolean(line.customerNote?.trim() || line.internalNote?.trim());

/** Payload of one line: a manual line carries its typed details, a catalog line its stock choice. */
function productLinePayload(line: ProductLine) {
  const notes = { customerNote: line.customerNote ?? null, internalNote: line.internalNote ?? null, noteOnSticker: Boolean(line.noteOnSticker) };
  return isManualLine(line)
    ? { lineId: line.lineId ?? null, kind: "manual" as const, name: line.productName, imageUrl: line.imageUrl ?? null, category: line.category ?? null, color: line.color ?? null, size: line.size ?? null, quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount, savedProductId: line.savedProductId ?? null, ...notes }
    : { lineId: line.lineId ?? null, kind: "catalog" as const, productId: line.productId, variantId: line.variantId, quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discount, warehouseId: line.warehouseId ?? null, ...notes };
}

type ManualProductForm = { name: string; image: string[]; category: string; color: string; size: string; quantity: string; unitPrice: string; discount: string; customerNote: string; internalNote: string; noteOnSticker: boolean; saveToCatalog: boolean };

function manualFormFrom(line: ProductLine | null): ManualProductForm {
  return {
    name: line?.productName ?? "", image: line?.imageUrl ? [line.imageUrl] : [], category: line?.category ?? "", color: line?.color ?? "", size: line?.size ?? "",
    quantity: String(line?.quantity ?? 1), unitPrice: String(line?.unitPrice ?? 0), discount: String(line?.discount ?? 0),
    customerNote: line?.customerNote ?? "", internalNote: line?.internalNote ?? "", noteOnSticker: Boolean(line?.noteOnSticker), saveToCatalog: false,
  };
}

/** «إضافة منتج يدوي»: a product or service for this booking only; it never touches stock. */
function ManualProductDialog({ open, initial, onClose, onSubmit }: { open: boolean; initial: ProductLine | null; onClose: () => void; onSubmit: (line: ProductLine) => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<ManualProductForm>(() => manualFormFrom(initial));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setForm(manualFormFrom(initial)); }, [open, initial]);
  const set = <K extends keyof ManualProductForm>(key: K, value: ManualProductForm[K]) => setForm((current) => ({ ...current, [key]: value }));
  const quantity = Math.max(0, Number(form.quantity) || 0);
  const unitPrice = Math.max(0, Number(form.unitPrice) || 0);
  const discount = Math.max(0, Number(form.discount) || 0);
  const total = workspaceProductLineAmount({ quantity, unitPrice, discount });
  const alreadySaved = Boolean(initial?.savedProductId);
  const valid = form.name.trim().length > 0 && quantity > 0;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      let savedProductId = initial?.savedProductId ?? null;
      // The catalog gets a product only when asked; the line itself stays unlinked from stock.
      if (form.saveToCatalog && !savedProductId) {
        const created = await adminFetch<{ id?: number }>("/products", { method: "POST", body: JSON.stringify({ name: form.name.trim(), nameAr: form.name.trim(), price: unitPrice, stock: 0, category: form.category.trim(), images: form.image.slice(0, 1) }) });
        savedProductId = Number(created?.id) || null;
        if (!savedProductId) throw new Error("لم يُرجع المتجر رقم المنتج الجديد");
        toast({ title: "تم حفظ المنتج في كتالوج المتجر", description: "يبقى السطر غير مرتبط بالمخزون حتى تربطه بنفسك." });
      }
      onSubmit({
        id: initial?.id ?? 0, lineId: initial?.lineId ?? newProductLineId(), kind: "manual", linked: false,
        productId: null, variantId: null, productName: form.name.trim(), imageUrl: form.image[0] ?? null,
        category: form.category.trim() || null, color: form.color.trim() || null, size: form.size.trim() || null,
        variantLabel: [form.color.trim(), form.size.trim()].filter(Boolean).join(" / ") || null,
        quantity, unitPrice, discount, total, warehouseId: null,
        customerNote: form.customerNote.trim() || null, internalNote: form.internalNote.trim() || null, noteOnSticker: form.noteOnSticker,
        savedProductId, status: initial?.status && initial.status !== "released" ? initial.status : "manual", available: null, reserved: null, barcode: null, variants: [],
      });
    } catch (error) {
      toast({ title: "تعذر حفظ المنتج في كتالوج المتجر", description: apiErrorMessage(error), variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <DialogContent dir="rtl" className="max-h-[92dvh] max-w-2xl overflow-y-auto">
      <DialogHeader><DialogTitle>{initial ? "تعديل المنتج اليدوي" : "إضافة منتج يدوي"}</DialogTitle><DialogDescription>منتج أو خدمة لهذا الحجز فقط. يُحسب مبلغه في إجمالي الحجز، ولا يُحجز أو يُخصم من المخزون.</DialogDescription></DialogHeader>
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label className="space-y-1 text-xs font-bold sm:col-span-2">اسم المنتج أو الخدمة<Input autoFocus required maxLength={200} value={form.name} onChange={(event) => set("name", event.target.value)} placeholder="مثال: باقة ورد طبيعي للمدخل" /></label>
        <div className="sm:col-span-2"><ImageGroup label="صورة المنتج" hint="اختيارية" urls={form.image} onChange={(next) => set("image", next.slice(-1))} folder="uploads/bookings/products" max={1} /></div>
        <label className="space-y-1 text-xs font-bold">الفئة<Input maxLength={120} value={form.category} onChange={(event) => set("category", event.target.value)} placeholder="ورد، إضاءة، توزيعات…" /></label>
        <label className="space-y-1 text-xs font-bold">اللون<Input maxLength={120} value={form.color} onChange={(event) => set("color", event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold">القياس<Input maxLength={120} value={form.size} onChange={(event) => set("size", event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold">الكمية<Input type="number" inputMode="decimal" min={0.001} step="any" required value={form.quantity} onChange={(event) => set("quantity", event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold">سعر الوحدة<Input type="number" inputMode="decimal" min={0} step="any" value={form.unitPrice} onChange={(event) => set("unitPrice", event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold">الخصم<Input type="number" inputMode="decimal" min={0} step="any" value={form.discount} onChange={(event) => set("discount", event.target.value)} /></label>
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2 sm:col-span-2" aria-live="polite"><span className="text-xs font-bold text-muted-foreground">الإجمالي التلقائي</span><b className="text-base">{money(total)}</b></div>
        <label className="space-y-1 text-xs font-bold sm:col-span-2">ملاحظات الزبون<span className="block text-[11px] font-normal text-muted-foreground">تظهر في اتفاقية الزبون وفاتورة الحجز.</span><Textarea rows={3} maxLength={2000} value={form.customerNote} onChange={(event) => set("customerNote", event.target.value)} /></label>
        <label className="space-y-1 text-xs font-bold sm:col-span-2">ملاحظات داخلية<span className="block text-[11px] font-normal text-muted-foreground">للكادر والمستودع فقط؛ لا تظهر للزبون.</span><Textarea rows={3} maxLength={2000} value={form.internalNote} onChange={(event) => set("internalNote", event.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="h-4 w-4" checked={form.noteOnSticker} onChange={(event) => set("noteOnSticker", event.target.checked)} />اطبع ملاحظة الزبون على استيكر هذا المنتج</label>
        <label className={`flex items-start gap-2 text-sm sm:col-span-2 ${alreadySaved ? "opacity-70" : ""}`}><input type="checkbox" className="mt-0.5 h-4 w-4" checked={alreadySaved || form.saveToCatalog} disabled={alreadySaved} onChange={(event) => set("saveToCatalog", event.target.checked)} /><span>حفظ المنتج في كتالوج المتجر<span className="block text-xs text-muted-foreground">{alreadySaved ? "محفوظ في الكتالوج مسبقاً." : "ينشئ منتجاً جديداً في المتجر بمخزون صفر. بدون هذا الخيار لا يُنشأ أي منتج."}</span></span></label>
        <DialogFooter className="gap-2 sm:col-span-2"><Button type="button" variant="outline" onClick={onClose} disabled={busy}>إلغاء</Button><Button type="submit" className="ajn-op-primary" disabled={!valid || busy}>{busy ? <Loader2 className="animate-spin" /> : <Check />} {initial ? "حفظ التعديل" : "إضافة إلى الحجز"}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** View or edit the notes of one line: the customer note may reach customer papers, the internal one never does. */
function ProductNotesDialog({ line, mode, busy, onMode, onClose, onSave }: { line: ProductLine | null; mode: "view" | "edit"; busy: boolean; onMode: (mode: "view" | "edit") => void; onClose: () => void; onSave: (notes: { customerNote: string | null; internalNote: string | null; noteOnSticker: boolean }) => void }) {
  const [customerNote, setCustomerNote] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [noteOnSticker, setNoteOnSticker] = useState(false);
  useEffect(() => {
    setCustomerNote(line?.customerNote ?? "");
    setInternalNote(line?.internalNote ?? "");
    setNoteOnSticker(Boolean(line?.noteOnSticker));
  }, [line, mode]);
  const block = (title: string, hint: string, value: string | null | undefined) => <section className="space-y-1 rounded-lg border border-border p-3"><h3 className="text-sm font-bold">{title}</h3><p className="text-[11px] text-muted-foreground">{hint}</p>{value?.trim() ? <p className="whitespace-pre-wrap break-words text-sm leading-7">{value}</p> : <p className="text-sm text-muted-foreground">لا توجد ملاحظة.</p>}</section>;
  return <Dialog open={line !== null} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
    <DialogContent dir="rtl" className="max-h-[92dvh] max-w-lg overflow-y-auto">
      <DialogHeader><DialogTitle>ملاحظات {line?.productName ?? "المنتج"}</DialogTitle><DialogDescription>الملاحظة تخص هذا السطر في هذا الحجز فقط، لا منتج المتجر.</DialogDescription></DialogHeader>
      {mode === "view" ? <div className="space-y-3">
        {block("ملاحظة الزبون", line?.noteOnSticker ? "تظهر في مستندات الزبون وتُطبع على الاستيكر." : "تظهر في مستندات الزبون.", line?.customerNote)}
        {block("ملاحظة داخلية", "للكادر والمستودع فقط.", line?.internalNote)}
        <DialogFooter className="gap-2"><Button type="button" variant="outline" onClick={onClose}>إغلاق</Button><Button type="button" className="ajn-op-primary" onClick={() => onMode("edit")}><Pencil /> تعديل الملاحظة</Button></DialogFooter>
      </div> : <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); onSave({ customerNote: customerNote.trim() || null, internalNote: internalNote.trim() || null, noteOnSticker }); }}>
        <label className="block space-y-1 text-xs font-bold">ملاحظة الزبون<span className="block text-[11px] font-normal text-muted-foreground">تظهر في اتفاقية الزبون وفاتورة الحجز.</span><Textarea autoFocus rows={4} maxLength={2000} value={customerNote} onChange={(event) => setCustomerNote(event.target.value)} /></label>
        <label className="block space-y-1 text-xs font-bold">ملاحظة داخلية<span className="block text-[11px] font-normal text-muted-foreground">للكادر والمستودع فقط؛ لا تظهر للزبون.</span><Textarea rows={4} maxLength={2000} value={internalNote} onChange={(event) => setInternalNote(event.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4" checked={noteOnSticker} onChange={(event) => setNoteOnSticker(event.target.checked)} />اطبع ملاحظة الزبون على استيكر هذا المنتج</label>
        <DialogFooter className="gap-2"><Button type="button" variant="outline" onClick={onClose} disabled={busy}>إلغاء</Button><Button type="submit" className="ajn-op-primary" disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <Check />} حفظ الملاحظة</Button></DialogFooter>
      </form>}
    </DialogContent>
  </Dialog>;
}

function ProductsTab({ base, queryKey, booking }: { base: string; queryKey: unknown[]; booking: BookingOperationsBooking }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<ProductLine[] | null>(null);
  const [preview, setPreview] = useState<{ src: string; name: string } | null>(null);
  const [manual, setManual] = useState<{ line: ProductLine | null } | null>(null);
  const [notes, setNotes] = useState<{ lineId: string; mode: "view" | "edit" } | null>(null);
  const [sticker, setSticker] = useState<ProductLine | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const products = useQuery<{ items: ProductLine[]; subtotal: number; stage: string; billing?: { total: number; charged: number | null; paid: number; remaining: number; originalBilling: boolean } }>({ queryKey: [...queryKey, "products"], queryFn: () => adminFetch(`${base}/products?images=1`) });
  const catalog = useQuery<{ data: CatalogItem[] }>({ queryKey: [...queryKey, "catalog", search], queryFn: () => adminFetch(`${base}/catalog?q=${encodeURIComponent(search)}`) });
  const warehouseOptions = useWarehouseOptions();
  const savedLines = (products.data?.items ?? []).filter((line) => line.status !== "released");
  const lines = draft ?? savedLines;
  const subtotal = Math.round(lines.reduce((sum, line) => sum + workspaceProductLineAmount(line), 0) * 100) / 100;
  const billing = products.isError ? undefined : products.data?.billing;
  const charge = billing?.charged;
  const nextTotal = draft && billing && charge != null && !billing.originalBilling
    ? bookingTotalWithProductCharge(billing.total, charge, subtotal) : null;
  const notesLine = notes ? lines.find((line) => line.lineId === notes.lineId) ?? null : null;
  const linkingLine = linking ? lines.find((line) => line.lineId === linking) ?? null : null;
  const refreshProductFinance = () => {
    setDraft(null);
    for (const key of [queryKey, ["admin", "booking-workspace"], ["admin", "booking-center"], ["admin", "customer-account"], ["admin", "statement"]])
      void queryClient.invalidateQueries({ queryKey: key });
  };
  const save = useMutation({
    mutationFn: (products: ProductLine[]) => adminFetch(`${base}/products`, { method: "PUT", body: JSON.stringify({ items: products.map(productLinePayload) }) }),
    onSuccess: () => {
      refreshProductFinance();
      toast({ title: "تم تحديث المنتجات وإجمالي الحجز" });
    },
    onError: (error, products) => {
      const shortage = error instanceof AjNApiError && error.status === 409
        ? bookingStockShortageMessage(error.data, products.filter((line) => !isManualLine(line)).map((line) => ({ ...line, productId: Number(line.productId) })))
        : undefined;
      toast({
        title: "تعذر حجز المنتجات",
        description: shortage ? <span className="whitespace-pre-line break-words">{shortage}</span> : apiErrorMessage(error),
        variant: "destructive",
      });
    },
  });
  // A saved line's notes are written at once (no stock or total change); an unsaved one waits for «حفظ».
  const saveNotes = useMutation({
    mutationFn: async ({ line, values }: { line: ProductLine; values: { customerNote: string | null; internalNote: string | null; noteOnSticker: boolean } }) => {
      const saved = Boolean(line.lineId && savedLines.some((entry) => entry.lineId === line.lineId));
      if (saved) await adminFetch(`${base}/products`, { method: "POST", body: JSON.stringify({ action: "notes", lineId: line.lineId, ...values }) });
      return saved;
    },
    onSuccess: (saved, { line, values }) => {
      setDraft((current) => current ? current.map((entry) => entry.lineId === line.lineId ? { ...entry, ...values } : entry) : current);
      if (saved) void queryClient.invalidateQueries({ queryKey });
      setNotes(null);
      toast({ title: saved ? "تم حفظ الملاحظة" : "أُضيفت الملاحظة؛ تُحفظ مع المنتجات" });
    },
    onError: (error) => toast({ title: "تعذر حفظ الملاحظة", description: apiErrorMessage(error), variant: "destructive" }),
  });
  const action = useMutation({ mutationFn: (name: string) => adminFetch(`${base}/products`, { method: "POST", body: JSON.stringify({ action: name }) }), onSuccess: () => { refreshProductFinance(); toast({ title: "تم تحديث حركة المنتجات وإجمالي الحجز" }); }, onError: (error) => toast({ title: "تعذر تحديث المنتجات", description: apiErrorMessage(error), variant: "destructive" }) });
  const catalogLine = (item: CatalogItem, keep?: ProductLine): ProductLine => ({
    id: keep?.id ?? -Date.now(), lineId: keep?.lineId ?? newProductLineId(), kind: "catalog", linked: true,
    imageUrl: item.imageUrl ?? keep?.imageUrl ?? null, productId: item.id, variantId: null, productName: item.name, variantLabel: null, color: null, size: null,
    quantity: keep?.quantity ?? 1, unitPrice: keep ? keep.unitPrice : item.price, discount: keep?.discount ?? 0, total: keep?.total ?? item.price,
    customerNote: keep?.customerNote ?? null, internalNote: keep?.internalNote ?? null, noteOnSticker: Boolean(keep?.noteOnSticker),
    status: "draft", available: item.available, reserved: item.reserved, barcode: item.barcode, category: item.category ?? keep?.category ?? null, stockOwnerName: item.stockOwnerName ?? null, variants: item.variants,
  });
  const add = (item: CatalogItem) => {
    // Linking turns the chosen manual line into this store product: same line, notes and agreed price.
    if (linkingLine) {
      setDraft(lines.map((line) => line.lineId === linkingLine.lineId ? catalogLine(item, line) : line));
      setLinking(null);
      setSearch("");
      toast({ title: "تم ربط المنتج بالمخزون", description: "احفظ لحجز الكمية من المخزون." });
      return;
    }
    if (lines.some((line) => line.productId === item.id && line.variantId == null)) return;
    setDraft([...lines, catalogLine(item)]);
  };
  const update = (index: number, patch: Partial<ProductLine>) => setDraft(lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line));
  const duplicate = (index: number) => {
    const source = lines[index];
    setDraft([...lines.slice(0, index + 1), { ...source, id: -Date.now(), lineId: newProductLineId(), status: isManualLine(source) ? "manual" : "draft" }, ...lines.slice(index + 1)]);
  };
  const remove = (index: number) => setDraft(lines.filter((_, lineIndex) => lineIndex !== index));
  const submitManual = (line: ProductLine) => {
    const exists = lines.some((entry) => entry.lineId === line.lineId);
    setDraft(exists ? lines.map((entry) => entry.lineId === line.lineId ? line : entry) : [...lines, line]);
    setManual(null);
  };
  const startLinking = (line: ProductLine) => {
    setLinking(line.lineId ?? null);
    setSearch(line.productName);
    window.requestAnimationFrame(() => document.getElementById("booking-product-search")?.focus());
  };
  const stockless = <span className="ajn-op-muted">—</span>;
  return <div className="ajn-op-tab-panel ajn-op-products-panel">
    <div className="ajn-op-section-head"><div><ShoppingBag /><span><small>المتجر والمخزون</small><h2>منتجات الحجز</h2></span></div><div className="ajn-op-actions"><OperationStatus value={products.data?.stage ?? "draft"} /><Button className="ajn-op-import" onClick={() => document.getElementById("booking-product-search")?.focus()}><ShoppingBag /> استيراد من المتجر</Button><Button variant="outline" onClick={() => setManual({ line: null })} disabled={products.isLoading || products.isError}><PackagePlus /> إضافة منتج يدوي</Button><Button variant="outline" onClick={() => action.mutate("release")} disabled={action.isPending || !lines.length}><RotateCcw /> تحرير الحجز</Button><Button className="ajn-op-primary" onClick={() => save.mutate(lines)} disabled={save.isPending || action.isPending || products.isError || (draft === null && !lines.length)}>{save.isPending ? <Loader2 className="animate-spin" /> : <Check />} حفظ وحجز المخزون</Button></div></div>
    {billing ? <section className="ajn-op-cash-link mb-4" aria-label="تأثير المنتجات على مبلغ الحجز">
      <dl className="ajn-op-cash-figures">
        <div><dt>المنتجات المحسوبة بالحجز</dt><dd>{charge == null ? "بحاجة إلى مطابقة" : money(charge)}</dd></div>
        {charge != null ? <div><dt>صافي بقية الحجز</dt><dd>{money(billing.total - charge)}</dd></div> : null}
        <div><dt>إجمالي الحجز المحفوظ</dt><dd>{money(billing.total)}</dd></div>
        <div><dt>المدفوع المسجّل</dt><dd>{money(billing.paid)}</dd></div>
        <div><dt>المتبقي المحفوظ</dt><dd>{money(billing.remaining)}</dd></div>
      </dl>
      {billing.originalBilling ? <p className="ajn-op-cash-aside">تعديل مبلغ هذا الحجز يتم من الفاتورة أو الطلب الأصلي.</p>
        : charge !== products.data?.subtotal ? <p className="ajn-op-cash-note is-warn" role="status">مجموع سطور المنتجات الحالية {money(products.data?.subtotal ?? 0)}. راجع الفرق مع المبلغ المحسوب على الحجز.</p> : null}
      {nextTotal != null ? <dl className="ajn-op-cash-figures mt-3" aria-label="معاينة المبالغ بعد الحفظ">
        <div><dt>مجموع المنتجات بعد التعديل</dt><dd>{money(subtotal)}</dd></div>
        <div><dt>إجمالي الحجز المتوقع بعد الحفظ</dt><dd>{money(nextTotal)}</dd></div>
        <div><dt>المتبقي المتوقع بعد الحفظ</dt><dd>{money(Math.max(0, nextTotal - billing.paid))}</dd></div>
      </dl> : null}
    </section> : null}
    {linkingLine ? <div className="ajn-op-link-banner" role="status"><Link2 /><p>اختر من نتائج البحث منتج المتجر الذي يقابل <b>«{linkingLine.productName}»</b>. يبقى السعر والكمية والملاحظات كما هي، ويُحجز المخزون عند الحفظ.</p><Button variant="outline" size="sm" onClick={() => { setLinking(null); setSearch(""); }}>إلغاء الربط</Button></div> : null}
    <div className="ajn-op-picker"><Search /><Input id="booking-product-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث باسم المنتج أو الباركود" /><div className="ajn-op-picker-results">{catalog.data?.data?.map((item) => <Button variant="ghost" key={item.id} type="button" onClick={() => add(item)} disabled={item.available <= 0}><ProductThumb src={item.imageUrl} name={item.name} /><span><b>{item.name}</b><small>{item.stockOwnerName ? `مخزون مشترك مع ${item.stockOwnerName}` : item.barcode || item.category || "منتج متجر"}</small></span><span><strong>{item.available}</strong><small>متاح</small></span>{linkingLine ? <Link2 /> : <Plus />}</Button>)}</div></div>
    <QueryState loading={products.isLoading} error={products.error} empty={!lines.length}><div className="ajn-op-table-wrap"><table className="ajn-op-table ajn-op-products-table"><thead><tr><th>المنتج</th><th>الفئة</th><th>المتغير</th><th>اللون</th><th>المخزن</th><th>المتاح</th><th>المحجوز</th><th>المطلوب</th><th>المجهز</th><th>المسلّم</th><th>السعر</th><th>الخصم</th><th>الإجمالي</th><th>الحالة</th><th aria-label="إجراءات السطر" /></tr></thead><tbody>{lines.map((line, index) => {
      const manualLine = isManualLine(line);
      const item = manualLine ? undefined : catalog.data?.data.find((entry) => entry.id === line.productId);
      const variants = item?.variants ?? line.variants ?? [];
      const prepared = line.status === "consumed" ? line.quantity : 0;
      const hasNotes = lineHasNotes(line);
      return <tr key={productLineRowKey(line, index)} className={linking && line.lineId === linking ? "is-linking" : undefined}>
        <td><div className="ajn-op-product-cell"><ProductThumb src={line.imageUrl ?? item?.imageUrl} name={line.productName} onOpen={(src) => setPreview({ src, name: line.productName })} /><span>
          <b>{line.productName}</b>
          {manualLine ? <span className="ajn-op-line-tags"><span className="ajn-op-line-tag">إضافة يدوية</span>{line.savedProductId ? <span className="ajn-op-line-tag is-quiet">محفوظ في الكتالوج</span> : null}</span>
            : <small>{line.stockOwnerName ? `مخزون مشترك مع ${line.stockOwnerName}` : line.barcode}</small>}
          {hasNotes ? <button type="button" className="ajn-op-line-note" onClick={() => line.lineId && setNotes({ lineId: line.lineId, mode: "view" })} aria-label={`عرض ملاحظات ${line.productName}`}><StickyNote /><span>{line.customerNote?.trim() ? <><small>للزبون: </small>{line.customerNote}</> : <><small>داخلية: </small>{line.internalNote}</>}{line.customerNote?.trim() && line.internalNote?.trim() ? <small> · وملاحظة داخلية</small> : null}</span></button> : null}
        </span></div></td>
        <td>{manualLine ? line.category || "—" : item?.category || line.category || "متجر AJN"}</td>
        <td>{manualLine ? line.size || "—" : <select value={line.variantId ?? ""} onChange={(event) => { const variantId = event.target.value ? Number(event.target.value) : null; const variant = variants.find((entry) => entry.id === variantId); update(index, { variantId, variantLabel: variant ? [variant.color, variant.size].filter(Boolean).join(" / ") : null, color: variant?.color ?? null, size: variant?.size ?? null, available: variant?.available ?? item?.available ?? line.available }); }}><option value="">بدون متغير</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{[variant.color, variant.size].filter(Boolean).join(" / ")} · متاح {variant.available}</option>)}</select>}</td>
        <td>{line.color || "—"}</td>
        <td>{manualLine ? stockless : <select aria-label={`مخزن ${line.productName}`} value={line.warehouseId ?? ""} disabled={line.status === "consumed"} onChange={(event) => update(index, { warehouseId: event.target.value ? Number(event.target.value) : null })}><option value="">الرئيسي</option>{(warehouseOptions.data?.data ?? []).filter((row) => !row.isMain && row.isActive).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>}</td>
        <td className={!manualLine && line.quantity > Number(line.available ?? 0) ? "is-danger" : ""}>{manualLine ? stockless : line.available}</td>
        <td>{manualLine ? stockless : line.reserved}</td>
        <td><Input type="number" min={1} value={line.quantity} onChange={(event) => update(index, { quantity: Math.max(1, Number(event.target.value) || 1) })} aria-label={`كمية ${line.productName}`} /></td>
        <td>{manualLine ? stockless : prepared}</td>
        <td>{manualLine ? stockless : prepared}</td>
        <td><Input type="number" min={0} value={line.unitPrice} onChange={(event) => update(index, { unitPrice: Math.max(0, Number(event.target.value) || 0) })} aria-label={`سعر ${line.productName}`} /></td>
        <td><Input type="number" min={0} value={line.discount} onChange={(event) => update(index, { discount: Math.max(0, Number(event.target.value) || 0) })} aria-label={`خصم ${line.productName}`} /></td>
        <td>{money(workspaceProductLineAmount(line))}</td>
        <td>{manualLine ? <OperationStatus value="manual" label="غير مرتبط بالمخزون" /> : <OperationStatus value={line.status} />}</td>
        <td><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`إجراءات ${line.productName}`}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end" className="min-w-[12rem]">
          {hasNotes ? <>
            <DropdownMenuItem onSelect={() => line.lineId && setNotes({ lineId: line.lineId, mode: "view" })}><StickyNote className="h-4 w-4" /> عرض الملاحظة</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => line.lineId && setNotes({ lineId: line.lineId, mode: "edit" })}><Pencil className="h-4 w-4" /> تعديل الملاحظة</DropdownMenuItem>
          </> : <DropdownMenuItem onSelect={() => line.lineId && setNotes({ lineId: line.lineId, mode: "edit" })}><StickyNote className="h-4 w-4" /> إضافة ملاحظة</DropdownMenuItem>}
          {manualLine ? <DropdownMenuItem onSelect={() => setManual({ line })}><Pencil className="h-4 w-4" /> تعديل بيانات المنتج</DropdownMenuItem> : null}
          <DropdownMenuItem onSelect={() => duplicate(index)}><Copy className="h-4 w-4" /> نسخ المنتج</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSticker(line)}><Printer className="h-4 w-4" /> طباعة استيكر</DropdownMenuItem>
          {manualLine ? <DropdownMenuItem onSelect={() => startLinking(line)}><Link2 className="h-4 w-4" /> ربط بمنتج من المخزون</DropdownMenuItem> : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => remove(index)}><Trash2 className="h-4 w-4" /> حذف المنتج</DropdownMenuItem>
        </DropdownMenuContent></DropdownMenu></td>
      </tr>; })}</tbody><tfoot><tr><td colSpan={12}>إجمالي منتجات الحجز</td><td>{money(subtotal)}</td><td colSpan={2} /></tr></tfoot></table></div>{draft !== null ? <p className="ajn-op-draft-hint" role="status">تغييرات غير محفوظة. اضغط «حفظ وحجز المخزون» لتثبيتها وتحديث إجمالي الحجز.</p> : null}</QueryState>
    <ProductImagePreview image={preview} onClose={() => setPreview(null)} />
    <ManualProductDialog open={manual !== null} initial={manual?.line ?? null} onClose={() => setManual(null)} onSubmit={submitManual} />
    <ProductNotesDialog line={notesLine} mode={notes?.mode ?? "view"} busy={saveNotes.isPending} onMode={(mode) => setNotes((current) => current ? { ...current, mode } : current)} onClose={() => setNotes(null)} onSave={(values) => notesLine && saveNotes.mutate({ line: notesLine, values })} />
    <BookingProductStickerDialog booking={booking} line={sticker} onOpenChange={(open) => { if (!open) setSticker(null); }} />
  </div>;
}

type CustodyPreviewAsset = { groupId: number; groupName: string; employeeId: number; employeeName: string; productId: number; name: string; assetCode: string; condition: string; available: boolean; reason?: string | null; conflictBooking?: string | null };

function FixedCustodyPanel({ base, queryKey }: { base: string; queryKey: unknown[] }) {
  const qc = useQueryClient(); const { toast } = useToast(); const [employeeIds, setEmployeeIds] = useState<number[]>([]);
  const staff = useQuery<Array<{ id: number; fullName?: string; username?: string }>>({ queryKey: ["admin", "staff"], queryFn: () => adminFetch("/admin/staff"), staleTime: 300000 });
  const preview = useQuery<{ employeeIds: number[]; assets: CustodyPreviewAsset[]; reservations: any[]; timingIncomplete?: boolean }>({ queryKey: [...queryKey, "fixed-custody", employeeIds.join(",")], queryFn: () => adminFetch(`${base}/custody${employeeIds.length ? `?employeeIds=${employeeIds.join(",")}` : ""}`) });
  useEffect(() => { if (!employeeIds.length && preview.data?.employeeIds?.length) setEmployeeIds(preview.data.employeeIds); }, [employeeIds.length, preview.data?.employeeIds]);
  const action = useMutation({ mutationFn: (payload: any) => adminFetch(`${base}/custody`, { method: "POST", body: JSON.stringify(payload) }), onSuccess: (_, payload) => { qc.invalidateQueries({ queryKey }); qc.invalidateQueries({ queryKey: [...queryKey, "fixed-custody"] }); toast({ title: payload.action === "reserve" ? "تم حجز المعدات المتاحة للعهدة" : "تم تحديث موظفي العهدة" }); }, onError: (error: any) => toast({ title: "تعذر تنفيذ عملية العهدة", description: error?.message, variant: "destructive" }) });
  const grouped = useMemo(() => { const map = new Map<string, CustodyPreviewAsset[]>(); for (const a of preview.data?.assets ?? []) { const list = map.get(a.employeeName) ?? []; list.push(a); map.set(a.employeeName, list); } return [...map.entries()]; }, [preview.data]);
  const toggle = (id: number) => setEmployeeIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  return <section className="mb-4 rounded-xl border border-primary/25 bg-primary/[0.035] p-4"><div className="mb-3 flex flex-wrap items-start justify-between gap-2"><div><div className="flex items-center gap-2 font-bold"><UserRound className="h-4 w-4 text-primary" /> معدات عهدة الموظفين</div><p className="mt-1 text-xs text-muted-foreground">لا يُحجز أي أصل قبل حفظ الحجز أدناه.</p></div><Badge variant="outline">{preview.isError ? "غير متاح" : `${preview.data?.assets.length ?? 0} أصل`}</Badge></div>{preview.isError ? <div role="alert" className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm"><p>تعذر تحميل معدات العهدة؛ لا يمكن اعتماد التوفر.</p><Button type="button" variant="outline" className="mt-2 min-h-11" onClick={() => void preview.refetch()}>إعادة المحاولة</Button></div> : null}{preview.data?.timingIncomplete ? <p role="status" className="mb-3 text-sm font-medium">حدد فترة تشغيل الموارد أعلاه قبل حجز معدات عهدة الموظف.</p> : null}<div className="mb-3 flex flex-wrap gap-2">{staff.data?.map((s) => <Button variant="ghost" key={s.id} type="button" onClick={() => toggle(s.id)} className={`rounded-full border px-3 py-1.5 text-xs font-medium ${employeeIds.includes(s.id) ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}>{s.fullName || s.username}</Button>)}</div><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={action.isPending} onClick={() => action.mutate({ action: "set-employees", employeeIds })}>حفظ الموظفين ومعاينة المعدات</Button><Button size="sm" disabled={action.isPending || preview.isFetching || preview.isError || preview.data?.timingIncomplete || !preview.data?.assets.length} onClick={() => action.mutate({ action: "reserve", employeeIds })}><PackageCheck className="h-4 w-4" /> حفظ وحجز المعدات المتاحة</Button>{preview.data?.reservations?.length ? <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate({ action: "release" })}>تحرير الحجز</Button> : null}</div>{preview.isError ? null : preview.isLoading ? <Skeleton className="mt-3 h-16" /> : grouped.length ? <div className="mt-3 grid gap-2 md:grid-cols-2">{grouped.map(([employee, assets]) => <div key={employee} className="rounded-lg border border-border/40 bg-background/60 p-3"><p className="mb-2 text-sm font-bold">{employee}</p>{assets.map((a) => <div key={a.productId} className="flex items-center justify-between gap-2 border-t border-border/25 py-2 text-xs"><span><b className="text-sm">{a.name}</b><small className="mr-2 font-mono text-muted-foreground">{a.assetCode}</small></span><span className={a.available ? "text-emerald-600" : "text-destructive"}>{a.available ? "متاح" : a.conflictBooking || a.reason || "المعدة غير متاحة"}</span></div>)}</div>)}</div> : employeeIds.length ? <p className="mt-3 text-sm text-muted-foreground">لا توجد مجموعة عهدة نشطة للموظفين المحددين.</p> : null}</section>;
}

function AssetsTab({ base, queryKey,onSaved }: { base: string; queryKey: unknown[];onSaved?:()=>void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [returning, setReturning] = useState<AssetRow | null>(null);
  const [returnForm, setReturnForm] = useState({ problem: "none", description: "", estimatedCost: "", usageHours: "", managerApproval: false });
  const assets = useQuery<{ assets: AssetRow[] }>({ queryKey: [...queryKey, "assets"], queryFn: () => adminFetch(`${base}/assets`) });
  const catalog = useQuery<{ data: CatalogItem[] }>({ queryKey: [...queryKey, "asset-catalog", search], queryFn: () => adminFetch(`${base}/catalog?q=${encodeURIComponent(search)}`) });
  const mutation = useMutation({ mutationFn: (input: Record<string, any>) => adminFetch(`${base}/assets`, { method: "POST", body: JSON.stringify({ ...input, confirmation: true }) }), onSuccess: () => { setReturning(null); queryClient.invalidateQueries({ queryKey }); toast({ title: "تم تحديث الأصل" }); }, onError: (error: any) => toast({ title: "تعذر تحديث الأصل", description: error?.message, variant: "destructive" }) });
  const act = (row: AssetRow, mode: string) => mutation.mutate({ mode, productId: row.productId, quantity: row.quantity });
  const [quantityTarget, setQuantityTarget] = useState<QuantityBookingTarget | null>(null);
  const [loadingReturnTarget,setLoadingReturnTarget]=useState<QuantityBookingTarget|null>(null);
  const quantityTargetFor = (row: AssetRow): QuantityBookingTarget => ({
    productId: row.productId,
    name: row.name,
    unit: row.unit,
    available: row.available,
    inWarehouse: row.inWarehouse,
    quantity: row.quantity,
    reserved: row.reserved,
    prepared: row.prepared,
    checkedOutTotal: row.checkedOutTotal,
    outstanding: row.outstanding,
    returnedGood: row.returnedGood,
    damaged: row.damaged,
    missing: row.missing,
    stage: row.stage,
  });
  return <div className="ajn-op-tab-panel ajn-op-assets-panel">
    <div className="ajn-op-section-head"><div><PackageCheck /><span><small>دورة حياة الأصل</small><h2>أصول الحجز</h2></span></div><div className="ajn-op-actions"><Badge variant="outline">{assets.data?.assets.length ?? 0} أصل</Badge><Button className="ajn-op-import is-asset" onClick={() => document.getElementById("booking-asset-search")?.focus()}><PackageCheck /> إضافة أصل</Button><Button variant="outline" asChild><Link href="/admin/assets">فتح إدارة الأصول</Link></Button></div></div>
    <BookingResourceWindowPanel base={base} queryKey={queryKey} onSaved={onSaved} optional />
    <BookingConflictReportPanel base={base} queryKey={queryKey} />
    <KoshaEquipmentImport base={base} queryKey={queryKey} />
    <FixedCustodyPanel base={base} queryKey={queryKey} />
    <section aria-label="مجموعات التجهيز" className="flex min-w-0 flex-col gap-3"><h3 className="font-semibold">مجموعات التجهيز</h3><Suspense fallback={<Skeleton className="h-28"/>}><BookingPreparationDetail card={{source:base.includes("/kosha/")?"kosha":"service",id:Number(base.split("/").at(-1))}}/></Suspense></section>
    <div className="ajn-op-picker"><Search /><Input id="booking-asset-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث عن أصل بالاسم أو الباركود" /><div className="ajn-op-picker-results">{catalog.data?.data.filter((item) => item.isAsset).slice(0, 8).map((item) => <Button variant="ghost" key={item.id} type="button" onClick={() => {
      const linked = assets.data?.assets.find((row) => row.productId === item.id);
      if (item.trackingMode === "quantity") setQuantityTarget(linked ? quantityTargetFor(linked) : { productId: item.id, name: item.name, unit: item.unitOfMeasure, available: item.available, quantity: 1 });
      else mutation.mutate({ mode: "link", productId: item.id, quantity: 1 });
    }} disabled={mutation.isPending || ["maintenance", "lost", "retired", "locked", "sold", "disposed"].includes(String(item.profileStatus))}><ProductThumb src={item.imageUrl} name={item.name} /><span><b>{item.name}</b><small>{item.trackingMode === "quantity" ? `متعدد الكمية · ${item.unitOfMeasure ?? "قطعة"}` : item.barcode || "أصل تشغيلي"}</small></span><span><strong>{item.available}</strong><small>{item.trackingMode === "quantity" ? "متاح بتاريخ الحجز" : "متاح"}</small></span><Plus /></Button>)}</div></div>
    <QueryState loading={assets.isLoading} error={assets.error} empty={!assets.data?.assets.length}><div className="ajn-op-table-wrap"><table className="ajn-op-table ajn-op-assets-table"><thead><tr><th>الأصل</th><th>QR</th><th>الموظف المسؤول</th><th>وقت التسليم</th><th>وقت الإرجاع</th><th>المستودع</th><th>الكمية</th><th>المتاح</th><th>المحجوز</th><th>الخارج</th><th>المرتجع</th><th>الصحة</th><th>القيمة الحالية</th><th>الحالة</th><th>الإجراء</th></tr></thead><tbody>{assets.data?.assets.map((row) => <tr key={row.productId}><td><b>{row.name}</b><small>{row.assetCode}{row.serialNumber ? ` · ${row.serialNumber}` : ""}{row.trackingMode === "quantity" ? " · متعدد الكمية" : ""}</small></td><td><span className="ajn-op-qr-cell"><QrCode /> {row.qrToken ? "مسجل" : "—"}</span></td><td>{row.responsibleStaffName ? <b>عهدة {row.responsibleStaffName}</b> : "—"}</td><td className="whitespace-nowrap">{row.checkoutAt ? readableDate(row.checkoutAt) : "—"}</td><td className="whitespace-nowrap">{row.returnedAt ? readableDate(row.returnedAt) : "—"}</td><td>{row.warehouse || row.location || "المستودع الرئيسي"}</td>{row.trackingMode === "quantity" ? <><td><b>{row.quantity}</b><small>{row.unit ?? "قطعة"} · مجهّز {row.prepared ?? 0}</small></td><td>{row.available}<small>يبقى {row.availableAfterBooking ?? 0}</small></td><td>{row.reserved}</td><td>{row.out}<small>من {row.checkedOutTotal ?? 0}</small></td><td>{row.returned}{row.damaged || row.missing ? <small className="text-destructive">تالف {row.damaged} · مفقود {row.missing}</small> : null}</td></> : <><td>{row.quantity}</td><td>{row.available}</td><td>{row.reserved}</td><td>{row.out}</td><td>{row.returned}</td></>}<td><span className={row.healthScore < 60 ? "ajn-op-health is-low" : "ajn-op-health"}>{row.healthScore}%</span></td><td>{money(row.currentValue)}</td><td><OperationStatus value={row.stage} /></td><td><div className="ajn-op-table-actions">{row.trackingMode === "quantity" ? <>{row.stage !== "completed" && <Button size="sm" onClick={() => setQuantityTarget(quantityTargetFor(row))}><Barcode /> إدارة الكمية</Button>}{(row.checkedOutTotal ?? 0) > 0 && (row.outstanding ?? 0) === 0 && row.stage !== "completed" && <Button size="sm" variant="outline" onClick={() => mutation.mutate({ mode: "inspect", productId: row.productId, quantity: Math.max(1, row.checkedOutTotal ?? 1) })}><ClipboardCheck /> فحص</Button>}</> : <>{row.stage === "linked" && <Button size="sm" onClick={() => act(row, "reserve")}>حجز</Button>}{row.stage === "reserved" && <Button size="sm" onClick={() => act(row, "pick")}><Barcode /> تجهيز</Button>}{row.stage === "picked" && <Button size="sm" onClick={() => act(row, "checkout")}><QrCode /> إخراج</Button>}{row.stage === "out" && <Button size="sm" onClick={() => { setReturning(row); setReturnForm({ problem: "none", description: "", estimatedCost: "", usageHours: "", managerApproval: false }); }}><RotateCcw /> إرجاع</Button>}{row.stage === "returned" && <Button size="sm" onClick={() => mutation.mutate({ mode: "inspect", productId: row.productId, quantity: row.quantity, usageHours: Number(returnForm.usageHours || 0), problem: row.problem || "none" })}><ClipboardCheck /> فحص</Button>}</>}<DropdownMenu dir="rtl"><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={`المزيد للأصل ${row.name}`}><MoreHorizontal /></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem asChild><Link href={`/admin/products?focus=${row.productId}`}><PackageCheck /> جواز الأصل</Link></DropdownMenuItem>{!row.out && !(row.trackingMode === "quantity" && (row.checkedOutTotal ?? 0) > 0) && <DropdownMenuItem onSelect={() => act(row, "unlink")} className="text-destructive"><RotateCcw /> إزالة من الحجز</DropdownMenuItem>}</DropdownMenuContent></DropdownMenu></div></td></tr>)}</tbody></table></div></QueryState>
    <BookingLoadingPanel endpoint={`${base}/loading`} queryKey={queryKey} onReturn={(line)=>{
      if(line.origin.startsWith("work-order:")){window.location.assign(`/staff/koshas/work-orders/${line.origin.split(":")[1]}`);return}
      const row=assets.data?.assets.find(asset=>asset.productId===line.productId);
      if(!row||assets.isError){toast({title:"حدّث قائمة الأصول الأصلية قبل الإرجاع",variant:"destructive"});return}
      if(row.trackingMode==="quantity")setLoadingReturnTarget(quantityTargetFor(row));
      else{setReturning(row);setReturnForm({problem:"none",description:"",estimatedCost:"",usageHours:"",managerApproval:false});}
    }}/>
    <QuantityBookingAssetDialog endpoint={`${base}/assets`} target={loadingReturnTarget} initialMode="return" allowedModes={["return"]} onClose={()=>setLoadingReturnTarget(null)} onDone={()=>queryClient.invalidateQueries({queryKey})}/>
    <QuantityBookingAssetDialog endpoint={`${base}/assets`} target={quantityTarget} onClose={() => setQuantityTarget(null)} onDone={() => queryClient.invalidateQueries({ queryKey })} />
    {returning && <section className="ajn-op-return-panel"><div><RotateCcw /><span><small>فحص الإرجاع</small><h3>{returning.name}</h3></span><Button variant="ghost" onClick={() => setReturning(null)}>إغلاق</Button></div><div className="ajn-op-return-grid"><div><Label htmlFor="asset-problem">هل يوجد تلف أو نقص؟</Label><select id="asset-problem" value={returnForm.problem} onChange={(event) => setReturnForm({ ...returnForm, problem: event.target.value })}><option value="none">لا، الأصل سليم</option><option value="damaged">نعم، يوجد تلف</option><option value="missing">نعم، يوجد نقص / فقدان</option></select></div><div><Label htmlFor="asset-hours">ساعات الاستخدام</Label><Input id="asset-hours" type="number" min={0} value={returnForm.usageHours} onChange={(event) => setReturnForm({ ...returnForm, usageHours: event.target.value })} /></div>{returnForm.problem !== "none" && <><div className="sm:col-span-2"><Label htmlFor="asset-description">وصف الحالة *</Label><Textarea id="asset-description" value={returnForm.description} onChange={(event) => setReturnForm({ ...returnForm, description: event.target.value })} placeholder="اكتب تفاصيل التلف أو الجزء المفقود" /></div><div><Label htmlFor="asset-cost">التكلفة التقديرية</Label><Input id="asset-cost" type="number" min={0} value={returnForm.estimatedCost} onChange={(event) => setReturnForm({ ...returnForm, estimatedCost: event.target.value })} /></div>{returnForm.problem === "missing" && <label className="ajn-op-check"><input type="checkbox" checked={returnForm.managerApproval} onChange={(event) => setReturnForm({ ...returnForm, managerApproval: event.target.checked })} /> اعتماد المدير على تسجيل النقص</label>}</>}</div><Button className="ajn-op-primary" disabled={mutation.isPending || (returnForm.problem !== "none" && !returnForm.description.trim())} onClick={() => mutation.mutate({ mode: "return", productId: returning.productId, custodyId: returning.custodyId ?? undefined, quantity: returning.quantity, problem: returnForm.problem, description: returnForm.description, estimatedCost: Number(returnForm.estimatedCost || 0), managerApproval: returnForm.managerApproval })}>تأكيد الإرجاع وإرسال الأصل للفحص</Button></section>}
  </div>;
}

function WarehouseTab({ base, queryKey, overview, onStage }: { base: string; queryKey: unknown[]; overview?: OverviewData; onStage: (stage: string, label: string) => void }) {
  const assets = useQuery<{ assets: AssetRow[] }>({ queryKey: [...queryKey, "warehouse-assets"], queryFn: () => adminFetch(`${base}/assets`) });
  const products = useQuery<{ items: ProductLine[] }>({ queryKey: [...queryKey, "warehouse-products"], queryFn: () => adminFetch(`${base}/products`) });
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><Warehouse /><span><small>التجهيز والخروج والإرجاع</small><h2>عمليات المستودع</h2></span></div><Button variant="outline" asChild><Link href="/admin/warehouse"><Warehouse /> فتح المستودع الرئيسي</Link></Button></div><WorkflowRail title="حركة الحجز داخل المستودع" icon={Warehouse} steps={WAREHOUSE_STEPS} current={overview?.warehouseStage ?? "reserved"} onStep={onStage} /><div className="ajn-op-warehouse-columns"><section><h3><ShoppingBag /> المنتجات المحجوزة <Badge variant="outline">{products.data?.items.length ?? 0}</Badge></h3>{products.data?.items.map((item) => <div key={item.id}><span><b>{item.productName}</b><small>{item.variantLabel || item.barcode || "بدون متغير"}</small></span><strong>{item.quantity}</strong><OperationStatus value={item.status} /></div>)}</section><section><h3><PackageCheck /> الأصول والمعدات <Badge variant="outline">{assets.data?.assets.length ?? 0}</Badge></h3>{assets.data?.assets.map((item) => <div key={item.productId}><span><b>{item.name}</b><small>{item.assetCode}</small></span><strong>{item.quantity}</strong><OperationStatus value={item.stage} /></div>)}</section></div><section className="ajn-op-scan"><QrCode /><div><h3>المسح والتوقيع</h3><p>استخدم شاشة حركة الأصل لمسح QR أو الباركود، وسيُحفظ الموظف والتاريخ والوقت داخل سجل الحجز.</p></div><Button variant="outline" asChild><Link href="/admin/asset-movements">فتح شاشة المسح</Link></Button></section><div className="ajn-op-print-actions"><Button variant="outline" onClick={() => window.print()}><Printer /> قائمة التجهيز</Button><Button variant="outline" onClick={() => window.print()}><Printer /> قائمة التحميل</Button><Button variant="outline" onClick={() => window.print()}><Printer /> قائمة الإرجاع</Button><Button variant="outline" onClick={() => window.print()}><Printer /> قائمة الفحص</Button></div></div>;
}

function DepreciationTab({ base, queryKey }: { base: string; queryKey: unknown[] }) {
  const query = useQuery<{ assets: AssetRow[] }>({ queryKey: [...queryKey, "depreciation"], queryFn: () => adminFetch(`${base}/depreciation`) });
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><ArchiveRestore /><span><small>الأثر التشغيلي فقط</small><h2>إهلاك واستخدام الأصول</h2></span></div><div className="ajn-op-safe-note"><ShieldAlert /> الحجز لا ينشر قيد إهلاك تلقائياً</div></div><QueryState loading={query.isLoading} error={query.error} empty={!query.data?.assets.length}><div className="ajn-op-table-wrap"><table className="ajn-op-table"><thead><tr><th>الأصل</th><th>طريقة الإهلاك</th><th>قيمة الشراء</th><th>القيمة الحالية</th><th>الإهلاك</th><th>الاستخدامات</th><th>الساعات</th><th>الصحة</th><th>آخر عميل</th><th>الصيانة</th></tr></thead><tbody>{query.data?.assets.map((row) => <tr key={row.productId}><td><b>{row.name}</b><small>{row.assetCode}</small></td><td>{row.depreciationMethod}{row.automaticDepreciation ? <Badge>تلقائي</Badge> : <Badge variant="outline">يدوي</Badge>}</td><td>{money(row.purchaseValue)}</td><td>{money(row.currentValue)}</td><td>{money(row.depreciationAmount)}</td><td>{row.usageCount}</td><td>{row.usageHours}</td><td><span className={row.healthScore < 60 ? "is-danger" : "is-positive"}>{row.healthScore}%</span></td><td>{row.lastCustomer || "—"}</td><td>{row.maintenanceRequired ? <OperationStatus value="maintenance" label="مطلوبة" /> : readableDate(row.nextMaintenanceDate)}</td></tr>)}</tbody></table></div></QueryState></div>;
}

function InventoryTab({ base, queryKey }: { base: string; queryKey: unknown[] }) {
  const query = useQuery<{ data: any[] }>({ queryKey: [...queryKey, "inventory"], queryFn: () => adminFetch(`${base}/inventory`) });
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><Boxes /><span><small>سجل المخزون الأصلي</small><h2>حركات المخزون</h2></span></div><Button variant="outline" asChild><Link href="/admin/inventory">فتح المخزون</Link></Button></div><QueryState loading={query.isLoading} error={query.error} empty={!query.data?.data.length}><div className="ajn-op-table-wrap"><table className="ajn-op-table"><thead><tr><th>رقم الحركة</th><th>التاريخ والوقت</th><th>المنتج</th><th>الكمية</th><th>الاتجاه</th><th>السبب</th><th>الموظف</th></tr></thead><tbody>{query.data?.data.map((row) => <tr key={row.id}><td>#{row.id}</td><td>{readableDate(row.createdAt)}</td><td>#{row.productId ?? "—"}</td><td className={Number(row.quantityChange) < 0 ? "is-danger" : "is-positive"}>{Number(row.quantityChange) > 0 ? "+" : ""}{row.quantityChange}</td><td>{Number(row.quantityChange) < 0 ? "صرف" : "إرجاع"}</td><td>{row.reason}</td><td>{row.createdByName || "النظام"}</td></tr>)}</tbody></table></div></QueryState></div>;
}

// Portal/department labels for the preparation sheet — mirror booking-center's
// SERVICE_META keys so each booking service maps to a readable Arabic section.
const PREP_DEPARTMENT_LABELS: Record<string, string> = {
  kosha: "قسم الكوشة",
  photography: "قسم التصوير",
  sound: "قسم الصوتيات",
  flowers: "قسم الورد",
  gifts: "قسم الهدايا والتوزيعات",
  graduation: "قسم التخرج",
  led: "قسم شاشات LED",
  transportation: "قسم النقل",
  decorations: "قسم الديكورات",
};
const PREP_SERVICE_STATUS_LABELS: Record<string, string> = {
  waiting: "بالانتظار",
  pending: "بالانتظار",
  in_progress: "قيد التنفيذ",
  processing: "قيد التجهيز",
  preparing: "قيد التجهيز",
  ready: "جاهز",
  done: "منجز",
  completed: "مكتمل",
  delivered: "مُسلّم",
  cancelled: "ملغي",
};
const prepDepartmentLabel = (key: string) => PREP_DEPARTMENT_LABELS[key] ?? key;

// Consolidated, printable preparation (picking) sheet: every product/material +
// asset the crew must gather for the booking, with quantities and check boxes.
// When `department` is set, the header + service summary are scoped to that
// portal (e.g. الكوشة / المصوّرين); the materials and assets tables stay complete
// so the crew always sees the full pick list for the booking.
function buildPreparationListHtml(
  booking: BookingOperationsBooking,
  products: any[],
  assets: any[],
  department: { key: string; label: string } | null = null,
  options: { images?: boolean; origin?: string } = {},
): string {
  const esc = (value: unknown) =>
    String(value ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] ?? c));
  const images = Boolean(options.images);
  // The sheet is written into a blank print window, so picture links are made absolute.
  const picture = (url: unknown) => {
    const value = String(url ?? "").trim();
    if (!value) return `<td class="pic"><span class="nopic">—</span></td>`;
    let href = value;
    try { href = new URL(value, options.origin || "http://localhost").href; } catch { /* keep as stored */ }
    return /^https?:\/\//i.test(href) ? `<td class="pic"><img src="${esc(href)}" alt=""></td>` : `<td class="pic"><span class="nopic">—</span></td>`;
  };
  const picHead = images ? `<th class="pic">الصورة</th>` : "";
  const cols = images ? 7 : 6;
  const iqd = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? `${Math.round(n).toLocaleString("en-US")} د.ع` : "—";
  };
  const services = Array.isArray(booking.services) ? booking.services : [];
  const summaryRows = (department ? services.filter((s) => s.type === department.key) : services)
    .map((s) => {
      const label = prepDepartmentLabel(s.type);
      const status = PREP_SERVICE_STATUS_LABELS[String(s.status ?? "")] ?? s.status ?? "—";
      return `<tr><td>${esc(label)}</td><td>${esc(status)}</td><td class="num">${esc(iqd(s.amount))}</td><td>${esc(s.notes ?? "")}</td></tr>`;
    })
    .join("");
  const summarySection = `<h2>ملخص الخدمة${department ? ` — ${esc(department.label)}` : ""}</h2><table><thead><tr><th>القسم / الخدمة</th><th>الحالة</th><th class="num">المبلغ</th><th>ملاحظات</th></tr></thead><tbody>${summaryRows || `<tr><td colspan="4" class="empty">${department ? "لا توجد تفاصيل خدمة مسجّلة لهذا القسم" : "لا توجد خدمات مسجّلة"}</td></tr>`}</tbody></table>`;
  const productRows = products
    .filter((item) => item?.status !== "released")
    .map((item) => {
      const variant = item.variantLabel || [item.color, item.size].filter(Boolean).join(" / ");
      const manual = item.kind === "manual" || item.productId == null;
      // Preparation is a staff sheet: both the customer note and the internal note are shown.
      const notes = [item.customerNote ? `<div class="note"><b>للزبون:</b> ${esc(item.customerNote)}</div>` : "", (item.internalNote ?? item.note) ? `<div class="note"><b>داخلية:</b> ${esc(item.internalNote ?? item.note)}</div>` : ""].join("");
      return `<tr><td class="chk">☐</td>${images ? picture(item.imageUrl) : ""}<td>${esc(item.productName)}${variant ? ` <small>(${esc(variant)})</small>` : ""}${manual ? `<div class="tag">إضافة يدوية · غير مرتبط بالمخزون</div>` : ""}</td><td class="num">${esc(item.quantity)}</td><td class="num">${item.status === "consumed" ? esc(item.quantity) : ""}</td><td>${esc(item.barcode ?? "")}</td><td>${notes}</td></tr>`;
    })
    .join("");
  const assetRows = assets
    .map(
      (item) =>
        `<tr><td class="chk">☐</td>${images ? picture(item.imageUrl) : ""}<td>${esc(item.name)}${item.serialNumber ? ` <small>(${esc(item.serialNumber)})</small>` : ""}</td><td class="num">${esc(item.quantity ?? 1)}</td><td>${esc(item.assetCode ?? "")}</td><td class="num">${item.qrToken ? "QR" : "—"}</td><td></td></tr>`,
    )
    .join("");
  const empty = (cols: number, label: string) => `<tr><td colspan="${cols}" class="empty">${label}</td></tr>`;
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>قائمة تجهيز ${department ? `${esc(department.label)} · ` : ""}${esc(booking.number)}</title><style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: Cairo, Tahoma, Arial, sans-serif; color: #000; direction: rtl; font-size: 12px; margin: 0; }
    h1 { font-size: 20px; margin: 0; }
    .head { display: flex; justify-content: space-between; gap: 16px; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 10px; }
    .meta { font-size: 12px; line-height: 1.9; }
    .meta b { font-weight: 700; }
    h2 { font-size: 14px; margin: 16px 0 6px; border-bottom: 1px solid #000; padding-bottom: 3px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #000; padding: 5px 6px; text-align: right; vertical-align: top; }
    th { background: #f2f2f2; font-weight: 800; }
    .chk { width: 30px; text-align: center; font-size: 15px; }
    .num { text-align: center; width: 74px; }
    .empty { text-align: center; padding: 12px; }
    .sign { display: flex; justify-content: space-between; gap: 30px; margin-top: 34px; }
    .sign div { border-top: 1px dashed #000; padding-top: 6px; width: 30%; text-align: center; }
    .dept-badge { display: inline-block; margin-top: 6px; border: 1.5px solid #000; border-radius: 6px; padding: 3px 12px; font-weight: 800; font-size: 13px; }
    .pic { width: 64px; padding: 3px; text-align: center; vertical-align: middle; }
    .pic img { display: block; width: 56px; height: 56px; margin: 0 auto; object-fit: contain; }
    .nopic { color: #777; }
    .note { white-space: pre-wrap; font-size: 11px; line-height: 1.6; }
    .note + .note { margin-top: 3px; }
    .tag { display: inline-block; margin-top: 3px; border: 1px solid #000; border-radius: 4px; padding: 0 5px; font-size: 10px; font-weight: 700; }
    tr { break-inside: avoid; page-break-inside: avoid; }
    .with-pics tbody td { vertical-align: middle; }
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style></head><body${images ? ' class="with-pics"' : ""}>
    <div class="head">
      <div><h1>AJN — قائمة التجهيز</h1><div class="meta">مجموعة علي جان نهاد · لتنظيم المناسبات</div><div class="dept-badge">${department ? esc(department.label) : "كل الأقسام"}</div></div>
      <div class="meta">
        <div><b>رقم الحجز:</b> ${esc(booking.number)}</div>
        <div><b>العميل:</b> ${esc(booking.customerName)}</div>
        <div><b>الهاتف:</b> ${esc(booking.phone)}</div>
        <div><b>تاريخ المناسبة:</b> ${esc(booking.eventDate)} ${esc(booking.eventTime ?? "")}</div>
        <div><b>الموقع:</b> ${esc(booking.hall ?? "")}</div>
      </div>
    </div>
    ${summarySection}
    <h2>المنتجات والمواد</h2>
    <table><thead><tr><th class="chk">✓</th>${picHead}<th>المادة / المنتج</th><th class="num">المطلوب</th><th class="num">المُجهّز</th><th>الباركود</th><th>ملاحظة</th></tr></thead><tbody>${productRows || empty(cols, "لا توجد منتجات أو مواد مرتبطة بالحجز")}</tbody></table>
    <h2>الأصول والمعدات</h2>
    <table><thead><tr><th class="chk">✓</th>${picHead}<th>الأصل</th><th class="num">الكمية</th><th>الرقم</th><th class="num">QR</th><th>ملاحظة</th></tr></thead><tbody>${assetRows || empty(cols, "لا توجد أصول أو معدات مرتبطة بالحجز")}</tbody></table>
    <div class="sign"><div>جهّز بواسطة</div><div>التوقيع</div><div>التاريخ</div></div>
    <script>window.onload=function(){setTimeout(function(){window.print();},200);};</script>
  </body></html>`;
}

function usePreparationListPrint(base: string, booking: BookingOperationsBooking) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  // The portals/departments actually on this booking (deduplicated), each mapped
  // to a readable Arabic label. "كل الأقسام" always prints the full sheet.
  const departments = Array.from(
    new Map(
      (Array.isArray(booking.services) ? booking.services : [])
        .filter((service) => service?.type)
        .map((service) => [service.type, { key: service.type, label: prepDepartmentLabel(service.type) }]),
    ).values(),
  );
  // Product pictures on the printed sheet are optional; the choice is remembered on this device.
  const [withImages, setWithImagesState] = useState(() => {
    try { return window.localStorage.getItem("ajn.preparationPrint.images") === "1"; } catch { return false; }
  });
  const setWithImages = (value: boolean) => {
    setWithImagesState(value);
    try { window.localStorage.setItem("ajn.preparationPrint.images", value ? "1" : "0"); } catch { /* remembered for this visit only */ }
  };
  const printFor = async (department: { key: string; label: string } | null) => {
    // Open the print window synchronously (inside the click gesture) so pop-up
    // blockers don't stop it, then fill it once the data loads.
    const popup = window.open("", "_blank", "width=900,height=800");
    if (!popup) {
      toast({ title: "تعذر فتح نافذة الطباعة", description: "اسمح بالنوافذ المنبثقة ثم حاول مجدداً.", variant: "destructive" });
      return;
    }
    popup.document.write(
      `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>قائمة التجهيز</title></head><body style="font-family:Cairo,Tahoma,Arial,sans-serif;direction:rtl;padding:24px;color:#111">${withImages ? "جارٍ تحضير قائمة التجهيز مع صور المنتجات…" : "جارٍ تحضير قائمة التجهيز…"}</body></html>`,
    );
    setLoading(true);
    try {
      // A failed read stops the print with an error; it never prints an empty sheet.
      const query = withImages ? "?images=1" : "";
      const [productsRes, assetsRes] = await Promise.all([
        adminFetch<any>(`${base}/products${query}`),
        adminFetch<any>(`${base}/assets${query}`),
      ]);
      if (!Array.isArray(productsRes?.items) || !Array.isArray(assetsRes?.assets)) throw new Error("بيانات قائمة التجهيز غير صالحة؛ أعد المحاولة");
      const products: any[] = productsRes.items;
      const assets: any[] = assetsRes.assets;
      popup.document.open();
      popup.document.write(buildPreparationListHtml(booking, products, assets, department, { images: withImages, origin: window.location.origin }));
      popup.document.close();
    } catch (error: any) {
      popup.close();
      toast({ title: "تعذر إنشاء قائمة التجهيز", description: error?.message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };
  return { departments, printFor, loading, withImages, setWithImages };
}

function BookingDiscountControl({ base, currentDiscount, onChanged }: { base: string; currentDiscount: number; onChanged: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(currentDiscount || ""));
  const [reason, setReason] = useState("");
  const save = useMutation({
    mutationFn: () =>
      adminFetch(`${base}/discount`, {
        method: "POST",
        body: JSON.stringify({ amount: Number(amount || 0), reason: reason.trim() || null }),
      }),
    onSuccess: () => {
      setOpen(false);
      setReason("");
      onChanged();
      toast({ title: "تم تحديث خصم الحجز" });
    },
    onError: (error: any) =>
      toast({ title: "تعذر تحديث الخصم", description: error?.message, variant: "destructive" }),
  });
  return (
    <div className="mt-3 rounded-xl border border-border/30 bg-background/40 p-3" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Percent className="h-4 w-4 text-primary" /> خصم الحجز
          {currentDiscount > 0 ? (
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">{money(currentDiscount)}</span>
          ) : null}
        </div>
        <Button size="sm" variant="outline" onClick={() => { setAmount(String(currentDiscount || "")); setOpen((value) => !value); }}>
          {currentDiscount > 0 ? "تعديل الخصم" : "إضافة خصم"}
        </Button>
      </div>
      {open ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_1.5fr_auto]">
          <label className="grid gap-1 text-xs"><span className="text-muted-foreground">مبلغ الخصم</span><Input type="number" min="0" value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
          <label className="grid gap-1 text-xs"><span className="text-muted-foreground">السبب (اختياري)</span><Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="سبب الخصم" /></label>
          <div className="flex items-end"><Button size="sm" disabled={save.isPending || Number(amount || 0) < 0} onClick={() => save.mutate()}>{save.isPending ? "جارٍ الحفظ…" : "حفظ الخصم"}</Button></div>
        </div>
      ) : null}
      <p className="mt-2 text-[11px] text-muted-foreground">الخصم يقلّل الإجمالي المستحق للحجز ويعيد حساب المتبقي؛ لا يحرّك أي مبلغ من الصندوق الرئيسي.</p>
    </div>
  );
}

// ── Booking Damage & Penalty UI ───────────────────────────────────────────────
const PENALTY_DAMAGE_OPTIONS: Array<[string, string]> = [
  ["break", "كسر"],
  ["loss", "فقدان"],
  ["damage", "تلف"],
  ["shortage", "نقص"],
  ["not_returned", "عدم إرجاع"],
  ["other", "ضرر آخر"],
];
const PENALTY_CONDITION_OPTIONS: Array<[string, string]> = [
  ["broken", "مكسور"],
  ["damaged", "تالف"],
  ["lost", "مفقود"],
  ["shortage", "ناقص"],
  ["unusable", "غير صالح للاستخدام"],
];
const PENALTY_METHOD_OPTIONS: Array<[string, string]> = [
  ["cash", "نقداً"],
  ["transfer", "تحويل"],
  ["card", "بطاقة"],
];
const PENALTY_STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  pending_review: { label: "قيد المراجعة", color: "#92400e", bg: "#fef3c7" },
  unpaid: { label: "غير مدفوعة", color: "#991b1b", bg: "#fee2e2" },
  partly_paid: { label: "مدفوعة جزئياً", color: "#92400e", bg: "#fef3c7" },
  paid: { label: "مدفوعة بالكامل", color: "#065f46", bg: "#d1fae5" },
  cancelled: { label: "ملغاة", color: "#6b7280", bg: "#f3f4f6" },
  none: { label: "لا توجد غرامات", color: "#6b7280", bg: "#f3f4f6" },
};
const penaltyDamageLabelClient = (value: string) => PENALTY_DAMAGE_OPTIONS.find(([key]) => key === value)?.[1] ?? value;
function PenaltyBadge({ status }: { status: string }) {
  const meta = PENALTY_STATUS_META[status] ?? PENALTY_STATUS_META.none;
  return <span style={{ display: "inline-block", borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 700, color: meta.color, background: meta.bg }}>{meta.label}</span>;
}

function BookingPenaltiesSection({ base, booking, queryKey, onChanged }: { base: string; booking: BookingOperationsBooking; queryKey: unknown[]; onChanged: () => void }) {
  const query = useQuery<any>({ queryKey: [...queryKey, "penalties"], queryFn: () => adminFetch(`${base}/penalties`) });
  const data = query.data;
  const penalties: any[] = data?.penalties ?? [];
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [paying, setPaying] = useState<any | null>(null);
  const [details, setDetails] = useState<any | null>(null);
  const [cancelling, setCancelling] = useState<any | null>(null);
  const refresh = () => { void query.refetch(); onChanged(); };
  const bookingRemaining = Number(booking.remaining ?? 0);
  const penaltyRemaining = Number(data?.remaining ?? 0);
  return (
    <section className="ajn-op-penalties mt-4">
      <div className="ajn-op-section-head">
        <div><TriangleAlert /><span><small>أضرار وتلفيات — منفصلة تماماً عن إجمالي الحجز</small><h2>الغرامات والتلفيات</h2></span></div>
        <div className="ajn-op-actions"><Button className="ajn-op-primary" onClick={() => setAdding(true)}><Plus /> إضافة غرامة</Button></div>
      </div>
      <QueryState loading={query.isLoading} error={query.error}>
        <section className="ajn-op-finance-summary">
          <div><span>إجمالي الغرامات</span><b>{formatCurrency(Number(data?.penaltyTotal ?? 0))}</b></div>
          <div><span>المدفوع</span><b>{formatCurrency(Number(data?.paid ?? 0))}</b></div>
          <div><span>المتبقي</span><b>{formatCurrency(penaltyRemaining)}</b></div>
          <div><span>الحالة</span><b><PenaltyBadge status={data?.status ?? "none"} /></b></div>
        </section>
        <section className="ajn-op-finance-summary" style={{ marginTop: 8 }}>
          <div><span>رصيد الحجز</span><b>{formatCurrency(bookingRemaining)}</b></div>
          <div><span>رصيد الغرامات</span><b>{formatCurrency(penaltyRemaining)}</b></div>
          <div style={{ borderColor: "#b45309" }}><span>إجمالي المستحق على العميل</span><b>{formatCurrency(bookingRemaining + penaltyRemaining)}</b></div>
        </section>
        {!penalties.length ? (
          <p style={{ textAlign: "center", color: "#6b7280", padding: "18px 0" }}>لا توجد غرامات على هذا الحجز.</p>
        ) : (
          <div style={{ display: "grid", gap: 10, marginTop: 12 }}>
            {penalties.map((penalty) => (
              <div key={penalty.id} style={{ border: "1px solid var(--border, #e5e7eb)", borderRadius: 14, padding: 12, background: "var(--card, #fff)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
                  <div style={{ fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}><TriangleAlert style={{ width: 16, height: 16, color: "#b45309" }} /> {penaltyDamageLabelClient(penalty.damageType)} — {penalty.itemLabel}</div>
                  <PenaltyBadge status={penalty.displayStatus} />
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(90px,1fr))", gap: 8, marginTop: 10 }}>
                  <div><small style={{ color: "#6b7280" }}>الكمية</small><div style={{ fontWeight: 700 }}>{penalty.quantity}</div></div>
                  <div><small style={{ color: "#6b7280" }}>الغرامة</small><div style={{ fontWeight: 700 }}>{formatCurrency(penalty.penaltyAmount)}</div></div>
                  <div><small style={{ color: "#6b7280" }}>المدفوع</small><div style={{ fontWeight: 700 }}>{formatCurrency(penalty.paid)}</div></div>
                  <div><small style={{ color: "#6b7280" }}>المتبقي</small><div style={{ fontWeight: 700 }}>{formatCurrency(penalty.remaining)}</div></div>
                </div>
                <div style={{ display: "flex", gap: 12, marginTop: 8, fontSize: 12, color: "#6b7280", flexWrap: "wrap" }}>
                  <span dir="ltr">{penalty.penaltyNo}</span>
                  {penalty.evidenceCount > 0 ? <span><Camera style={{ width: 13, height: 13, display: "inline" }} /> {penalty.evidenceCount} صور</span> : null}
                  <span>سجّلها: {penalty.createdByName || "—"}</span>
                </div>
                <div style={{ display: "flex", gap: 6, marginTop: 10, flexWrap: "wrap" }}>
                  <Button variant="outline" size="sm" onClick={() => setDetails(penalty)}>التفاصيل</Button>
                  {penalty.status === "approved" && penalty.remaining > 0 ? <Button size="sm" onClick={() => setPaying(penalty)}><Banknote /> تسديد</Button> : null}
                  {penalty.status !== "cancelled" && penalty.paid <= 0 ? <Button variant="outline" size="sm" onClick={() => setEditing(penalty)}>تعديل</Button> : null}
                  {penalty.status !== "cancelled" && penalty.paid <= 0 ? <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setCancelling(penalty)}>إلغاء</Button> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </QueryState>
      {adding ? <PenaltyFormDialog base={base} booking={booking} penalty={null} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); refresh(); }} /> : null}
      {editing ? <PenaltyFormDialog base={base} booking={booking} penalty={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} /> : null}
      {paying ? <PenaltyPayDialog base={base} penalty={paying} onClose={() => setPaying(null)} onPaid={() => { setPaying(null); refresh(); }} /> : null}
      {details ? <PenaltyDetailsDialog base={base} penalty={details} onClose={() => setDetails(null)} onChanged={refresh} /> : null}
      {cancelling ? <PenaltyCancelDialog base={base} penalty={cancelling} onClose={() => setCancelling(null)} onCancelled={() => { setCancelling(null); refresh(); }} /> : null}
    </section>
  );
}

function EvidencePicker({ evidence, onChange }: { evidence: string[]; onChange: (next: string[]) => void }) {
  return (
    <div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        {evidence.map((src, index) => (
          <div key={index} style={{ position: "relative", width: 64, height: 64, borderRadius: 8, overflow: "hidden", border: "1px solid #e5e7eb" }}>
            <img src={src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            <Button variant="ghost" type="button" onClick={() => onChange(evidence.filter((_, i) => i !== index))} style={{ position: "absolute", top: 2, left: 2, background: "rgba(0,0,0,.6)", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", lineHeight: 1, padding: 2 }} aria-label="حذف الصورة"><Trash2 style={{ width: 12, height: 12 }} /></Button>
          </div>
        ))}
      </div>
      <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer", fontSize: 13, color: "#2563eb" }}>
        <Camera style={{ width: 16, height: 16 }} /> إضافة صور
        <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={async (event) => {
          const files = Array.from(event.target.files ?? []);
          const next = [...evidence];
          for (const file of files) {
            if (next.length >= 20) break;
            try { next.push(await compressImageFile(file, 1400, 0.8)); } catch { /* ignore a single bad image */ }
          }
          onChange(next);
          event.target.value = "";
        }} />
      </label>
    </div>
  );
}

function PenaltyFormDialog({ base, booking, penalty, onClose, onSaved }: { base: string; booking: BookingOperationsBooking; penalty: any | null; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast();
  const isEdit = Boolean(penalty);
  const products = useQuery<any>({ queryKey: [base, "penalty-products"], queryFn: () => adminFetch(`${base}/products`).catch(() => null) });
  const assets = useQuery<any>({ queryKey: [base, "penalty-assets"], queryFn: () => adminFetch(`${base}/assets`).catch(() => null) });
  const items: Array<{ label: string; productId: number | null; unit: number }> = [
    ...((products.data?.items ?? []) as any[]).filter((i) => i?.status !== "released").map((i) => ({ label: i.productName, productId: Number(i.productId) || null, unit: Number(i.unitPrice ?? 0) })),
    ...((assets.data?.assets ?? []) as any[]).map((a) => ({ label: a.name, productId: Number(a.productId) || null, unit: Number(a.currentValue ?? a.purchaseValue ?? 0) })),
  ];
  const [damageType, setDamageType] = useState<string>(penalty?.damageType ?? "damage");
  const [itemLabel, setItemLabel] = useState<string>(penalty?.itemLabel ?? "");
  const [productId, setProductId] = useState<number | null>(penalty?.productId ?? null);
  const [itemCondition, setItemCondition] = useState<string>(penalty?.itemCondition ?? "");
  const [quantity, setQuantity] = useState<string>(String(penalty?.quantity ?? 1));
  const [unitValue, setUnitValue] = useState<string>(String(penalty?.unitValue ?? 0));
  const [penaltyAmount, setPenaltyAmount] = useState<string>(String(penalty?.penaltyAmount ?? 0));
  const [reason, setReason] = useState<string>(penalty?.reason ?? "");
  const [notes, setNotes] = useState<string>(penalty?.notes ?? "");
  const [evidence, setEvidence] = useState<string[]>(Array.isArray(penalty?.evidence) ? penalty.evidence : []);
  const [reduceStock, setReduceStock] = useState(false);
  const suggested = Math.max(0, (Number(unitValue) || 0) * (Number(quantity) || 0));
  const canReduceStock = !isEdit && productId != null && ["loss", "break", "not_returned", "damage"].includes(damageType);
  const mutation = useMutation({
    mutationFn: () => {
      const payload = { damageType, itemLabel: itemLabel.trim(), productId, itemCondition: itemCondition || null, quantity: Number(quantity) || 1, unitValue: Number(unitValue) || 0, penaltyAmount: Number(penaltyAmount) || 0, reason: reason.trim(), notes: notes.trim() || null, evidence };
      return isEdit
        ? adminFetch(`${base}/penalties/${penalty.id}`, { method: "PATCH", body: JSON.stringify({ ...payload, editReason: "تعديل الغرامة" }) })
        : adminFetch(`${base}/penalties`, { method: "POST", body: JSON.stringify({ ...payload, reduceStock: canReduceStock && reduceStock }) });
    },
    onSuccess: () => { toast({ title: isEdit ? "تم تعديل الغرامة" : "تم تسجيل الغرامة" }); onSaved(); },
    onError: (error: any) => toast({ title: "تعذّر الحفظ", description: error?.message, variant: "destructive" }),
  });
  const valid = itemLabel.trim() && reason.trim() && Number(penaltyAmount) >= 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{isEdit ? "تعديل الغرامة" : "إضافة غرامة على الحجز"}</DialogTitle><DialogDescription>لا تُضاف الغرامة إلى إجمالي الحجز — تُسجَّل كمستحق منفصل.</DialogDescription></DialogHeader>
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "1fr 1fr" }}>
            <div><Label>نوع الحالة *</Label><select value={damageType} onChange={(e) => setDamageType(e.target.value)} className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm">{PENALTY_DAMAGE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
            <div><Label>حالة العنصر</Label><select value={itemCondition} onChange={(e) => setItemCondition(e.target.value)} className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm"><option value="">—</option>{PENALTY_CONDITION_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          </div>
          <div>
            <Label>العنصر *</Label>
            {items.length ? (
              <select value={productId != null && items.some((i) => i.productId === productId && i.label === itemLabel) ? `${productId}::${itemLabel}` : ""} onChange={(e) => { const found = items.find((i) => `${i.productId}::${i.label}` === e.target.value); if (found) { setItemLabel(found.label); setProductId(found.productId); if (!Number(unitValue)) setUnitValue(String(found.unit)); } }} className="mb-1 w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm">
                <option value="">اختر من عناصر الحجز أو اكتب يدوياً…</option>
                {items.map((item, index) => <option key={index} value={`${item.productId}::${item.label}`}>{item.label}{item.unit ? ` — ${formatCurrency(item.unit)}` : ""}</option>)}
              </select>
            ) : null}
            <Input value={itemLabel} onChange={(e) => setItemLabel(e.target.value)} placeholder="اسم العنصر (كرسي، سماعة، قطعة ديكور…)" />
          </div>
          <div style={{ display: "grid", gap: 12, gridTemplateColumns: "1fr 1fr" }}>
            <div><Label>الكمية *</Label><Input type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
            <div><Label>قيمة العنصر (للوحدة)</Label><Input type="number" min={0} value={unitValue} onChange={(e) => setUnitValue(e.target.value)} /></div>
          </div>
          <div>
            <Label>قيمة الغرامة *</Label>
            <Input type="number" min={0} value={penaltyAmount} onChange={(e) => setPenaltyAmount(e.target.value)} />
            {suggested > 0 ? <Button variant="ghost" type="button" onClick={() => setPenaltyAmount(String(suggested))} style={{ marginTop: 4, fontSize: 12, color: "#2563eb", background: "none", border: "none", cursor: "pointer" }}>القيمة المقترحة: {formatCurrency(suggested)} (قيمة العنصر × الكمية) — اضغط للاستخدام</Button> : null}
          </div>
          <div><Label>سبب الغرامة *</Label><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="سبب فرض الغرامة" /></div>
          <div><Label>ملاحظات</Label><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ملاحظات إضافية (اختياري)" /></div>
          <div><Label>صور / مرفقات</Label><EvidencePicker evidence={evidence} onChange={setEvidence} /></div>
          {canReduceStock ? (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, cursor: "pointer" }}>
              <input type="checkbox" checked={reduceStock} onChange={(e) => setReduceStock(e.target.checked)} />
              خصم الكمية من المخزون بحركة تلف/فقدان موثّقة (مرتبطة بهذا الحجز والغرامة)
            </label>
          ) : null}
        </div>
        <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={onClose}>إلغاء</Button><Button className="ajn-op-primary" disabled={!valid || mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? "جارٍ الحفظ…" : isEdit ? "حفظ التعديل" : "تسجيل الغرامة"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PenaltyPayDialog({ base, penalty, onClose, onPaid }: { base: string; penalty: any; onClose: () => void; onPaid: () => void }) {
  const { toast } = useToast();
  const remaining = Number(penalty.remaining ?? Math.max(0, Number(penalty.penaltyAmount) - Number(penalty.paid ?? 0)));
  const [amount, setAmount] = useState<string>(String(remaining));
  const [method, setMethod] = useState<string>("cash");
  const [note, setNote] = useState<string>("");
  const [evidence, setEvidence] = useState<string[]>([]);
  const value = Number(amount) || 0;
  const overpay = value > remaining + 0.001;
  const mutation = useMutation({
    mutationFn: () => adminFetch(`${base}/penalties/${penalty.id}/pay`, { method: "POST", body: JSON.stringify({ amount: value, paymentMethod: method, note: note.trim() || null, evidence }) }),
    onSuccess: (result: any) => { toast({ title: result?.executed ? "تم تسجيل التسديد ومسّ الصندوق" : "تم إنشاء طلب التسديد بانتظار اعتماد المدير الرئيسي" }); onPaid(); },
    onError: (error: any) => toast({ title: "تعذّر التسديد", description: error?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl">
        <DialogHeader><DialogTitle>تسديد غرامة — {penalty.penaltyNo}</DialogTitle></DialogHeader>
        <section className="ajn-op-finance-summary"><div><span>إجمالي الغرامة</span><b>{formatCurrency(Number(penalty.penaltyAmount))}</b></div><div><span>المدفوع</span><b>{formatCurrency(Number(penalty.paid ?? 0))}</b></div><div><span>المتبقي</span><b>{formatCurrency(remaining)}</b></div></section>
        <div style={{ display: "grid", gap: 12, marginTop: 8 }}>
          <div><Label>مبلغ التسديد *</Label><Input type="number" min={0} max={remaining} value={amount} onChange={(e) => setAmount(e.target.value)} />{overpay ? <small style={{ color: "#b91c1c" }}>المبلغ يتجاوز المتبقّي</small> : null}</div>
          <div><Label>طريقة الدفع</Label><select value={method} onChange={(e) => setMethod(e.target.value)} className="w-full rounded-lg border border-border/40 bg-background px-3 py-2 text-sm">{PENALTY_METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          <div><Label>ملاحظة</Label><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="اختياري" /></div>
          <div><Label>مرفقات الإيصال</Label><EvidencePicker evidence={evidence} onChange={setEvidence} /></div>
        </div>
        <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={onClose}>إلغاء</Button><Button className="ajn-op-primary" disabled={mutation.isPending || value <= 0 || overpay} onClick={() => mutation.mutate()}>{mutation.isPending ? "جارٍ التسديد…" : "تأكيد التسديد"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PenaltyCancelDialog({ base, penalty, onClose, onCancelled }: { base: string; penalty: any; onClose: () => void; onCancelled: () => void }) {
  const { toast } = useToast();
  const [reason, setReason] = useState("");
  const mutation = useMutation({
    mutationFn: () => adminFetch(`${base}/penalties/${penalty.id}/cancel`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) }),
    onSuccess: () => { toast({ title: "تم إلغاء الغرامة" }); onCancelled(); },
    onError: (error: any) => toast({ title: "تعذّر الإلغاء", description: error?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl">
        <DialogHeader><DialogTitle>إلغاء الغرامة — {penalty.penaltyNo}</DialogTitle><DialogDescription>لا يُحذف السجل؛ تُوسم كملغاة مع حفظ السبب.</DialogDescription></DialogHeader>
        <div><Label>سبب الإلغاء *</Label><Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="اكتب سبب الإلغاء" /></div>
        <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={onClose}>تراجع</Button><Button variant="destructive" disabled={mutation.isPending || reason.trim().length < 3} onClick={() => mutation.mutate()}>تأكيد الإلغاء</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PenaltyDetailsDialog({ base, penalty, onClose, onChanged }: { base: string; penalty: any; onClose: () => void; onChanged: () => void }) {
  const { toast } = useToast();
  const detail = useQuery<any>({ queryKey: [base, "penalty", penalty.id], queryFn: () => adminFetch(`${base}/penalties/${penalty.id}`) });
  const payments = useQuery<any>({ queryKey: [base, "penalty", penalty.id, "payments"], queryFn: () => adminFetch(`${base}/penalties/${penalty.id}/payments`) });
  const row = detail.data ?? penalty;
  const review = useMutation({
    mutationFn: (action: "approve" | "reject") => adminFetch(`${base}/penalties/${penalty.id}/review`, { method: "POST", body: JSON.stringify({ action }) }),
    onSuccess: () => { toast({ title: "تم تحديث البلاغ" }); onChanged(); onClose(); },
    onError: (error: any) => toast({ title: "تعذّرت المراجعة", description: error?.message, variant: "destructive" }),
  });
  const reverse = useMutation({
    mutationFn: (transactionId: number) => { const reason = window.prompt("سبب عكس التسديد:") ?? ""; if (reason.trim().length < 3) throw new Error("سبب العكس مطلوب"); return adminFetch(`${base}/penalties/${penalty.id}/reverse`, { method: "POST", body: JSON.stringify({ transactionId, reason: reason.trim() }) }); },
    onSuccess: () => { toast({ title: "تم عكس التسديد" }); void detail.refetch(); void payments.refetch(); onChanged(); },
    onError: (error: any) => toast({ title: "تعذّر العكس", description: error?.message, variant: "destructive" }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent dir="rtl" className="max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle>تفاصيل الغرامة — {row.penaltyNo}</DialogTitle></DialogHeader>
        <div style={{ display: "grid", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><b>{penaltyDamageLabelClient(row.damageType)} — {row.itemLabel}</b><PenaltyBadge status={row.displayStatus} /></div>
          <section className="ajn-op-finance-summary"><div><span>الكمية</span><b>{row.quantity}</b></div><div><span>قيمة الغرامة</span><b>{formatCurrency(Number(row.penaltyAmount))}</b></div><div><span>المدفوع</span><b>{formatCurrency(Number(row.paid ?? 0))}</b></div><div><span>المتبقي</span><b>{formatCurrency(Number(row.remaining ?? 0))}</b></div></section>
          {row.reason ? <div><small style={{ color: "#6b7280" }}>السبب</small><div>{row.reason}</div></div> : null}
          {row.notes ? <div><small style={{ color: "#6b7280" }}>ملاحظات</small><div>{row.notes}</div></div> : null}
          <div style={{ fontSize: 12, color: "#6b7280" }}>سجّلها: {row.createdByName || "—"}{row.reviewedByName ? ` · راجعها: ${row.reviewedByName}` : ""}{row.createdAt ? ` · ${new Date(row.createdAt).toLocaleString("ar-IQ-u-nu-latn")}` : ""}</div>
          {Array.isArray(row.evidence) && row.evidence.length ? (
            <div><small style={{ color: "#6b7280" }}>الأدلّة ({row.evidence.length})</small><div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>{row.evidence.map((src: string, index: number) => <a key={index} href={src} target="_blank" rel="noreferrer"><img src={src} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: "1px solid #e5e7eb" }} /></a>)}</div></div>
          ) : null}
          {row.status === "pending_review" ? (
            <div style={{ display: "flex", gap: 8, marginTop: 6 }}><Button size="sm" disabled={review.isPending} onClick={() => review.mutate("approve")}>اعتماد الغرامة</Button><Button size="sm" variant="outline" disabled={review.isPending} onClick={() => review.mutate("reject")}>رفض البلاغ</Button></div>
          ) : null}
          <div style={{ marginTop: 6 }}>
            <small style={{ color: "#6b7280" }}>سجل التسديدات</small>
            <QueryState loading={payments.isLoading} error={payments.error} empty={!payments.data?.payments?.length}>
              <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
                {(payments.data?.payments ?? []).map((tx: any) => (
                  <div key={tx.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, border: "1px solid #e5e7eb", borderRadius: 8, padding: "6px 10px", fontSize: 13 }}>
                    <span dir="ltr">{tx.transactionNo}</span>
                    <span style={{ fontWeight: 700, color: tx.isReversal ? "#b91c1c" : "#065f46" }}>{tx.isReversal ? "−" : "+"}{formatCurrency(Math.abs(tx.amount))}</span>
                    <span style={{ color: "#6b7280" }}>{tx.status === "executed" ? "منفّذة" : tx.status === "pending" ? "بانتظار الاعتماد" : tx.status}</span>
                    {tx.status === "executed" && !tx.isReversal ? <Button size="sm" variant="ghost" className="text-destructive" disabled={reverse.isPending} onClick={() => reverse.mutate(tx.id)}><RotateCcw style={{ width: 14, height: 14 }} /> عكس</Button> : <span />}
                  </div>
                ))}
              </div>
            </QueryState>
          </div>
        </div>
        <DialogFooter className="ajn-op-dialog-actions"><Button variant="outline" onClick={onClose}>إغلاق</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type BookingCash = { approved: number; waiting: number; recorded: number; penalties: number; groupPhotos: number; state: string; difference: number; overpaid: number; invoice?: { id: number; invoiceNo: string | null; total: number; approved: number; share: number } | null };

function bookingCashNote(cash: BookingCash): { tone: "ok" | "warn" | "muted"; text: React.ReactNode } {
  switch (cash.state) {
    case "matched": return { tone: "ok", text: "متطابق: المدفوع على الحجز هو نفسه الموجود في الصندوق." };
    case "overpaid": return { tone: "warn", text: <>دخل الصندوق أكثر من إجمالي الحجز بمبلغ {money(cash.overpaid)}. راجع الحركات أدناه.</> };
    case "missing_in_cash": return { tone: "warn", text: <>مسجّل على الحجز {money(cash.recorded)} بدون حركة معتمدة في الصندوق. راجع المحاسبة قبل الاعتماد على هذا الرقم.</> };
    case "mismatch": return { tone: "warn", text: <>فرق {money(Math.abs(cash.difference))}: المسجّل على الحجز {cash.difference > 0 ? "أكثر" : "أقل"} من حركات الصندوق المعتمدة. راجع الحركات أدناه.</> };
    default: return { tone: "muted", text: "لم تدخل الصندوق أي دفعة لهذا الحجز بعد." };
  }
}

function FinanceTab({ base, queryKey, booking, invoiceUrl }: { base: string; queryKey: unknown[]; booking: BookingOperationsBooking; invoiceUrl: string; paymentUrl?: string }) {
  const queryClient = useQueryClient();
  const query = useQuery<any>({ queryKey: [...queryKey, "finance"], queryFn: () => adminFetch(`${base}/finance`) });
  const me = useQuery({ queryKey: ["admin", "me"], queryFn: () => fetchAdminMe(), staleTime: 60_000 });
  const canOpenCash = hasPerm(me.data ?? null, "accounting");
  const data = query.data;
  const assetRental = Number(booking.raw?.assetRentalAmount ?? booking.raw?.equipmentRentalAmount ?? 0);
  const pricing = (booking.source === "kosha" ? booking.raw?.bookingDetails : booking.raw?.customFields)?.pricing;
  const discount = Number(pricing?.discountAmount ?? booking.raw?.discountAmount ?? booking.raw?.discount ?? 0);
  const breakdown: Array<[string, number]> = [["المنتجات المحسوبة بالحجز", Number(data?.productCharges ?? 0)], ["تأجير الأصول", assetRental], ["الخصم", discount]];
  const lastPaymentRow = (data?.transactions ?? []).find((row: any) => row.approvalStatus === "executed" && row.direction === "revenue" && !["booking_penalty", "group_photo"].includes(row.sourceType));
  const lastPayment = lastPaymentRow ? { amount: Number(lastPaymentRow.bookingShare ?? lastPaymentRow.amount), date: String(lastPaymentRow.transactionDate ?? ""), method: String(lastPaymentRow.paymentMethod ?? ""), status: String(lastPaymentRow.approvalStatus), transactionNo: lastPaymentRow.transactionNo } : null;
  const cash: BookingCash | null = data?.cash ?? null;
  const note = cash ? bookingCashNote(cash) : null;
  // A booking made from a sales invoice is paid on the invoice; paying it here would split the money.
  const salesInvoice = bookingSalesInvoice(booking);
  const invoiceHref = salesInvoice ? `/admin/sales?invoice=${salesInvoice.id}` : null;
  // One booking = one payment source. The inline collector posts an
  // approval-first receipt against it — no duplicate ledger, no navigating away.
  const sourceType = booking.source === "kosha" ? "kosha_booking" : "service_order";
  const refetchFinance = () => {
    queryClient.invalidateQueries({ queryKey });
    queryClient.invalidateQueries({ queryKey: [...queryKey, "finance"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "booking-workspace"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "customer-account"] });
  };
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><CircleDollarSign /><span><small>مصدر واحد للحقيقة المالية · هذا الحجز وحساب العميل</small><h2>الملخص المالي</h2></span></div><div className="ajn-op-actions"><Button variant="outline" asChild><Link href={invoiceUrl}><Printer /> الفاتورة</Link></Button></div></div>
    <div className="ajn-op-finance-body">
    {/* 1) Booking summary + inline approval-first "تسجيل دفعة". */}
    <AccountSummaryCard sourceType={sourceType} sourceId={booking.id} total={booking.total} discount={discount} paid={booking.paid} remaining={booking.remaining} paymentStatus={booking.paymentStatus} lastPayment={lastPayment} onCollected={refetchFinance} collectOn={invoiceHref ? { href: invoiceHref, label: "تسجيل الدفعة على الفاتورة" } : undefined} />
    <QueryState loading={query.isLoading} error={query.error}>
      {breakdown.some(([, value]) => value > 0) ? <dl className="ajn-op-finance-breakdown">{breakdown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl> : null}
      {data?.productLineSubtotal != null && data.productLineSubtotal !== data.productCharges ? <p className="ajn-op-cash-note is-warn" role="status">مجموع سطور المنتجات {money(data.productLineSubtotal)} ويختلف عن المبلغ المحسوب في الحجز.</p> : null}
      {/* 2) The booking against the main cash box: what arrived, what waits, whether they agree. */}
      {cash && note ? <section className="ajn-op-cash-link" aria-label="الحجز والصندوق الرئيسي">
        <header>
          <h3><Landmark /> الحجز والصندوق الرئيسي</h3>
          {canOpenCash ? <Button variant="outline" size="sm" asChild><Link href={`/admin/finance/master-cash?bookingSource=${booking.source}&bookingId=${booking.id}`}><ExternalLink /> فتح حركات الحجز في الصندوق</Link></Button> : null}
        </header>
        <dl className="ajn-op-cash-figures">
          <div><dt>دخل الصندوق</dt><dd>{money(cash.approved)}</dd></div>
          <div><dt>بانتظار الاعتماد</dt><dd>{money(cash.waiting)}</dd></div>
          <div><dt>مسجّل على الحجز</dt><dd>{money(cash.recorded)}</dd></div>
        </dl>
        {cash.invoice ? <p className="ajn-op-cash-aside">هذا الحجز من فاتورة المبيعات {invoiceHref ? <Link href={invoiceHref} className="font-bold underline underline-offset-4" dir="ltr">{cash.invoice.invoiceNo || `#${cash.invoice.id}`}</Link> : <b dir="ltr">{cash.invoice.invoiceNo || `#${cash.invoice.id}`}</b>}، فدفعاته تُسجَّل على الفاتورة. دخل الصندوق للفاتورة {money(cash.invoice.approved)} من {money(cash.invoice.total)}، ونصيب هذا الحجز منها {money(cash.invoice.share)}.</p> : null}
        <p className={`ajn-op-cash-note is-${note.tone}`}>{note.tone === "ok" ? <CheckCircle2 /> : note.tone === "warn" ? <TriangleAlert /> : <CircleDollarSign />}<span>{note.text}</span></p>
        {cash.waiting > 0 ? <p role="status" className="ajn-op-cash-note is-waiting"><CalendarClock /><span><b>دفعة بانتظار الاعتماد: {money(cash.waiting)}</b> — لا تظهر في الصندوق الرئيسي حتى يعتمدها المدير الرئيسي من <Link href="/admin/approvals" className="font-bold underline underline-offset-4">الموافقات</Link>.</span></p> : null}
        {cash.penalties > 0 || cash.groupPhotos > 0 ? <p className="ajn-op-cash-aside">دخلت الصندوق أيضاً خارج مبلغ الحجز:{cash.penalties > 0 ? <> غرامات {money(cash.penalties)}</> : null}{cash.penalties > 0 && cash.groupPhotos > 0 ? " ·" : null}{cash.groupPhotos > 0 ? <> لقطات جماعية {money(cash.groupPhotos)}</> : null}</p> : null}
      </section> : null}
      {/* 3) Movement log — one row per canonical financial_transaction of this booking. */}
      <section className="ajn-op-ledger mt-3">
        <h3><ReceiptText /> سجل الحركات المالية</h3>
        {data?.transactions?.length ? (
          <div className="overflow-x-auto rounded-lg border border-border/30">
            <table className="w-full min-w-[560px] text-right text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>{["النوع", "المرجع", "المبلغ", "الحالة", "تاريخ القيد", "بواسطة"].map((head) => <th key={head} className="p-2 font-semibold">{head}</th>)}</tr>
              </thead>
              <tbody>
                {data.transactions.map((row: any) => <tr key={row.id} className="border-t border-border/20">
                  <td className="p-2 font-semibold">{ledgerTypeLabel(row)}</td>
                  <td className="p-2 tabular-nums" dir="ltr">{canOpenCash ? <Link href={`/admin/finance/master-cash?transaction=${row.id}`} className="ajn-op-cash-ref">{row.transactionNo || row.referenceNo || `#${row.id}`}</Link> : row.transactionNo || row.referenceNo || `#${row.id}`}</td>
                  <td className="p-2">{money(Number(row.bookingShare ?? row.amount))}{row.bookingShare != null && Number(row.bookingShare) !== Number(row.amount) ? <small className="block text-muted-foreground">{row.bookingShareFrom === "sales_invoice" ? "من فاتورة" : "من سند"} {money(Number(row.amount))}</small> : null}</td>
                  <td className="p-2"><OperationStatus value={row.approvalStatus} label={FINANCIAL_STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus} />{["pending", "draft"].includes(row.approvalStatus) ? <small className="mt-1 block text-muted-foreground">لم تُرحّل بعد</small> : null}</td>
                  <td className="p-2">{readableDate(row.transactionDate ?? row.transactionTime)}</td>
                  <td className="p-2">{row.requestedByName || "—"}{row.approvedByName || row.executedByName ? <small className="mt-1 block text-muted-foreground">اعتمد: {row.approvedByName || row.executedByName}</small> : null}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        ) : <div className="ajn-op-empty compact"><ReceiptText /><h3>لا توجد عملية مالية منشورة</h3><p>تظهر هنا كل حركات هذا الحجز من الصندوق الرئيسي — دفعات وقبض وعكوسات — من دون إنشاء قيد مكرر.</p></div>}
      </section>
    </QueryState>
    {/* 4) Booking-level discount — reduces the net total; reconciles remaining. */}
    <BookingDiscountControl base={base} currentDiscount={discount} onChanged={refetchFinance} />
    {/* 5) Damage & penalties — a SEPARATE due, never folded into the booking total. */}
    <BookingPenaltiesSection base={base} booking={booking} queryKey={queryKey} onChanged={refetchFinance} />
    {/* 6) Customer-wide account — deliberately distinct from the booking balance. */}
    <div className="mt-4"><CustomerFinancialSummary customerId={booking.customerId} /></div>
    </div>
  </div>;
}

function TasksTab({ base, queryKey, entityType, entityId }: { base: string; queryKey: unknown[]; entityType: string; entityId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ title: "", description: "", staffId: "", dueAt: "", priority: "medium" });
  const query = useQuery<{ data: any[] }>({ queryKey: [...queryKey, "tasks"], queryFn: () => adminFetch(`${base}/tasks`) });
  const mutation = useMutation({ mutationFn: () => adminFetch("/admin/tasks", { method: "POST", body: JSON.stringify({ title: form.title, description: form.description || undefined, assignedStaffIds: [Number(form.staffId)], dueAt: form.dueAt || undefined, priority: form.priority, relatedType: entityType, relatedId: entityId, taskType: "other" }) }), onSuccess: () => { setShowForm(false); setForm({ title: "", description: "", staffId: "", dueAt: "", priority: "medium" }); queryClient.invalidateQueries({ queryKey }); toast({ title: "تم إنشاء مهمة مرتبطة بالحجز" }); }, onError: (error: any) => toast({ title: "تعذر إنشاء المهمة", description: error?.message, variant: "destructive" }) });
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><ListChecks /><span><small>الموظفون والتنفيذ</small><h2>مهام الحجز</h2></span></div><div className="ajn-op-actions"><Button variant="outline" asChild><Link href="/admin/tasks">فتح مركز المهام</Link></Button><Button className="ajn-op-primary" onClick={() => setShowForm(!showForm)}><Plus /> إنشاء مهمة</Button></div></div>{showForm && <section className="ajn-op-inline-form"><div><Label htmlFor="task-title">عنوان المهمة *</Label><Input id="task-title" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="مثال: تجهيز باقات الورد" /></div><div><Label htmlFor="task-staff">رقم الموظف *</Label><Input id="task-staff" inputMode="numeric" value={form.staffId} onChange={(event) => setForm({ ...form, staffId: event.target.value.replace(/\D/g, "") })} /></div><div><Label htmlFor="task-due">موعد الإنجاز</Label><Input id="task-due" type="datetime-local" value={form.dueAt} onChange={(event) => setForm({ ...form, dueAt: event.target.value })} /></div><div><Label htmlFor="task-priority">الأولوية</Label><select id="task-priority" value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}><option value="low">منخفضة</option><option value="medium">متوسطة</option><option value="high">عالية</option><option value="urgent">عاجلة</option></select></div><div className="sm:col-span-2"><Label htmlFor="task-desc">الوصف</Label><Textarea id="task-desc" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div><Button className="ajn-op-primary" disabled={!form.title.trim() || !form.staffId || mutation.isPending} onClick={() => mutation.mutate()}>حفظ المهمة</Button></section>}<QueryState loading={query.isLoading} error={query.error} empty={!query.data?.data.length}><div className="ajn-op-task-list">{query.data?.data.map((row) => <article key={row.id}><span className="ajn-op-task-check">{row.status === "completed" ? <Check /> : <Clock3 />}</span><div><div><h3>{row.title}</h3><OperationStatus value={row.status} /></div><p>{row.description || "لا يوجد وصف"}</p><small>{row.taskNo || `#${row.id}`} · الاستحقاق {readableDate(row.dueAt)}</small></div><Badge variant="outline">{row.priority}</Badge></article>)}</div></QueryState></div>;
}

function DocumentsTab({ base, queryKey, entityType, entityId }: { base: string; queryKey: unknown[]; entityType: string; entityId: number }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState({ title: "", fileUrl: "", documentType: "file" });
  const query = useQuery<{ data: any[] }>({ queryKey: [...queryKey, "documents"], queryFn: () => adminFetch(`${base}/documents`) });
  const mutation = useMutation({ mutationFn: () => adminFetch("/admin/documents", { method: "POST", body: JSON.stringify({ entityType, entityId, title: form.title, fileUrl: form.fileUrl, documentType: form.documentType }) }), onSuccess: () => { setForm({ title: "", fileUrl: "", documentType: "file" }); queryClient.invalidateQueries({ queryKey }); toast({ title: "تم ربط المستند بالحجز" }); }, onError: (error: any) => toast({ title: "تعذر ربط المستند", description: error?.message, variant: "destructive" }) });
  return <div className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><FileText /><span><small>العقود والصور والإيصالات</small><h2>مستندات الحجز</h2></span></div><Button variant="outline" asChild><Link href="/admin/documents">فتح مركز المستندات</Link></Button></div><section className="ajn-op-document-form"><div><Label htmlFor="doc-title">اسم المستند</Label><Input id="doc-title" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="عقد الحجز" /></div><div><Label htmlFor="doc-url">رابط الملف المحمي</Label><Input id="doc-url" dir="ltr" value={form.fileUrl} onChange={(event) => setForm({ ...form, fileUrl: event.target.value })} placeholder="رابط الملف من التخزين الحالي" /></div><div><Label htmlFor="doc-type">نوع المستند</Label><select id="doc-type" value={form.documentType} onChange={(event) => setForm({ ...form, documentType: event.target.value })}><option value="contract">عقد</option><option value="invoice">فاتورة</option><option value="receipt">وصل</option><option value="photo">صورة تنفيذ</option><option value="damage_photo">صورة تلف</option><option value="file">ملف آخر</option></select></div><Button className="ajn-op-primary" disabled={!form.title.trim() || !form.fileUrl.trim() || mutation.isPending} onClick={() => mutation.mutate()}><Plus /> ربط المستند</Button></section><QueryState loading={query.isLoading} error={query.error} empty={!query.data?.data.length}><div className="ajn-op-document-list">{query.data?.data.map((row) => <a key={row.id} href={row.fileUrl} target="_blank" rel="noreferrer"><span><FileText /><div><b>{row.title}</b><small>{row.documentType} · {readableDate(row.createdAt)}</small></div></span><ChevronLeft /></a>)}</div></QueryState></div>;
}

function ActivityTab({ base, queryKey }: { base: string; queryKey: unknown[] }) {
  const query = useQuery<{ timeline: TimelineRow[]; audit: any[] }>({ queryKey: [...queryKey, "activity"], queryFn: () => adminFetch(`${base}/activity`) });
  return <div className="ajn-op-activity-layout"><section className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><History /><span><small>السجل المقروء</small><h2>تايملاين الحجز</h2></span></div></div><QueryState loading={query.isLoading} error={query.error} empty={!query.data?.timeline.length}><Timeline rows={query.data?.timeline ?? []} /></QueryState></section><section className="ajn-op-tab-panel"><div className="ajn-op-section-head"><div><ShieldAlert /><span><small>الامتثال والتغييرات</small><h2>سجل التدقيق</h2></span></div></div><QueryState loading={query.isLoading} error={query.error} empty={!query.data?.audit.length}><div className="ajn-op-audit-list">{query.data?.audit.map((row) => <article key={row.id}><span><b>{row.action}</b><small>{row.userName || "النظام"} · {readableDate(row.createdAt)}</small></span><code>#{row.id}</code></article>)}</div></QueryState></section></div>;
}

function Timeline({ rows }: { rows: TimelineRow[] }) {
  if (!rows.length) return <div className="ajn-op-empty compact"><History /><h3>لا يوجد نشاط بعد</h3><p>ستظهر هنا عمليات المنتجات والأصول والمستودع والمالية.</p></div>;
  return <div className="ajn-op-timeline">{rows.map((row) => <article key={row.id}><i /><time>{new Date(row.createdAt).toLocaleString("ar-IQ-u-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time><div><strong>{row.title}</strong><p>{row.body || row.type}</p><small>{row.actorName || "النظام"}</small></div></article>)}</div>;
}
