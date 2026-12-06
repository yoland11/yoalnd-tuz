import {makeMasterReversalAttempt,type MasterReversalAttempt,type ClosingReopenDetail} from "@/lib/vehicle-partnership/master-reopen";
import { createContext, useContext, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronLeft,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  History,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  RotateCcw,
  Pencil,
  Trash2,
  UserRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { TableTotalsFooter } from "@/components/ui/table-totals-footer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, formatCurrency, formatMoney, hasPerm, type AdminMe } from "./_lib";
import { EmptyState } from "./_layout";
import {financialTransactionTotals,formatFinancialTotal} from "@/lib/financial-transaction-totals";
import { DateField } from "@/components/ui/date-field";
import { DinarGuilloche, InkSheet, inkStyle, type Ink } from "./accounting-dinar";

type CashBoxDashboard = {
  cashBox: {
    id: number;
    name: string;
    openingBalance: number;
    currentBalance: number;
    totalRevenue: number;
    totalExpenses: number;
    netProfit: number;
    availableBalance: number;
    updatedAt: string;
  };
  today: { revenue: number; expenses: number; net: number };
  pending: { count: number; amount: number };
  outstanding: number;
  overdue: number;
  damageLosses: number;
  lastPosted?: { id: number; transactionNo: string; transactionDate: string; amount: string } | null;
  lastClosing?: { reportDate: string; closedByName: string } | null;
  departments: Array<{ department: string; revenue: number; expenses: number; profit: number }>;
  trend: Array<{ month: string; revenue: number; expenses: number }>;
};

type BookingLink = { source: "kosha" | "service"; id: number; label: string };

type FinancialTransaction = {
  id: number;
  transactionNo: string;
  transactionDate: string;
  direction: "revenue" | "expense";
  cashDirection?: "inflow" | "outflow" | "noncash";
  cashDirectionLabel?: string;
  accountingClassification?: "revenue" | "expense" | "liability_inflow" | "liability_repayment" | "partnership_transfer";
  accountingClassificationLabel?: string;
  amount: string;
  department: string;
  transactionType: string;
  referenceNo?: string | null;
  description: string;
  paymentMethod: string;
  sourceType: string | null;
  sourceId: string | null;
  bookings?: BookingLink[];
  customerId?: number | null;
  customerName?: string | null;
  customerPhone?: string | null;
  counterpartyName?: string | null;
  counterpartyType?: "customer" | "supplier" | "party";
  sourceReference?: string | null;
  dueDate?: string | null;
  attachments?: string[];
  approvalStatus: "draft" | "pending" | "approved" | "rejected" | "executed";
  requestedByName: string;
  approvedByName: string;
  executedByName: string;
  rejectionReason: string | null;
  balanceBefore: string | null;
  balanceAfter: string | null;
  notes: string | null;
  createdAt: string;
  reversedAt?: string | null;
  reversalTxnId?: number | null;
  reversedTransactionId?: number | null;
  reversalReason?: string | null;
  reversedByName?: string | null;
};

type TransactionList = {
  data: FinancialTransaction[];
  page: number;
  limit: number;
  total: number;
  totals: { revenue: number; expenses: number; net: number; pending: number; sumAmount: number };
};

type TransactionDetail = FinancialTransaction & {
  sourceEvent?:string|null;
  closingReopen?:ClosingReopenDetail;
  entries: Array<{ id: number; side: "debit" | "credit"; amount: string; accountCode: string; accountName: string; description: string }>;
  audits: Array<{ id: number; action: string; actorName: string; reason: string | null; createdAt: string }>;
};

const DEPARTMENTS = [
  { value: "research", label: "قسم البحوث العلمية" },
  { value: "rentals", label: "إيجار المعدات" },
  { value: "general", label: "عام" },
  { value: "store", label: "المتجر" },
  { value: "koshas", label: "الكوشات" },
  { value: "photography", label: "التصوير" },
  { value: "audio", label: "الصوتيات" },
  { value: "gifts", label: "الهدايا والتوزيعات" },
  { value: "inventory", label: "المخزون والخسائر" },
] as const;

const STATUS_LABELS: Record<string, string> = {
  draft: "مسودة",
  pending: "بانتظار الموافقة",
  approved: "معتمدة",
  rejected: "مرفوضة",
  executed: "منفذة",
};

const VOUCHER_TYPES = [
  { value: "receipt_voucher", label: "سند قبض", direction: "revenue" },
  { value: "payment_voucher", label: "سند صرف", direction: "expense" },
  { value: "transfer_voucher", label: "سند تحويل", direction: "expense" },
  { value: "journal_voucher", label: "سند قيد", direction: "expense" },
  { value: "adjustment_voucher", label: "سند تسوية", direction: "expense" },
  { value: "opening_balance_voucher", label: "سند رصيد افتتاحي", direction: "revenue" },
  { value: "closing_voucher", label: "سند إقفال", direction: "expense" },
] as const;
// Display names for the movement codes the server writes; an unknown code is shown as it is.
const TRANSACTION_TYPE_LABELS: Record<string, string> = {
  expense: "مصروف",
  sales_invoice: "فاتورة مبيعات",
  purchase_invoice: "فاتورة مشتريات",
  sales_return_refund: "إرجاع مبلغ مرتجع",
  supplier_payment: "دفعة لمورد",
  kosha_booking: "حجز كوشة",
  service_booking: "حجز خدمة",
  rental_order: "طلب إيجار",
  photography_collection: "تحصيل تصوير",
  group_photo_income: "إيراد صورة جماعية",
  graduation_payment: "دفعة تخرج",
  research_payment: "دفعة بحث",
  research_expense: "مصروف بحث",
  installment_collection: "تحصيل قسط",
  employee_advance: "سلفة موظف",
  employee_advance_repayment: "تسديد سلفة موظف",
  company_loan_received: "استلام قرض",
  company_loan_repayment: "تسديد قرض",
  payroll_salary: "راتب",
  payroll_settlement: "تسوية رواتب",
  vehicle_trip: "أجرة نقل سيارة",
  vehicle_expense: "مصروف سيارة",
  vehicle_partner_share: "حصة شريك سيارة",
  catering_sale: "بيع ضيافة",
  catering_food_cost: "كلفة طعام الضيافة",
  catering_supplier_payment: "دفعة مورد الضيافة",
  asset_sale: "بيع أصل",
  vp_partner_distribution: "توزيع حصة شريك",
  vp_partner_advance_repayment: "تسديد سلفة شريك",
  vp_driver_payment: "صرف مستحق سائق",
  vp_driver_accrual: "استحقاق سائق",
  vp_opening_loss: "خسارة افتتاحية للشراكة",
  vp_month_profit: "ربح شهر الشراكة",
  vp_month_loss: "خسارة شهر الشراكة",
  vp_capital_record: "رأس مال الشراكة",
  graduation_group_credit: "رصيد مجموعة تخرج",
  store_order: "طلب متجر",
  damage_loss: "خسارة تلف",
  // Same names as the equipment-rental screen.
  er_rent_payment: "دفعة إيجار",
  er_rent_refund: "استرداد دفعة إيجار",
  er_deposit_collect: "استلام تأمين",
  er_deposit_refund: "إعادة تأمين",
  er_deposit_apply: "تسوية من التأمين",
  er_charge: "رسوم إضافية",
};
// The shared tab wrappers draw a pill; the cash box uses the ruled ink tabs of the accounting section instead.
const CASH_TAB_LIST = "flex min-h-0 justify-start gap-0.5 overflow-x-auto rounded-none border-0 bg-transparent p-0";
const CASH_TAB = "ajn-dinar-subtab rounded-none focus-visible:ring-0 focus-visible:ring-offset-0 data-[state=active]:bg-transparent data-[state=active]:shadow-none";
/** "سند قبض", "فاتورة مبيعات", "عكس فاتورة مبيعات"…; the raw code when it has no display name. */
function transactionTypeLabel(code: string) {
  const reversal = code.endsWith("_reversal");
  const base = reversal ? code.slice(0, -"_reversal".length) : code;
  const label = VOUCHER_TYPES.find((item) => item.value === base)?.label ?? TRANSACTION_TYPE_LABELS[base];
  if (!label) return code;
  return reversal ? `عكس ${label}` : label;
}
const movementDisplay = (row: Pick<FinancialTransaction, "direction" | "transactionType" | "sourceType" | "cashDirectionLabel" | "accountingClassificationLabel">) => {
  if (row.accountingClassificationLabel && row.cashDirectionLabel) return { direction: row.cashDirectionLabel, classification: row.accountingClassificationLabel, isLiability: row.accountingClassificationLabel.includes("التزام") || row.accountingClassificationLabel.includes("تخفيض") };
  if (row.transactionType === "company_loan_received" || row.sourceType === "company_loan") return { direction: "وارد", classification: "استلام قرض / التزام", isLiability: true };
  if (row.transactionType === "company_loan_repayment" || row.sourceType === "company_loan_repayment") return { direction: "صادر", classification: "تسديد قرض / تخفيض التزام", isLiability: true };
  return { direction: row.direction === "revenue" ? "وارد" : "صادر", classification: row.direction === "revenue" ? "إيراد" : "مصروف", isLiability: false };
};

// Human label for the transaction's origin (shown in the "نوع المصدر" column).
const SOURCE_TYPE_LABELS: Record<string, string> = {
  kosha_booking: "كوشة",
  photography_order: "تصوير",
  service_order: "خدمة",
  order: "طلب متجر",
  rental_order: "إيجار",
  equipment_rental_deposit: "تأمين إيجار مسترد",
  equipment_rental_charge: "رسوم إيجار مستحقة",
  sales_invoice: "فاتورة مبيعات",
  purchase_invoice: "فاتورة مشتريات",
  receipt_voucher: "سند قبض",
  payment_voucher: "سند صرف",
  payroll_run: "دورة رواتب",
  expense: "مصروف",
  vehicle_expense: "مصروف سيارة",
  vehicle_partner_share: "حصة شريك سيارة",
  vehicle_trip: "أجرة نقل سيارة",
  vehicle_partnership_activity: "دخل نشاط شراكة المركبة",
  vehicle_partnership_cost: "تكلفة شراكة المركبة",
  vehicle_partnership_right: "رأس مال الشراكة",
  vehicle_partnership_opening: "إثبات خسارة افتتاحية للشراكة",
  vehicle_partnership_closing: "إغلاق شراكة المركبة",
  vehicle_partnership_settlement: "صرف حصة شريك",
  vehicle_partnership_driver: "صرف مستحق سائق رحلة",
};
const sourceTypeLabel = (sourceType: string | null | undefined) =>
  (sourceType && SOURCE_TYPE_LABELS[sourceType]) || "طلب مالي";
// Each source wears the ink of the money it moves: income teal, spending brown, partners navy.
const TONE_INCOME = "bg-[hsl(var(--ink-teal)/0.08)] text-[hsl(var(--ink-teal))] ring-[hsl(var(--ink-teal)/0.24)]";
const TONE_SPENDING = "bg-[hsl(var(--ink-brown)/0.08)] text-[hsl(var(--ink-brown))] ring-[hsl(var(--ink-brown)/0.24)]";
const TONE_PARTNER = "bg-[hsl(var(--ink-navy)/0.08)] text-[hsl(var(--ink-navy))] ring-[hsl(var(--ink-navy)/0.24)]";
const SOURCE_TYPE_TONES: Record<string, string> = {
  kosha_booking: TONE_INCOME,
  photography_order: TONE_INCOME,
  service_order: TONE_INCOME,
  order: TONE_INCOME,
  rental_order: TONE_INCOME,
  sales_invoice: TONE_INCOME,
  receipt_voucher: TONE_INCOME,
  vehicle_trip: TONE_INCOME,
  vehicle_partnership_activity: TONE_INCOME,
  purchase_invoice: TONE_SPENDING,
  payment_voucher: TONE_SPENDING,
  expense: TONE_SPENDING,
  vehicle_expense: TONE_SPENDING,
  payroll_run: TONE_SPENDING,
  vehicle_partnership_cost: TONE_SPENDING,
  vehicle_partnership_driver: TONE_SPENDING,
  vehicle_partner_share: TONE_PARTNER,
  vehicle_partnership_right: TONE_PARTNER,
  vehicle_partnership_opening: TONE_PARTNER,
  vehicle_partnership_closing: TONE_PARTNER,
  vehicle_partnership_settlement: TONE_PARTNER,
};
const sourceTypeTone = (sourceType: string | null | undefined) =>
  (sourceType && SOURCE_TYPE_TONES[sourceType]) || "bg-muted text-foreground ring-border";

// Top-of-approvals filter buckets. Bucketing is by sourceType (reliable) — NOT
// by department, because service bookings inherit their department by keyword.
type ApprovalBucket = "all" | "koshas" | "store" | "photography" | "services" | "finance";
const APPROVAL_FILTERS: Array<{ value: ApprovalBucket; label: string }> = [
  { value: "all", label: "الكل" },
  { value: "koshas", label: "الكوشات" },
  { value: "store", label: "المتجر" },
  { value: "photography", label: "التصوير" },
  { value: "services", label: "الخدمات" },
  { value: "finance", label: "طلبات مالية" },
];
function sourceBucket(sourceType: string | null | undefined): ApprovalBucket {
  switch (sourceType) {
    case "kosha_booking":
      return "koshas";
    case "photography_order":
      return "photography";
    case "service_order":
      return "services";
    case "order":
    case "rental_order":
    case "sales_invoice":
    case "purchase_invoice":
      return "store";
    default:
      return "finance";
  }
}

/** The booking workspace opens only for staff with booking access; others keep the invoice. */
const CanOpenBooking = createContext(false);
const bookingHref = (booking: BookingLink) => `/admin/bookings/${booking.source}/${booking.id}?tab=finance`;

/** Route to the exact originating document for "View Source". */
function sourceHref(
  sourceType: string | null | undefined,
  sourceId: string | number | null | undefined,
  referenceNo?: string | null,
): string | null {
  if (sourceId === null || sourceId === undefined || String(sourceId).trim() === "") {
    return null;
  }
  const id = encodeURIComponent(String(sourceId));
  switch (sourceType) {
    case "photography_order":
      return `/staff/photography/orders/${id}`; // exact per-record page
    case "kosha_booking":
      return `/admin/invoice/${id}?type=kosha`;
    case "order":
    case "rental_order":
      return `/admin/invoice/${id}`;
    case "service_order":
      return `/admin/invoice/${id}?type=booking`;
    case "sales_invoice":
      return `/admin/sales?invoice=${id}`;
    case "purchase_invoice":
      return `/admin/purchases?invoice=${id}`;
    case "receipt_voucher":
      return `/admin/accounting?tab=receipts&focus=${id}`;
    case "payment_voucher":
      return `/admin/accounting?tab=payments&focus=${id}`;
    case "payroll_run":
      return `/admin/hr?tab=payroll&focus=${id}`;
    case "expense":
      return `/admin/finance/expenses?focus=${id}`;
    case "vehicle_partner_share":
      return `/admin/vehicles/${id}?tab=partner`;
    case "vehicle_trip": {
      const vehicleId = /^VT-(\d+)-/.exec(String(referenceNo ?? ""))?.[1];
      return vehicleId ? `/admin/vehicles/${encodeURIComponent(vehicleId)}?tab=trips&month=all` : null;
    }
    case "vehicle_expense": {
      const vehicleId = /^VE-(\d+)-/.exec(String(referenceNo ?? ""))?.[1];
      return `/admin/command-center?tab=vehicle-profitability${vehicleId ? `&vehicle=${encodeURIComponent(vehicleId)}` : ""}`;
    }
    default:
      return null;
  }
}

function BookingChips({ bookings }: { bookings?: BookingLink[] }) {
  const canOpen = useContext(CanOpenBooking);
  if (!canOpen || !bookings?.length) return null;
  return <p className="mt-1 flex flex-wrap gap-x-2 text-xs">{bookings.map((booking) => <a key={`${booking.source}-${booking.id}`} href={bookingHref(booking)} className="text-primary underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">حجز <span dir="ltr">{booking.label}</span></a>)}</p>;
}

function SourceLink({
  sourceType,
  sourceId,
  referenceNo,
  bookings,
  label,
  compact = false,
}: {
  sourceType: string | null | undefined;
  sourceId: string | number | null | undefined;
  referenceNo?: string | null;
  bookings?: BookingLink[];
  label: "عرض المصدر" | "فتح المصدر";
  compact?: boolean;
}) {
  const canOpenBooking = useContext(CanOpenBooking);
  const href = canOpenBooking && bookings?.[0] ? bookingHref(bookings[0]) : sourceHref(sourceType, sourceId, referenceNo);
  if (!href) {
    return <span className="inline-flex items-center whitespace-nowrap rounded-lg border border-border/30 px-2.5 py-1.5 text-xs text-muted-foreground" title="لا يتوفر سجل مصدر قابل للفتح لهذه الحركة">لا يوجد مصدر</span>;
  }
  return <a href={href} className={compact ? "inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-border/40 px-2 py-1 text-xs text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40" : "inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-border/40 px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"}>
    <ExternalLink className="h-3.5 w-3.5" /> {label}
  </a>;
}

const STATUS_CLASSES: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  pending: "bg-[hsl(var(--ink-brown)/0.1)] text-[hsl(var(--ink-brown))]",
  approved: "bg-primary/10 text-primary",
  rejected: "bg-destructive/10 text-destructive",
  executed: "bg-[hsl(var(--ink-teal)/0.1)] text-[hsl(var(--ink-teal))]",
};

