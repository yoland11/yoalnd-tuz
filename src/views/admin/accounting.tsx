import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { shortBookingNumber } from "@/lib/booking-number";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Printer, Trash2, FileText, TrendingUp, Search, Download, FileSpreadsheet, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { TableTotalsFooter } from "@/components/ui/table-totals-footer";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from "recharts";
import { adminFetch, apiErrorMessage, formatCurrency, formatMoney, hasPerm, type AdminMe } from "./_lib";
import { EmptyState } from "./_layout";
import { formatIraqiPhone, formatIraqiPhoneInput, normalizeIraqiPhone } from "@/lib/phone";
import { useToast } from "@/hooks/use-toast";
import { Link, useSearch } from "wouter";
import { AccountingBooksPanel, type BooksView } from "./accounting-books-panel";
import { AccountingPeriodPanel } from "./accounting-period-panel";
import { DinarGuilloche } from "./accounting-dinar";
import { CustomerReceivableAging } from "./customer-receivable-aging";
import { CustomerCreditDistribution } from "./customer-credit-distribution";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { logoSrc, usePublicSettings } from "@/lib/public-settings";
import { findAccountingReferenceTransaction } from "./accounting-reference-details";
import {
  customerStatementDateInRange,
  customerStatementTransactionTotals,
  filterCustomerStatementTransactions,
  openCustomerStatementPrintWindow,
  printWhenImagesReadyScript,
  sheetReportCss,
} from "./print-helpers";
import { DateField } from "@/components/ui/date-field";
import { usePrint, type PrintJob } from "@/components/print/print-provider";
import { buildBrandedReceiptHtml, type BrandedReceiptDoc } from "@/lib/branded-receipt";

type Tab = BooksView | "receipts" | "payments" | "expenses" | "categories" | "statement" | "receivables" | "aging" | "pnl" | "periods";

const BOOK_TABS = [
  { id: "overview", label: "نظرة عامة" },
  { id: "accounts", label: "دليل الحسابات" },
  { id: "journal", label: "القيود اليومية" },
  { id: "ledger", label: "الأستاذ العام" },
  { id: "trial", label: "ميزان المراجعة" },
  { id: "statements", label: "القوائم المالية" },
  { id: "departments", label: "أداء الأقسام" },
  { id: "controls", label: "الرقابة المالية" },
] satisfies { id: BooksView; label: string }[];

/** Seventeen screens read as four groups; `?tab=` still opens any of them directly. */
const TAB_GROUPS: { id: string; label: string; tabs: { id: Tab; label: string }[] }[] = [
  { id: "books", label: "الدفاتر", tabs: BOOK_TABS },
  { id: "vouchers", label: "السندات", tabs: [
    { id: "receipts", label: "سندات القبض" },
    { id: "payments", label: "سندات الصرف" },
    { id: "expenses", label: "المصاريف" },
    { id: "categories", label: "أنواع المصاريف" },
    { id: "pnl", label: "ملخص السندات" },
  ] },
  { id: "receivables", label: "الذمم والكشوف", tabs: [
    { id: "statement", label: "كشف حساب" },
    { id: "receivables", label: "تقارير الذمم" },
    { id: "aging", label: "أعمار الذمم" },
  ] },
  { id: "closing", label: "الإقفال", tabs: [{ id: "periods", label: "الإغلاق المحاسبي" }] },
];

const TABS = TAB_GROUPS.flatMap((group) => group.tabs);

const METHODS: { value: string; label: string }[] = [
  { value: "cash",     label: "نقدي" },
  { value: "transfer", label: "تحويل" },
  { value: "pos",      label: "بطاقة" },
];
function methodLabel(m: string): string {
  return METHODS.find(x => x.value === m)?.label ?? m;
}

const todayStr = () => new Date().toISOString().slice(0, 10);

type ReceiptVoucher = {
  id: number; voucherNo: string; date: string; amount: string; payerName: string;
  customerId: number | null; orderId: number | null; bookingId: number | null;
  reference: string | null; method: string; notes: string | null;
  customerPhone?: string | null;
  createdByName: string; createdAt: string;
};
type ReceiptAllocation = { sourceType: "kosha_booking" | "sales_invoice" | "order" | "service_order" | "graduation_order" | "photography_order" | "rental_order" | "research_order"; sourceId: number; amount: string };
type ReceiptOpenRecord = { source_type: ReceiptAllocation["sourceType"]; source_id: number; reference: string; date: string; total: number; paid: number; remaining: number; due_date: string | null; status: string };
type ReceiptOpenRecordsResponse = { records: ReceiptOpenRecord[]; summary: { totalOutstanding: number; totalKoshaOutstanding: number; totalStoreOutstanding: number; availableCustomerCredit: number } };
type ReceiptReconciliationRow = { voucherId: number; voucherNo: string; customer: string; customerId: number | null; amount: number; possibleBooking: { id: number; number: string } | null; currentLink: string; suggestedLink: string | null; status: string };
type VoucherAccount = {
  id: number;
  type: "customer" | "supplier";
  customerId: number | null;
  name: string;
  phone: string;
  accountNumber: string | null;
  currentBalance: number;
};
type PaymentVoucher = {
  id: number; voucherNo: string; date: string; amount: string; payeeName: string;
  customerId: number | null; customerPhone?: string | null;
  reference: string | null; method: string; notes: string | null;
  createdByName: string; createdAt: string;
};
type Expense = {
  id: number; date: string; amount: string; categoryId: number | null;
  categoryName: string; notes: string | null; createdByName: string;
};
type Category = { id: number; name: string; nameAr: string; isActive: number };

export default function AccountingPage({ me }: { me: AdminMe }) {
  const routeSearch = useSearch();
  const requested = new URLSearchParams(routeSearch).get("tab");
  const [tab, setTab] = useState<Tab>(() => TABS.find((item) => item.id === requested)?.id ?? "overview");
  useEffect(() => {
    const target = TABS.find((item) => item.id === requested);
    if (target) setTab(target.id);
  }, [requested]);
  const book = BOOK_TABS.find((item) => item.id === tab);
  const group = TAB_GROUPS.find((item) => item.tabs.some((entry) => entry.id === tab)) ?? TAB_GROUPS[0];
  // Each group reopens on the screen that was last open in it.
  const [lastInGroup, setLastInGroup] = useState<Record<string, Tab>>({});
  useEffect(() => {
    setLastInGroup((previous) => (previous[group.id] === tab ? previous : { ...previous, [group.id]: tab }));
  }, [group.id, tab]);
  // Chart-of-accounts edits and period closing are the main financial administrator's, as on the server.
  const canManage = me.role.toLowerCase() === "admin";
  const related = [
    { href: "/admin/customers", label: "الزبائن", allowed: hasPerm(me, "customers") },
    { href: "/admin/suppliers", label: "الموردون", allowed: true },
    { href: "/admin/hr/salaries", label: "حسابات الموظفين", allowed: (["hr", "payroll_view", "employee_salaries_view"] as const).some((permission) => hasPerm(me, permission)) },
    { href: "/admin/assets/depreciation", label: "الأصول والإهلاك", allowed: hasPerm(me, "products") || hasPerm(me, "depreciation_view") },
    { href: "/admin/finance/daily-report", label: "إغلاق الصندوق اليومي", allowed: true },
  ];
  return (
    <div className="ajn-dinar min-w-0 overflow-clip rounded-2xl border border-border" dir="rtl">
      <header className="ajn-dinar-band px-4 pt-5 md:px-6">
        <DinarGuilloche className="ajn-dinar-guilloche" />
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold md:text-[1.75rem]">الحسابات</h1>
            <p className="ajn-dinar-band-sub mt-0.5 text-sm">الدفاتر والسندات والذمم وإقفال الفترات</p>
          </div>
          {tab === "overview" && <nav aria-label="الأقسام المالية المرتبطة" className="flex flex-wrap gap-x-4 gap-y-1 text-sm font-semibold">
            {related.filter((item) => item.allowed).map((item) => <Link key={item.href} href={item.href} className="ajn-dinar-band-link">{item.label}</Link>)}
          </nav>}
        </div>
        <div role="tablist" aria-label="أقسام الحسابات" className="ajn-dinar-groups mt-4 flex gap-1">
          {TAB_GROUPS.map((item) => <button key={item.id} type="button" role="tab" aria-selected={item.id === group.id} className="ajn-dinar-group" onClick={() => setTab(lastInGroup[item.id] ?? item.tabs[0].id)}>{item.label}</button>)}
        </div>
      </header>
      <div className="ajn-dinar-subnav px-2 md:px-4">
        <div role="tablist" aria-label={group.label} className="flex gap-0.5 overflow-x-auto">
          {group.tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={item.id === tab} className="ajn-dinar-subtab" onClick={() => setTab(item.id)}>{item.label}</button>)}
        </div>
      </div>

      <div className="min-w-0 space-y-4 p-3 md:p-6">
        {book && <AccountingBooksPanel view={book.id} onNavigate={setTab} canManageChart={canManage} printedBy={me.fullName || me.username} />}
        {tab === "aging"      && <CustomerReceivableAging />}
        {tab === "receipts"   && <ReceiptsTab />}
        {tab === "payments"   && <PaymentsTab />}
        {tab === "expenses"   && <ExpensesTab />}
        {tab === "categories" && <CategoriesTab />}
        {tab === "statement"  && <StatementTab />}
        {tab === "receivables" && <ReceivablesTab />}
        {tab === "pnl"        && <PnLTab />}
        {tab === "periods"    && <AccountingPeriodPanel canManage={canManage} />}
      </div>
    </div>
  );
}

