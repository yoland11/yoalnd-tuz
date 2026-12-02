import {makeMasterReversalAttempt,type MasterReversalAttempt,type ClosingReopenDetail} from "@/lib/vehicle-partnership/master-reopen";
import { createContext, useContext, useMemo, useRef, useState } from "react";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  CircleDollarSign,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  Filter,
  History,
  Landmark,
  Loader2,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  TriangleAlert,
  Wallet,
  X,
  RotateCcw,
  Pencil,
  Trash2,
  UserRound,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { TableTotalsFooter } from "@/components/ui/table-totals-footer";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { useToast } from "@/hooks/use-toast";
import { adminFetch, formatCurrency, formatMoney, hasPerm, type AdminMe } from "./_lib";
import { EmptyState } from "./_layout";
import {financialTransactionTotals,formatFinancialTotal} from "@/lib/financial-transaction-totals";
import { DateField } from "@/components/ui/date-field";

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
const voucherTypeLabel = (value: string) => VOUCHER_TYPES.find((item) => item.value === value)?.label ?? value;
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
// One tint per source so the column scans at a glance; text stays readable in both themes.
const SOURCE_TYPE_TONES: Record<string, string> = {
  kosha_booking: "bg-pink-100 text-pink-800 ring-pink-200 dark:bg-pink-500/15 dark:text-pink-300 dark:ring-pink-500/30",
  photography_order: "bg-violet-100 text-violet-800 ring-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:ring-violet-500/30",
  service_order: "bg-blue-100 text-blue-800 ring-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:ring-blue-500/30",
  order: "bg-teal-100 text-teal-800 ring-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:ring-teal-500/30",
  rental_order: "bg-cyan-100 text-cyan-800 ring-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-300 dark:ring-cyan-500/30",
  sales_invoice: "bg-emerald-100 text-emerald-800 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30",
  receipt_voucher: "bg-lime-100 text-lime-800 ring-lime-200 dark:bg-lime-500/15 dark:text-lime-300 dark:ring-lime-500/30",
  purchase_invoice: "bg-orange-100 text-orange-800 ring-orange-200 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30",
  payment_voucher: "bg-amber-100 text-amber-800 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30",
  expense: "bg-rose-100 text-rose-800 ring-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-500/30",
  vehicle_expense: "bg-indigo-100 text-indigo-800 ring-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30",
  vehicle_partner_share: "bg-sky-100 text-sky-800 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30",
  vehicle_trip: "bg-sky-100 text-sky-800 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30",
  payroll_run: "bg-purple-100 text-purple-800 ring-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:ring-purple-500/30",
};
const sourceTypeTone = (sourceType: string | null | undefined) =>
  (sourceType && SOURCE_TYPE_TONES[sourceType]) || "bg-muted text-foreground ring-border/60";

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
    return <span className="inline-flex items-center rounded-lg border border-border/30 px-2.5 py-1.5 text-xs text-muted-foreground" title="لا يتوفر سجل مصدر قابل للفتح لهذه الحركة">لا يوجد مصدر</span>;
  }
  return <a href={href} className={compact ? "inline-flex items-center gap-1 rounded-lg border border-border/40 px-2 py-1 text-xs text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40" : "inline-flex items-center gap-1 rounded-lg border border-border/40 px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"}>
    <ExternalLink className="h-3.5 w-3.5" /> {label}
  </a>;
}

const STATUS_CLASSES: Record<string, string> = {
  draft: "bg-muted text-muted-foreground",
  pending: "bg-status-warning/10 text-status-warning",
  approved: "bg-primary/10 text-primary",
  rejected: "bg-destructive/10 text-destructive",
  executed: "bg-status-success/10 text-status-success",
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
  const indicators = [
    { label: "الإيرادات المنفّذة", amount: totals.revenue },
    { label: "المصاريف المنفّذة", amount: totals.expenses },
    { label: "صافي التشغيل المنفّذ", amount: totals.net },
    { label: "مبالغ بانتظار الموافقة", amount: totals.pending },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-xl border border-border/30 bg-card p-3 sm:grid-cols-4">
      {indicators.map(({ label, amount }) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-1 font-semibold text-foreground">{formatCurrency(amount)}</dd>
        </div>
      ))}
    </dl>
  );
}