const inputClass = "h-10 w-full rounded-lg border border-border/40 bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/60 focus:ring-2 focus:ring-primary/10";
const textareaClass = `${inputClass} h-auto min-h-20 py-2 resize-y`;

function todayBaghdad() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function addDays(day: string, value: number) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + value);
  return date.toISOString().slice(0, 10);
}

const cashboxPeriods = [
  { value: "today", label: "اليوم" },
  { value: "yesterday", label: "أمس" },
  { value: "week", label: "هذا الأسبوع" },
  { value: "month", label: "هذا الشهر" },
  { value: "previous-month", label: "الشهر السابق" },
  { value: "year", label: "هذه السنة" },
] as const;

type CashBoxPeriod = typeof cashboxPeriods[number]["value"];

export function cashboxDateRange(period: CashBoxPeriod, day: string) {
  const monthStart = `${day.slice(0, 7)}-01`;
  switch (period) {
    case "today": return { from: day, to: day };
    case "yesterday": {
      const yesterday = addDays(day, -1);
      return { from: yesterday, to: yesterday };
    }
    case "week": {
      const weekday = new Date(`${day}T00:00:00.000Z`).getUTCDay();
      return { from: addDays(day, -((weekday + 1) % 7)), to: day };
    }
    case "month": return { from: monthStart, to: day };
    case "previous-month": {
      const previousMonthEnd = addDays(monthStart, -1);
      return { from: `${previousMonthEnd.slice(0, 7)}-01`, to: previousMonthEnd };
    }
    case "year": return { from: `${day.slice(0, 4)}-01-01`, to: day };
  }
}

function CashBoxReadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" dir="rtl" className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-card p-4">
      <p className="text-sm text-destructive">{message}</p>
      <Button type="button" size="sm" variant="outline" onClick={retry}>إعادة المحاولة</Button>
    </div>
  );
}

export function CashBoxLedgerTotals({ totals }: { totals: TransactionList["totals"] }) {
  const indicators: Array<{ label: string; amount: number; ink: Ink }> = [
    { label: "الإيرادات المنفّذة", amount: totals.revenue, ink: "teal" },
    { label: "المصاريف المنفّذة", amount: totals.expenses, ink: "brown" },
    { label: "صافي التشغيل المنفّذ", amount: totals.net, ink: "navy" },
    { label: "مبالغ بانتظار الموافقة", amount: totals.pending, ink: "plum" },
  ];
  return (
    <dl className="ajn-cash-ruled">
      {indicators.map(({ label, amount, ink }) => (
        <div key={label} style={inkStyle(ink)}>
          <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
          <dd className="ajn-ink mt-0.5 text-base font-bold"><Dinar value={amount} /></dd>
        </div>
      ))}
    </dl>
  );
}

// Departments the server records that are not offered in the request form.
const OTHER_DEPARTMENT_LABELS: Record<string, string> = {
  transportation: "النقل والسيارات",
  sound: "الصوتيات",
  graduation: "التخرج",
  catering: "الضيافة",
  hr: "الموارد البشرية",
  printing: "الطباعة",
  assets: "الأصول",
  penalties: "الغرامات",
  equipment: "المعدات",
  editing: "المونتاج",
  delivery: "التوصيل",
};

function departmentLabel(value: string) {
  return DEPARTMENTS.find((item) => item.value === value)?.label ?? OTHER_DEPARTMENT_LABELS[value] ?? value;
}