// ───── Receipts ─────
function ReceiptsTab() {
  const { print } = usePrint();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<null | {
    date: string; amount: string; payerName: string; customerPhone: string; reference: string;
    customerId: number | null; accountType: VoucherAccount["type"] | null; accountId: number | null;
    accountNumber: string | null; accountBalance: number; method: string; notes: string;
    allocations: ReceiptAllocation[]; saveRemainderAsCredit: boolean;
  }>(null);
  const [reconciliationOpen, setReconciliationOpen] = useState(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "receipt-vouchers", deferredSearch],
    queryFn: () => adminFetch<ReceiptVoucher[]>(`/admin/receipt-vouchers${deferredSearch ? `?search=${encodeURIComponent(deferredSearch)}` : ""}`),
  });
  const create = useMutation({
    mutationFn: (b: any) => adminFetch<ReceiptVoucher>("/admin/receipt-vouchers", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: (row) => {
      qc.invalidateQueries({ queryKey: ["admin", "receipt-vouchers"] });
      setEditing(null);
      printReceipt(print, row);
    },
    onError: (err: any) => toast({ title: "تعذر حفظ سند القبض", description: apiErrorMessage(err, "تعذر حفظ سند القبض"), variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/receipt-vouchers/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "receipt-vouchers"] }),
  });
  const reconciliation = useQuery({ queryKey: ["admin", "receipt-vouchers-reconciliation"], queryFn: () => adminFetch<ReceiptReconciliationRow[]>("/admin/receipt-vouchers/reconciliation"), enabled: reconciliationOpen });
  const linkOldReceipt = useMutation({
    mutationFn: (row: ReceiptReconciliationRow) => adminFetch("/admin/receipt-vouchers/reconciliation", { method: "POST", body: JSON.stringify({ voucherId: row.voucherId, customerId: row.customerId, koshaBookingId: row.possibleBooking?.id }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "receipt-vouchers-reconciliation"] }); qc.invalidateQueries({ queryKey: ["admin", "receipt-vouchers"] }); toast({ title: "تم ربط السند" }); },
    onError: (error) => toast({ title: "تعذر ربط السند", description: apiErrorMessage(error, "تعذر ربط السند"), variant: "destructive" }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground">إجمالي السندات: {data?.length ?? 0}</p>
        <div className="flex gap-2"><Button variant="outline" onClick={() => setReconciliationOpen(true)}>مراجعة السندات القديمة</Button><Button onClick={() => setEditing({ date: todayStr(), amount: "", payerName: "", customerPhone: "", customerId: null, accountType: null, accountId: null, accountNumber: null, accountBalance: 0, reference: "", method: "cash", notes: "", allocations: [], saveRemainderAsCredit: true })}>
          <Plus className="w-4 h-4 ml-1" />سند قبض جديد
        </Button></div>
      </div>
      <VoucherListSearch value={search} onChange={setSearch} />

      {isLoading ? <Skeletons />
      : !data || data.length === 0 ? <EmptyState message="لا توجد سندات قبض بعد" />
      : (
        <DataTable
          columns={["الرقم", "التاريخ", "المبلغ", "الواصل من", "طريقة الدفع", "الموظف", ""]}
          rows={data.map(r => [
            <code className="text-primary text-xs">{r.voucherNo}</code>,
            r.date,
            <strong>{formatCurrency(r.amount)}</strong>,
            <div><div>{r.payerName}</div>{r.customerPhone && <div className="text-xs text-muted-foreground">{formatIraqiPhone(r.customerPhone)}</div>}</div>,
            methodLabel(r.method),
            r.createdByName || "—",
            <div className="flex gap-1 justify-end">
              <Button variant="ghost" onClick={() => printReceipt(print, r)} className="p-1.5 hover:bg-background/50 rounded text-muted-foreground hover:text-primary" title="طباعة"><Printer className="w-4 h-4" /></Button>
              <Button variant="ghost" onClick={() => { if (confirm("حذف السند؟")) del.mutate(r.id); }} className="p-1.5 hover:bg-background/50 rounded text-destructive" title="حذف"><Trash2 className="w-4 h-4" /></Button>
            </div>,
          ])}
          footer={<TableTotalsFooter rows={data} allRows={data} labelColSpan={2} cells={[
            { key: "amount", label: "إجمالي المقبوض", value: (voucher) => Number(voucher.amount ?? 0), format: formatCurrency },
            { key: "payer", label: "" }, { key: "method", label: "" }, { key: "employee", label: "" }, { key: "actions", label: "" },
          ]} />}
        />
      )}

      {editing && (
        <Modal title="سند قبض جديد" onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-3">
            <VoucherCustomerPicker
              selectedId={editing.customerId}
              includeSuppliers
              selectedAccount={editing.accountType && editing.accountId ? {
                id: editing.accountId,
                type: editing.accountType,
                customerId: editing.customerId,
                name: editing.payerName,
                phone: editing.customerPhone,
                accountNumber: editing.accountNumber,
                currentBalance: editing.accountBalance,
              } : null}
              onSelect={(account) => setEditing({
                ...editing,
                customerId: account.customerId ?? (account.type === "customer" ? account.id : null),
                accountType: account.type,
                accountId: account.id,
                accountNumber: account.accountNumber,
                accountBalance: account.currentBalance,
                payerName: account.name,
                customerPhone: formatIraqiPhoneInput(account.phone),
                allocations: [],
              })}
              onClear={() => setEditing({ ...editing, customerId: null, accountType: null, accountId: null, accountNumber: null, accountBalance: 0, allocations: [] })}
            />
            <ReceiptAllocationPanel customerId={editing.customerId} accountType={editing.accountType} accountId={editing.accountId} receivedAmount={editing.amount} allocations={editing.allocations} saveRemainderAsCredit={editing.saveRemainderAsCredit} onChange={(next) => setEditing({ ...editing, ...next })} />
            <Field label="التاريخ"><DateField type="date" value={editing.date} onChange={e => setEditing({ ...editing, date: e.target.value })} className={inputCls} /></Field>
            <Field label="المبلغ (د.ع)"><input type="number" value={editing.amount} onChange={e => setEditing({ ...editing, amount: e.target.value })} className={inputCls} /></Field>
            <Field label="الواصل من"><input value={editing.payerName} onChange={e => setEditing({ ...editing, payerName: e.target.value })} className={inputCls} /></Field>
            <Field label="هاتف الزبون (لربط كشف الحساب)"><input value={editing.customerPhone} onChange={e => setEditing({ ...editing, customerId: null, accountType: null, accountId: null, accountNumber: null, accountBalance: 0, customerPhone: formatIraqiPhoneInput(e.target.value) })} className={inputCls} placeholder="07XXXXXXXXX" /></Field>
            <Field label="طريقة الدفع">
              <select value={editing.method} onChange={e => setEditing({ ...editing, method: e.target.value })} className={inputCls}>
                {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="المرجع (رقم طلب/حجز)"><input value={editing.reference} onChange={e => setEditing({ ...editing, reference: e.target.value })} className={inputCls} placeholder="AJN-…" /></Field>
            <Field label="ملاحظات" className="col-span-2"><textarea value={editing.notes} onChange={e => setEditing({ ...editing, notes: e.target.value })} className={`${inputCls} min-h-20`} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setEditing(null)}>إلغاء</Button>
            <Button disabled={create.isPending || !editing.amount || !editing.accountType || !editing.accountId}
              onClick={() => create.mutate({
                date: editing.date,
                amount: editing.amount,
                payerName: editing.payerName,
                customerId: editing.customerId,
                accountType: editing.accountType,
                accountId: editing.accountId,
                customerPhone: editing.customerPhone ? normalizeIraqiPhone(editing.customerPhone) ?? editing.customerPhone : undefined,
                allocations: editing.allocations.map((allocation) => ({ ...allocation, amount: Number(allocation.amount || 0) })),
                saveRemainderAsCredit: editing.saveRemainderAsCredit,
                reference: editing.reference || undefined,
                method: editing.method,
                notes: editing.notes || undefined,
              })}>{create.isPending ? "جارٍ الحفظ…" : "حفظ وطباعة"}</Button>
          </div>
        </Modal>
      )}
      {reconciliationOpen && <Modal title="مراجعة وربط سندات القبض القديمة" onClose={() => setReconciliationOpen(false)}><div className="space-y-3"><p className="text-xs text-muted-foreground">لا ينشئ الربط حركة صندوق أو قيداً جديداً.</p><div className="max-h-[60vh] overflow-auto rounded-lg border border-border/30"><table className="w-full min-w-[700px] text-xs"><thead><tr className="border-b text-right text-muted-foreground"><th className="p-2">السند</th><th className="p-2">العميل</th><th className="p-2">المبلغ</th><th className="p-2">الربط الحالي</th><th className="p-2">المقترح</th><th className="p-2"></th></tr></thead><tbody>{reconciliation.isLoading ? <tr><td className="p-3" colSpan={6}>جارٍ التحميل…</td></tr> : reconciliation.data?.map((row) => <tr key={row.voucherId} className="border-b border-border/20"><td className="p-2 font-mono">{row.voucherNo}</td><td className="p-2">{row.customer}</td><td className="p-2">{formatCurrency(row.amount)}</td><td className="p-2">{row.currentLink}</td><td className="p-2">{row.possibleBooking?.number ?? "—"}</td><td className="p-2">{row.customerId && row.possibleBooking && row.status !== "linked" ? <Button size="sm" disabled={linkOldReceipt.isPending} onClick={() => linkOldReceipt.mutate(row)}>ربط</Button> : null}</td></tr>)}</tbody></table></div></div></Modal>}
    </div>
  );
}