function departmentLabel(value: string) {
  return DEPARTMENTS.find((item) => item.value === value)?.label ?? value;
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

function Stat({ label, value, icon: Icon, tone = "text-primary", onClick }: { label: string; value: string; icon: typeof Wallet; tone?: string; onClick?: () => void }) {
  const cls = "min-w-0 border-b border-border/25 px-4 py-3 last:border-b-0 sm:border-b-0 sm:border-l sm:last:border-l-0";
  const inner = (
    <>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        <Icon className={`h-4 w-4 shrink-0 ${tone}`} />
      </div>
      <p className={`break-words text-base font-bold leading-snug ${tone}`}>{value}</p>
    </>
  );
  if (onClick) return <Button variant="ghost" type="button" onClick={onClick} aria-label={`${label}: ${value}`} className={`${cls} block w-full text-right cursor-pointer transition-colors hover:bg-background/40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`}>{inner}</Button>;
  return <div className={cls}>{inner}</div>;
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
  const requestModification = (id: number) => {
    const reason = window.prompt("اكتب التعديل المطلوب (3 أحرف على الأقل):");
    if (!reason || reason.trim().length < 3) return;
    reject.mutate({ id, reason: `طلب تعديل: ${reason.trim()}` });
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

  if (dashboard.isError) {
    return <CashBoxReadError message="تعذّر تحميل بيانات الصندوق" retry={() => { void dashboard.refetch(); }} />;
  }
  if (!dashboard.data) {
    return <div className="space-y-4"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-64 rounded-xl" /><Skeleton className="h-80 rounded-xl" /></div>;
  }

  const data = dashboard.data;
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
    <div ref={reportRef} className="space-y-5" dir="rtl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-2xl font-bold text-foreground">الموافقات المالية والصندوق الرئيسي</h1><p className="mt-1 text-sm text-muted-foreground">كل حركة مالية تبقى معلّقة حتى يعتمدها المدير الرئيسي، ثم تُسجل بقيد مدين ودائن.</p></div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Button size="sm" onClick={() => setShowForm((value) => !value)} className="gap-1.5"><Plus className="h-4 w-4" /> طلب مالي</Button>
          <Button size="sm" variant="outline" onClick={() => window.print()} className="gap-1.5"><Printer className="h-4 w-4" /> طباعة</Button>
          <Button size="sm" variant="outline" disabled={exporting} onClick={() => void exportPdf()} className="gap-1.5">{exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />} PDF</Button>
          <Button size="sm" variant="outline" disabled={transactions.isError || transactions.isLoading} onClick={() => downloadCsv(rows)} className="gap-1.5"><FileSpreadsheet className="h-4 w-4" /> Excel</Button>
          {canApprove && <Button size="icon" variant="outline" title="إعادة احتساب الصندوق" disabled={recalculate.isPending} onClick={() => recalculate.mutate()}>{recalculate.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</Button>}
        </div>
      </div>

      {showForm && <div className="rounded-xl border border-primary/25 bg-card p-4 print:hidden"><div className="mb-4 flex items-center justify-between"><div><h2 className="font-semibold text-foreground">طلب حركة مالية جديدة</h2><p className="text-xs text-muted-foreground">لن يتغير الرصيد قبل موافقة المدير.</p></div><Button size="icon" variant="ghost" onClick={() => setShowForm(false)}><X className="h-4 w-4" /></Button></div><TransactionForm onSaved={() => { invalidate(); setShowForm(false); }} /></div>}

      <div className="overflow-hidden rounded-xl border border-border/30 bg-card">
        <div className="grid sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
          <Stat label="الرصيد الافتتاحي" value={formatCurrency(data.cashBox.openingBalance)} icon={Landmark} />
          <Stat label="الرصيد الحالي" value={formatCurrency(data.cashBox.currentBalance)} icon={Wallet} />
          <Stat label="الرصيد المتاح" value={formatCurrency(data.cashBox.availableBalance)} icon={CircleDollarSign} />
          <Stat label="إجمالي الإيرادات" value={formatCurrency(data.cashBox.totalRevenue)} icon={ArrowUpRight} tone="text-status-success" />
          <Stat label="إجمالي المصاريف" value={formatCurrency(data.cashBox.totalExpenses)} icon={ArrowDownLeft} tone="text-destructive" />
          <Stat label="صافي الحركة التشغيلية" value={formatCurrency(data.cashBox.netProfit)} icon={Landmark} tone={data.cashBox.netProfit >= 0 ? "text-primary" : "text-destructive"} />
          <Stat label="بانتظار الموافقة" value={`${data.pending.count.toLocaleString("ar-IQ-u-nu-latn")} · ${formatCurrency(data.pending.amount)}`} icon={ShieldCheck} tone="text-status-warning" onClick={() => setMcTab("approvals")} />
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1.4fr]">
        <div className="rounded-xl bg-card p-4"><p className="text-xs text-muted-foreground">حركة اليوم</p><div className="mt-3 grid grid-cols-3 gap-2 text-center"><div><p className="text-xs text-muted-foreground">إيراد</p><p className="mt-1 font-bold text-status-success">{formatCurrency(data.today.revenue)}</p></div><div><p className="text-xs text-muted-foreground">مصروف</p><p className="mt-1 font-bold text-destructive">{formatCurrency(data.today.expenses)}</p></div><div><p className="text-xs text-muted-foreground">الصافي</p><p className="mt-1 font-bold text-primary">{formatCurrency(data.today.net)}</p></div></div></div>
        <div className="rounded-xl bg-card p-4"><p className="text-xs text-muted-foreground">ذمم الزبائن</p><div className="mt-3 flex items-end justify-between gap-4"><div><p className="text-xs text-muted-foreground">المتبقي</p><p className="mt-1 font-bold text-foreground">{formatCurrency(data.outstanding)}</p></div><div className="text-left"><p className="text-xs text-muted-foreground">المتأخر</p><p className="mt-1 font-bold text-status-warning">{formatCurrency(data.overdue)}</p></div></div></div>
        <div className="rounded-xl bg-card p-4"><div className="flex items-center justify-between"><p className="text-xs text-muted-foreground">التلف والخسائر هذا الشهر</p><TriangleAlert className="h-4 w-4 text-status-warning" /></div><p className="mt-3 text-xl font-bold text-foreground">{formatCurrency(data.damageLosses)}</p><p className="mt-1 text-xs text-muted-foreground">تُسجل مع المنتج والموظف المسؤول ضمن حركة مالية مدققة.</p></div>
      </div>

      <CanOpenBooking.Provider value={canOpenBooking}>
      <Tabs dir="rtl" value={mcTab} onValueChange={setMcTab} className="space-y-4">
        <TabsList className="print:hidden"><TabsTrigger value="overview">الملخص</TabsTrigger><TabsTrigger value="ledger">دفتر الحركات</TabsTrigger><TabsTrigger value="approvals">الموافقات ({(pendingApprovals.data?.total ?? data.pending.count).toLocaleString("ar-IQ-u-nu-latn")})</TabsTrigger></TabsList>
        <TabsContent value="overview" className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-border/30 bg-card p-4">
              <h2 className="text-sm text-muted-foreground">آخر حركة مالية منفّذة</h2>
              {data.lastPosted ? (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{formatCurrency(Number(data.lastPosted.amount))}</span>
                  <Button variant="outline" size="sm" onClick={() => setSelectedId(data.lastPosted!.id)}>{data.lastPosted.transactionNo}</Button>
                  <span className="text-xs text-muted-foreground">{data.lastPosted.transactionDate}</span>
                </div>
              ) : <p className="mt-2 text-sm">لا توجد حركات منفّذة</p>}
            </div>
            <div className="rounded-xl border border-border/30 bg-card p-4">
              <h2 className="text-sm text-muted-foreground">آخر إغلاق للصندوق</h2>
              {data.lastClosing ? (
                <p className="mt-2 text-sm font-semibold">{data.lastClosing.reportDate}{data.lastClosing.closedByName ? ` · ${data.lastClosing.closedByName}` : ""}</p>
              ) : <p className="mt-2 text-sm">لا يوجد إغلاق مسجّل</p>}
            </div>
          </div>
          <div className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
            <div className="rounded-xl border border-border/30 bg-card p-4"><h2 className="mb-4 font-semibold text-foreground">اتجاه الإيرادات والمصاريف</h2>{data.trend.length === 0 ? <EmptyState message="لا توجد حركات منفذة لعرض الاتجاه" /> : <div className="h-72" dir="ltr"><ResponsiveContainer width="100%" height="100%"><BarChart data={data.trend}><CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" /><XAxis dataKey="month" tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} /><YAxis tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 11 }} tickFormatter={(value) => formatMoney(Number(value))} /><Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8 }} formatter={(value) => formatCurrency(Number(value))} /><Legend /><Bar dataKey="revenue" name="الإيرادات" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} /><Bar dataKey="expenses" name="المصاريف" fill="hsl(var(--destructive))" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>}</div>
            <div className="rounded-xl border border-border/30 bg-card p-4"><h2 className="mb-4 font-semibold text-foreground">ربحية الأقسام هذا الشهر</h2>{data.departments.length === 0 ? <EmptyState message="لا توجد حركات منفذة حسب الأقسام" /> : <div className="space-y-2">{data.departments.map((row) => <div key={row.department} className="grid grid-cols-[1fr_auto] items-center gap-3 rounded-lg bg-background/55 px-3 py-2.5"><div className="min-w-0"><p className="truncate text-sm font-medium text-foreground">{departmentLabel(row.department)}</p><p className="mt-0.5 text-xs text-muted-foreground">إيراد {formatCurrency(row.revenue)} · مصروف {formatCurrency(row.expenses)}</p></div><p className={`text-sm font-bold ${row.profit >= 0 ? "text-primary" : "text-destructive"}`}>{formatCurrency(row.profit)}</p></div>)}</div>}</div>
          </div>
        </TabsContent>

        <TabsContent value="ledger" className="space-y-3">
          <label className="flex flex-wrap items-center gap-2 text-sm print:hidden">
            الفترة
            <select value={filters.period} className={`${inputClass} w-auto`} onChange={(event) => {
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
          <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border/30 bg-card p-3 print:hidden"><Filter className="mb-2 h-4 w-4 text-muted-foreground" /><DateField type="date" aria-label="من تاريخ" value={filters.from} onChange={(event) => { const value = event.target.value; setFilters((current) => ({ ...current, from: value, period: "" })); setPage(1); }} className={`${inputClass} w-auto`} /><DateField type="date" aria-label="إلى تاريخ" value={filters.to} onChange={(event) => { const value = event.target.value; setFilters((current) => ({ ...current, to: value, period: "" })); setPage(1); }} className={`${inputClass} w-auto`} /><select value={filters.status} onChange={(event) => { setFilters({ ...filters, status: event.target.value }); setPage(1); }} className={`${inputClass} w-auto`}><option value="">كل الحالات</option>{Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><select value={filters.voucherType} onChange={(event) => { setFilters({ ...filters, voucherType: event.target.value }); setPage(1); }} className={`${inputClass} w-auto`}><option value="">كل السندات</option>{VOUCHER_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><select value={filters.department} onChange={(event) => { setFilters({ ...filters, department: event.target.value }); setPage(1); }} className={`${inputClass} w-auto`}><option value="">كل الأقسام</option>{DEPARTMENTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><label className="relative min-w-44"><UserRound className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" /><input value={filters.requestedBy} onChange={(event) => { setFilters({ ...filters, requestedBy: event.target.value }); setPage(1); }} list="mc-requester-names" placeholder="مقدم الطلب" className={`${inputClass} pr-9`} /><datalist id="mc-requester-names">{requesterNames.map((name) => <option key={name} value={name} />)}</datalist></label><label className="relative min-w-48 flex-1"><Search className="pointer-events-none absolute right-3 top-3 h-4 w-4 text-muted-foreground" /><input value={filters.search} onChange={(event) => { setFilters({ ...filters, search: event.target.value }); setPage(1); }} placeholder="رقم السند أو المرجع أو العميل أو مقدم الطلب" className={`${inputClass} pr-9`} /></label></div>
          {bookingFilter && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3"><p className="text-sm text-foreground">حركات الحجز <span dir="ltr" className="font-bold text-primary">{filteredBooking?.label ?? `#${bookingFilter.id}`}</span> {transactions.isSuccess && <> — عدد الحركات: <span className="font-bold">{transactions.data.total.toLocaleString("ar-IQ-u-nu-latn")}</span></>}</p><div className="flex flex-wrap gap-2 print:hidden">{canOpenBooking && <Button type="button" variant="outline" size="sm" asChild><a href={bookingHref({ ...bookingFilter, label: "" })}><ExternalLink className="h-3.5 w-3.5" /> فتح الحجز</a></Button>}<Button type="button" variant="ghost" size="sm" onClick={clearBookingFilter}>عرض كل الحركات</Button></div></div>}
          {transactions.isSuccess && filters.requestedBy.trim() !== "" && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3"><p className="text-sm text-foreground">طلبات <span className="font-bold text-primary">{filters.requestedBy}</span> — عدد الطلبات: <span className="font-bold">{(transactions.data?.total ?? 0).toLocaleString("ar-IQ-u-nu-latn")}</span></p><p className="text-sm text-foreground">إجمالي مبالغ الطلبات بكل حالاتها: <span className="font-bold text-primary">{formatCurrency(transactions.data?.totals.sumAmount ?? 0)}</span></p></div>}
          {transactions.isSuccess && <CashBoxLedgerTotals totals={transactions.data.totals} />}
          {transactions.isError
            ? <CashBoxReadError message="تعذّر تحميل دفتر الحركات" retry={() => { void transactions.refetch(); }} />
            : <TransactionTable rows={rows} loading={transactions.isLoading} isManager={canApprove} onOpen={setSelectedId} onApprove={(id) => approve.mutate(id)} onReject={(id) => { const reason = window.prompt("سبب رفض المعاملة"); if (reason) reject.mutate({ id, reason }); }} onRequestModification={requestModification} busy={approve.isPending || reject.isPending} />}
          {transactions.isSuccess && transactions.data.total > 20 && <div className="flex items-center justify-between print:hidden"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>السابق</Button><span className="text-xs text-muted-foreground">صفحة {page.toLocaleString("ar-IQ-u-nu-latn")} من {Math.ceil((transactions.data?.total ?? 0) / 20).toLocaleString("ar-IQ-u-nu-latn")}</span><Button variant="outline" size="sm" disabled={page * 20 >= (transactions.data?.total ?? 0)} onClick={() => setPage((value) => value + 1)}>التالي</Button></div>}
        </TabsContent>

        <TabsContent value="approvals">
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
            onReject={(id) => { const reason = window.prompt("سبب رفض المعاملة"); if (reason) reject.mutate({ id, reason }); }}
            onRequestModification={requestModification}
          />}
        </TabsContent>
      </Tabs>

      {reverse.isError&&reverse.variables?.body.closingReopen&&<div role="alert" className="space-y-2 rounded-xl border border-destructive/30 p-3 text-sm"><p>تعذر تأكيد إعادة فتح السند {reverse.variables.transactionNo}. تحتفظ المحاولة بالنسخة والسبب والمرجع الأصليين.</p><p>{reverse.error.message}</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={()=>reverse.mutate(reverse.variables!)}>إعادة المحاولة بنفس المرجع</Button><Button type="button" variant="ghost" onClick={()=>reverse.reset()}>ترك المحاولة ومراجعة السند</Button></div></div>}
      <Dialog open={selectedId !== null} onOpenChange={(open) => !open && setSelectedId(null)}><DialogContent className="max-h-[88dvh] max-w-3xl overflow-y-auto" dir="rtl"><DialogHeader><DialogTitle>تفاصيل السند المالي</DialogTitle></DialogHeader>{detail.isError ? <div role="alert" className="space-y-2 p-3 text-sm text-destructive"><p>تعذر تحميل السند المالي</p><p>{detail.error.message}</p><Button type="button" variant="outline" onClick={()=>void detail.refetch()}>إعادة تحميل السند</Button></div> : detail.isLoading || !detail.data ? <Skeleton className="h-72 rounded-xl" /> : <TransactionDetailView data={detail.data} isManager={isManager} canEdit={canEditVoucher} canDelete={canDeleteVoucher} busy={reverse.isPending || updateVoucher.isPending || cancelVoucher.isPending || Boolean(reverse.isError&&reverse.variables?.body.closingReopen)} onUpdate={(values) => updateVoucher.mutate({ id: detail.data!.id, values })} onCancel={(reason) => cancelVoucher.mutate({ id: detail.data!.id, reason })} onReverse={(reason) => {try{reverse.mutate(makeMasterReversalAttempt(detail.data!,reason));}catch(error){toast({title:"تعذر تجهيز إعادة الفتح",description:error instanceof Error?error.message:"حدّث السند الأصلي",variant:"destructive"});}}} />}{reverse.isError&&reverse.variables?.body.closingReopen&&<div role="alert" className="space-y-2 rounded-xl border border-destructive/30 p-3 text-sm"><p>تعذر تأكيد إعادة فتح السند {reverse.variables.transactionNo}. تحتفظ المحاولة بالنسخة والسبب والمرجع الأصليين.</p><p>{reverse.error.message}</p><div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={()=>reverse.mutate(reverse.variables!)}>إعادة المحاولة بنفس المرجع</Button><Button type="button" variant="ghost" onClick={()=>reverse.reset()}>ترك المحاولة ومراجعة السند</Button></div></div>}</DialogContent></Dialog>
      </CanOpenBooking.Provider>

    </div>
  );
}

function TransactionTable({ rows, loading, isManager, onOpen, onApprove, onReject, onRequestModification, busy, emptyMessage = "لا توجد حركات ضمن الفلاتر" }: { rows: FinancialTransaction[]; loading: boolean; isManager: boolean; onOpen: (id: number) => void; onApprove: (id: number) => void; onReject: (id: number) => void; onRequestModification: (id: number) => void; busy: boolean; emptyMessage?: string }) {
  return <div className="overflow-x-auto rounded-xl border border-border/30 bg-card">{loading ? <div className="p-5"><Skeleton className="h-56 rounded-xl" /></div> : rows.length === 0 ? <EmptyState message={emptyMessage} /> : <table className="w-full min-w-[920px] text-sm"><thead><tr className="border-b border-border/30 text-xs text-muted-foreground">{["رقم الحركة", "التاريخ", "القسم", "البيان", "الاتجاه والتصنيف", "المبلغ", "الحالة", "بواسطة", "إجراء"].map((label) => <th key={label} className="px-3 py-3 text-center font-medium">{label}</th>)}</tr></thead><tbody>{rows.map((row) => { const movement = movementDisplay(row); return <tr key={row.id} className="border-b border-border/15 transition-colors hover:bg-primary/[0.025]"><td className="px-3 py-3 text-center font-mono text-xs text-primary"><Button variant="ghost" onClick={() => onOpen(row.id)} className="hover:underline">{row.transactionNo}</Button></td><td className="px-3 py-3 text-center text-muted-foreground">{row.transactionDate}</td><td className="px-3 py-3 text-center">{departmentLabel(row.department)}</td><td className="max-w-56 px-3 py-3"><p className="truncate text-foreground" title={row.description}>{row.description || row.transactionType}</p><p className="text-xs text-muted-foreground">{row.transactionType}</p><BookingChips bookings={row.bookings} /></td><td className={`px-3 py-3 text-center font-medium ${movement.isLiability ? "text-primary" : row.direction === "revenue" ? "text-status-success" : "text-destructive"}`}><span className="block">{movement.direction}</span><span className="block text-xs font-normal text-muted-foreground">{movement.classification}</span></td><td className="px-3 py-3 text-center font-bold text-foreground">{formatCurrency(row.amount)}</td><td className="px-3 py-3 text-center"><span className={`inline-flex rounded-full px-2 py-1 text-[11px] ${STATUS_CLASSES[row.approvalStatus] ?? "bg-muted text-muted-foreground"}`}>{STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus}</span></td><td className="px-3 py-3 text-center text-xs text-muted-foreground">{row.requestedByName || "النظام"}</td><td className="px-3 py-3"><div className="flex justify-center gap-1"><Button size="sm" variant="outline" onClick={() => onOpen(row.id)}><History className="h-3.5 w-3.5" /></Button>{isManager && row.approvalStatus === "pending" && <><Button size="sm" disabled={busy} onClick={() => onApprove(row.id)} className="gap-1"><Check className="h-3.5 w-3.5" /> اعتماد</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => onRequestModification(row.id)} className="gap-1"><Pencil className="h-3.5 w-3.5" /> طلب تعديل</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button></>}</div></td></tr>; })}</tbody><TableTotalsFooter rows={rows} labelColSpan={4} cells={[{ key: "direction", label: "التشغيلي المنفذ في الصفحة", value: () => 0, format: (_, entries) => { const totals=financialTransactionTotals(entries,(entry)=>movementDisplay(entry).isLiability); return totals.complete ? <span className="text-xs"><span className="text-status-success">إيراد {formatFinancialTotal(totals.revenue)}</span><span className="mx-2 text-muted-foreground">/</span><span className="text-destructive">مصروف {formatFinancialTotal(totals.expenses)}</span></span> : <span className="text-destructive">{totals.reason}</span>; } }, { key: "amount", label: "صافي التدفق النقدي المنفذ في الصفحة", value: () => 0, format: (_, entries) => { const totals=financialTransactionTotals(entries,(entry)=>movementDisplay(entry).isLiability); return totals.complete ? formatFinancialTotal(totals.cash) : <span className="text-destructive">{totals.reason}</span>; } }, { key: "status", label: "" }, { key: "requestedBy", label: "" }, { key: "actions", label: "" }]} /></table>}</div>;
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
  const columns = ["رقم الحركة", "نوع المصدر", "العميل / المورد", "رقم الحجز/الفاتورة", "المبلغ", "مُقدّم الطلب", "تاريخ الطلب", "الحالة", "المصدر"];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/30 bg-card p-3 print:hidden">
        {APPROVAL_FILTERS.map((item) => (
          <Button variant="ghost"
            key={item.value}
            type="button"
            onClick={() => onFilter(item.value)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
              filter === item.value ? "border-primary/60 bg-primary/10 text-primary" : "border-border/40 bg-background/50 text-muted-foreground hover:border-primary/35"
            }`}
          >
            {item.label}
            <span className={`rounded-full px-1.5 text-[11px] ${filter === item.value ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
              {(counts[item.value] ?? 0).toLocaleString("ar-IQ-u-nu-latn")}
            </span>
          </Button>
        ))}
        <span className="ms-auto text-xs text-muted-foreground">طلبات بانتظار الموافقة: {total.toLocaleString("ar-IQ-u-nu-latn")}</span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border/30 bg-card">
        {loading ? (
          <div className="p-5"><Skeleton className="h-56 rounded-xl" /></div>
        ) : rows.length === 0 ? (
          <EmptyState message="لا توجد طلبات بانتظار الموافقة ضمن هذا التصنيف" />
        ) : (
          <table className="w-full min-w-[980px] text-sm">
            <thead>
              <tr className="border-b border-border/30 text-xs text-muted-foreground">
                {columns.map((label) => <th key={label} className="px-3 py-3 text-center font-medium">{label}</th>)}
                {isManager && <th className="px-3 py-3 text-center font-medium">إجراء</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-border/15 transition-colors hover:bg-primary/[0.025]">
                  <td className="px-3 py-3 text-center font-mono text-xs text-primary"><Button variant="ghost" onClick={() => onOpen(row.id)} className="hover:underline">{row.transactionNo}</Button></td>
                  <td className="px-3 py-3 text-center"><span className={`inline-flex whitespace-nowrap rounded-full px-2 py-1 text-[11px] font-medium ring-1 ring-inset ${sourceTypeTone(row.sourceType)}`}>{sourceTypeLabel(row.sourceType)}</span></td>
                  <td className="max-w-48 px-3 py-3 text-center"><p className="truncate text-foreground" title={row.counterpartyName ?? row.customerName ?? ""}>{row.counterpartyName || row.customerName || "—"}</p>{(row.counterpartyName || row.customerName) && <p className="mt-0.5 text-[10px] text-muted-foreground">{row.counterpartyType === "supplier" ? "المورد" : row.counterpartyType === "customer" ? "العميل" : "الطرف"}</p>}</td>
                  <td className="px-3 py-3 text-center font-mono text-xs text-muted-foreground">{row.sourceReference || (row.sourceId ? `#${row.sourceId}` : "—")}</td>
                  <td className="px-3 py-3 text-center font-bold text-foreground">{formatCurrency(row.amount)}</td>
                  <td className="px-3 py-3 text-center text-xs text-muted-foreground">{row.requestedByName || "النظام"}</td>
                  <td className="px-3 py-3 text-center text-muted-foreground">{row.transactionDate}</td>
                  <td className="px-3 py-3 text-center"><span className={`inline-flex rounded-full px-2 py-1 text-[11px] ${STATUS_CLASSES[row.approvalStatus] ?? "bg-muted text-muted-foreground"}`}>{STATUS_LABELS[row.approvalStatus] ?? row.approvalStatus}</span></td>
                  <td className="px-3 py-3 text-center">
                    <SourceLink sourceType={row.sourceType} sourceId={row.sourceId} referenceNo={row.sourceReference} bookings={row.bookings} label="عرض المصدر" compact />
                  </td>
                  {isManager && (
                    <td className="px-3 py-3">
                      <div className="flex justify-center gap-1">
                        <Button size="sm" disabled={busy} onClick={() => onApprove(row.id)} className="gap-1"><Check className="h-3.5 w-3.5" /> اعتماد</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => onRequestModification(row.id)} className="gap-1"><Pencil className="h-3.5 w-3.5" /> طلب تعديل</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => onReject(row.id)} className="text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /></Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl border border-status-warning/25 bg-status-warning/5 px-3 py-2.5"><p className="text-xs text-muted-foreground">إجمالي المبالغ المعلّقة</p><p className="mt-1 text-base font-bold text-status-warning">{formatCurrency(totals.total)}</p></div>
        <div className="rounded-xl border border-status-success/25 bg-status-success/5 px-3 py-2.5"><p className="text-xs text-muted-foreground">إجمالي المقبوضات المعلّقة</p><p className="mt-1 text-base font-bold text-status-success">{formatCurrency(totals.incoming)}</p></div>
        <div className="rounded-xl border border-destructive/25 bg-destructive/5 px-3 py-2.5"><p className="text-xs text-muted-foreground">إجمالي المصروفات المعلّقة</p><p className="mt-1 text-base font-bold text-destructive">{formatCurrency(totals.outgoing)}</p></div>
      </div>
    </div>
  );
}

function VoucherEditor({ data, busy, onClose, onSave }: { data: TransactionDetail; busy: boolean; onClose: () => void; onSave: (values: Record<string, unknown>) => void }) {
  const [form, setForm] = useState({ transactionDate: data.transactionDate, direction: data.direction, amount: data.amount, department: data.department, transactionType: data.transactionType, paymentMethod: data.paymentMethod, referenceNo: data.referenceNo ?? "", customerName: data.customerName ?? "", customerPhone: data.customerPhone ?? "", dueDate: data.dueDate ?? "", description: data.description ?? "", notes: data.notes ?? "", attachments: (data.attachments ?? []).join("\n"), reason: "" });
  return <form onSubmit={(event) => { event.preventDefault(); if (form.reason.trim().length < 3) return; onSave({ ...form, amount: Number(form.amount), dueDate: form.dueDate || null, attachments: form.attachments.split("\n").map((value) => value.trim()).filter(Boolean) }); }} className="grid gap-3 rounded-xl border border-primary/25 bg-primary/[0.03] p-4 md:grid-cols-2"><p className="md:col-span-2 text-sm font-semibold text-foreground">تعديل سند غير مرحل — لا تتغير الأرصدة قبل الاعتماد</p><label className="space-y-1 text-xs text-muted-foreground">التاريخ<DateField type="date" value={form.transactionDate} onChange={(event) => setForm({ ...form, transactionDate: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">المبلغ<input inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value.replace(/[^0-9.]/g, "") })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">نوع السند<select value={form.transactionType} onChange={(event) => setForm({ ...form, transactionType: event.target.value })} className={inputClass}>{VOUCHER_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label className="space-y-1 text-xs text-muted-foreground">طريقة الدفع<select value={form.paymentMethod} onChange={(event) => setForm({ ...form, paymentMethod: event.target.value })} className={inputClass}><option value="cash">نقد</option><option value="transfer">تحويل</option><option value="pos">POS</option><option value="other">أخرى</option></select></label><label className="space-y-1 text-xs text-muted-foreground">العميل / الطرف<input value={form.customerName} onChange={(event) => setForm({ ...form, customerName: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">الهاتف<input value={form.customerPhone} onChange={(event) => setForm({ ...form, customerPhone: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">رقم المرجع<input value={form.referenceNo} onChange={(event) => setForm({ ...form, referenceNo: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">تاريخ الاستحقاق<DateField type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground md:col-span-2">الوصف<input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className={inputClass} /></label><label className="space-y-1 text-xs text-muted-foreground">المرفقات (رابط في كل سطر)<textarea value={form.attachments} onChange={(event) => setForm({ ...form, attachments: event.target.value })} className={textareaClass} /></label><label className="space-y-1 text-xs text-muted-foreground">ملاحظات<textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className={textareaClass} /></label><label className="space-y-1 text-xs text-muted-foreground md:col-span-2">سبب التعديل *<input value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} className={inputClass} /></label><div className="flex gap-2 md:col-span-2"><Button type="submit" disabled={busy || !form.amount || form.reason.trim().length < 3} className="gap-1.5"><Pencil className="h-4 w-4" /> حفظ التعديل</Button><Button type="button" variant="outline" onClick={onClose} disabled={busy}>إلغاء</Button></div></form>;
}

export function TransactionDetailView({ data, isManager, canEdit, canDelete, busy, onUpdate, onCancel, onReverse }: { data: TransactionDetail; isManager: boolean; canEdit: boolean; canDelete: boolean; busy: boolean; onUpdate: (values: Record<string, unknown>) => void; onCancel: (reason: string) => void; onReverse: (reason: string) => void }) {
  const [editing, setEditing] = useState(false);
  const isReversed = !!data.reversedAt;
  const isReversalEntry = data.transactionType.endsWith("_reversal") || !!data.reversedTransactionId;
  const isMonthlyClosing=data.sourceType==="vehicle_partnership_closing";
  const canReverse = isManager && data.approvalStatus === "executed" && !isReversed && !isReversalEntry && (!isMonthlyClosing||data.closingReopen?.eligible===true);
  const canCancel = canDelete && ["draft", "pending", "rejected"].includes(data.approvalStatus);
  return <div className="space-y-4">
    {(canEdit || canCancel) && <div className="flex flex-wrap gap-2 rounded-lg border border-border/30 bg-background/55 p-3"><>{canEdit && ["draft", "rejected"].includes(data.approvalStatus) && <Button type="button" size="sm" variant="outline" onClick={() => setEditing((value) => !value)} disabled={busy} className="gap-1.5"><Pencil className="h-3.5 w-3.5" /> تعديل السند</Button>}{canCancel && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { const reason = window.prompt("سبب إلغاء السند (3 أحرف على الأقل):"); if (reason && reason.trim().length >= 3) onCancel(reason.trim()); }} className="gap-1.5 text-destructive hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /> إلغاء السند</Button>}</></div>}
    {editing && <VoucherEditor data={data} busy={busy} onClose={() => setEditing(false)} onSave={(values) => { onUpdate(values); setEditing(false); }} />}
    <div className="flex flex-wrap gap-2 text-xs"><a href="/admin/finance/master-cash" className="inline-flex items-center gap-1 rounded-lg border border-border/40 px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"><ExternalLink className="h-3.5 w-3.5" /> حركة الصندوق</a>{data.customerId && <a href={`/admin/customers?focus=${data.customerId}`} className="inline-flex items-center gap-1 rounded-lg border border-border/40 px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"><ExternalLink className="h-3.5 w-3.5" /> فتح العميل</a>}{data.sourceId && <SourceLink sourceType={data.sourceType} sourceId={data.sourceId} referenceNo={data.referenceNo} bookings={data.bookings} label="فتح المصدر" />}{data.entries.length > 0 && <a href="#journal-entry" className="inline-flex items-center gap-1 rounded-lg border border-border/40 px-2.5 py-1.5 text-primary transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"><ExternalLink className="h-3.5 w-3.5" /> القيد المحاسبي</a>}</div>
    <div className="grid gap-2 rounded-lg border border-border/30 bg-background/40 p-3 text-sm sm:grid-cols-2"><p><span className="text-muted-foreground">نوع السند: </span><b>{voucherTypeLabel(data.transactionType)}</b></p><p><span className="text-muted-foreground">رقم المرجع: </span>{data.referenceNo || "—"}</p><p><span className="text-muted-foreground">طريقة الدفع: </span>{data.paymentMethod}</p><p><span className="text-muted-foreground">الطرف: </span>{data.customerName || "—"}</p><p><span className="text-muted-foreground">المصدر: </span>{sourceTypeLabel(data.sourceType)}{data.sourceId ? ` #${data.sourceId}` : ""}</p><p><span className="text-muted-foreground">المرفقات: </span>{data.attachments?.length ?? 0}</p></div>
    {isReversed && <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">تم عكس هذه الحركة{data.reversedByName ? ` بواسطة ${data.reversedByName}` : ""}{data.reversalReason ? ` · السبب: ${data.reversalReason}` : ""}.</div>}
    {isReversalEntry && <div className="rounded-lg border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">هذه حركة عكسية (تصحيح){data.reversedTransactionId ? ` للحركة رقم ${data.reversedTransactionId}` : ""}.</div>}
    {isMonthlyClosing&&<p className="rounded-lg border border-border p-3 text-sm">{data.closingReopen?.eligible?`إعادة فتح شهر ${data.closingReopen.month}، النسخة ${data.closingReopen.version}. يتحقق النظام من عدم استخدام الحقوق؛ لا ينشئ العكس حركة نقدية.`:data.closingReopen?.reason??"حدّث السند للحصول على نسخة الإغلاق وبصمته قبل إعادة الفتح."}</p>}
    {canReverse && <Button variant="ghost" type="button" disabled={busy} onClick={() => { const reason = window.prompt("سبب عكس الحركة (إلزامي، 3 أحرف فأكثر):"); if (reason === null) return; if (reason.trim().length < 3) { window.alert("يجب إدخال سبب لا يقل عن 3 أحرف"); return; } if(isMonthlyClosing&&!window.confirm("تأكيد إعادة الشهر المعروض إلى المسودة بعكس قيده الأصلي؟ تُمنع العملية إذا استُخدمت حقوقه."))return; onReverse(reason.trim()); }} className="inline-flex items-center gap-2 rounded-lg border border-destructive/40 px-4 py-2 text-sm font-semibold text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-60"><RotateCcw className="h-4 w-4" /> {isMonthlyClosing?"إعادة فتح الإغلاق المالي":"عكس الحركة (إلغاء أثرها)"}</Button>}
    <div className="grid gap-3 rounded-xl bg-background/55 p-4 sm:grid-cols-2"><p className="text-sm"><span className="text-muted-foreground">رقم الحركة: </span><b className="font-mono text-primary">{data.transactionNo}</b></p><p className="text-sm"><span className="text-muted-foreground">الحالة: </span>{STATUS_LABELS[data.approvalStatus] ?? data.approvalStatus}</p><p className="text-sm"><span className="text-muted-foreground">القسم: </span>{departmentLabel(data.department)}</p><p className="text-sm"><span className="text-muted-foreground">المبلغ: </span><b>{formatCurrency(data.amount)}</b></p><p className="text-sm"><span className="text-muted-foreground">الرصيد قبل: </span>{data.balanceBefore == null ? "—" : formatCurrency(data.balanceBefore)}</p><p className="text-sm"><span className="text-muted-foreground">الرصيد بعد: </span>{data.balanceAfter == null ? "—" : formatCurrency(data.balanceAfter)}</p></div><section><h3 className="mb-2 text-sm font-semibold text-foreground">القيد المزدوج</h3>{data.entries.length === 0 ? <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">لم تُنفذ المعاملة بعد، لذلك لم تُنشأ القيود.</p> : <div className="overflow-hidden rounded-lg border border-border/30"><table className="w-full text-sm"><thead><tr className="bg-background/60 text-xs text-muted-foreground"><th className="px-3 py-2 text-right">الحساب</th><th className="px-3 py-2">مدين</th><th className="px-3 py-2">دائن</th></tr></thead><tbody>{data.entries.map((entry) => <tr key={entry.id} className="border-t border-border/20"><td className="px-3 py-2"><span className="font-mono text-xs text-primary">{entry.accountCode}</span> · {entry.accountName}</td><td className="px-3 py-2 text-center">{entry.side === "debit" ? formatCurrency(entry.amount) : "—"}</td><td className="px-3 py-2 text-center">{entry.side === "credit" ? formatCurrency(entry.amount) : "—"}</td></tr>)}</tbody></table></div>}</section><section><h3 className="mb-2 text-sm font-semibold text-foreground">سجل التدقيق</h3><div className="space-y-2">{data.audits.map((audit) => <div key={audit.id} className="flex items-start justify-between gap-3 rounded-lg bg-background/55 px-3 py-2"><div><p className="text-sm text-foreground">{audit.action}</p><p className="text-xs text-muted-foreground">{audit.actorName || "النظام"}{audit.reason ? ` · ${audit.reason}` : ""}</p></div><time className="shrink-0 text-xs text-muted-foreground">{new Date(audit.createdAt).toLocaleString("ar-IQ-u-nu-latn")}</time></div>)}</div></section></div>;
}