function downloadCsv(rows: FinancialTransaction[]) {
  const headers = ["رقم الحركة", "التاريخ", "القسم", "النوع", "الاتجاه", "المبلغ", "الحالة", "بواسطة", "الوصف"];
  const values = rows.map((row) => [
    row.transactionNo,
    row.transactionDate,
    departmentLabel(row.department),
    row.transactionType,
    `${movementDisplay(row).direction} — ${movementDisplay(row).classification}`,
    row.amount,
    STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus,
    row.requestedByName,
    row.description,
  ]);
  const escape = (value: unknown) => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const csv = [headers, ...values].map((row) => row.map(escape).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `master-cash-${todayBaghdad()}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** A dinar amount whose sign stays on the left of its digits inside right-to-left text. */
function Dinar({ value }: { value: number | string | null | undefined }) {
  return <><bdi dir="ltr">{formatMoney(value)}</bdi> د.ع</>;
}

/** "+1,250,000" / "−40,000" for movement figures; the minus is the typographic one. */
function signedMoney(value: number) {
  if (!value) return "0";
  return `${value > 0 ? "+" : "−"}${formatMoney(Math.abs(value))}`;
}

function requestsLabel(count: number) {
  if (count === 0) return "لا طلبات معلّقة";
  if (count === 1) return "طلب واحد";
  if (count === 2) return "طلبان";
  return `${count.toLocaleString("ar-IQ-u-nu-latn")} ${count <= 10 ? "طلبات" : "طلباً"}`;
}

/** "6 كانون الأول، 12:04" in Baghdad time; nothing when the server sent no usable time. */
function balanceTime(value: string | null | undefined) {
  const time = value ? new Date(value) : null;
  if (!time || Number.isNaN(time.getTime())) return "";
  return new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { timeZone: "Asia/Baghdad", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }).format(time);
}

const PAYMENT_LABELS: Record<string, string> = { cash: "نقد", transfer: "تحويل", pos: "بطاقة / POS", other: "أخرى" };

const MONTH_NAMES = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"] as const;
const MONTH_SHORT = ["ك2", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "ت1", "ت2", "ك1"] as const;

type StripMonth = { key: string; year: number; month: number; revenue: number; expenses: number; current: boolean };

/** The twelve calendar months ending with this one, oldest first; a month without executed movement stays at zero. */
function stripMonths(trend: CashBoxDashboard["trend"], day: string): StripMonth[] {
  const byMonth = new Map(trend.map((row) => [row.month, row]));
  const now = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
  return Array.from({ length: 12 }, (_, offset) => {
    const index = now - 11 + offset;
    const year = Math.floor(index / 12);
    const month = index % 12;
    const key = `${year}-${String(month + 1).padStart(2, "0")}`;
    const row = byMonth.get(key);
    return { key, year, month, revenue: Number(row?.revenue) || 0, expenses: Number(row?.expenses) || 0, current: offset === 11 };
  });
}

/** A calendar month as a ledger date range; the current month ends today. */
function monthRange(key: string, day: string) {
  const [year, month] = key.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${key}-01`, to: key === day.slice(0, 7) ? day : `${key}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * «سنة الصندوق»: twelve months of executed operating revenue (up, teal) and
 * expenses (down, brown) on one scale. Each month is a control that opens its
 * movements in the ledger; the current month is outlined in plum, "so far".
 */
function YearStrip({ trend, day, selected, onOpenMonth }: { trend: CashBoxDashboard["trend"]; day: string; selected?: string | null; onOpenMonth: (key: string) => void }) {
  const months = useMemo(() => stripMonths(trend, day), [trend, day]);
  const [probe, setProbe] = useState<string | null>(null);
  const scale = Math.max(0, ...months.flatMap((row) => [Math.abs(row.revenue), Math.abs(row.expenses)]));
  const shown = months.find((row) => row.key === probe) ?? months[11];
  const first = months[0];
  const last = months[11];
  // The server counts from the same day of the month eleven months back, so the oldest month can be partial.
  const startDay = Math.min(Number(day.slice(8, 10)), new Date(Date.UTC(first.year, first.month + 1, 0)).getUTCDate());
  const bar = (value: number): CSSProperties => ({ height: scale > 0 && value !== 0 ? `max(2px, ${((Math.abs(value) / scale) * 100).toFixed(2)}%)` : 0 });
  const net = shown.revenue - shown.expenses;
  return (
    <InkSheet ink="plum" className="ajn-year p-4 md:px-5" labelledBy="mc-year-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="mc-year-title" className="text-base font-bold">
          سنة الصندوق
          <span className="ms-2 text-xs font-semibold text-muted-foreground">{first.year === last.year ? `${MONTH_NAMES[first.month]} – ${MONTH_NAMES[last.month]} ${last.year}` : `${MONTH_NAMES[first.month]} ${first.year} – ${MONTH_NAMES[last.month]} ${last.year}`}</span>
        </h2>
        <p className="flex items-center gap-4 text-xs font-semibold text-muted-foreground">
          <span className="flex items-center gap-1.5" style={inkStyle("teal")}><span className="ajn-ink-dot" aria-hidden="true" />الإيراد</span>
          <span className="flex items-center gap-1.5" style={inkStyle("brown")}><span className="ajn-ink-dot" aria-hidden="true" />المصروف</span>
        </p>
      </div>
      <p className="mt-1 max-w-[68ch] text-xs leading-5 text-muted-foreground text-pretty">الإيراد والمصروف التشغيلي المنفّذ شهراً بشهر على مقياس واحد، من غير القروض والسلف والتحويلات. اختر شهراً لفتح حركاته في دفتر الحركات.</p>
      <ol className="ajn-year-strip" aria-label="أشهر سنة الصندوق">
        {months.map((row, index) => (
          <li key={row.key}>
            <button
              type="button"
              className="ajn-year-month"
              aria-current={row.current ? "date" : undefined}
              data-selected={row.key === selected ? "true" : undefined}
              aria-label={`${MONTH_NAMES[row.month]} ${row.year}${row.current ? " حتى اليوم" : ""}: الإيراد ${formatCurrency(row.revenue)}، المصروف ${formatCurrency(row.expenses)}. ${row.key === selected ? "معروض الآن في دفتر الحركات" : "فتح حركاته في دفتر الحركات"}`}
              style={{ "--i": index } as CSSProperties}
              onClick={() => onOpenMonth(row.key)}
              onMouseEnter={() => setProbe(row.key)}
              onMouseLeave={() => setProbe(null)}
              onFocus={() => setProbe(row.key)}
              onBlur={() => setProbe(null)}
            >
              <span className="ajn-year-up"><i style={bar(row.revenue)} data-negative={row.revenue < 0 ? "true" : undefined} /></span>
              <span className="ajn-year-down"><i style={bar(row.expenses)} data-negative={row.expenses < 0 ? "true" : undefined} /></span>
              <span className="ajn-year-label" aria-hidden="true">
                <span className="ajn-year-name">{MONTH_NAMES[row.month]}</span>
                <span className="ajn-year-short">{MONTH_SHORT[row.month]}</span>
                <span className="ajn-year-num">{row.month + 1}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {scale === 0
        ? <p className="mt-3 text-sm text-muted-foreground">لا توجد حركات تشغيلية منفّذة في هذه الأشهر.</p>
        : <p className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <b className="ajn-ink" style={inkStyle("plum")}>{MONTH_NAMES[shown.month]} {shown.year}{shown.current && <span className="ms-1.5 text-xs font-semibold text-muted-foreground">حتى اليوم</span>}</b>
          <span>الإيراد <b className="ajn-ink" style={inkStyle("teal")}><bdi dir="ltr">{formatMoney(shown.revenue)}</bdi></b></span>
          <span>المصروف <b className="ajn-ink" style={inkStyle("brown")}><bdi dir="ltr">{formatMoney(shown.expenses)}</bdi></b></span>
          <span>الصافي <b className="ajn-ink" style={inkStyle(net < 0 ? "brown" : "navy")}><bdi dir="ltr">{signedMoney(net)}</bdi></b> د.ع</span>
        </p>}
      {startDay > 1 && <p className="mt-1 text-xs text-muted-foreground">يبدأ الشريط من {startDay} {MONTH_NAMES[first.month]} {first.year}، فالشهر الأول فيه جزئي.</p>}
    </InkSheet>
  );
}

/** A required reason (three letters or more) before rejecting, returning, cancelling or reversing. */
function ReasonForm({ label, confirmLabel, warning, danger = true, busy, onConfirm, onDismiss }: {
  label: string;
  confirmLabel: string;
  warning?: string;
  danger?: boolean;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onDismiss: () => void;
}) {
  const id = useId();
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const clean = reason.trim();
  const tooShort = clean.length < 3;
  return (
    <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); setTried(true); if (!tooShort) onConfirm(clean); }}>
      {warning && <p className="ajn-review-line px-3 py-2 text-sm font-semibold">{warning}</p>}
      <div className="space-y-1.5">
        <label htmlFor={id} className="block text-sm font-semibold text-foreground">{label}</label>
        <textarea id={id} autoFocus rows={3} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={tried && tooShort ? true : undefined} aria-describedby={`${id}-hint`} className={textareaClass} />
        <p id={`${id}-hint`} className={tried && tooShort ? "text-xs font-semibold text-destructive" : "text-xs text-muted-foreground"}>{tried && tooShort ? "اكتب سبباً من 3 أحرف على الأقل." : "3 أحرف على الأقل."}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant={danger ? "destructive" : "default"} disabled={busy} className="gap-1.5">{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}{confirmLabel}</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onDismiss}>تراجع</Button>
      </div>
    </form>
  );
}

function TransactionForm({ onSaved, compact = false }: { onSaved: () => void; compact?: boolean }) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    transactionDate: todayBaghdad(),
    direction: "expense",
    amount: "",
    department: "general",
    transactionType: "payment_voucher",
    referenceNo: "",
    description: "",
    paymentMethod: "cash",
    approvalStatus: "pending",
    customerName: "",
    dueDate: "",
    notes: "",
  });
  const save = useMutation({
    mutationFn: (status: "draft" | "pending") => adminFetch("/admin/master-cash/transactions", {
      method: "POST",
      body: JSON.stringify({ ...form, approvalStatus: status, amount: Number(form.amount), dueDate: form.dueDate || null }),
    }),
    onSuccess: (_data, status) => {
      setForm((current) => ({ ...current, amount: "", referenceNo: "", description: "", customerName: "", dueDate: "", notes: "" }));
      toast({ title: status === "draft" ? "تم حفظ المسودة" : "تم إرسال الطلب المالي للموافقة" });
      onSaved();
    },
    onError: (error: Error) => toast({ title: "تعذر حفظ الطلب المالي", description: error.message, variant: "destructive" }),
  });

  return (
    <form onSubmit={(event) => { event.preventDefault(); save.mutate("pending"); }} className={compact ? "space-y-3" : "grid gap-3 md:grid-cols-2 xl:grid-cols-4"}>
      <label className="space-y-1 text-xs text-muted-foreground">التاريخ<DateField type="date" value={form.transactionDate} onChange={(event) => setForm({ ...form, transactionDate: event.target.value })} className={inputClass} /></label>
      <label className="space-y-1 text-xs text-muted-foreground">نوع السند<select value={form.transactionType} onChange={(event) => { const selected = VOUCHER_TYPES.find((item) => item.value === event.target.value); setForm({ ...form, transactionType: event.target.value, direction: selected?.direction ?? form.direction }); }} className={inputClass}>{VOUCHER_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label className="space-y-1 text-xs text-muted-foreground">اتجاه الحركة<select value={form.direction} onChange={(event) => setForm({ ...form, direction: event.target.value })} className={inputClass}><option value="revenue">إيراد / مدين الصندوق</option><option value="expense">مصروف / دائن الصندوق</option></select></label>
      <label className="space-y-1 text-xs text-muted-foreground">المبلغ<input inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value.replace(/[^0-9.]/g, "") })} placeholder="0" className={inputClass} /></label>
      <label className="space-y-1 text-xs text-muted-foreground">القسم<select value={form.department} onChange={(event) => setForm({ ...form, department: event.target.value })} className={inputClass}>{DEPARTMENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label className="space-y-1 text-xs text-muted-foreground">رقم المرجع<input value={form.referenceNo} onChange={(event) => setForm({ ...form, referenceNo: event.target.value })} className={inputClass} placeholder="رقم فاتورة أو تحويل أو مستند" /></label>
      <label className="space-y-1 text-xs text-muted-foreground">طريقة الدفع<select value={form.paymentMethod} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value })} className={inputClass}><option value="cash">نقد</option><option value="transfer">تحويل</option><option value="pos">بطاقة / POS</option><option value="other">أخرى</option></select></label>
      <label className="space-y-1 text-xs text-muted-foreground">الزبون / المستفيد<input value={form.customerName} onChange={(event) => setForm({ ...form, customerName: event.target.value })} className={inputClass} /></label>
      <label className="space-y-1 text-xs text-muted-foreground">تاريخ الاستحقاق<DateField type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} className={inputClass} /></label>
      <label className={compact ? "block space-y-1 text-xs text-muted-foreground" : "space-y-1 text-xs text-muted-foreground md:col-span-2 xl:col-span-3"}>الوصف<input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className={inputClass} placeholder="سبب الحركة أو مرجعها" /></label>
      <label className={compact ? "block space-y-1 text-xs text-muted-foreground" : "space-y-1 text-xs text-muted-foreground md:col-span-2 xl:col-span-3"}>ملاحظات<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className={textareaClass} /></label>
      <div className={compact ? "flex gap-2" : "flex items-end gap-2"}>
        <Button type="submit" disabled={save.isPending || !form.amount || !form.transactionType} className="flex-1 gap-1.5">
          {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} إرسال للموافقة
        </Button>
        <Button type="button" variant="outline" disabled={save.isPending || !form.amount || !form.transactionType} onClick={() => save.mutate("draft")}>مسودة</Button>
      </div>
    </form>
  );
}

export function FinancialRequestPage() {
  const queryClient = useQueryClient();
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div><h1 className="text-2xl font-bold text-foreground">طلب حركة مالية</h1><p className="mt-1 text-sm text-muted-foreground">يُرسل الطلب للمدير، ولا يتغير رصيد الصندوق قبل الاعتماد.</p></div>
      <div className="rounded-xl border border-border/30 bg-card p-5"><TransactionForm compact onSaved={() => queryClient.invalidateQueries({ queryKey: ["admin", "master-cash"] })} /></div>
    </div>
  );
}

export default function MasterCashBoxPage({ me }: { me: AdminMe }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const reportRef = useRef<HTMLDivElement>(null);
  const [showForm, setShowForm] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(() => {
    const requested = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("transaction");
    return requested && /^[1-9]\d*$/.test(requested) && Number.isSafeInteger(Number(requested)) ? Number(requested) : null;
  });
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [bookingFilter, setBookingFilter] = useState<{ source: "kosha" | "service"; id: number } | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    const source = params.get("bookingSource");
    const id = Number(params.get("bookingId"));
    return (source === "kosha" || source === "service") && Number.isInteger(id) && id > 0 ? { source, id } : null;
  });
  const [mcTab, setMcTab] = useState(bookingFilter ? "ledger" : "overview");
  const [approvalFilter, setApprovalFilter] = useState<ApprovalBucket>("all");
  const tabsRef = useRef<HTMLDivElement>(null);
  // Reject and "return for modification" from the ledger or the approvals list ask for a reason first.
  const [reasonFor, setReasonFor] = useState<{ kind: "reject" | "modify"; id: number } | null>(null);
  const today = todayBaghdad();
  const [filters, setFilters] = useState(() => ({
    from: bookingFilter ? "" : addDays(today, -30),
    to: bookingFilter ? "" : today,
    period: "" as CashBoxPeriod | "",
    status: "",
    direction: "",
    department: "",
    voucherType: "",
    requestedBy: "",
    search: "",
  }));
  const isManager = me.role === "admin" || me.role === "manager";
  // Final Main Cash Box approval is reserved for the principal administrator.
  // UI visibility mirrors the server-side rule; the API enforces it too.
  const canApprove = me.role === "admin";
  const canEditVoucher = isManager || me.permissions.includes("accounting") || me.permissions.includes("voucher_edit");
  const canDeleteVoucher = isManager || me.permissions.includes("accounting") || me.permissions.includes("voucher_delete");

  const dashboard = useQuery({
    queryKey: ["admin", "master-cash", "dashboard"],
    queryFn: () => adminFetch<CashBoxDashboard>("/admin/master-cash/dashboard"),
    refetchInterval: 15_000,
  });
  const bookingParams: Record<string, string> = bookingFilter ? { bookingSource: bookingFilter.source, bookingId: String(bookingFilter.id) } : {};
  const queryString = new URLSearchParams({
    ...(filters.from ? { from: filters.from } : {}),
    ...(filters.to ? { to: filters.to } : {}),
    ...bookingParams,
    page: String(page),
    limit: "20",
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.direction ? { direction: filters.direction } : {}),
    ...(filters.department ? { department: filters.department } : {}),
    ...(filters.voucherType ? { voucherType: filters.voucherType } : {}),
    ...(filters.requestedBy ? { requestedBy: filters.requestedBy } : {}),
    ...(filters.search ? { search: filters.search } : {}),
  }).toString();
  const transactions = useQuery({
    queryKey: ["admin", "master-cash", "transactions", queryString],
    queryFn: () => adminFetch<TransactionList>(`/admin/master-cash/transactions?${queryString}`),
    refetchInterval: 15_000,
  });
  // Pending approvals feed — the SAME source/query the dashboard badge counts:
  // every financial_transactions row with approval_status = 'pending', no date
  // window, no pagination truncation. Guarantees rows displayed === badge count.
  const pendingApprovals = useQuery({
    queryKey: ["admin", "master-cash", "pending-approvals"],
    queryFn: () => adminFetch<TransactionList>("/admin/master-cash/transactions?status=pending&limit=5000"),
    enabled: mcTab !== "overview",
    refetchInterval: 15_000,
  });
  const detail = useQuery({
    queryKey: ["admin", "master-cash", "transaction", selectedId],
    queryFn: () => adminFetch<TransactionDetail>(`/admin/master-cash/transactions/${selectedId}`),
    enabled: selectedId !== null,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["vehicle-partnership"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "master-cash"] });
    queryClient.invalidateQueries({ queryKey: ["admin", "finance"] });
    // Phase 15: approving/rejecting/reversing changes the official balance, so
    // refresh the unified customer account and every booking/document view.
    for (const key of [
      "customer-account", "customer-statement", "booking-operations",
      "booking-workspace", "kosha-bookings", "service-orders", "sales-invoices", "customers",
    ]) queryClient.invalidateQueries({ queryKey: ["admin", key] });
  };
  const approve = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/master-cash/transactions/${id}/approve`, { method: "POST", body: JSON.stringify({}) }),
    onSuccess: () => { invalidate(); toast({ title: "تم اعتماد وتنفيذ المعاملة" }); },
    onError: (error: Error) => toast({ title: "تعذر اعتماد المعاملة", description: error.message, variant: "destructive" }),
  });
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => adminFetch(`/admin/master-cash/transactions/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: (_data, variables) => {
      invalidate();
      toast({
        title: variables.reason.startsWith("طلب تعديل:")
          ? "تمت إعادة الحركة لصاحبها للتعديل"
          : "تم رفض المعاملة",
      });
    },
    onError: (error: Error) => toast({ title: "تعذر رفض المعاملة", description: error.message, variant: "destructive" }),
  });
  // A request returned for modification is a rejection whose reason starts with «طلب تعديل:».
  const submitReason = (reason: string) => {
    if (!reasonFor) return;
    reject.mutate(
      { id: reasonFor.id, reason: reasonFor.kind === "modify" ? `طلب تعديل: ${reason}` : reason },
      { onSuccess: () => setReasonFor(null) },
    );
  };
  const recalculate = useMutation({
    mutationFn: () => adminFetch("/admin/master-cash/recalculate", { method: "POST" }),
    onSuccess: () => { invalidate(); toast({ title: "تمت مطابقة الصندوق مع القيود المنفذة" }); },
    onError: (error: Error) => toast({ title: "تعذر إعادة الاحتساب", description: error.message, variant: "destructive" }),
  });
  const reverse = useMutation({
    mutationFn: ({ id, body }: MasterReversalAttempt) => adminFetch(`/admin/master-cash/transactions/${id}/reverse`, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: () => { invalidate(); queryClient.invalidateQueries({ queryKey: ["admin", "master-cash", "transaction"] }); toast({ title: "تم عكس الحركة المالية" }); },
    onError: (error: Error) => toast({ title: "تعذر عكس الحركة", description: error.message, variant: "destructive" }),
  });
  const updateVoucher = useMutation({
    mutationFn: ({ id, values }: { id: number; values: Record<string, unknown> }) => adminFetch(`/admin/master-cash/transactions/${id}`, { method: "PATCH", body: JSON.stringify(values) }),
    onSuccess: () => { invalidate(); queryClient.invalidateQueries({ queryKey: ["admin", "master-cash", "transaction"] }); toast({ title: "تم تعديل السند وتسجيل التغيير في سجل التدقيق" }); },
    onError: (error: Error) => toast({ title: "تعذر تعديل السند", description: error.message, variant: "destructive" }),
  });
  const cancelVoucher = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => adminFetch(`/admin/master-cash/transactions/${id}/cancel`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: () => { invalidate(); queryClient.invalidateQueries({ queryKey: ["admin", "master-cash", "transaction"] }); toast({ title: "تم إلغاء السند غير المرحل" }); },
    onError: (error: Error) => toast({ title: "تعذر إلغاء السند", description: error.message, variant: "destructive" }),
  });

  const rows = transactions.data?.data ?? [];
  const canOpenBooking = hasPerm(me, "orders");
  const filteredBooking = rows.flatMap((row) => row.bookings ?? []).find((booking) => booking.source === bookingFilter?.source && booking.id === bookingFilter.id);
  const clearBookingFilter = () => {
    setBookingFilter(null);
    setFilters((current) => ({ ...current, from: addDays(today, -30), to: today, period: "" }));
    setPage(1);
    window.history.replaceState({}, "", "/admin/finance/master-cash");
  };

  // All pending rows (server-filtered, unpaginated) + the top-filter view.
  const allPending = pendingApprovals.data?.data ?? [];
  const pendingTotal = pendingApprovals.data?.total ?? allPending.length;
  const approvalCounts = useMemo(() => {
    const counts: Record<ApprovalBucket, number> = { all: allPending.length, koshas: 0, store: 0, photography: 0, services: 0, finance: 0 };
    for (const row of allPending) counts[sourceBucket(row.sourceType)] += 1;
    return counts;
  }, [allPending]);
  const filteredApprovals = useMemo(
    () => (approvalFilter === "all" ? allPending : allPending.filter((row) => sourceBucket(row.sourceType) === approvalFilter)),
    [allPending, approvalFilter],
  );
  // Distinct requester names (from the current ledger page + all pending rows)
  // power the "مقدم الطلب" search suggestions.
  const requesterNames = useMemo(() => {
    const names = new Set<string>();
    for (const row of [...rows, ...allPending]) {
      const name = row.requestedByName?.trim();
      if (name) names.add(name);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, "ar"));
  }, [rows, allPending]);

  const band = (actions?: ReactNode) => (
    <header className="ajn-dinar-band px-4 py-5 md:px-6">
      <DinarGuilloche className="ajn-dinar-guilloche" />
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold md:text-[1.75rem]">الصندوق الرئيسي</h1>
          <p className="ajn-dinar-band-sub mt-0.5 text-sm">الرصيد والموافقات المالية ودفتر الحركات</p>
        </div>
        {actions}
      </div>
    </header>
  );
  if (dashboard.isError) {
    return (
      <div className="ajn-dinar ajn-cash min-w-0 overflow-clip rounded-2xl border border-border" dir="rtl">
        {band()}
        <div className="p-3 md:p-6"><CashBoxReadError message="تعذّر تحميل بيانات الصندوق" retry={() => { void dashboard.refetch(); }} /></div>
      </div>
    );
  }
  if (!dashboard.data) {
    return (
      <div className="ajn-dinar ajn-cash min-w-0 overflow-clip rounded-2xl border border-border" dir="rtl" aria-busy="true">
        {band()}
        <div className="space-y-4 p-4 md:p-7">
          <Skeleton className="h-4 w-28 rounded" />
          <Skeleton className="h-14 w-72 max-w-full rounded-lg" />
          <Skeleton className="h-64 rounded-[10px]" />
        </div>
      </div>
    );
  }

  const data = dashboard.data;
  const pendingCount = pendingApprovals.data?.total ?? data.pending.count;
  const reasonRow = reasonFor ? [...rows, ...allPending].find((row) => row.id === reasonFor.id) : undefined;
  const updatedLabel = balanceTime(data.cashBox.updatedAt);
  // While the ledger shows exactly one calendar month, that month is marked on the year strip.
  const ledgerMonth = mcTab === "ledger" && !bookingFilter && /^\d{4}-\d{2}-01$/.test(filters.from)
    && monthRange(filters.from.slice(0, 7), today).to === filters.to ? filters.from.slice(0, 7) : null;
  // On a phone the tabs sit below the year strip: bring them up when a month or the pending figure opens a tab.
  const showTab = (tab: string) => {
    setMcTab(tab);
    window.requestAnimationFrame(() => {
      const target = tabsRef.current;
      if (!target) return;
      const top = target.getBoundingClientRect().top;
      const margin = Number.parseFloat(window.getComputedStyle(target).scrollMarginTop) || 0;
      if (top >= margin && top + 160 <= window.innerHeight) return;
      target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    });
  };
  const openMonth = (key: string) => {
    const range = monthRange(key, today);
    const previous = cashboxDateRange("previous-month", today);
    if (bookingFilter) {
      setBookingFilter(null);
      window.history.replaceState({}, "", "/admin/finance/master-cash");
    }
    setFilters((current) => ({ ...current, ...range, period: key === today.slice(0, 7) ? "month" : range.from === previous.from ? "previous-month" : "" }));
    setPage(1);
    showTab("ledger");
  };
  const exportPdf = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const columns: ReportColumn<FinancialTransaction>[] = [
        { key: "transactionNo", header: "رقم الحركة", width: 9, kind: "code", priority: "high" },
        { key: "transactionDate", header: "التاريخ", width: 8, kind: "code", priority: "high" },
        { key: "department", header: "القسم", width: 9, priority: "medium", value: (row) => departmentLabel(row.department) },
        { key: "direction", header: "الاتجاه", width: 7, align: "center", priority: "high", value: (row) => movementDisplay(row).direction },
        { key: "classification", header: "التصنيف", width: 12, priority: "medium", value: (row) => movementDisplay(row).classification },
        { key: "amount", header: "المبلغ", width: 10, kind: "money", priority: "high" },
        { key: "approvalStatus", header: "الحالة", width: 9, align: "center", priority: "high", value: (row) => STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus },
        { key: "requestedByName", header: "بواسطة", width: 11, priority: "medium" },
        { key: "description", header: "الوصف", width: 15, priority: "low" },
      ];
      // The server aggregate covers all matching rows, so only print it once
      // the export also contains those rows.
      const exportQuery = new URLSearchParams({
        ...(filters.from ? { from: filters.from } : {}),
        ...(filters.to ? { to: filters.to } : {}),
        ...bookingParams,
        page: "1",
        limit: "5000",
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.direction ? { direction: filters.direction } : {}),
        ...(filters.department ? { department: filters.department } : {}),
        ...(filters.voucherType ? { voucherType: filters.voucherType } : {}),
        ...(filters.requestedBy ? { requestedBy: filters.requestedBy } : {}),
        ...(filters.search ? { search: filters.search } : {}),
      }).toString();
      const full = await adminFetch<TransactionList>(`/admin/master-cash/transactions?${exportQuery}`);
      const exportRows = full.data ?? [];
      if (full.total > exportRows.length) {
        throw new Error("الفترة تحتوي على أكثر من ٥٠٠٠ حركة. اختر فترة أقصر لتصدير تقرير كامل.");
      }
      const grandTotal = full.totals?.sumAmount ?? exportRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
      const requesterNote = filters.requestedBy.trim() ? `مقدم الطلب: ${filters.requestedBy.trim()} · ` : "";
      await exportReport<FinancialTransaction>({
        options: {
          title: "الصندوق الرئيسي — دفتر الحركات",
          subtitle: filters.requestedBy.trim() ? `طلبات مقدم الطلب: ${filters.requestedBy.trim()}` : "الموافقات المالية والحركات النقدية",
          orientation: "landscape",
          dateRange: { from: filters.from, to: filters.to },
          summary: [
            { label: "عدد الطلبات", value: (full.total ?? exportRows.length).toLocaleString("en-US") },
            { label: "إجمالي مبالغ الطلبات بكل حالاتها", value: formatCurrency(grandTotal) },
            { label: "إجمالي الإيرادات", value: formatCurrency(full.totals?.revenue ?? 0), tone: "positive" },
            { label: "إجمالي المصاريف", value: formatCurrency(full.totals?.expenses ?? 0), tone: "negative" },
            { label: "بانتظار الموافقة", value: formatCurrency(full.totals?.pending ?? 0) },
          ],
          totalsLabel: "المجموع الكلي",
          totals: [{ key: "amount", text: formatCurrency(grandTotal) }],
          footerNote: `${requesterNote}عدد الطلبات: ${(full.total ?? exportRows.length).toLocaleString("en-US")} · المجموع الكلي: ${formatCurrency(grandTotal)} · نظام AJN`,
        },
        columns,
        rows: exportRows,
        filename: `master-cash-${todayBaghdad()}.pdf`,
        // Print path (native → "حفظ بصيغة PDF"): renders real vector text on both
        // desktop and mobile, so the saved PDF always contains the data. The
        // html2canvas raster path could come back blank and only held one page.
        mode: "print",
      });
    } catch (error) {
      toast({ title: "تعذّر تصدير PDF", description: error instanceof Error ? error.message : "حاول مرة أخرى", variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };
  return (
    <div ref={reportRef} className="ajn-dinar ajn-cash min-w-0 overflow-clip rounded-2xl border border-border" dir="rtl">
      {band(
        <div className="flex flex-wrap gap-2 print:hidden">
          <button type="button" className="ajn-cash-action" onClick={() => window.print()}><Printer className="h-4 w-4" aria-hidden="true" /> طباعة</button>
          <button type="button" className="ajn-cash-action" disabled={exporting} onClick={() => void exportPdf()}>{exporting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileDown className="h-4 w-4" aria-hidden="true" />} PDF</button>
          <button type="button" className="ajn-cash-action" disabled={transactions.isError || transactions.isLoading} onClick={() => downloadCsv(rows)}><FileSpreadsheet className="h-4 w-4" aria-hidden="true" /> Excel</button>
          {canApprove && <button type="button" className="ajn-cash-action" data-icon="true" title="إعادة احتساب الصندوق" aria-label="إعادة احتساب الصندوق" disabled={recalculate.isPending} onClick={() => recalculate.mutate()}>{recalculate.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}</button>}
          <button type="button" className="ajn-cash-action" data-fill="true" aria-expanded={showForm} onClick={() => setShowForm((value) => !value)}><Plus className="h-4 w-4" aria-hidden="true" /> طلب مالي</button>
        </div>,
      )}

      {showForm && (
        <div className="px-3 pt-4 md:px-7 print:hidden">
          <InkSheet ink="plum" className="p-4" labelledBy="mc-form-title">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <h2 id="mc-form-title" className="text-base font-bold">طلب حركة مالية جديدة</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">لن يتغير الرصيد قبل موافقة المدير.</p>
              </div>
              <Button type="button" size="iconSm" variant="ghost" aria-label="إغلاق نموذج الطلب المالي" onClick={() => setShowForm(false)}><X className="h-4 w-4" /></Button>
            </div>
            <TransactionForm onSaved={() => { invalidate(); setShowForm(false); }} />
          </InkSheet>
        </div>
      )}

      <section className="ajn-cash-hero" aria-labelledby="mc-balance-title">
        <div className="min-w-0">
          <h2 id="mc-balance-title" className="text-sm font-semibold text-muted-foreground">الرصيد الحالي</h2>
          <p className="ajn-cash-figure" data-negative={data.cashBox.currentBalance < 0 ? "true" : undefined}>
            <bdi dir="ltr">{formatMoney(data.cashBox.currentBalance)}</bdi><span className="ajn-cash-unit"> د.ع</span>
          </p>
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {updatedLabel && <span>آخر تحديث <time dateTime={data.cashBox.updatedAt}>{updatedLabel}</time></span>}
            <span>
              {data.lastPosted
                ? <>آخر حركة منفّذة <button type="button" className="ajn-cash-ref" onClick={() => setSelectedId(data.lastPosted!.id)}><bdi>{data.lastPosted.transactionNo}</bdi></button> · <bdi>{data.lastPosted.transactionDate}</bdi></>
                : "لا توجد حركات منفّذة بعد"}
            </span>
          </p>
        </div>
        <dl className="ajn-cash-facts">
          <div className="ajn-cash-fact">
            <dt>الرصيد المتاح</dt>
            <dd className="ajn-cash-fact-figure"><bdi dir="ltr">{formatMoney(data.cashBox.availableBalance)}</bdi></dd>
          </div>
          <div className="ajn-cash-fact" style={inkStyle("brown")}>
            <dt>بانتظار الموافقة</dt>
            <dd className="ajn-cash-fact-figure">
              <button type="button" className="ajn-cash-fact-link" onClick={() => showTab("approvals")} aria-label={`بانتظار الموافقة: ${requestsLabel(data.pending.count)} بمبلغ ${formatCurrency(data.pending.amount)}. فتح الموافقات`}>
                <bdi dir="ltr">{formatMoney(data.pending.amount)}</bdi><ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            </dd>
            <dd className="ajn-cash-fact-note">{requestsLabel(data.pending.count)}</dd>
          </div>
          <div className="ajn-cash-fact" style={inkStyle(data.today.net < 0 ? "brown" : "navy")}>
            <dt>حركة اليوم</dt>
            <dd className="ajn-cash-fact-figure"><bdi dir="ltr">{signedMoney(data.today.net)}</bdi></dd>
            <dd className="ajn-cash-fact-note">{data.today.revenue || data.today.expenses ? <>إيراد <bdi dir="ltr">{formatMoney(data.today.revenue)}</bdi> · مصروف <bdi dir="ltr">{formatMoney(data.today.expenses)}</bdi></> : "لا حركة منفّذة اليوم"}</dd>
          </div>
        </dl>
      </section>

      <div className="px-3 pt-5 md:px-7">
        <YearStrip trend={data.trend} day={today} selected={ledgerMonth} onOpenMonth={openMonth} />
      </div>

      <CanOpenBooking.Provider value={canOpenBooking}>
      <Tabs dir="rtl" value={mcTab} onValueChange={setMcTab} className="mt-6">
        <div ref={tabsRef} className="ajn-dinar-subnav ajn-cash-tabs px-2 md:px-5 print:hidden">
          <TabsList aria-label="أقسام الصندوق الرئيسي" className={CASH_TAB_LIST}>
            <TabsTrigger value="overview" className={CASH_TAB}>الملخص</TabsTrigger>
            <TabsTrigger value="ledger" className={CASH_TAB}>دفتر الحركات</TabsTrigger>
            <TabsTrigger value="approvals" className={CASH_TAB}>الموافقات{pendingCount > 0 && <span className="ajn-cash-count">{pendingCount.toLocaleString("ar-IQ-u-nu-latn")}</span>}</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="mt-0 p-3 md:p-6">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <InkSheet ink="navy" className="p-4" labelledBy="mc-departments-title">
              <h2 id="mc-departments-title" className="text-base font-bold">ربحية الأقسام هذا الشهر</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">الإيراد والمصروف التشغيلي المنفّذ منذ أول الشهر.</p>
              {data.departments.length === 0
                ? <p className="mt-3 rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">لا توجد حركات منفّذة حسب الأقسام هذا الشهر.</p>
                : <ul className="mt-2 divide-y divide-border">
                  {data.departments.map((row) => (
                    <li key={row.department} className="flex items-baseline justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{departmentLabel(row.department)}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">إيراد <bdi dir="ltr">{formatMoney(row.revenue)}</bdi> · مصروف <bdi dir="ltr">{formatMoney(row.expenses)}</bdi></p>
                      </div>
                      <b className="ajn-ink shrink-0 text-sm" style={inkStyle(row.profit < 0 ? "brown" : "navy")}><bdi dir="ltr">{signedMoney(row.profit)}</bdi></b>
                    </li>
                  ))}
                </ul>}
            </InkSheet>
            <div className="grid content-start gap-4">
              <InkSheet ink="plum" className="p-4" labelledBy="mc-since-title">
                <h2 id="mc-since-title" className="text-base font-bold">منذ فتح الصندوق</h2>
                <dl className="ajn-cash-pairs mt-3 text-sm">
                  <div><dt className="text-xs text-muted-foreground">الرصيد الافتتاحي</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.cashBox.openingBalance} /></dd></div>
                  <div style={inkStyle(data.cashBox.netProfit < 0 ? "brown" : "navy")}><dt className="text-xs text-muted-foreground">صافي الحركة التشغيلية</dt><dd className="ajn-ink mt-0.5 font-bold"><Dinar value={data.cashBox.netProfit} /></dd></div>
                  <div style={inkStyle("teal")}><dt className="text-xs text-muted-foreground">إجمالي الإيرادات</dt><dd className="ajn-ink mt-0.5 font-semibold"><Dinar value={data.cashBox.totalRevenue} /></dd></div>
                  <div style={inkStyle("brown")}><dt className="text-xs text-muted-foreground">إجمالي المصاريف</dt><dd className="ajn-ink mt-0.5 font-semibold"><Dinar value={data.cashBox.totalExpenses} /></dd></div>
                </dl>
                <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
                  {data.lastClosing ? <>آخر إغلاق يومي للصندوق <bdi>{data.lastClosing.reportDate}</bdi>{data.lastClosing.closedByName ? ` · ${data.lastClosing.closedByName}` : ""}</> : "لا يوجد إغلاق يومي مسجّل."}
                </p>
              </InkSheet>
              <InkSheet ink="brown" className="p-4" labelledBy="mc-debts-title">
                <h2 id="mc-debts-title" className="text-base font-bold">ذمم الزبائن والتلف</h2>
                <dl className="ajn-cash-pairs mt-3 text-sm">
                  <div><dt className="text-xs text-muted-foreground">المتبقي على الزبائن</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.outstanding} /></dd></div>
                  <div style={inkStyle("brown")}><dt className="text-xs text-muted-foreground">المتأخر عن موعده</dt><dd className="ajn-ink mt-0.5 font-semibold"><Dinar value={data.overdue} /></dd></div>
                  <div className="col-span-2"><dt className="text-xs text-muted-foreground">التلف والخسائر هذا الشهر</dt><dd className="mt-0.5 font-semibold"><Dinar value={data.damageLosses} /></dd></div>
                </dl>
                <p className="mt-3 text-xs text-muted-foreground">يُسجَّل التلف مع المنتج والموظف المسؤول ضمن حركة مالية مدققة.</p>
              </InkSheet>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="ledger" className="mt-0 space-y-3 p-3 md:p-6">
          <div className="ajn-cash-filters print:hidden">
            <label className="ajn-cash-field">
              الفترة
              <select value={filters.period} className={inputClass} onChange={(event) => {
                const period = cashboxPeriods.find(({ value }) => value === event.target.value);
                if (!period) return;
                const range = cashboxDateRange(period.value, today);
                setFilters((current) => ({ ...current, ...range, period: period.value }));
                setPage(1);
              }}>
                <option value="" disabled>فترة مخصصة</option>
                {cashboxPeriods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <div className="ajn-cash-field"><span aria-hidden="true">من</span><DateField type="date" aria-label="من تاريخ" value={filters.from} onChange={(event) => { const value = event.target.value; setFilters((current) => ({ ...current, from: value, period: "" })); setPage(1); }} className={inputClass} /></div>
            <div className="ajn-cash-field"><span aria-hidden="true">إلى</span><DateField type="date" aria-label="إلى تاريخ" value={filters.to} onChange={(event) => { const value = event.target.value; setFilters((current) => ({ ...current, to: value, period: "" })); setPage(1); }} className={inputClass} /></div>
            <label className="ajn-cash-field">الحالة<select value={filters.status} onChange={(event) => { setFilters({ ...filters, status: event.target.value }); setPage(1); }} className={inputClass}><option value="">كل الحالات</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="ajn-cash-field">نوع السند<select value={filters.voucherType} onChange={(event) => { setFilters({ ...filters, voucherType: event.target.value }); setPage(1); }} className={inputClass}><option value="">كل السندات</option>{VOUCHER_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            <label className="ajn-cash-field">القسم<select value={filters.department} onChange={(event) => { setFilters({ ...filters, department: event.target.value }); setPage(1); }} className={inputClass}><option value="">كل الأقسام</option>{DEPARTMENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
            <label className="ajn-cash-field" data-size="mid">مقدم الطلب<span className="relative block"><UserRound className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden="true" /><input value={filters.requestedBy} onChange={(event) => { setFilters({ ...filters, requestedBy: event.target.value }); setPage(1); }} list="mc-requester-names" placeholder="كل مقدمي الطلبات" className={`${inputClass} pr-9`} /></span><datalist id="mc-requester-names">{requesterNames.map((name) => <option key={name} value={name} />)}</datalist></label>
            <label className="ajn-cash-field" data-size="wide">بحث<span className="relative block"><Search className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" aria-hidden="true" /><input value={filters.search} onChange={(event) => { setFilters({ ...filters, search: event.target.value }); setPage(1); }} placeholder="رقم السند أو المرجع أو العميل أو مقدم الطلب" className={`${inputClass} pr-9`} /></span></label>
          </div>
          {bookingFilter && <div className="ajn-cash-note flex flex-wrap items-center justify-between gap-2 px-4 py-3"><p className="text-sm text-foreground">حركات الحجز <span dir="ltr" className="font-bold text-primary">{filteredBooking?.label ?? `#${bookingFilter.id}`}</span> {transactions.isSuccess && <> — عدد الحركات: <span className="font-bold">{transactions.data.total.toLocaleString("ar-IQ-u-nu-latn")}</span></>}</p><div className="flex flex-wrap gap-2 print:hidden">{canOpenBooking && <Button type="button" variant="outline" size="sm" asChild><a href={bookingHref({ ...bookingFilter, label: "" })}><ExternalLink className="h-3.5 w-3.5" /> فتح الحجز</a></Button>}<Button type="button" variant="ghost" size="sm" onClick={clearBookingFilter}>عرض كل الحركات</Button></div></div>}
          {transactions.isSuccess && filters.requestedBy.trim() !== "" && <div className="ajn-cash-note flex flex-wrap items-center justify-between gap-2 px-4 py-3"><p className="text-sm text-foreground">طلبات <span className="font-bold text-primary">{filters.requestedBy}</span> — عدد الطلبات: <span className="font-bold">{(transactions.data?.total ?? 0).toLocaleString("ar-IQ-u-nu-latn")}</span></p><p className="text-sm text-foreground">إجمالي مبالغ الطلبات بكل حالاتها: <span className="font-bold text-primary">{formatCurrency(transactions.data?.totals.sumAmount ?? 0)}</span></p></div>}
          {transactions.isSuccess && <CashBoxLedgerTotals totals={transactions.data.totals} />}
          {transactions.isError
            ? <CashBoxReadError message="تعذّر تحميل دفتر الحركات" retry={() => { void transactions.refetch(); }} />
            : <TransactionTable rows={rows} loading={transactions.isLoading} isManager={canApprove} onOpen={setSelectedId} onApprove={(id) => approve.mutate(id)} onReject={(id) => setReasonFor({ kind: "reject", id })} onRequestModification={(id) => setReasonFor({ kind: "modify", id })} busy={approve.isPending || reject.isPending} typeLabel={transactionTypeLabel} />}
          {transactions.isSuccess && transactions.data.total > 20 && <div className="flex items-center justify-between print:hidden"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>السابق</Button><span className="text-xs text-muted-foreground">صفحة {page.toLocaleString("ar-IQ-u-nu-latn")} من {Math.ceil((transactions.data?.total ?? 0) / 20).toLocaleString("ar-IQ-u-nu-latn")}</span><Button variant="outline" size="sm" disabled={page * 20 >= (transactions.data?.total ?? 0)} onClick={() => setPage((value) => value + 1)}>التالي</Button></div>}
        </TabsContent>

        <TabsContent value="approvals" className="mt-0 space-y-3 p-3 md:p-6">
          <p className="max-w-[72ch] text-sm text-muted-foreground text-pretty">كل حركة مالية تبقى معلّقة حتى يعتمدها المدير الرئيسي، ثم تُسجل بقيد مدين ودائن.</p>
          {pendingApprovals.isError ? <CashBoxReadError message="تعذّر تحميل طلبات الموافقة" retry={() => { void pendingApprovals.refetch(); }} /> : <ApprovalsPanel
            rows={filteredApprovals}
            counts={approvalCounts}
            total={pendingTotal}
            filter={approvalFilter}
            onFilter={setApprovalFilter}
            loading={pendingApprovals.isLoading}
            isManager={canApprove}
            busy={approve.isPending || reject.isPending}
            onOpen={setSelectedId}
            onApprove={(id) => approve.mutate(id)}
            onReject={(id) => setReasonFor({ kind: "reject", id })}
            onRequestModification={(id) => setReasonFor({ kind: "modify", id })}
          />}
        </TabsContent>
      </Tabs>

      {reverse.isError&&reverse.variables?.body.closingReopen&&<div role="alert" className="mx-3 mb-4 space-y-2 rounded-[10px] border border-destructive/30 bg-destructive/5 p-3 text-sm md:mx-6"><p>تعذر تأكيد إعادة فتح السند {reverse.variables.transactionNo}. تحتفظ المحاولة بالنسخة والسبب والمرجع الأصليين.</p><p>{reverse.error.message}</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={()=>reverse.mutate(reverse.variables!)}>إعادة المحاولة بنفس المرجع</Button><Button type="button" variant="ghost" onClick={()=>reverse.reset()}>ترك المحاولة ومراجعة السند</Button></div></div>}
      <Dialog open={reasonFor !== null} onOpenChange={(open) => { if (!open && !reject.isPending) setReasonFor(null); }}>
        <DialogContent className="ajn-dinar-dialog ajn-cash-dialog max-w-md" dir="rtl">
          <DialogHeader>
            <DialogTitle>{reasonFor?.kind === "modify" ? "إعادة الطلب للتعديل" : "رفض المعاملة"}{reasonRow && <> <bdi className="text-muted-foreground">{reasonRow.transactionNo}</bdi></>}</DialogTitle>
            <DialogDescription>{reasonFor?.kind === "modify" ? "تعود الحركة لصاحبها مع ملاحظتك ليعدّلها، ولا يتغير رصيد الصندوق." : "تُرفض المعاملة ولا يتغير رصيد الصندوق."}</DialogDescription>
          </DialogHeader>
          {reasonFor && <ReasonForm key={`${reasonFor.kind}-${reasonFor.id}`} label={reasonFor.kind === "modify" ? "التعديل المطلوب" : "سبب الرفض"} confirmLabel={reasonFor.kind === "modify" ? "إعادة للتعديل" : "رفض المعاملة"} danger={reasonFor.kind === "reject"} busy={reject.isPending} onConfirm={submitReason} onDismiss={() => setReasonFor(null)} />}
        </DialogContent>
      </Dialog>
      <Dialog open={selectedId !== null} onOpenChange={(open) => !open && setSelectedId(null)}><DialogContent className="ajn-dinar-dialog ajn-cash-dialog max-h-[88dvh] max-w-3xl overflow-y-auto" dir="rtl"><DialogHeader><DialogTitle>تفاصيل السند المالي</DialogTitle></DialogHeader>{detail.isError ? <div role="alert" className="space-y-2 p-3 text-sm text-destructive"><p>تعذر تحميل السند المالي</p><p>{detail.error.message}</p><Button type="button" variant="outline" onClick={()=>void detail.refetch()}>إعادة تحميل السند</Button></div> : detail.isLoading || !detail.data ? <Skeleton className="h-72 rounded-xl" /> : <TransactionDetailView data={detail.data} isManager={isManager} canEdit={canEditVoucher} canDelete={canDeleteVoucher} busy={reverse.isPending || updateVoucher.isPending || cancelVoucher.isPending || Boolean(reverse.isError&&reverse.variables?.body.closingReopen)} onUpdate={(values) => updateVoucher.mutate({ id: detail.data!.id, values })} onCancel={(reason) => cancelVoucher.mutate({ id: detail.data!.id, reason })} onReverse={(reason) => {try{reverse.mutate(makeMasterReversalAttempt(detail.data!,reason));}catch(error){toast({title:"تعذر تجهيز إعادة الفتح",description:error instanceof Error?error.message:"حدّث السند الأصلي",variant:"destructive"});}}} />}{reverse.isError&&reverse.variables?.body.closingReopen&&<div role="alert" className="space-y-2 rounded-[10px] border border-destructive/30 bg-destructive/5 p-3 text-sm"><p>تعذر تأكيد إعادة فتح السند {reverse.variables.transactionNo}. تحتفظ المحاولة بالنسخة والسبب والمرجع الأصليين.</p><p>{reverse.error.message}</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={()=>reverse.mutate(reverse.variables!)}>إعادة المحاولة بنفس المرجع</Button><Button type="button" variant="ghost" onClick={()=>reverse.reset()}>ترك المحاولة ومراجعة السند</Button></div></div>}</DialogContent></Dialog>
      </CanOpenBooking.Provider>
    </div>
  );
}