// ───── Payments ─────
function PaymentsTab() {
  const { print } = usePrint();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<null | {
    date: string; amount: string; payeeName: string; customerPhone: string; customerId: number | null; reference: string; method: string; notes: string;
  }>(null);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());

  const { data, isLoading } = useQuery({
    queryKey: ["admin", "payment-vouchers", deferredSearch],
    queryFn: () => adminFetch<PaymentVoucher[]>(`/admin/payment-vouchers${deferredSearch ? `?search=${encodeURIComponent(deferredSearch)}` : ""}`),
  });
  const create = useMutation({
    mutationFn: (b: any) => adminFetch<PaymentVoucher>("/admin/payment-vouchers", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: (row) => {
      qc.invalidateQueries({ queryKey: ["admin", "payment-vouchers"] });
      setEditing(null);
      printPayment(print, row);
    },
    onError: (err: any) => toast({ title: "تعذر حفظ سند الصرف", description: apiErrorMessage(err, "تعذر حفظ سند الصرف"), variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/payment-vouchers/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "payment-vouchers"] }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground">إجمالي السندات: {data?.length ?? 0}</p>
        <Button onClick={() => setEditing({ date: todayStr(), amount: "", payeeName: "", customerPhone: "", customerId: null, reference: "", method: "cash", notes: "" })}>
          <Plus className="w-4 h-4 ml-1" />سند صرف جديد
        </Button>
      </div>
      <VoucherListSearch value={search} onChange={setSearch} />

      {isLoading ? <Skeletons />
      : !data || data.length === 0 ? <EmptyState message="لا توجد سندات صرف بعد" />
      : (
        <DataTable
          columns={["الرقم", "التاريخ", "المبلغ", "صُرف إلى", "طريقة الدفع", "الموظف", ""]}
          rows={data.map(r => [
            <code className="text-primary text-xs">{r.voucherNo}</code>,
            r.date,
            <strong>{formatCurrency(r.amount)}</strong>,
            <div><div>{r.payeeName}</div>{r.customerPhone && <div className="text-xs text-muted-foreground">{formatIraqiPhone(r.customerPhone)}</div>}</div>,
            methodLabel(r.method),
            r.createdByName || "—",
            <div className="flex gap-1 justify-end">
              <Button variant="ghost" onClick={() => printPayment(print, r)} className="p-1.5 hover:bg-background/50 rounded text-muted-foreground hover:text-primary"><Printer className="w-4 h-4" /></Button>
              <Button variant="ghost" onClick={() => { if (confirm("حذف السند؟")) del.mutate(r.id); }} className="p-1.5 hover:bg-background/50 rounded text-destructive"><Trash2 className="w-4 h-4" /></Button>
            </div>,
          ])}
          footer={<TableTotalsFooter rows={data} allRows={data} labelColSpan={2} cells={[
            { key: "amount", label: "إجمالي المصروف", value: (voucher) => Number(voucher.amount ?? 0), format: formatCurrency },
            { key: "payee", label: "" }, { key: "method", label: "" }, { key: "employee", label: "" }, { key: "actions", label: "" },
          ]} />}
        />
      )}

      {editing && (
        <Modal title="سند صرف جديد" onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-3">
            <VoucherCustomerPicker
              selectedId={editing.customerId}
              onSelect={(customer) => setEditing({ ...editing, customerId: customer.id, payeeName: customer.name, customerPhone: formatIraqiPhoneInput(customer.phone) })}
              onClear={() => setEditing({ ...editing, customerId: null })}
            />
            <Field label="التاريخ"><DateField type="date" value={editing.date} onChange={e => setEditing({ ...editing, date: e.target.value })} className={inputCls} /></Field>
            <Field label="المبلغ (د.ع)"><input type="number" value={editing.amount} onChange={e => setEditing({ ...editing, amount: e.target.value })} className={inputCls} /></Field>
            <Field label="صُرف إلى"><input value={editing.payeeName} onChange={e => setEditing({ ...editing, payeeName: e.target.value })} className={inputCls} /></Field>
            <Field label="هاتف العميل"><input value={editing.customerPhone} onChange={e => setEditing({ ...editing, customerId: null, customerPhone: formatIraqiPhoneInput(e.target.value) })} className={inputCls} placeholder="07XXXXXXXXX" /></Field>
            <Field label="طريقة الدفع">
              <select value={editing.method} onChange={e => setEditing({ ...editing, method: e.target.value })} className={inputCls}>
                {METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
              </select>
            </Field>
            <Field label="المرجع"><input value={editing.reference} onChange={e => setEditing({ ...editing, reference: e.target.value })} className={inputCls} /></Field>
            <Field label="ملاحظات" className="col-span-2"><textarea value={editing.notes} onChange={e => setEditing({ ...editing, notes: e.target.value })} className={`${inputCls} min-h-20`} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setEditing(null)}>إلغاء</Button>
            <Button disabled={create.isPending || !editing.amount}
              onClick={() => create.mutate({
                date: editing.date,
                amount: editing.amount,
                payeeName: editing.payeeName,
                customerId: editing.customerId,
                customerPhone: editing.customerPhone ? normalizeIraqiPhone(editing.customerPhone) ?? editing.customerPhone : undefined,
                reference: editing.reference || undefined,
                method: editing.method,
                notes: editing.notes || undefined,
              })}>{create.isPending ? "جارٍ الحفظ…" : "حفظ وطباعة"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───── Expenses ─────
function ExpensesTab() {
  const { print } = usePrint();
  const qc = useQueryClient();
  const { toast } = useToast();
  const cats = useQuery({
    queryKey: ["admin", "expense-categories"],
    queryFn: () => adminFetch<Category[]>("/admin/expense-categories"),
  });
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "expenses"],
    queryFn: () => adminFetch<Expense[]>("/admin/expenses"),
  });
  const [editing, setEditing] = useState<null | { date: string; amount: string; categoryId: string; notes: string }>(null);
  const create = useMutation({
    mutationFn: (b: any) => adminFetch("/admin/expenses", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "expenses"] }); setEditing(null); },
    onError: (err: any) => toast({ title: "تعذر حفظ المصروف", description: err?.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/expenses/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "expenses"] }),
  });

  const total = useMemo(() => (data ?? []).reduce((s, e) => s + parseFloat(e.amount), 0), [data]);

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground">إجمالي المصاريف المعروضة: <strong className="text-foreground">{formatCurrency(total)}</strong></p>
        <Button onClick={() => setEditing({ date: todayStr(), amount: "", categoryId: "", notes: "" })}>
          <Plus className="w-4 h-4 ml-1" />مصروف جديد
        </Button>
      </div>

      {isLoading ? <Skeletons />
      : !data || data.length === 0 ? <EmptyState message="لا توجد مصاريف بعد" />
      : (
        <DataTable
          columns={["التاريخ", "النوع", "المبلغ", "ملاحظات", "الموظف", ""]}
          rows={data.map(e => [
            e.date,
            e.categoryName || "—",
            <strong>{formatCurrency(e.amount)}</strong>,
            <span className="text-muted-foreground text-xs">{e.notes ?? ""}</span>,
            e.createdByName || "—",
            <div className="flex gap-1 justify-end">
              <Button variant="ghost" onClick={() => printExpense(print, e)} className="p-1.5 hover:bg-background/50 rounded text-muted-foreground hover:text-primary" title="طباعة"><Printer className="w-4 h-4" /></Button>
              <Button variant="ghost" onClick={() => { if (confirm("حذف المصروف؟")) del.mutate(e.id); }} className="p-1.5 hover:bg-background/50 rounded text-destructive"><Trash2 className="w-4 h-4" /></Button>
            </div>,
          ])}
          footer={<TableTotalsFooter rows={data} allRows={data} labelColSpan={2} cells={[
            { key: "amount", label: "إجمالي المصاريف", value: (expense) => Number(expense.amount ?? 0), format: formatCurrency },
            { key: "notes", label: "" }, { key: "employee", label: "" }, { key: "actions", label: "" },
          ]} />}
        />
      )}

      {editing && (
        <Modal title="مصروف جديد" onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="التاريخ"><DateField type="date" value={editing.date} onChange={e => setEditing({ ...editing, date: e.target.value })} className={inputCls} /></Field>
            <Field label="المبلغ (د.ع)"><input type="number" value={editing.amount} onChange={e => setEditing({ ...editing, amount: e.target.value })} className={inputCls} /></Field>
            <Field label="النوع" className="col-span-2">
              <select value={editing.categoryId} onChange={e => setEditing({ ...editing, categoryId: e.target.value })} className={inputCls}>
                <option value="">— اختر —</option>
                {(cats.data ?? []).filter(c => c.isActive === 1).map(c => <option key={c.id} value={c.id}>{c.nameAr}</option>)}
              </select>
            </Field>
            <Field label="ملاحظات" className="col-span-2"><textarea value={editing.notes} onChange={e => setEditing({ ...editing, notes: e.target.value })} className={`${inputCls} min-h-20`} /></Field>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setEditing(null)}>إلغاء</Button>
            <Button disabled={create.isPending || !editing.amount}
              onClick={() => create.mutate({
                date: editing.date,
                amount: editing.amount,
                categoryId: editing.categoryId ? parseInt(editing.categoryId) : undefined,
                notes: editing.notes || undefined,
              })}>{create.isPending ? "جارٍ الحفظ…" : "حفظ"}</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───── Categories ─────
function CategoriesTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "expense-categories"],
    queryFn: () => adminFetch<Category[]>("/admin/expense-categories"),
  });
  const [editing, setEditing] = useState<null | { id?: number; name: string; nameAr: string; isActive: boolean }>(null);
  const save = useMutation({
    mutationFn: (b: any) => b.id
      ? adminFetch(`/admin/expense-categories/${b.id}`, { method: "PATCH", body: JSON.stringify(b) })
      : adminFetch("/admin/expense-categories", { method: "POST", body: JSON.stringify(b) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "expense-categories"] }); setEditing(null); },
    onError: (err: any) => toast({ title: "تعذر حفظ نوع المصروف", description: err?.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/expense-categories/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "expense-categories"] }),
  });

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <p className="text-sm text-muted-foreground">أنواع المصاريف المتاحة عند تسجيل مصروف جديد</p>
        <Button onClick={() => setEditing({ name: "", nameAr: "", isActive: true })}>
          <Plus className="w-4 h-4 ml-1" />نوع جديد
        </Button>
      </div>

      {isLoading ? <Skeletons />
      : !data || data.length === 0 ? <EmptyState message="لا توجد أنواع بعد" />
      : (
        <DataTable
          columns={["الاسم بالعربي", "الاسم بالإنجليزي", "الحالة", ""]}
          rows={data.map(c => [
            c.nameAr,
            <span className="text-muted-foreground text-xs">{c.name}</span>,
            c.isActive === 1
              ? <span className="text-status-success text-xs">مفعّل</span>
              : <span className="text-muted-foreground text-xs">معطّل</span>,
            <div className="flex gap-1 justify-end">
              <Button variant="ghost" onClick={() => setEditing({ id: c.id, name: c.name, nameAr: c.nameAr, isActive: c.isActive === 1 })} className="px-2 py-1 text-xs hover:bg-background/50 rounded text-muted-foreground hover:text-primary">تعديل</Button>
              <Button variant="ghost" onClick={() => { if (confirm("حذف النوع؟")) del.mutate(c.id); }} className="p-1.5 hover:bg-background/50 rounded text-destructive"><Trash2 className="w-4 h-4" /></Button>
            </div>,
          ])}
        />
      )}

      {editing && (
        <Modal title={editing.id ? "تعديل نوع مصروف" : "نوع مصروف جديد"} onClose={() => setEditing(null)}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="الاسم بالعربي"><input value={editing.nameAr} onChange={e => setEditing({ ...editing, nameAr: e.target.value })} className={inputCls} /></Field>
            <Field label="الاسم بالإنجليزي"><input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} className={inputCls} /></Field>
            <Field label="الحالة" className="col-span-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={editing.isActive} onChange={e => setEditing({ ...editing, isActive: e.target.checked })} /> مفعّل
              </label>
            </Field>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button variant="outline" onClick={() => setEditing(null)}>إلغاء</Button>
            <Button disabled={save.isPending} onClick={() => save.mutate(editing)}>
              {save.isPending ? "جارٍ الحفظ…" : "حفظ"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ───── Statement ─────
type StatementEntry = {
  date: string; kind: "order" | "booking" | "receipt" | "invoice" | "invoice_payment" | "payment_reversal";
  /** Arabic line type from the server (دفعة، سند قبض، قسط…). */
  type?: string;
  ref: string;
  /** The receivable this line belongs to (a payment's own ref is its voucher/transaction number). */
  documentRef?: string | null;
  description: string; debit: number; credit: number; balance: number;
  href?: string | null;
};
type StatementData = {
  customer: { id: number | null; name: string; phone: string };
  entries: StatementEntry[];
  transactions: Array<{
    reference: string;
    date: string;
    serviceType: string;
    total: number;
    paid: number;
    remaining: number;
    paymentHistory?: Array<{ date: string; amount: number; reference?: string }>;
    href?: string | null;
  }>;
  /** balance = Σ remaining (the receipt voucher's «إجمالي المتبقي»); netBalance = balance − customerCredit. */
  totals: { totalCharges: number; totalPayments: number; balance: number; netBalance?: number; customerCredit?: number };
};

type CustomerLite = { id: number; name: string; phone: string };

type CustomerAccountDetail = CustomerLite & {
  summary: {
    productOrders: number;
    serviceOrders: number;
    invoices: number;
    totalSpent: number;
    totalPaid?: number;
    remainingTotal: number;
    openInvoices?: number;
    documentCount?: number;
  };
  orders: Array<{ id: number; trackingCode: string; total: number; remainingAmount: number; createdAt: string }>;
  serviceOrders: Array<{ id: number; trackingCode: string; total: number; remainingAmount: number; createdAt: string }>;
  invoices: Array<{ id: number; invoiceNo: string; total: number; remainingAmount: number; createdAt: string }>;
};

function VoucherListSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative max-w-md">
      <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="بحث باسم العميل أو رقم الهاتف"
        className={`${inputCls} pr-10`}
      />
    </div>
  );
}