function TransactionTable({ rows, loading, isManager, onOpen, onApprove, onReject, onRequestModification, busy, emptyMessage = "لا توجد حركات ضمن الفلاتر", typeLabel = (code: string) => code }: { rows: FinancialTransaction[]; loading: boolean; isManager: boolean; onOpen: (id: number) => void; onApprove: (id: number) => void; onReject: (id: number) => void; onRequestModification: (id: number) => void; busy: boolean; emptyMessage?: string; typeLabel?: (code: string) => string }) {
  if (loading) return <div className="rounded-[10px] border border-border bg-card p-5"><Skeleton className="h-56 rounded-xl" /></div>;
  if (rows.length === 0) return <div className="rounded-[10px] border border-border bg-card"><EmptyState message={emptyMessage} /></div>;
  const inkClass = (row: FinancialTransaction) => movementDisplay(row).isLiability ? "text-[hsl(var(--ink-plum))]" : row.direction === "revenue" ? "text-[hsl(var(--ink-teal))]" : "text-[hsl(var(--ink-brown))]";
  const pageTotals = financialTransactionTotals(rows, (entry) => movementDisplay(entry).isLiability);
  return <>
    <div className="ajn-cash-wide overflow-x-auto rounded-[10px] border border-border bg-card"><table className="w-full min-w-[760px] text-sm"><thead><tr className="border-b border-border bg-muted/50 text-xs text-muted-foreground">{["الحركة", "البيان", "الاتجاه والتصنيف", "المبلغ", "الحالة", "إجراء"].map((label) => <th key={label} scope="col" className={`whitespace-nowrap px-3 py-2.5 font-semibold ${label === "البيان" ? "text-start" : "text-center"}`}>{label}</th>)}</tr></thead><tbody>{rows.map((row) => { const movement = movementDisplay(row); return <tr key={row.id} className="border-b border-border/70 transition-colors last:border-b-0 hover:bg-[hsl(var(--ink-plum)/0.035)]"><td className="whitespace-nowrap px-3 py-2.5 text-center"><Button variant="link" size="flush" onClick={() => onOpen(row.id)} className="border-transparent font-semibold"><bdi>{row.transactionNo}</bdi></Button><span className="mt-0.5 block text-xs text-muted-foreground"><bdi>{row.transactionDate}</bdi></span></td><td className="w-full max-w-0 px-3 py-2.5"><p className="truncate text-foreground" title={row.description}>{row.description || typeLabel(row.transactionType)}</p><p className="text-xs text-muted-foreground">{typeLabel(row.transactionType)} · {departmentLabel(row.department)} · بواسطة {row.requestedByName || "النظام"}</p><BookingChips bookings={row.bookings} /></td><td className={`px-3 py-2.5 text-center font-semibold ${movement.isLiability ? "text-[hsl(var(--ink-plum))]" : row.direction === "revenue" ? "text-[hsl(var(--ink-teal))]" : "text-[hsl(var(--ink-brown))]"}`}><span className="block">{movement.direction}</span><span className="block text-xs font-normal text-muted-foreground">{movement.classification}</span></td><td className="whitespace-nowrap px-3 py-2.5 text-center font-bold text-foreground">{formatCurrency(row.amount)}</td><td className="px-3 py-2.5 text-center"><span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASSES[row.approvalStatus] ?? "bg-muted text-muted-foreground"}`}>{STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus}</span></td><td className="px-3 py-2.5"><div className="flex justify-center gap-1"><Button size="iconSm" variant="outline" aria-label={`تفاصيل ${row.transactionNo}`} title="التفاصيل وسجل التدقيق" onClick={() => onOpen(row.id)}><History className="h-3.5 w-3.5" /></Button>{isManager && row.approvalStatus === "pending" && <><Button size="iconSm" disabled={busy} aria-label={`اعتماد ${row.transactionNo}`} title="اعتماد" onClick={() => onApprove(row.id)}><Check className="h-3.5 w-3.5" /></Button><Button size="iconSm" variant="outline" disabled={busy} aria-label={`طلب تعديل ${row.transactionNo}`} title="طلب تعديل" onClick={() => onRequestModification(row.id)}><Pencil className="h-3.5 w-3.5" /></Button><Button size="iconSm" variant="outline" disabled={busy} aria-label={`رفض ${row.transactionNo}`} title="رفض" onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button></>}</div></td></tr>; })}</tbody><TableTotalsFooter rows={rows} labelColSpan={2} cells={[{ key: "direction", label: "التشغيلي المنفذ في الصفحة", className: "text-center", value: () => 0, format: (_, entries) => { const totals=financialTransactionTotals(entries,(entry)=>movementDisplay(entry).isLiability); return totals.complete ? <span className="inline-flex flex-wrap justify-center gap-x-2 text-xs"><span className="text-[hsl(var(--ink-teal))]">إيراد {formatFinancialTotal(totals.revenue)}</span><span className="text-muted-foreground">/</span><span className="text-[hsl(var(--ink-brown))]">مصروف {formatFinancialTotal(totals.expenses)}</span></span> : <span className="text-destructive">{totals.reason}</span>; } }, { key: "amount", label: "صافي التدفق النقدي المنفذ في الصفحة", className: "text-center", value: () => 0, format: (_, entries) => { const totals=financialTransactionTotals(entries,(entry)=>movementDisplay(entry).isLiability); return totals.complete ? formatFinancialTotal(totals.cash) : <span className="text-destructive">{totals.reason}</span>; } }, { key: "status", label: "" }, { key: "actions", label: "" }]} /></table></div>
    <div className="ajn-cash-narrow">
      <ul className="ajn-cash-cards" aria-label="حركات هذه الصفحة">
        {rows.map((row) => {
          const movement = movementDisplay(row);
          return <li key={row.id} className="ajn-cash-card">
            <div className="flex items-baseline justify-between gap-3">
              <div className="min-w-0">
                <Button variant="link" size="flush" onClick={() => onOpen(row.id)} className="border-transparent font-semibold"><bdi>{row.transactionNo}</bdi></Button>
                <p className="mt-0.5 line-clamp-2 text-sm text-foreground">{row.description || typeLabel(row.transactionType)}</p>
              </div>
              <div className="shrink-0 text-end">
                <p className={`whitespace-nowrap text-base font-bold ${inkClass(row)}`}>{formatCurrency(row.amount)}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{movement.direction} · {movement.classification}</p>
              </div>
            </div>
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASSES[row.approvalStatus] ?? "bg-muted text-muted-foreground"}`}>{STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus}</span>
              <span>{typeLabel(row.transactionType)} · {departmentLabel(row.department)} · <bdi>{row.transactionDate}</bdi> · بواسطة {row.requestedByName || "النظام"}</span>
            </p>
            <BookingChips bookings={row.bookings} />
            {isManager && row.approvalStatus === "pending" && <div className="mt-3 flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => onApprove(row.id)} className="flex-1 gap-1"><Check className="h-3.5 w-3.5" /> اعتماد</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onRequestModification(row.id)} className="gap-1"><Pencil className="h-3.5 w-3.5" /> طلب تعديل</Button>
              <Button size="iconSm" variant="outline" disabled={busy} aria-label={`رفض ${row.transactionNo}`} title="رفض" onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button>
            </div>}
          </li>;
        })}
      </ul>
      <p className="ajn-cash-cards-total">{pageTotals.complete
        ? <>في هذه الصفحة: <span className="text-[hsl(var(--ink-teal))]">إيراد {formatFinancialTotal(pageTotals.revenue)}</span> · <span className="text-[hsl(var(--ink-brown))]">مصروف {formatFinancialTotal(pageTotals.expenses)}</span> · صافي التدفق النقدي {formatFinancialTotal(pageTotals.cash)}</>
        : <span className="text-destructive">{pageTotals.reason}</span>}</p>
    </div>
  </>;
}

/**
 * Unified financial-approvals panel. Rows come from the SAME source the dashboard
 * badge counts (all pending financial_transactions), so the visible count always
 * equals the badge. Includes every approval type (Kosha / Store / Photography /
 * Service / Financial requests) and a top filter that buckets by source type.
 */
function ApprovalsPanel({
  rows, counts, total, filter, onFilter, loading, isManager, busy, onOpen, onApprove, onReject, onRequestModification,
}: {
  rows: FinancialTransaction[];
  counts: Record<ApprovalBucket, number>;
  total: number;
  filter: ApprovalBucket;
  onFilter: (value: ApprovalBucket) => void;
  loading: boolean;
  isManager: boolean;
  busy: boolean;
  onOpen: (id: number) => void;
  onApprove: (id: number) => void;
  onReject: (id: number) => void;
  onRequestModification: (id: number) => void;
}) {
  const totals = useMemo(
    () =>
      rows.reduce(
        (summary, row) => {
          const amount = Number(row.amount || 0);
          summary.total += amount;
          if (row.direction === "revenue") summary.incoming += amount;
          else summary.outgoing += amount;
          return summary;
        },
        { total: 0, incoming: 0, outgoing: 0 },
      ),
    [rows],
  );
  // Every row here is pending, so the table carries no status column.
  const columns = ["الحركة", "نوع المصدر", "العميل / المورد", "المبلغ", "مُقدّم الطلب", "المصدر"];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 print:hidden" role="group" aria-label="تصنيف طلبات الموافقة">
        {APPROVAL_FILTERS.map((item) => (
          <button key={item.value} type="button" aria-pressed={filter === item.value} onClick={() => onFilter(item.value)} className="ajn-cash-chip">
            {item.label}
            <span className="ajn-cash-chip-count">{(counts[item.value] ?? 0).toLocaleString("ar-IQ-u-nu-latn")}</span>
          </button>
        ))}
        <span className="ms-auto text-xs text-muted-foreground">طلبات بانتظار الموافقة: {total.toLocaleString("ar-IQ-u-nu-latn")}</span>
      </div>

      <dl className="ajn-cash-ruled" style={{ "--ruled-cols": 3 } as CSSProperties}>
        <div style={inkStyle("plum")}><dt className="text-xs font-semibold text-muted-foreground">إجمالي المبالغ المعلّقة</dt><dd className="ajn-ink mt-0.5 text-base font-bold"><Dinar value={totals.total} /></dd></div>
        <div style={inkStyle("teal")}><dt className="text-xs font-semibold text-muted-foreground">إجمالي المقبوضات المعلّقة</dt><dd className="ajn-ink mt-0.5 text-base font-bold"><Dinar value={totals.incoming} /></dd></div>
        <div style={inkStyle("brown")}><dt className="text-xs font-semibold text-muted-foreground">إجمالي المصروفات المعلّقة</dt><dd className="ajn-ink mt-0.5 text-base font-bold"><Dinar value={totals.outgoing} /></dd></div>
      </dl>

      {loading ? (
        <div className="rounded-[10px] border border-border bg-card p-5"><Skeleton className="h-56 rounded-xl" /></div>
      ) : rows.length === 0 ? (
        <div className="rounded-[10px] border border-border bg-card"><EmptyState message="لا توجد طلبات بانتظار الموافقة ضمن هذا التصنيف" /></div>
      ) : (
        <>
          <div className="ajn-cash-wide overflow-x-auto rounded-[10px] border border-border bg-card">
            <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-xs text-muted-foreground">
                {columns.map((label) => <th key={label} scope="col" className="whitespace-nowrap px-3 py-2.5 text-center font-semibold">{label}</th>)}
                {isManager && <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-center font-semibold">إجراء</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border/70 transition-colors last:border-b-0 hover:bg-[hsl(var(--ink-plum)/0.035)]">
                  <td className="whitespace-nowrap px-3 py-2.5 text-center"><Button variant="link" size="flush" onClick={() => onOpen(row.id)} className="border-transparent font-semibold"><bdi>{row.transactionNo}</bdi></Button><span className="mt-0.5 block text-xs text-muted-foreground"><bdi>{row.transactionDate}</bdi></span></td>
                  <td className="px-3 py-2.5 text-center"><span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${sourceTypeTone(row.sourceType)}`}>{sourceTypeLabel(row.sourceType)}</span></td>
                  <td className="w-full max-w-0 px-3 py-2.5 text-center"><p className="truncate text-foreground" title={row.counterpartyName ?? row.customerName ?? ""}>{row.counterpartyName || row.customerName || "—"}</p>{(row.counterpartyName || row.customerName) && <p className="mt-0.5 text-[11px] text-muted-foreground">{row.counterpartyType === "supplier" ? "المورد" : row.counterpartyType === "customer" ? "العميل" : "الطرف"}</p>}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-center font-bold text-foreground">{formatCurrency(row.amount)}</td>
                  <td className="px-3 py-2.5 text-center text-xs text-muted-foreground">{row.requestedByName || "النظام"}</td>
                  <td className="px-3 py-2.5 text-center">
                    <bdi className="mb-1 block whitespace-nowrap text-xs text-muted-foreground">{row.sourceReference || (row.sourceId ? `#${row.sourceId}` : "—")}</bdi>
                    <SourceLink sourceType={row.sourceType} sourceId={row.sourceId} referenceNo={row.sourceReference} bookings={row.bookings} label="عرض المصدر" compact />
                  </td>
                  {isManager && (
                    <td className="px-3 py-2.5">
                      <div className="flex justify-center gap-1">
                        <Button size="sm" disabled={busy} onClick={() => onApprove(row.id)} className="gap-1"><Check className="h-3.5 w-3.5" /> اعتماد</Button>
                        <Button size="iconSm" variant="outline" disabled={busy} aria-label={`طلب تعديل ${row.transactionNo}`} title="طلب تعديل" onClick={() => onRequestModification(row.id)}><Pencil className="h-3.5 w-3.5" /></Button>
                        <Button size="iconSm" variant="outline" disabled={busy} aria-label={`رفض ${row.transactionNo}`} title="رفض" onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
</table>
          </div>
          <ul className="ajn-cash-cards ajn-cash-narrow" aria-label="طلبات بانتظار الموافقة">
            {rows.map((row) => {
              const movement = movementDisplay(row);
              const party = row.counterpartyName || row.customerName;
              return (
                <li key={row.id} className="ajn-cash-card">
                  <div className="flex items-baseline justify-between gap-3">
                    <div className="min-w-0">
                      <Button variant="link" size="flush" onClick={() => onOpen(row.id)} className="border-transparent font-semibold"><bdi>{row.transactionNo}</bdi></Button>
                      <p className="mt-1"><span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${sourceTypeTone(row.sourceType)}`}>{sourceTypeLabel(row.sourceType)}</span></p>
                    </div>
                    <div className="shrink-0 text-end">
                      <p className={`whitespace-nowrap text-base font-bold ${movement.isLiability ? "text-[hsl(var(--ink-plum))]" : row.direction === "revenue" ? "text-[hsl(var(--ink-teal))]" : "text-[hsl(var(--ink-brown))]"}`}>{formatCurrency(row.amount)}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{movement.direction} · {movement.classification}</p>
                    </div>
                  </div>
                  {party && <p className="mt-2 truncate text-sm text-foreground">{row.counterpartyType === "supplier" ? "المورد" : row.counterpartyType === "customer" ? "العميل" : "الطرف"}: {party}</p>}
                  <p className="mt-0.5 text-xs text-muted-foreground"><bdi>{row.sourceReference || (row.sourceId ? `#${row.sourceId}` : "—")}</bdi> · {row.requestedByName || "النظام"} · <bdi>{row.transactionDate}</bdi></p>
                  <div className="mt-2.5"><SourceLink sourceType={row.sourceType} sourceId={row.sourceId} referenceNo={row.sourceReference} bookings={row.bookings} label="عرض المصدر" compact /></div>
                  {isManager && (
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" disabled={busy} onClick={() => onApprove(row.id)} className="flex-1 gap-1"><Check className="h-3.5 w-3.5" /> اعتماد</Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => onRequestModification(row.id)} className="gap-1"><Pencil className="h-3.5 w-3.5" /> طلب تعديل</Button>
                      <Button size="iconSm" variant="outline" disabled={busy} aria-label={`رفض ${row.transactionNo}`} title="رفض" onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function VoucherEditor({ data, busy, onClose, onSave }: { data: TransactionDetail; busy: boolean; onClose: () => void; onSave: (values: Record<string, unknown>) => void }) {
  const [form, setForm] = useState({ transactionDate: data.transactionDate, direction: data.direction, amount: data.amount, department: data.department, transactionType: data.transactionType, paymentMethod: data.paymentMethod, referenceNo: data.referenceNo ?? "", customerName: data.customerName ?? "", customerPhone: data.customerPhone ?? "", dueDate: data.dueDate ?? "", description: data.description ?? "", notes: data.notes ?? "", attachments: (data.attachments ?? []).join("\n"), reason: "" });
  return <form onSubmit={(event) => { event.preventDefault(); if (form.reason.trim().length < 3) return; onSave({ ...form, amount: Number(form.amount), dueDate: form.dueDate || null, attachments: form.attachments.split("\n").map((value) => value.trim()).filter(Boolean) }); }} className="grid gap-3 rounded-xl border border-primary/25 bg-primary/[0.03] p-4 md:grid-cols-2"><p className="md:col-span-2 text-sm font-semibold text-foreground">تعديل سند غير مرحل — لا تتغير الأرصدة قبل الاعتماد</p><label className="space-y-1 text-xs text-muted-foreground">التاريخ<DateField type="date" value={form.transactionDate} onChange={(event) => setForm({ ...form, transactionDate: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">المبلغ<input inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value.replace(/[^0-9.]/g, "") })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">نوع السند<select value={form.transactionType} onChange={(event) => setForm({ ...form, transactionType: event.target.value })} className={inputClass}>{VOUCHER_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label className="space-y-1 text-xs text-muted-foreground">طريقة الدفع<select value={form.paymentMethod} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value })} className={inputClass}><option value="cash">نقد</option><option value="transfer">تحويل</option><option value="pos">POS</option><option value="other">أخرى</option></select></label><label className="space-y-1 text-xs text-muted-foreground">العميل / الطرف<input value={form.customerName} onChange={(event) => setForm({ ...form, customerName: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">الهاتف<input value={form.customerPhone} onChange={(event) => setForm({ ...form, customerPhone: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">رقم المرجع<input value={form.referenceNo} onChange={(event) => setForm({ ...form, referenceNo: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">تاريخ الاستحقاق<DateField type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground md:col-span-2">الوصف<input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">المرفقات (رابط في كل سطر)<textarea value={form.attachments} onChange={(event) => setForm({ ...form, attachments: event.target.value })} className={textareaClass} /></label><label className="space-y-1 text-xs text-muted-foreground">ملاحظات<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className={textareaClass} /></label><label className="space-y-1 text-xs text-muted-foreground md:col-span-2">سبب التعديل *<input value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} className={inputClass} /></label><div className="flex gap-2 md:col-span-2"><Button type="submit" disabled={busy || !form.amount || form.reason.trim().length < 3} className="gap-1.5"><Pencil className="h-4 w-4" /> حفظ التعديل</Button><Button type="button" variant="outline" onClick={onClose} disabled={busy}>إلغاء</Button></div></form>;
}

export function TransactionDetailView({ data, isManager, canEdit, canDelete, busy, onUpdate, onCancel, onReverse }: { data: TransactionDetail; isManager: boolean; canEdit: boolean; canDelete: boolean; busy: boolean; onUpdate: (values: Record<string, unknown>) => void; onCancel: (reason: string) => void; onReverse: (reason: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<"cancel" | "reverse" | null>(null);
  const isReversed = !!data.reversedAt;
  const isReversalEntry = data.transactionType.endsWith("_reversal") || !!data.reversedTransactionId;
  const isMonthlyClosing=data.sourceType==="vehicle_partnership_closing";
  const canReverse = isManager && data.approvalStatus === "executed" && !isReversed && !isReversalEntry && (!isMonthlyClosing||data.closingReopen?.eligible===true);
  const canCancel = canDelete && ["draft", "pending", "rejected"].includes(data.approvalStatus);
  const canEditNow = canEdit && ["draft", "rejected"].includes(data.approvalStatus);
  const movement = movementDisplay(data);
  const ink: Ink = movement.isLiability ? "plum" : data.direction === "revenue" ? "teal" : "brown";
  const linkClass = "inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  const facts: Array<[string, string]> = [
    ["نوع السند", transactionTypeLabel(data.transactionType)],
    ["القسم", departmentLabel(data.department)],
    ["رقم المرجع", data.referenceNo || "—"],
    ["طريقة الدفع", PAYMENT_LABELS[data.paymentMethod] ?? data.paymentMethod],
    ["الطرف", data.customerName || "—"],
    ["المصدر", `${sourceTypeLabel(data.sourceType)}${data.sourceId ? ` #${data.sourceId}` : ""}`],
    ["المرفقات", (data.attachments?.length ?? 0).toLocaleString("ar-IQ-u-nu-latn")],
  ];
  return <div className="space-y-5">
    <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 border-b border-border pb-4" style={inkStyle(ink)}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"><bdi className="font-bold text-foreground">{data.transactionNo}</bdi><span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_CLASSES[data.approvalStatus] ?? "bg-muted text-muted-foreground"}`}>{STATUS_LABELS[data.approvalStatus] ?? data.approvalStatus}</span><bdi>{data.transactionDate}</bdi></p>
        <p className="ajn-cash-detail-figure ajn-ink mt-1.5"><bdi dir="ltr">{formatMoney(data.amount)}</bdi><span className="ajn-cash-unit"> د.ع</span></p>
        <p className="ajn-ink mt-0.5 text-sm font-semibold">{movement.direction} <span className="font-normal text-muted-foreground">· {movement.classification}</span></p>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
        <div><dt className="text-xs text-muted-foreground">الرصيد قبل</dt><dd className="mt-0.5 font-semibold">{data.balanceBefore == null ? "—" : <Dinar value={data.balanceBefore} />}</dd></div>
        <div><dt className="text-xs text-muted-foreground">الرصيد بعد</dt><dd className="mt-0.5 font-semibold">{data.balanceAfter == null ? "—" : <Dinar value={data.balanceAfter} />}</dd></div>
      </dl>
    </header>
    {isReversed && <p className="rounded-lg border border-destructive/35 bg-destructive/[0.06] p-3 text-sm text-destructive">تم عكس هذه الحركة{data.reversedByName ? ` بواسطة ${data.reversedByName}` : ""}{data.reversalReason ? ` · السبب: ${data.reversalReason}` : ""}.</p>}
    {isReversalEntry && <p className="ajn-review-line p-3 text-sm">هذه حركة عكسية (تصحيح){data.reversedTransactionId ? ` للحركة رقم ${data.reversedTransactionId}` : ""}.</p>}
    {isMonthlyClosing&&<p className="rounded-lg border border-border bg-muted/40 p-3 text-sm">{data.closingReopen?.eligible?`إعادة فتح شهر ${data.closingReopen.month}، النسخة ${data.closingReopen.version}. يتحقق النظام من عدم استخدام الحقوق؛ لا ينشئ العكس حركة نقدية.`:data.closingReopen?.reason??"حدّث السند للحصول على نسخة الإغلاق وبصمته قبل إعادة الفتح."}</p>}
    <dl className="grid gap-x-8 sm:grid-cols-2">{facts.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 border-b border-border/70 py-2 text-sm"><dt className="shrink-0 text-muted-foreground">{label}</dt><dd className="min-w-0 truncate text-end font-semibold" title={value}>{value}</dd></div>)}</dl>
    <div className="flex flex-wrap gap-2 text-xs"><a href="/admin/finance/master-cash" className={linkClass}><ExternalLink className="h-3.5 w-3.5" /> حركة الصندوق</a>{data.customerId && <a href={`/admin/customers?focus=${data.customerId}`} className={linkClass}><ExternalLink className="h-3.5 w-3.5" /> فتح العميل</a>}{data.sourceId && <SourceLink sourceType={data.sourceType} sourceId={data.sourceId} referenceNo={data.referenceNo} bookings={data.bookings} label="فتح المصدر" />}{data.entries.length > 0 && <a href="#journal-entry" className={linkClass}><ExternalLink className="h-3.5 w-3.5" /> القيد المحاسبي</a>}</div>
    {(canEditNow || canCancel || canReverse) && <div className="flex flex-wrap gap-2">
      {canEditNow && <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={editing} onClick={() => { setAsking(null); setEditing((value) => !value); }} className="gap-1.5"><Pencil className="h-3.5 w-3.5" /> تعديل السند</Button>}
      {canCancel && <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={asking === "cancel"} onClick={() => { setEditing(false); setAsking((value) => value === "cancel" ? null : "cancel"); }} className="gap-1.5 text-destructive hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /> إلغاء السند</Button>}
      {canReverse && <Button type="button" size="sm" variant="outline" disabled={busy} aria-expanded={asking === "reverse"} onClick={() => { setEditing(false); setAsking((value) => value === "reverse" ? null : "reverse"); }} className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"><RotateCcw className="h-4 w-4" /> {isMonthlyClosing?"إعادة فتح الإغلاق المالي":"عكس الحركة (إلغاء أثرها)"}</Button>}
    </div>}
    {editing && <VoucherEditor data={data} busy={busy} onClose={() => setEditing(false)} onSave={(values) => { onUpdate(values); setEditing(false); }} />}
    {asking === "cancel" && <div className="ajn-cash-ask"><ReasonForm label="سبب إلغاء السند" confirmLabel="إلغاء السند" busy={busy} onConfirm={(reason) => { setAsking(null); onCancel(reason); }} onDismiss={() => setAsking(null)} /></div>}
    {asking === "reverse" && <div className="ajn-cash-ask"><ReasonForm label={isMonthlyClosing ? "سبب إعادة فتح الشهر" : "سبب عكس الحركة"} confirmLabel={isMonthlyClosing ? "إعادة الشهر إلى المسودة" : "عكس الحركة"} warning={isMonthlyClosing ? "يعود الشهر المعروض إلى المسودة بعكس قيده الأصلي، وتُمنع العملية إذا استُخدمت حقوقه." : undefined} busy={busy} onConfirm={(reason) => { setAsking(null); onReverse(reason); }} onDismiss={() => setAsking(null)} /></div>}
    <section id="journal-entry" aria-labelledby="mc-entry-title" className="scroll-mt-4">
      <h3 id="mc-entry-title" className="mb-2 text-sm font-bold text-foreground">القيد المزدوج</h3>
      {data.entries.length === 0 ? <p className="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">لم تُنفذ المعاملة بعد، لذلك لم تُنشأ القيود.</p> : <div className="overflow-x-auto rounded-[10px] border border-border"><table className="w-full text-sm"><thead><tr className="bg-muted/50 text-xs text-muted-foreground"><th scope="col" className="px-3 py-2 text-right font-semibold">الحساب</th><th scope="col" className="px-3 py-2 font-semibold">مدين</th><th scope="col" className="px-3 py-2 font-semibold">دائن</th></tr></thead><tbody>{data.entries.map((entry) => <tr key={entry.id} className="border-t border-border/70"><td className="px-3 py-2"><bdi className="text-xs font-semibold text-primary">{entry.accountCode}</bdi> · {entry.accountName}</td><td className="whitespace-nowrap px-3 py-2 text-center">{entry.side === "debit" ? formatCurrency(entry.amount) : "—"}</td><td className="whitespace-nowrap px-3 py-2 text-center">{entry.side === "credit" ? formatCurrency(entry.amount) : "—"}</td></tr>)}</tbody></table></div>}
    </section>
    <section aria-labelledby="mc-audit-title">
      <h3 id="mc-audit-title" className="mb-2 text-sm font-bold text-foreground">سجل التدقيق</h3>
      {data.audits.length === 0 ? <p className="text-sm text-muted-foreground">لا توجد أحداث مسجّلة على هذا السند.</p> : <ol className="divide-y divide-border/70 rounded-[10px] border border-border">{data.audits.map((audit) => <li key={audit.id} className="flex items-start justify-between gap-3 px-3 py-2.5"><div className="min-w-0"><p className="text-sm font-semibold text-foreground">{audit.action}</p><p className="text-xs text-muted-foreground">{audit.actorName || "النظام"}{audit.reason ? ` · ${audit.reason}` : ""}</p></div><time dateTime={audit.createdAt} className="shrink-0 text-xs text-muted-foreground">{new Date(audit.createdAt).toLocaleString("ar-IQ-u-nu-latn")}</time></li>)}</ol>}
    </section>
  </div>;
}