function ReceiptAllocationPanel({ customerId, accountType, accountId, receivedAmount, allocations, saveRemainderAsCredit, onChange }: {
  customerId: number | null; accountType: VoucherAccount["type"] | null; accountId: number | null;
  receivedAmount: string; allocations: ReceiptAllocation[]; saveRemainderAsCredit: boolean;
  onChange: (next: { allocations: ReceiptAllocation[]; saveRemainderAsCredit: boolean }) => void;
}) {
  const accountKey = accountType && accountId ? `${accountType}:${accountId}` : customerId ? `customer:${customerId}` : null;
  const records = useQuery({
    queryKey: ["admin", "receipt-voucher-open-records", accountKey],
    queryFn: () => {
      const params = accountType === "supplier"
        ? `accountType=supplier&accountId=${accountId}`
        : `customerId=${customerId ?? accountId}`;
      return adminFetch<ReceiptOpenRecordsResponse>(`/admin/receipt-vouchers/open-records?${params}`);
    },
    enabled: !!accountKey,
  });
  const received = Number(receivedAmount || 0) || 0;
  const allocated = allocations.reduce((sum, allocation) => sum + (Number(allocation.amount || 0) || 0), 0);
  const remainder = Math.max(0, received - allocated);
  const update = (source: ReceiptOpenRecord, amount: string) => {
    const value = Math.max(0, Math.min(Number(amount || 0) || 0, source.remaining));
    const rest = allocations.filter((allocation) => !(allocation.sourceType === source.source_type && allocation.sourceId === source.source_id));
    onChange({ allocations: value > 0 ? [...rest, { sourceType: source.source_type, sourceId: source.source_id, amount: String(value) }] : rest, saveRemainderAsCredit });
  };
  const label: Record<ReceiptAllocation["sourceType"], string> = { kosha_booking: "حجز كوشة", sales_invoice: "فاتورة", order: "طلب متجر", service_order: "طلب خدمة", graduation_order: "طلب تخرج", photography_order: "طلب تصوير", rental_order: "طلب تأجير", research_order: "طلب بحث" };
  if (!accountKey) return null;
  return <div className="col-span-2 space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><div><div className="text-sm font-semibold">تطبيق سند القبض</div><div className="text-xs text-muted-foreground">وزّع المبلغ على سجل واحد أو عدة سجلات. لا يتم ترحيل التوزيع قبل الاعتماد.</div></div></div>
    {records.data && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><MiniAccountStat label="إجمالي الذمم" value={formatCurrency(records.data.summary.totalOutstanding)} /><MiniAccountStat label="ذمم الكوشات" value={formatCurrency(records.data.summary.totalKoshaOutstanding)} /><MiniAccountStat label="ذمم المتجر" value={formatCurrency(records.data.summary.totalStoreOutstanding)} /><MiniAccountStat label="رصيد العميل" value={formatCurrency(records.data.summary.availableCustomerCredit)} /></div>}
    {records.isError ? <p role="alert" className="text-xs text-destructive">{apiErrorMessage(records.error, "تعذّر تحميل ذمم الحساب.")}</p> : records.isLoading ? <div className="text-xs text-muted-foreground">جارٍ تحميل السجلات غير المسددة…</div> : records.data?.records.length ? <div className="max-h-64 overflow-auto rounded-lg border border-border/30 bg-card"><table className="w-full min-w-[720px] text-xs"><thead><tr className="border-b text-right text-muted-foreground"><th className="p-2">المصدر</th><th className="p-2">الرقم</th><th className="p-2">الإجمالي</th><th className="p-2">المدفوع</th><th className="p-2">المتبقي</th><th className="p-2">التوزيع</th></tr></thead><tbody>{records.data.records.map((record) => { const allocation = allocations.find((item) => item.sourceType === record.source_type && item.sourceId === record.source_id); return <tr key={`${record.source_type}-${record.source_id}`} className="border-b border-border/20"><td className="p-2">{label[record.source_type]}</td><td className="p-2 font-medium">{record.reference}</td><td className="p-2">{formatCurrency(record.total)}</td><td className="p-2">{formatCurrency(record.paid)}</td><td className="p-2 font-bold">{formatCurrency(record.remaining)}</td><td className="p-2"><input type="number" min="0" max={record.remaining} value={allocation?.amount ?? ""} onChange={(event) => update(record, event.target.value)} className="w-28 rounded border border-border/40 bg-background px-2 py-1" /></td></tr>; })}</tbody></table></div> : <div className="text-xs text-muted-foreground">لا توجد ذمم مفتوحة لهذا الحساب.</div>}
    <label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={saveRemainderAsCredit} onChange={(event) => onChange({ allocations, saveRemainderAsCredit: event.target.checked })} />حفظ المتبقي ({formatCurrency(remainder)}) كرصيد غير مخصص للعميل</label>
    {allocated > received && <div className="text-xs text-destructive">التوزيع أكبر من المبلغ المستلم.</div>}
    {allocations.length === 1 && records.data?.records.find((record) => record.source_type === allocations[0].sourceType && record.source_id === allocations[0].sourceId) && <div className="text-xs text-muted-foreground">بعد التوزيع: {formatCurrency(Math.max(0, (records.data.records.find((record) => record.source_type === allocations[0].sourceType && record.source_id === allocations[0].sourceId)?.remaining ?? 0) - Number(allocations[0].amount || 0)))}</div>}
  </div>;
}

function VoucherCustomerPicker({
  selectedId,
  selectedAccount = null,
  includeSuppliers = false,
  onSelect,
  onClear,
}: {
  selectedId: number | null;
  selectedAccount?: VoucherAccount | null;
  includeSuppliers?: boolean;
  onSelect: (customer: VoucherAccount) => void;
  onClear: () => void;
}) {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const accounts = useQuery({
    queryKey: ["admin", "voucher-accounts", includeSuppliers, deferredSearch],
    queryFn: async () => {
      if (includeSuppliers)
        return adminFetch<VoucherAccount[]>(`/admin/receipt-vouchers/accounts?search=${encodeURIComponent(deferredSearch)}`);
      const customers = await adminFetch<CustomerLite[]>(`/admin/customers?search=${encodeURIComponent(deferredSearch)}`);
      return customers.map((customer): VoucherAccount => ({
        ...customer,
        type: "customer",
        customerId: customer.id,
        accountNumber: `CUS-${String(customer.id).padStart(6, "0")}`,
        currentBalance: 0,
      }));
    },
    enabled: deferredSearch.length > 0,
    staleTime: 30_000,
  });
  const selectedCustomerId = selectedAccount?.type === "customer" ? selectedAccount.id : selectedId;
  const hasSelection = !!selectedAccount || !!selectedId;
  const detail = useQuery({
    queryKey: ["admin", "voucher-customer-account", selectedCustomerId],
    queryFn: () => adminFetch<CustomerAccountDetail>(`/admin/customers/${selectedCustomerId}`),
    enabled: !!selectedCustomerId,
    staleTime: 30_000,
  });
  const recent = useMemo(() => {
    if (!detail.data) return [];
    return [
      ...detail.data.orders.map((row) => ({ code: row.trackingCode, kind: "طلب متجر", total: row.total, date: row.createdAt })),
      ...detail.data.serviceOrders.map((row) => ({ code: shortBookingNumber("service", row.id, row.trackingCode) || row.trackingCode, kind: "حجز خدمة", total: row.total, date: row.createdAt })),
      ...detail.data.invoices.map((row) => ({ code: row.invoiceNo, kind: "فاتورة", total: row.total, date: row.createdAt })),
    ].sort((left, right) => right.date.localeCompare(left.date)).slice(0, 5);
  }, [detail.data]);

  const summary = detail.data?.summary;
  const totalPaid = summary ? (summary.totalPaid ?? Math.max(summary.totalSpent - summary.remainingTotal, 0)) : 0;
  const linkedCount = summary ? summary.documentCount ?? summary.productOrders + summary.serviceOrders + summary.invoices : 0;

  return (
    <div className="col-span-2 rounded-xl border border-border/30 bg-background/35 p-3 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-foreground">{includeSuppliers ? "بحث بحساب العميل أو المورد" : "بحث باسم العميل"}</div>
          <div className="text-xs text-muted-foreground">{includeSuppliers ? "الاسم، الهاتف، رقم الفاتورة أو رقم الحساب" : "ابحث بالاسم أو الهاتف بصيغة 077 أو 964 أو +964"}</div>
        </div>
        {hasSelection && <Button variant="ghost" type="button" onClick={onClear} className="text-xs text-destructive hover:underline">إزالة الربط</Button>}
      </div>
      <div className="relative">
        <Search className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={includeSuppliers ? "اسم أو هاتف أو فاتورة أو حساب" : "اسم العميل أو رقم الهاتف"} className={`${inputCls} pr-10`} />
      </div>
      {deferredSearch && !hasSelection && (
        <div className="max-h-44 overflow-y-auto rounded-lg border border-border/30 divide-y divide-border/20">
          {accounts.isLoading ? <div className="p-3 text-xs text-muted-foreground">جارٍ البحث…</div>
          : !accounts.data?.length ? <div className="p-3 text-xs text-muted-foreground">لا يوجد حساب مطابق</div>
          : accounts.data.slice(0, 20).map((account) => (
            <Button variant="ghost"
              key={`${account.type}-${account.id}`}
              type="button"
              onClick={() => { onSelect(account); setSearch(""); }}
              className="flex w-full items-center justify-between gap-3 p-3 text-right hover:bg-primary/5"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{account.name || "بدون اسم"}</span>
                <span className="block text-[11px] text-muted-foreground">{account.type === "supplier" ? "مورد" : "عميل"} · {account.accountNumber ?? "—"} · {formatCurrency(account.currentBalance)}</span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground" dir="ltr">{account.phone ? formatIraqiPhone(account.phone) : "—"}</span>
            </Button>
          ))}
        </div>
      )}
      {selectedAccount?.type === "supplier" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <strong className="text-primary">{selectedAccount.name || "بدون اسم"}</strong>
            <span className="text-muted-foreground">مورد</span>
            <span className="text-muted-foreground" dir="ltr">{selectedAccount.phone ? formatIraqiPhone(selectedAccount.phone) : "—"}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <MiniAccountStat label="رقم الحساب" value={selectedAccount.accountNumber ?? "—"} />
            <MiniAccountStat label="الرصيد الحالي" value={formatCurrency(selectedAccount.currentBalance)} />
          </div>
        </div>
      )}
      {selectedCustomerId && detail.isLoading && <div className="text-xs text-muted-foreground">جارٍ تحميل حساب العميل…</div>}
      {selectedCustomerId && detail.data && summary && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <strong className="text-primary">{detail.data.name || "بدون اسم"}</strong>
            <span className="text-muted-foreground">عميل</span>
            <span className="text-muted-foreground" dir="ltr">{formatIraqiPhone(detail.data.phone)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <MiniAccountStat label="الحجوزات والطلبات" value={String(linkedCount)} />
            <MiniAccountStat label="إجمالي الحساب" value={formatCurrency(summary.totalSpent)} />
            <MiniAccountStat label="إجمالي المدفوع" value={formatCurrency(totalPaid)} />
            <MiniAccountStat label="إجمالي المتبقي" value={formatCurrency(summary.remainingTotal)} />
          </div>
          {recent.length > 0 && (
            <div>
              <div className="mb-1.5 text-xs text-muted-foreground">آخر العمليات المرتبطة</div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {recent.map((row) => (
                  <div key={`${row.kind}-${row.code}`} className="flex items-center justify-between gap-2 rounded-lg border border-border/20 px-2.5 py-2 text-xs">
                    <span className="min-w-0 truncate"><span className="text-muted-foreground">{row.kind}</span> · {row.code}</span>
                    <strong className="shrink-0">{formatCurrency(row.total)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function MiniAccountStat({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg border border-border/20 bg-card/70 p-2"><div className="text-[11px] text-muted-foreground">{label}</div><div className="mt-1 text-xs font-bold text-foreground">{value}</div></div>;
}

function StatementTab() {
  const { toast } = useToast();
  const { data: settings } = usePublicSettings();
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selected, setSelected] = useState<CustomerLite | null>(null);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [expandedReferenceKey, setExpandedReferenceKey] = useState<string | null>(null);

  const customers = useQuery({
    queryKey: ["admin", "customers-picker", search],
    queryFn: () => adminFetch<CustomerLite[]>(`/admin/customers${search ? `?search=${encodeURIComponent(search)}` : ""}`),
    enabled: pickerOpen,
  });

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["admin", "statement", selected?.id],
    queryFn: () => adminFetch<StatementData>(`/admin/accounting/statement?customerId=${selected!.id}`),
    enabled: !!selected,
  });

  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);
  const filteredTransactions = useMemo(
    () => invalidDateRange ? [] : filterCustomerStatementTransactions(data?.transactions ?? [], fromDate, toDate),
    [data?.transactions, fromDate, invalidDateRange, toDate],
  );
  const filteredEntries = useMemo(
    () => invalidDateRange ? [] : (data?.entries ?? []).filter((entry) => customerStatementDateInRange(entry.date, fromDate, toDate)),
    [data?.entries, fromDate, invalidDateRange, toDate],
  );
  const expandedEntryIndex = filteredEntries.findIndex((entry) => statementEntryKey(entry) === expandedReferenceKey);
  const expandedEntry = expandedEntryIndex >= 0 ? filteredEntries[expandedEntryIndex] : null;
  const expandedTransaction = expandedEntry
    ? findAccountingReferenceTransaction(expandedEntry.documentRef ?? expandedEntry.ref, data?.transactions ?? [])
    : null;
  const filteredTotals = useMemo(
    () => customerStatementTransactionTotals(filteredTransactions),
    [filteredTransactions],
  );
  const statementTotals = fromDate || toDate
    ? filteredTotals
    : {
        totalCharges: data?.totals.totalCharges ?? 0,
        totalPayments: data?.totals.totalPayments ?? 0,
        outstandingBalance: data?.totals.balance ?? 0,
      };

  function printStatement() {
    if (!data) return;
    try {
      openCustomerStatementPrintWindow({
        companyName: settings?.site_name,
        logoUrl: logoSrc(settings),
        companyAddress: settings?.address,
        companyPhone: settings?.phone,
        companyWebsite: settings?.website,
        customerName: data.customer.name || selected?.name || "—",
        customerPhone: data.customer.phone || selected?.phone,
        periodFrom: fromDate || undefined,
        periodTo: toDate || undefined,
        totalCharges: statementTotals.totalCharges,
        totalPayments: statementTotals.totalPayments,
        outstandingBalance: statementTotals.outstandingBalance,
        customerCredit: fromDate || toDate ? 0 : data.totals.customerCredit ?? 0,
        transactions: filteredTransactions,
      });
    } catch (cause) {
      toast({ title: "تعذر فتح كشف الحساب للطباعة", description: apiErrorMessage(cause), variant: "destructive" });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 items-center">
        <Button variant="outline" onClick={() => setPickerOpen(true)}>
          <Search className="w-4 h-4 ml-1" />
          {selected ? "تغيير الزبون" : "اختر زبون"}
        </Button>
        {selected && (
          <>
            <div className="text-sm text-foreground bg-card rounded-lg border border-border/30 px-3 py-2">
              <strong className="text-primary">{selected.name || "—"}</strong>
              <span className="text-muted-foreground mr-2">{formatIraqiPhone(selected.phone)}</span>
              <Button variant="ghost" onClick={() => setSelected(null)} className="text-destructive text-xs mr-3 hover:underline">إزالة</Button>
            </div>
            {data && <Button type="button" disabled={invalidDateRange} onClick={printStatement} className="mr-auto"><Printer className="ml-1 h-4 w-4" />طباعة</Button>}
          </>
        )}
      </div>

      {selected && (
        <div className="filters grid gap-3 rounded-xl border border-border/30 bg-card/60 p-3 sm:grid-cols-2">
          <Field label="من تاريخ"><DateField type="date" value={fromDate} max={toDate || undefined} onChange={(event) => setFromDate(event.target.value)} className={inputCls} /></Field>
          <Field label="إلى تاريخ"><DateField type="date" value={toDate} min={fromDate || undefined} onChange={(event) => setToDate(event.target.value)} className={inputCls} /></Field>
          <div className={`text-xs sm:col-span-2 ${invalidDateRange ? "text-destructive" : "text-muted-foreground"}`}>
            {invalidDateRange ? "يجب أن يكون تاريخ البداية قبل تاريخ النهاية." : fromDate || toDate ? `الفترة: من ${(fromDate || "بداية السجل").replaceAll("-", "/")} إلى ${(toDate || "نهاية السجل").replaceAll("-", "/")}` : "الفترة: كامل سجل الحساب"}
          </div>
        </div>
      )}

      {pickerOpen && (
        <Modal title="اختر زبون" onClose={() => setPickerOpen(false)}>
          <div className="relative mb-3">
            <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input autoFocus value={search} onChange={e => setSearch(formatIraqiPhoneInput(e.target.value) || e.target.value)}
              placeholder="ابحث بالاسم أو الهاتف..."
              className={`${inputCls} pr-10`} />
          </div>
          <div className="max-h-96 overflow-y-auto divide-y divide-border/20 rounded-lg border border-border/30">
            {customers.isLoading ? <div className="p-4 text-sm text-muted-foreground">جارٍ التحميل…</div>
            : !customers.data || customers.data.length === 0 ? <div className="p-4 text-sm text-muted-foreground text-center">لا توجد نتائج</div>
            : customers.data.map(c => (
              <Button variant="ghost" key={c.id} onClick={() => { setSelected({ id: c.id, name: c.name, phone: c.phone }); setPickerOpen(false); }}
                className="w-full text-right p-3 hover:bg-background/50 flex justify-between items-center">
                <span className="text-foreground">{c.name || "—"}</span>
                <span className="text-xs text-muted-foreground">{formatIraqiPhone(c.phone)}</span>
              </Button>
            ))}
          </div>
        </Modal>
      )}

      {!selected ? <EmptyState message="اختر زبون لعرض كشف الحساب" />
      : isLoading ? <Skeletons />
      : isError ? <div className="text-sm text-destructive">{(error as Error)?.message ?? "خطأ"}</div>
      : data && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <StatCard label="الزبون" value={data.customer.name} />
            <StatCard label="عدد الفواتير" value={String(filteredTransactions.length)} />
            <StatCard label="إجمالي المستحق" value={formatCurrency(statementTotals.totalCharges)} />
            <StatCard label="إجمالي المدفوع" value={formatCurrency(statementTotals.totalPayments)} />
            <StatCard label="إجمالي المتبقي" value={formatCurrency(statementTotals.outstandingBalance)}
              accent={statementTotals.outstandingBalance > 0 ? "text-status-warning" : "text-status-success"} />
          </div>
          {/* Receipt money kept as credit can settle these open records (manager only; hidden without access). */}
          <CustomerCreditDistribution customerId={selected.id} customerName={data.customer.name || selected.name} />
          {!fromDate && !toDate && (data.totals.customerCredit ?? 0) > 0 && (
            <p className="rounded-lg border border-status-success/30 bg-status-success/5 px-3 py-2 text-xs text-muted-foreground">
              للعميل رصيد دائن <strong className="text-status-success tabular-nums">{formatCurrency(data.totals.customerCredit ?? 0)}</strong> (مرتجعات أو سندات قبض غير مخصصة)،
              لذلك الرصيد الجاري بآخر الجدول = إجمالي المتبقي − رصيد العميل = <strong className="text-foreground tabular-nums">{formatCurrency(data.totals.netBalance ?? statementTotals.outstandingBalance)}</strong>.
            </p>
          )}

          {filteredEntries.length === 0 ? <EmptyState message={fromDate || toDate ? "لا توجد حركات ضمن الفترة المحددة" : "لا توجد حركات لهذا الزبون"} />
          : <DataTable
              columns={["التاريخ", "النوع", "المرجع", "الوصف", "مدين", "دائن", "المبلغ المتبقي"]}
              rows={filteredEntries.map(e => [
                new Date(e.date).toLocaleDateString("ar-IQ-u-nu-latn"),
                e.type ?? (e.kind === "order" ? "طلب" : e.kind === "booking" ? "حجز" : e.kind === "invoice" ? "فاتورة" : e.kind === "invoice_payment" ? "دفعة" : e.kind === "payment_reversal" ? "عكس دفعة" : "قبض"),
                <div className="flex flex-wrap items-center gap-2 text-primary">
                  <code className="text-xs">{e.ref}</code>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-expanded={expandedReferenceKey === statementEntryKey(e)}
                    onClick={() => setExpandedReferenceKey((current) => current === statementEntryKey(e) ? null : statementEntryKey(e))}
                    className="h-7 gap-1 px-2 text-xs"
                  >
                    {expandedReferenceKey === statementEntryKey(e) ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    {expandedReferenceKey === statementEntryKey(e) ? "إخفاء التفاصيل" : "عرض التفاصيل"}
                  </Button>
                </div>,
                e.description,
                e.debit ? formatCurrency(e.debit) : "—",
                e.credit ? <span className="text-status-success">{formatCurrency(e.credit)}</span> : "—",
                <strong>{formatCurrency(e.balance)}</strong>,
              ])}
              expandedRow={expandedEntry && expandedEntryIndex >= 0 ? {
                index: expandedEntryIndex,
                content: <AccountingReferenceDetails entry={expandedEntry} transaction={expandedTransaction} />,
              } : null}
              footer={<TableTotalsFooter rows={filteredEntries} allRows={filteredEntries} labelColSpan={4} cells={[
                { key: "debit", label: "إجمالي المدين", value: (entry) => Number(entry.debit ?? 0), format: formatCurrency },
                { key: "credit", label: "إجمالي الدائن", value: (entry) => Number(entry.credit ?? 0), format: formatCurrency },
                { key: "balance", label: "الرصيد", value: (entry) => Number(entry.debit ?? 0) - Number(entry.credit ?? 0), format: formatCurrency },
              ]} />}
            />
          }
        </div>
      )}
    </div>
  );
}

function statementEntryKey(entry: StatementEntry) {
  return `${entry.kind}:${entry.ref}:${entry.date}:${entry.description}`;
}

function AccountingReferenceDetails({ entry, transaction }: {
  entry: StatementEntry;
  transaction: StatementData["transactions"][number] | null;
}) {
  return (
    <section className="space-y-3 rounded-xl border border-primary/15 bg-primary/[0.03] p-3" aria-label={`تفاصيل المرجع ${entry.ref}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">تفاصيل الحركة المرتبطة بالمرجع</h3>
        <code className="text-xs text-primary">{entry.ref}</code>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <MiniAccountStat label="الوصف" value={entry.description || "—"} />
        <MiniAccountStat label="التاريخ" value={new Date(entry.date).toLocaleString("ar-IQ-u-nu-latn")} />
        <MiniAccountStat label="مدين الحركة" value={entry.debit ? formatCurrency(entry.debit) : "—"} />
        <MiniAccountStat label="دائن الحركة" value={entry.credit ? formatCurrency(entry.credit) : "—"} />
      </div>
      {transaction ? (
        <div className="space-y-2 border-t border-border/30 pt-3">
          <div className="text-xs font-semibold text-muted-foreground">ملخص {transaction.serviceType}</div>
          <div className="grid gap-2 sm:grid-cols-3">
            <MiniAccountStat label="الإجمالي" value={formatCurrency(transaction.total)} />
            <MiniAccountStat label="المدفوع" value={formatCurrency(transaction.paid)} />
            <MiniAccountStat label="المتبقي" value={formatCurrency(transaction.remaining)} />
          </div>
          {!!transaction.paymentHistory?.length && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-muted-foreground">سجل الدفعات المسجل</div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {transaction.paymentHistory.map((payment, index) => (
                  <div key={`${payment.reference ?? "payment"}-${payment.date}-${index}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/20 bg-card px-3 py-2 text-xs">
                    <span>{new Date(payment.date).toLocaleString("ar-IQ-u-nu-latn")}</span>
                    {payment.reference && <code className="text-muted-foreground">{payment.reference}</code>}
                    <strong className="text-status-success">{formatCurrency(payment.amount)}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">هذه الحركة مسجلة في كشف الحساب ولا توجد لها تفاصيل فاتورة إضافية ضمن السجل الحالي.</p>
      )}
    </section>
  );
}

type ReceivablesReportType =
  | "outstanding"
  | "paid"
  | "balances"
  | "ledger"
  | "daily-payments"
  | "monthly-payments"
  | "receipts"
  | "overdue";

type ReceivablesPayload = {
  type: ReceivablesReportType;
  from: string;
  to: string;
  rows: Record<string, any>[];
};

const RECEIVABLE_REPORTS: Array<{ value: ReceivablesReportType; label: string }> = [
  { value: "ledger", label: "دفتر حسابات العملاء" },
  { value: "outstanding", label: "العملاء المدينون" },
  { value: "paid", label: "العملاء المسددون" },
  { value: "balances", label: "الأرصدة المستحقة" },
  { value: "daily-payments", label: "الدفعات اليومية" },
  { value: "monthly-payments", label: "الدفعات الشهرية" },
  { value: "receipts", label: "تقرير سندات القبض" },
  { value: "overdue", label: "الدفعات المتأخرة" },
];

function ReceivablesTab() {
  const reportRef = useRef<HTMLDivElement>(null);
  const { data: settings } = usePublicSettings();
  const [type, setType] = useState<ReceivablesReportType>("outstanding");
  const [from, setFrom] = useState(() => {
    const date = new Date();
    date.setFullYear(date.getFullYear() - 1);
    return date.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(todayStr());
  const [search, setSearch] = useState("");
  const report = useQuery({
    queryKey: ["admin", "accounting", "receivables", type, from, to],
    queryFn: () => adminFetch<ReceivablesPayload>(`/admin/accounting/receivables?type=${type}&from=${from}&to=${to}`),
  });
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return report.data?.rows ?? [];
    return (report.data?.rows ?? []).filter((row) => Object.values(row).some((value) => String(value ?? "").toLowerCase().includes(term)));
  }, [report.data, search]);
  const customerReport = !["daily-payments", "monthly-payments", "receipts"].includes(type);
  const columns = customerReport
    ? [
        ["customer_name", "العميل"], ["phone", "الهاتف"], ["invoice_count", "الفواتير"],
        ["total", "الإجمالي"], ["paid", "المدفوع"], ["remaining", "المتبقي"],
        ["open_invoices", "المفتوحة"], ["last_invoice_date", "آخر فاتورة"], ["oldest_due_date", "الاستحقاق"],
      ]
    : type === "receipts"
      ? [["voucher_no", "السند"], ["date", "التاريخ"], ["payer_name", "العميل"], ["phone", "الهاتف"], ["amount", "المبلغ"], ["method", "الطريقة"], ["approval_status", "الحالة"]]
      : [["period", type === "daily-payments" ? "اليوم" : "الشهر"], ["payment_count", "عدد الدفعات"], ["total_paid", "إجمالي المدفوع"]];
  const total = rows.reduce((sum, row) => sum + Number(row.remaining ?? row.amount ?? row.total_paid ?? 0), 0);
  const paid = rows.reduce((sum, row) => sum + Number(row.paid ?? row.total_paid ?? 0), 0);

  function cell(row: Record<string, any>, key: string) {
    if (["total", "paid", "remaining", "amount", "total_paid"].includes(key)) return formatCurrency(row[key] ?? 0);
    if (key === "method") return methodLabel(String(row[key] ?? ""));
    if (key === "approval_status") return row[key] === "executed" ? "معتمد" : row[key] === "pending" ? "قيد الاعتماد" : String(row[key] ?? "—");
    return String(row[key] ?? "—");
  }

  function exportCsv() {
    const csvRows = [columns.map((column) => column[1]), ...rows.map((row) => columns.map((column) => cell(row, column[0])))];
    const csv = csvRows.map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `ajn-${type}-${from}-${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function printReport() {
    if (!reportRef.current) return;
    const popup = window.open("", "_blank", "width=1100,height=800");
    if (!popup) return;
    popup.document.write(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>${RECEIVABLE_REPORTS.find((item) => item.value === type)?.label}</title><style>${sheetReportCss("a4")}</style></head><body>${reportRef.current.outerHTML}${printWhenImagesReadyScript()}</body></html>`);
    popup.document.close();
  }

  async function exportPdf() {
    if (!rows.length) return;
    const title = RECEIVABLE_REPORTS.find((item) => item.value === type)?.label ?? "تقرير المحاسبة";
    const moneyKeys = new Set(["total", "paid", "remaining", "amount", "total_paid"]);
    const numKeys = new Set(["invoice_count", "open_invoices", "payment_count"]);
    const codeKeys = new Set(["phone", "date", "last_invoice_date", "oldest_due_date", "voucher_no", "period"]);
    const reportColumns: ReportColumn<Record<string, any>>[] = columns.map(([key, label]): ReportColumn<Record<string, any>> => {
      if (moneyKeys.has(key)) return { key, header: label, width: 11, kind: "money", priority: "high" };
      if (numKeys.has(key)) return { key, header: label, width: 7, kind: "number", align: "center", priority: "medium" };
      if (key === "method") return { key, header: label, width: 9, align: "center", priority: "medium", value: (row) => methodLabel(String(row.method ?? "")) };
      if (key === "approval_status") return { key, header: label, width: 9, align: "center", priority: "medium", value: (row) => (row.approval_status === "executed" ? "معتمد" : row.approval_status === "pending" ? "قيد الاعتماد" : String(row.approval_status ?? "—")) };
      if (codeKeys.has(key)) return { key, header: label, width: 10, kind: "code", priority: "medium" };
      return { key, header: label, width: 16, priority: "high" };
    });
    await exportReport<Record<string, any>>({
      options: {
        title,
        subtitle: `الفترة: ${from} — ${to}`,
        orientation: columns.length > 4 ? "landscape" : "portrait",
        summary: [
          { label: "عدد السجلات", value: rows.length.toLocaleString("en-US") },
          { label: customerReport ? "إجمالي المتبقي" : "إجمالي التقرير", value: formatCurrency(total), tone: total > 0 ? "negative" : "positive" },
          { label: "إجمالي المدفوع", value: formatCurrency(paid), tone: "positive" },
        ],
        footerNote: `${title} · نظام AJN`,
      },
      columns: reportColumns,
      rows,
      filename: `ajn-${type}-${from}-${to}.pdf`,
      mode: "download",
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border/30 bg-card p-4">
        <Field label="نوع التقرير"><select value={type} onChange={(event) => setType(event.target.value as ReceivablesReportType)} className={inputCls}>{RECEIVABLE_REPORTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
        <Field label="من تاريخ"><DateField type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={inputCls} /></Field>
        <Field label="إلى تاريخ"><DateField type="date" value={to} onChange={(event) => setTo(event.target.value)} className={inputCls} /></Field>
        <Field label="بحث"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="اسم، هاتف، سند..." className={inputCls} /></Field>
        <div className="mr-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={printReport}><Printer className="ml-1 h-4 w-4" />طباعة</Button>
          <Button variant="outline" onClick={exportPdf}><Download className="ml-1 h-4 w-4" />PDF</Button>
          <Button variant="outline" onClick={exportCsv}><FileSpreadsheet className="ml-1 h-4 w-4" />Excel / CSV</Button>
        </div>
      </div>
      {report.isLoading ? <Skeletons /> : (
        <div ref={reportRef} className="report-sheet rounded-xl border border-border/30 bg-card p-5">
          <div className="report-head flex items-center justify-between gap-4 border-b border-border/30 pb-4">
            <div><div className="report-company text-lg font-bold">{settings?.site_name ?? "مجموعة علي جان نهاد"}</div><div className="report-title mt-1 text-xl font-bold text-primary">{RECEIVABLE_REPORTS.find((item) => item.value === type)?.label}</div></div>
            <img className="report-logo h-12 w-auto object-contain" src={logoSrc(settings)} alt="AJN" />
          </div>
          <div className="report-meta my-3 text-xs text-muted-foreground">الفترة: {from} إلى {to} · تاريخ الإنشاء: {new Date().toLocaleString("ar-IQ-u-nu-latn")}</div>
          <div className="report-summary mb-4 grid grid-cols-2 gap-2 md:grid-cols-4">
            <StatCard label="عدد السجلات" value={rows.length.toLocaleString("ar-IQ-u-nu-latn")} />
            <StatCard label={customerReport ? "إجمالي المتبقي" : "إجمالي التقرير"} value={formatCurrency(total)} accent={total > 0 ? "text-status-warning" : "text-status-success"} />
            <StatCard label="إجمالي المدفوع" value={formatCurrency(paid)} accent="text-status-success" />
            <StatCard label="الفترة" value={`${from} — ${to}`} />
          </div>
          <div className="overflow-x-auto">
            <table className="report-table w-full text-sm">
              <thead><tr>{columns.map((column) => <th key={column[0]} className="border border-border/30 p-2 text-right">{column[1]}</th>)}</tr></thead>
              <tbody>{rows.length ? rows.map((row, index) => <tr key={index}>{columns.map((column) => <td key={column[0]} className="border border-border/20 p-2">{cell(row, column[0])}</td>)}</tr>) : <tr><td colSpan={columns.length} className="p-8 text-center text-muted-foreground">لا توجد بيانات</td></tr>}</tbody>
            </table>
          </div>
          <div className="report-footer mt-4 border-t border-border/30 pt-3 text-center text-xs text-muted-foreground">تم إنشاء التقرير من نظام AJN</div>
        </div>
      )}
    </div>
  );
}

// ───── P&L ─────
type PnL = {
  from: string; to: string;
  totalSales: number; totalReceipts: number; totalPayments: number; totalExpenses: number;
  netProfit: number; // server returns this; we present as "صافي التدفق النقدي"
  expensesByCategory: { categoryId: number | null; categoryName: string; total: number }[];
};

function PnLTab() {
  const [from, setFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 30); return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(() => todayStr());
  const { data, isLoading } = useQuery({
    queryKey: ["admin", "pnl", from, to],
    queryFn: () => adminFetch<PnL>(`/admin/accounting/pnl?from=${from}&to=${to}`),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3 items-end">
        <Field label="من تاريخ"><DateField type="date" value={from} onChange={e => setFrom(e.target.value)} className={inputCls} /></Field>
        <Field label="إلى تاريخ"><DateField type="date" value={to} onChange={e => setTo(e.target.value)} className={inputCls} /></Field>
      </div>

      {isLoading ? <Skeletons /> : data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <StatCard label="مبيعات المتجر" value={formatCurrency(data.totalSales)} />
            <StatCard label="إجمالي القبض" value={formatCurrency(data.totalReceipts)} accent="text-status-success" />
            <StatCard label="إجمالي الصرف" value={formatCurrency(data.totalPayments)} accent="text-status-warning" />
            <StatCard label="إجمالي المصاريف" value={formatCurrency(data.totalExpenses)} accent="text-status-warning" />
            <StatCard label="صافي التدفق النقدي" value={formatCurrency(data.netProfit)}
              accent={data.netProfit >= 0 ? "text-status-success" : "text-destructive"} />
          </div>

          <div className="bg-card rounded-xl border border-border/30 p-4">
            <h3 className="text-sm font-medium mb-3">المصاريف حسب النوع</h3>
            {data.expensesByCategory.length === 0
              ? <p className="text-sm text-muted-foreground py-8 text-center">لا توجد مصاريف في هذه الفترة</p>
              : (
                <div style={{ width: "100%", height: 280 }}>
                  <ResponsiveContainer>
                    <BarChart data={data.expensesByCategory}>
                      <CartesianGrid stroke="rgba(255,255,255,0.05)" />
                      <XAxis dataKey="categoryName" stroke="rgba(255,255,255,0.5)" fontSize={12} />
                      <YAxis stroke="rgba(255,255,255,0.5)" fontSize={11} tickFormatter={(value) => formatMoney(Number(value))} />
                      <Tooltip
                        contentStyle={{ background: "#1a1a1a", border: "1px solid rgba(201,168,76,0.3)", borderRadius: 8 }}
                        formatter={(v: number) => formatCurrency(v)} />
                      <Bar dataKey="total" fill="#C9A84C" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
          </div>
        </>
      )}
    </div>
  );
}

// ───── Helpers ─────
const inputCls = "w-full bg-background border border-border/40 rounded-lg px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function Field({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <div className="text-xs text-muted-foreground mb-1">{label}</div>
      {children}
    </label>
  );
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center overflow-y-auto p-4" onClick={onClose}>
      <div className="bg-card rounded-xl border border-border/40 w-full max-w-2xl my-6 p-5 space-y-3 max-h-[calc(100dvh-3rem)] overflow-y-auto pb-safe" onClick={e => e.stopPropagation()}>
        <div className="flex justify-between items-center">
          <h2 className="text-lg font-bold">{title}</h2>
          <Button variant="ghost" onClick={onClose} className="text-muted-foreground hover:text-foreground">×</Button>
        </div>
        {children}
      </div>
    </div>
  );
}

function StatCard({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="bg-card rounded-xl border border-border/30 p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-bold mt-1 ${accent ?? "text-foreground"}`}>{value}</div>
    </div>
  );
}

function DataTable({ columns, rows, expandedRow, footer }: { columns: string[]; rows: React.ReactNode[][]; expandedRow?: { index: number; content: React.ReactNode } | null; footer?: React.ReactNode }) {
  return (
    <div className="bg-card rounded-xl border border-border/30 overflow-hidden overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-background/50">
          <tr className="text-muted-foreground border-b border-border/30">
            {columns.map((c, i) => <th key={i} className="text-right p-3 font-medium whitespace-nowrap">{c}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/20">
          {rows.map((cells, i) => (
            <Fragment key={i}>
              <tr className="transition-colors hover:bg-background/30">
                {cells.map((cell, j) => <td key={j} className="p-3 align-middle">{cell}</td>)}
              </tr>
              {expandedRow?.index === i && <tr><td colSpan={columns.length} className="p-3 pt-0">{expandedRow.content}</td></tr>}
            </Fragment>
          ))}
        </tbody>
        {footer}
      </table>
    </div>
  );
}

function Skeletons() {
  return <div className="space-y-3">{[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-12 rounded-xl" />)}</div>;
}

// ───── Print slips ─────
/** سند قبض / صرف / مصروف on the shared branded receipt (A5 + WhatsApp image, or 80mm). */
function voucherJob(opts: {
  kind: "قبض" | "صرف" | "مصروف";
  voucherNo: string;
  date: string;
  amount: string;
  party: string;
  partyLabel: string;
  method: string;
  reference: string | null;
  notes: string | null;
  createdByName: string;
}): PrintJob {
  const doc: BrandedReceiptDoc = {
    documentTitle: `سند ${opts.kind} ${opts.voucherNo}`,
    title: `سند ${opts.kind}`,
    icon: opts.kind === "قبض" ? "cash-in" : "cash-out",
    facts: [
      { label: "رقم السند", value: opts.voucherNo, icon: "receipt" },
      { label: "التاريخ", value: opts.date, icon: "calendar" },
      { label: opts.partyLabel, value: opts.party, icon: "user" },
      { label: "طريقة الدفع", value: opts.method, icon: "wallet" },
      { label: "المرجع", value: opts.reference, icon: "hash" },
      { label: "الموظف", value: opts.createdByName, icon: "id" },
    ],
    totals: [{ label: "المبلغ", value: formatCurrency(opts.amount), tone: "due" }],
    notes: opts.notes,
    signatures: ["توقيع الموظف", "توقيع المستلم"],
    hideQr: opts.kind !== "قبض",
  };
  const label = `سند ${opts.kind} ${opts.voucherNo}`;
  return {
    documentLabel: label,
    formats: [
      { id: "a5", buildHtml: () => buildBrandedReceiptHtml(doc, "a5"), imageName: label },
      { id: "thermal80", buildHtml: () => buildBrandedReceiptHtml(doc, "80mm") },
    ],
  };
}

function printReceipt(print: (job: PrintJob) => void, r: ReceiptVoucher) {
  print(voucherJob({
    kind: "قبض",
    voucherNo: r.voucherNo, date: r.date, amount: r.amount,
    party: r.payerName, partyLabel: "الواصل من",
    method: methodLabel(r.method), reference: r.reference, notes: r.notes,
    createdByName: r.createdByName,
  }));
}
function printPayment(print: (job: PrintJob) => void, r: PaymentVoucher) {
  print(voucherJob({
    kind: "صرف",
    voucherNo: r.voucherNo, date: r.date, amount: r.amount,
    party: r.payeeName, partyLabel: "صُرف إلى",
    method: methodLabel(r.method), reference: r.reference, notes: r.notes,
    createdByName: r.createdByName,
  }));
}
function printExpense(print: (job: PrintJob) => void, e: Expense) {
  print(voucherJob({
    kind: "مصروف",
    voucherNo: `EXP-${String(e.id).padStart(4, "0")}`,
    date: e.date,
    amount: e.amount,
    party: e.categoryName || "غير مصنف",
    partyLabel: "نوع المصروف",
    method: "—",
    reference: null,
    notes: e.notes,
    createdByName: e.createdByName,
  }));
}
