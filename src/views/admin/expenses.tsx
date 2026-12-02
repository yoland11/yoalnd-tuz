import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, FileText, Pencil, Plus, Printer, Search, Tags, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { fileToDataUrl, adminFetch, apiErrorMessage, formatCurrency, getCachedAdminMe } from "./_lib";
import { EmptyState } from "./_layout";
import { exportReport, type ReportColumn } from "@/lib/pdf-report";
import { logoSrc, usePublicSettings } from "@/lib/public-settings";
import { printWhenImagesReadyScript, thermalReceiptCss } from "./print-helpers";
import { DateField } from "@/components/ui/date-field";
import { usePrint } from "@/components/print/print-provider";
import { buildBrandedReceiptHtml } from "@/lib/branded-receipt";
import type { ReceiptBrand } from "@/lib/receipt-brand";
import { useWarehouseOptions } from "@/components/warehouse-select";

type Expense = { warehouseId?: number | null; id: number; date: string; name: string; amount: string; categoryId: number | null; categoryName: string; paymentMethod: string; receiptImage: string | null; notes: string | null; approvalStatus?: string; financialTransactionId?: number | null; createdByName: string; createdAt: string; costCategory?: string | null; koshaId?: number | null; bookingId?: number | null; constructionProjectId?: number | null; expenseType?: string | null; beneficiaryName?: string | null };
type Category = { id: number; name: string; nameAr: string; isActive: number };
type ExpenseForm = { id?: number; date: string; name: string; categoryId: string; amount: string; paymentMethod: string; notes: string; receiptImage: string; costCategory: string; koshaId: string; bookingId: string; constructionProjectId: string; expenseType: string; beneficiaryName: string; warehouseId: string };

const inputCls = "w-full bg-background border border-border/40 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-primary/50";
const today = () => new Date().toISOString().slice(0, 10);
const blankForm = (): ExpenseForm => ({ date: today(), name: "", categoryId: "", amount: "", paymentMethod: "cash", notes: "", receiptImage: "", costCategory: "", koshaId: "", bookingId: "", constructionProjectId: "", expenseType: "", beneficiaryName: "", warehouseId: "" });
const costCategories = [{ value: "investment", label: "استثمار الكوشة" }, { value: "operating", label: "تشغيل الكوشة" }, { value: "booking", label: "تكلفة حجز" }];
const paymentMethods = [
  { value: "cash", label: "نقد" },
  { value: "pos", label: "بطاقة / POS" },
  { value: "transfer", label: "تحويل" },
];

export default function ExpensesPage({ startNew = false }: { startNew?: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: settings } = usePublicSettings();
  const { print } = usePrint();
  const [filters, setFilters] = useState({ from: "", to: "", categoryId: "", paymentMethod: "", search: "", user: "" });
  const [showCategories, setShowCategories] = useState(false);
  const [form, setForm] = useState<ExpenseForm | null>(() => startNew ? blankForm() : null);
  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
    if (filters.categoryId) params.set("categoryId", filters.categoryId);
    if (filters.paymentMethod) params.set("paymentMethod", filters.paymentMethod);
    if (filters.search.trim()) params.set("search", filters.search.trim());
    if (filters.user.trim()) params.set("user", filters.user.trim());
    return params.toString();
  }, [filters]);

  const { data: categories = [] } = useQuery<Category[]>({ queryKey: ["admin", "expense-categories"], queryFn: () => adminFetch("/admin/expense-categories") });
  const { data: koshas = [] } = useQuery<Array<{ id: number; name: string; financialCode?: string }>>({ queryKey: ["admin", "koshas"], queryFn: () => adminFetch("/admin/koshas") });
  const expenseQuery = useQuery<Expense[]>({ queryKey: ["admin", "expenses", filters], queryFn: () => adminFetch(`/admin/expenses?${query}`) });
  const expenses = expenseQuery.data ?? [];
  const total = expenses.reduce((sum, item) => sum + ((item.approvalStatus ?? "executed") === "executed" ? Number(item.amount ?? 0) : 0), 0);
  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    for (const expense of expenses) {
      if ((expense.approvalStatus ?? "executed") !== "executed") continue;
      map.set(expense.categoryName || "غير مصنف", (map.get(expense.categoryName || "غير مصنف") ?? 0) + Number(expense.amount ?? 0));
    }
    return [...map.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount);
  }, [expenses]);

  const save = useMutation({
    mutationFn: async (payload: ExpenseForm) => {
      const body = { ...payload, warehouseId: payload.warehouseId ? Number(payload.warehouseId) : null, categoryId: Number(payload.categoryId), amount: Number(payload.amount), koshaId: payload.koshaId ? Number(payload.koshaId) : null, bookingId: payload.bookingId ? Number(payload.bookingId) : null, constructionProjectId: payload.constructionProjectId ? Number(payload.constructionProjectId) : null, costCategory: payload.costCategory || null, expenseType: payload.expenseType || null };
      const path = payload.id ? `/admin/expenses/${payload.id}` : "/admin/expenses";
      return adminFetch(path, { method: payload.id ? "PATCH" : "POST", body: JSON.stringify(body) });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "expenses"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      setForm(null);
      toast({ title: "تم إرسال المصروف للموافقة", description: "لن يتغير رصيد الصندوق حتى يعتمد المدير الحركة." });
    },
    onError: (error: any) => toast({ title: "تعذر الحفظ", description: error?.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/expenses/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin", "expenses"] });
      qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
      toast({ title: "تم حذف المصروف" });
    },
  });
  // Approve / reject a pending expense right here. Both go through the Main
  // Cash Box's own endpoints (the server allows only the principal
  // administrator); approving executes the payment and marks the expense
  // executed, rejecting marks it rejected. No separate financial logic.
  const canApproveExpenses = getCachedAdminMe()?.role === "admin";
  // Mirrors the server rule: admin, managers and staff granted
  // "expenses_view_all" see every expense; others see only their own.
  const currentUser = getCachedAdminMe();
  const canSeeAllExpenses =
    currentUser?.role === "admin" ||
    currentUser?.role === "manager" ||
    Boolean(currentUser?.permissions?.includes("expenses_view_all"));
  const refreshAfterDecision = () => {
    qc.invalidateQueries({ queryKey: ["admin", "expenses"] });
    qc.invalidateQueries({ queryKey: ["admin", "dashboard"] });
    qc.invalidateQueries({ queryKey: ["admin", "master-cash"] });
  };
  const approveExpense = useMutation({
    mutationFn: (expense: Expense) =>
      adminFetch(`/admin/master-cash/transactions/${expense.financialTransactionId}/approve`, { method: "POST", body: JSON.stringify({}) }),
    onSuccess: () => { refreshAfterDecision(); toast({ title: "تم اعتماد المصروف وصرفه من الصندوق" }); },
    onError: (error: any) => toast({ title: "تعذر اعتماد المصروف", description: error?.message, variant: "destructive" }),
  });
  const rejectExpense = useMutation({
    mutationFn: ({ expense, reason }: { expense: Expense; reason: string }) =>
      adminFetch(`/admin/master-cash/transactions/${expense.financialTransactionId}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
    onSuccess: () => { refreshAfterDecision(); toast({ title: "تم رفض المصروف" }); },
    onError: (error: any) => toast({ title: "تعذر رفض المصروف", description: error?.message, variant: "destructive" }),
  });
  const decideExpense = (expense: Expense, decision: "approve" | "reject") => {
    if (decision === "approve") {
      if (confirm(`اعتماد مصروف «${expense.name}» بمبلغ ${formatCurrency(expense.amount)} وصرفه من الصندوق؟`)) approveExpense.mutate(expense);
      return;
    }
    const reason = prompt("سبب رفض المصروف (3 أحرف على الأقل):")?.trim() ?? "";
    if (reason.length < 3) { if (reason) toast({ title: "سبب الرفض قصير جداً", variant: "destructive" }); return; }
    rejectExpense.mutate({ expense, reason });
  };

  async function exportPdf() {
    void recordReportAudit("report_pdf_exported", "تقرير المصاريف", "pdf");
    const statusLabel = (value?: string) =>
      (({ executed: "معتمد", pending: "بانتظار الموافقة", rejected: "مرفوض", reversed: "معكوس", cancelled: "ملغي" }) as Record<string, string>)[
        String(value ?? "executed")
      ] ?? "معتمد";
    const columns: ReportColumn<Expense>[] = [
      { key: "date", header: "التاريخ", width: 9, kind: "code", priority: "high" },
      { key: "name", header: "البيان", width: 20, priority: "high" },
      { key: "categoryName", header: "التصنيف", width: 12, priority: "medium" },
      { key: "paymentMethod", header: "طريقة الدفع", width: 10, align: "center", priority: "medium", value: (row) => paymentLabel(row.paymentMethod) },
      { key: "createdByName", header: "بواسطة", width: 12, priority: "medium" },
      { key: "approvalStatus", header: "الحالة", width: 10, align: "center", priority: "medium", value: (row) => statusLabel(row.approvalStatus) },
      { key: "amount", header: "المبلغ", width: 11, kind: "money", priority: "high" },
      { key: "notes", header: "ملاحظات", width: 16, priority: "low", value: (row) => row.notes || "" },
    ];
    await exportReport<Expense>({
      options: {
        title: "تقرير المصاريف",
        subtitle: `الفترة: ${expenseDateRangeLabel(filters.from, filters.to)}`,
        orientation: "landscape",
        logoUrl: logoSrc(settings),
        totalsLabel: "إجمالي المصاريف المعتمدة",
        totals: [{ key: "amount", text: formatCurrency(total) }],
        footerNote: `عدد الحركات: ${expenses.length.toLocaleString("en-US")} · تقرير المصاريف · نظام AJN`,
      },
      columns,
      rows: expenses,
      filename: `expenses-${filters.from || "all"}-${filters.to || "all"}.pdf`,
      mode: "download",
    });
  }
  function printReport() {
    void recordReportAudit("report_printed", "تقرير المصاريف", "a4");
    const win = window.open("", "_blank", "width=920,height=760");
    if (!win) return;
    win.document.write(buildExpensesPrintHtml(expenses, filters, total, logoSrc(settings)));
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  }
  function printReceipt(size: "58mm" | "80mm") {
    void recordReportAudit("report_printed", "تقرير المصاريف", size);
    const win = window.open("", "_blank", "width=420,height=760");
    if (!win) { toast({ title: "اسمح بالنوافذ المنبثقة للطباعة", variant: "destructive" }); return; }
    win.document.write(buildExpensesReceiptHtml(size, expenses, filters, total, logoSrc(settings), settings?.site_name || "مجموعة علي جان نهاد"));
    win.document.close();
    win.focus();
  }
  function printExpense(expense: Expense, format: ExpenseVoucherFormat) {
    void recordReportAudit("report_printed", `سند مصروف #${expense.id}`, format);
    if (format === "a5") {
      // A5 opens the preview with «صورة واتساب»; the dialog adds the print script itself.
      print({ documentLabel: `سند مصروف #${expense.id}`, formats: [{ id: "a5", buildHtml: () => buildExpenseVoucherHtml(expense, "a5", undefined, false), imageName: `سند مصروف ${expense.id}` }] });
      return;
    }
    const win = window.open("", "_blank", "width=420,height=760");
    if (!win) { toast({ title: "اسمح بالنوافذ المنبثقة للطباعة", variant: "destructive" }); return; }
    win.document.write(buildExpenseVoucherHtml(expense, format));
    win.document.close();
    win.focus();
  }
  function exportExcel() {
    downloadCsv(`expenses-${filters.from || "all"}-${filters.to || "all"}.csv`, ["التاريخ", "العنوان", "التصنيف", "طريقة الدفع", "المبلغ", "بواسطة", "ملاحظات"], expenses.map((e) => [e.date, e.name, e.categoryName, paymentLabel(e.paymentMethod), e.amount, e.createdByName, e.notes ?? ""]));
  }

  return (
    <div className="space-y-5" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">إدارة المصاريف</h1>
          <p className="text-sm text-muted-foreground">إضافة وتعديل المصاريف وربطها بالتقارير المالية</p>
          {!canSeeAllExpenses ? <p className="mt-1 inline-block rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary">تعرض هذه القائمة المصاريف التي سجّلتها أنت فقط</p> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setForm(blankForm())} size="sm" className="gap-1.5"><Plus className="w-4 h-4" /> إضافة مصروف</Button>
          <Button variant={showCategories ? "default" : "outline"} size="sm" onClick={() => setShowCategories((value) => !value)} className="gap-1.5"><Tags className="w-4 h-4" /> التصنيفات</Button>
          <Button variant="outline" size="sm" onClick={printReport} disabled={!expenseQuery.isSuccess} className="gap-1.5"><Printer className="w-4 h-4" /> طباعة A4</Button>
          <Button variant="outline" size="sm" onClick={() => printReceipt("80mm")} disabled={!expenseQuery.isSuccess} className="gap-1.5" title="طباعة حرارية بعرض 80 ملم"><Printer className="w-4 h-4" /> طباعة 80mm</Button>
          <Button variant="outline" size="sm" onClick={() => printReceipt("58mm")} disabled={!expenseQuery.isSuccess} className="gap-1.5" title="طباعة حرارية بعرض 58 ملم"><Printer className="w-4 h-4" /> طباعة 58mm</Button>
          <Button variant="outline" size="sm" onClick={exportPdf} disabled={!expenseQuery.isSuccess} className="gap-1.5"><FileText className="w-4 h-4" /> PDF</Button>
          <Button variant="outline" size="sm" onClick={exportExcel} disabled={!expenseQuery.isSuccess} className="gap-1.5"><FileSpreadsheet className="w-4 h-4" /> Excel</Button>
        </div>
      </div>

      {form && <ExpenseFormPanel form={form} categories={categories} koshas={koshas} saving={save.isPending} onChange={setForm} onClose={() => setForm(null)} onSave={() => save.mutate(form)} onManageCategories={() => setShowCategories(true)} />}

      {showCategories && (
        <div className="bg-card rounded-xl border border-primary/30 p-4">
          <div className="mb-2 flex justify-end">
            <Button variant="ghost" size="sm" onClick={() => setShowCategories(false)} className="gap-1.5"><X className="w-4 h-4" /> إغلاق</Button>
          </div>
          <ExpenseCategoriesPage />
        </div>
      )}

      <div className="bg-card rounded-xl border border-border/30 p-4 grid grid-cols-1 md:grid-cols-3 lg:grid-cols-7 gap-3">
        <DateField aria-label="من تاريخ المصاريف" type="date" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} className={inputCls} />
        <DateField aria-label="إلى تاريخ المصاريف" type="date" value={filters.to} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} className={inputCls} />
        <Button variant="ghost" type="button" aria-label="مسح التاريخين وعرض جميع المصاريف" title="عرض جميع المصاريف" disabled={!filters.from && !filters.to} onClick={() => setFilters((f) => ({ ...f, from: "", to: "" }))} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-border/40 px-2 text-xs text-muted-foreground hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-40"><X className="h-3.5 w-3.5" />عرض الكل</Button>
        <select value={filters.categoryId} onChange={(e) => setFilters((f) => ({ ...f, categoryId: e.target.value }))} className={inputCls}><option value="">كل التصنيفات</option>{categories.map((cat) => <option key={cat.id} value={cat.id}>{cat.nameAr}</option>)}</select>
        <select value={filters.paymentMethod} onChange={(e) => setFilters((f) => ({ ...f, paymentMethod: e.target.value }))} className={inputCls}><option value="">كل طرق الدفع</option>{paymentMethods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select>
        {canSeeAllExpenses ? <input value={filters.user} onChange={(e) => setFilters((f) => ({ ...f, user: e.target.value }))} className={inputCls} placeholder="الموظف" /> : null}
        <div className="relative"><Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" /><input value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} className={`${inputCls} pr-9`} placeholder="بحث" /></div>
      </div>

      <div className="space-y-4">
        <div className="bg-card rounded-xl border border-border/30 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src={logoSrc(settings)} alt="AJN" className="h-12 w-20 object-contain rounded-lg bg-background/60 border border-border/30" />
            <div><p className="text-xs text-muted-foreground">مجموعة علي جان</p><h2 className="font-bold text-foreground">تقرير المصاريف</h2></div>
          </div>
          <div className="text-xs text-muted-foreground text-left"><p>{expenseDateRangeLabel(filters.from, filters.to)}</p><p>{new Date().toLocaleString("ar-IQ-u-nu-latn")}</p></div>
        </div>

        {expenseQuery.isSuccess && <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-card rounded-xl border border-border/30 p-4"><p className="text-xs text-muted-foreground">إجمالي المصاريف</p><p className="text-lg font-bold text-foreground">{formatCurrency(total)}</p></div>
          <div className="bg-card rounded-xl border border-border/30 p-4"><p className="text-xs text-muted-foreground">عدد المصاريف</p><p className="text-lg font-bold text-foreground">{expenses.length.toLocaleString("ar-IQ-u-nu-latn")}</p></div>
          {byCategory.slice(0, 2).map((item) => <div key={item.name} className="bg-card rounded-xl border border-border/30 p-4"><p className="text-xs text-muted-foreground">{item.name}</p><p className="text-lg font-bold text-foreground">{formatCurrency(item.amount)}</p></div>)}
        </div>}

        <div className="bg-card rounded-xl border border-border/30 overflow-hidden">
          {expenseQuery.isError ? (
            <ExpenseReadError title="تعذر تحميل المصاريف" error={expenseQuery.error} retrying={expenseQuery.isFetching} onRetry={() => void expenseQuery.refetch()} />
          ) : expenseQuery.isPending ? <div className="p-5"><Skeleton className="h-48 rounded-xl" /></div> : expenses.length === 0 ? <EmptyState message="لا توجد مصاريف ضمن الفلاتر" /> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-xs text-muted-foreground bg-background/50">{["التاريخ", "العنوان", "التصنيف", "الدفع", "المبلغ", "الحالة", "الإيصال", "بواسطة", "إجراءات"].map((h) => <th key={h} className="px-3 py-2.5 text-right">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-border/15">
                  {expenses.map((expense) => (
                    <tr key={expense.id}>
                      <td className="px-3 py-2.5 text-muted-foreground">{expense.date}</td>
                      <td className="px-3 py-2.5 text-foreground">{expense.name || "—"}</td>
                      <td className="px-3 py-2.5">{expense.categoryName || "—"}</td>
                      <td className="px-3 py-2.5">{paymentLabel(expense.paymentMethod)}</td>
                      <td className="px-3 py-2.5 font-semibold text-foreground">{formatCurrency(expense.amount)}</td>
                      <td className="px-3 py-2.5"><ApprovalBadge status={expense.approvalStatus} /></td>
                      <td className="px-3 py-2.5">{expense.receiptImage ? <a href={expense.receiptImage} target="_blank" rel="noreferrer" className="text-primary underline text-xs">عرض</a> : "—"}</td>
                      <td className="px-3 py-2.5 text-muted-foreground text-xs">{expense.createdByName || "—"}</td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1">
                          {canApproveExpenses && expense.approvalStatus === "pending" && expense.financialTransactionId ? <>
                            <Button variant="ghost" onClick={() => decideExpense(expense, "approve")} disabled={approveExpense.isPending || rejectExpense.isPending} className="rounded px-2 py-1 text-xs font-bold text-status-success hover:bg-status-success/10 disabled:opacity-50">اعتماد</Button>
                            <Button variant="ghost" onClick={() => decideExpense(expense, "reject")} disabled={approveExpense.isPending || rejectExpense.isPending} className="rounded px-2 py-1 text-xs font-bold text-status-danger hover:bg-status-danger/10 disabled:opacity-50">رفض</Button>
                          </> : null}
                          {(expense.approvalStatus ?? "executed") !== "executed" ? <>
                            <Button variant="ghost" onClick={() => setForm({ ...blankForm(), id: expense.id, date: expense.date, name: expense.name ?? "", categoryId: expense.categoryId ? String(expense.categoryId) : "", amount: String(expense.amount ?? ""), paymentMethod: expense.paymentMethod ?? "cash", notes: expense.notes ?? "", receiptImage: expense.receiptImage ?? "", costCategory: expense.costCategory ?? "", koshaId: expense.koshaId ? String(expense.koshaId) : "", bookingId: expense.bookingId ? String(expense.bookingId) : "", constructionProjectId: expense.constructionProjectId ? String(expense.constructionProjectId) : "", expenseType: expense.expenseType ?? "", beneficiaryName: expense.beneficiaryName ?? "", warehouseId: expense.warehouseId ? String(expense.warehouseId) : "" })} className="p-1.5 rounded text-primary hover:bg-primary/10"><Pencil className="w-4 h-4" /></Button>
                            <Button variant="ghost" onClick={() => confirm("حذف المصروف؟") && remove.mutate(expense.id)} className="p-1.5 rounded text-status-danger hover:bg-status-danger/10"><Trash2 className="w-4 h-4" /></Button>
                          </> : <span className="text-xs text-muted-foreground">محفوظ</span>}
                          <DropdownMenu dir="rtl">
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="sm" aria-label={`طباعة مصروف ${expense.name || expense.id}`} className="h-8 gap-1 px-2 text-xs"><Printer className="h-3.5 w-3.5" /> طباعة</Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => printExpense(expense, "a5")}>A5 + صورة واتساب</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => printExpense(expense, "80mm")}>طباعة 80mm</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => printExpense(expense, "58mm")}>طباعة 58mm</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ApprovalBadge({ status = "executed" }: { status?: string }) {
  const labels: Record<string, string> = { draft: "مسودة", pending: "بانتظار الموافقة", approved: "معتمد", executed: "منفذ", rejected: "مرفوض" };
  const style = status === "executed" ? "bg-status-success/10 text-status-success" : status === "rejected" ? "bg-status-danger/10 text-status-danger" : "bg-primary/10 text-primary";
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-1 text-[11px] font-medium ${style}`}>{labels[status] ?? status}</span>;
}

function ExpenseFormPanel({ form, categories, koshas, saving, onChange, onSave, onClose, onManageCategories }: { form: ExpenseForm; categories: Category[]; koshas: Array<{ id: number; name: string; financialCode?: string }>; saving: boolean; onChange: (form: ExpenseForm) => void; onSave: () => void; onClose: () => void; onManageCategories: () => void }) {
  const warehouseOptions = useWarehouseOptions();
  async function onReceipt(file: File) {
    onChange({ ...form, receiptImage: await fileToDataUrl(file) });
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(); }} className="bg-card rounded-xl border border-border/30 p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      <div className="flex items-center justify-between sm:col-span-2 lg:col-span-3"><h2 className="font-semibold text-foreground">{form.id ? "تعديل مصروف" : "مصروف جديد"}</h2><Button variant="ghost" type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground"><X className="w-5 h-5" /></Button></div>
      <Field label="التاريخ"><DateField type="date" value={form.date} onChange={(e) => onChange({ ...form, date: e.target.value })} className={inputCls} /></Field>
      <Field label="عنوان المصروف"><input value={form.name} onChange={(e) => onChange({ ...form, name: e.target.value })} className={inputCls} /></Field>
      <Field label="المبلغ"><input type="number" min="0" value={form.amount} onChange={(e) => onChange({ ...form, amount: e.target.value })} className={inputCls} /></Field>
      <div><Field label="التصنيف"><select value={form.categoryId} onChange={(e) => onChange({ ...form, categoryId: e.target.value })} className={inputCls}><option value="">اختر التصنيف</option>{categories.map((cat) => <option key={cat.id} value={cat.id}>{cat.nameAr}</option>)}</select></Field><Button type="button" variant="ghost" size="sm" onClick={onManageCategories} className="mt-1 h-8 gap-1 px-2 text-xs text-primary"><Tags className="h-3.5 w-3.5" />إدارة التصنيفات</Button><span className="ms-1 text-[11px] text-muted-foreground">إضافة أو تعديل أو حذف</span></div>
      <Field label="طريقة الدفع"><select value={form.paymentMethod} onChange={(e) => onChange({ ...form, paymentMethod: e.target.value })} className={inputCls}>{paymentMethods.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select></Field>
      <Field label="تصنيف كلفة الكوشة (اختياري)"><select value={form.costCategory} onChange={(e) => onChange({ ...form, costCategory: e.target.value, bookingId: e.target.value === "booking" ? form.bookingId : "", constructionProjectId: e.target.value === "investment" ? form.constructionProjectId : "" })} className={inputCls}><option value="">مصروف عام</option>{costCategories.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}</select></Field>
      {form.costCategory ? <Field label="الكوشة"><select required value={form.koshaId} onChange={(e) => onChange({ ...form, koshaId: e.target.value })} className={inputCls}><option value="">اختر الكوشة</option>{koshas.map((kosha) => <option key={kosha.id} value={kosha.id}>{kosha.financialCode ? `${kosha.financialCode} — ` : ""}{kosha.name}</option>)}</select></Field> : null}
      {form.costCategory === "booking" ? <Field label="رقم الحجز"><input required type="number" min="1" value={form.bookingId} onChange={(e) => onChange({ ...form, bookingId: e.target.value })} className={inputCls} placeholder="أدخل رقم الحجز" /></Field> : null}
      {form.costCategory === "investment" ? <Field label="رقم أمر الإنشاء (اختياري)"><input type="number" min="1" value={form.constructionProjectId} onChange={(e) => onChange({ ...form, constructionProjectId: e.target.value })} className={inputCls} placeholder="معرف أمر الإنشاء" /></Field> : null}
      {form.costCategory ? <Field label="نوع المصروف"><select value={form.expenseType} onChange={(e) => onChange({ ...form, expenseType: e.target.value })} className={inputCls}><option value="">اختر النوع</option>{[["maintenance","صيانة"],["repair","إصلاح"],["labor","أجور"],["transportation","نقل"],["installation","تنصيب"],["cleaning","تنظيف"],["painting","صبغ"],["electrical","كهرباء"],["storage","خزن"],["replacement","استبدال"],["fuel","وقود"],["other","أخرى"]].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></Field> : null}
      {form.costCategory ? <Field label="المستفيد / المورد"><input value={form.beneficiaryName} onChange={(e) => onChange({ ...form, beneficiaryName: e.target.value })} className={inputCls} /></Field> : null}
      {warehouseOptions.isError ? null : (warehouseOptions.data?.data.length ?? 0) > 1 ? <Field label="المخزن (اختياري)"><select value={form.warehouseId} onChange={(e) => onChange({ ...form, warehouseId: e.target.value })} className={inputCls}><option value="">غير مرتبط بمخزن</option>{warehouseOptions.data?.data.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field> : null}
      <Field label="صورة الإيصال"><input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && void onReceipt(e.target.files[0])} className="text-xs text-muted-foreground file:ml-2 file:rounded file:border-0 file:bg-primary/10 file:text-primary file:px-2 file:py-1" /></Field>
      <div className="lg:col-span-2"><Field label="ملاحظات"><input value={form.notes} onChange={(e) => onChange({ ...form, notes: e.target.value })} className={inputCls} /></Field></div>
      <div className="flex items-end"><Button type="submit" disabled={saving} className="w-full gap-1.5"><Plus className="w-4 h-4" /> {saving ? "جاري الحفظ..." : "حفظ المصروف"}</Button></div>
    </form>
  );
}

export function ExpenseCategoriesPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState({ id: 0, nameAr: "", name: "", isActive: true });
  const categoryQuery = useQuery<Category[]>({ queryKey: ["admin", "expense-categories", "all"], queryFn: () => adminFetch("/admin/expense-categories?all=1") });
  const categories = categoryQuery.data ?? [];
  const save = useMutation({
    mutationFn: () => adminFetch(draft.id ? `/admin/expense-categories/${draft.id}` : "/admin/expense-categories", { method: draft.id ? "PATCH" : "POST", body: JSON.stringify(draft) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "expense-categories"] }); setDraft({ id: 0, nameAr: "", name: "", isActive: true }); toast({ title: "تم حفظ التصنيف" }); },
    onError: (error: any) => toast({ title: "تعذر حفظ التصنيف", description: error?.message, variant: "destructive" }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => adminFetch(`/admin/expense-categories/${id}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin", "expense-categories"] }); toast({ title: "تم حذف التصنيف" }); },
    onError: (error: any) => toast({ title: "تعذر الحذف", description: error?.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-5" dir="rtl">
      <h1 className="text-2xl font-bold text-foreground">تصنيفات المصاريف</h1>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="bg-card rounded-xl border border-border/30 p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
        <input value={draft.nameAr} onChange={(e) => setDraft({ ...draft, nameAr: e.target.value })} className={inputCls} placeholder="اسم التصنيف" />
        <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={inputCls} placeholder="key اختياري" />
        <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={(e) => setDraft({ ...draft, isActive: e.target.checked })} className="accent-primary" /> فعال</label>
        <Button type="submit" disabled={save.isPending}>{draft.id ? "حفظ التعديل" : "إضافة تصنيف"}</Button>
      </form>
      <div className="bg-card rounded-xl border border-border/30 overflow-hidden">
        {categoryQuery.isError ? (
          <ExpenseReadError title="تعذر تحميل التصنيفات" error={categoryQuery.error} retrying={categoryQuery.isFetching} onRetry={() => void categoryQuery.refetch()} />
        ) : categoryQuery.isPending ? <div className="p-4"><Skeleton className="h-36 rounded-xl" /></div> : categories.length === 0 ? <EmptyState message="لا توجد تصنيفات" /> : (
          <table className="w-full text-sm"><tbody className="divide-y divide-border/15">{categories.map((cat) => (
            <tr key={cat.id}><td className="px-4 py-3 font-medium text-foreground">{cat.nameAr}</td><td className="px-4 py-3 text-muted-foreground">{cat.name}</td><td className="px-4 py-3">{cat.isActive ? "فعال" : "معطل"}</td><td className="px-4 py-3"><div className="flex gap-1"><Button variant="ghost" onClick={() => setDraft({ id: cat.id, nameAr: cat.nameAr, name: cat.name, isActive: !!cat.isActive })} className="p-1.5 rounded text-primary hover:bg-primary/10"><Pencil className="w-4 h-4" /></Button><Button variant="ghost" onClick={() => confirm("حذف التصنيف؟") && remove.mutate(cat.id)} className="p-1.5 rounded text-status-danger hover:bg-status-danger/10"><Trash2 className="w-4 h-4" /></Button></div></td></tr>
          ))}</tbody></table>
        )}
      </div>
    </div>
  );
}

function ExpenseReadError({ title, error, retrying, onRetry }: { title: string; error: unknown; retrying: boolean; onRetry: () => void }) {
  return (
    <div className="space-y-3 p-5 text-center">
      <div role="alert" className="space-y-1">
        <p className="font-semibold text-status-danger">{title}</p>
        <p className="text-sm text-muted-foreground">{apiErrorMessage(error)}</p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
        {retrying ? "جارٍ إعادة المحاولة…" : "إعادة المحاولة"}
      </Button>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div><label className="block text-xs text-muted-foreground mb-1">{label}</label>{children}</div>;
}
function paymentLabel(value: string) {
  return paymentMethods.find((item) => item.value === value)?.label ?? value;
}
function expenseDateRangeLabel(from: string, to: string) {
  if (from && to) return `${from} إلى ${to}`;
  if (from) return `من ${from} إلى الآن`;
  if (to) return `من البداية إلى ${to}`;
  return "جميع التواريخ";
}
function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const escape = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
function buildExpensesPrintHtml(expenses: Expense[], filters: { from: string; to: string }, total: number, logo: string) {
  const rows = expenses.map((e) => `<tr><td>${escapeHtml(e.date)}</td><td>${escapeHtml(e.name)}</td><td>${escapeHtml(e.categoryName)}</td><td>${escapeHtml(formatCurrency(e.amount))}</td><td>${escapeHtml(paymentLabel(e.paymentMethod))}</td><td>${escapeHtml(e.createdByName)}</td></tr>`).join("");
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>@page{size:A4;margin:12mm}*{color:#000!important;box-shadow:none!important}body{font-family:Arial,sans-serif;background:#fff}.head{display:flex;justify-content:space-between;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:12px}img{width:64px;height:50px;object-fit:contain}h1{font-size:20px;margin:0}.meta{font-size:11px}.total{border:1px solid #000;padding:8px;margin-bottom:10px;font-weight:800}table{width:100%;border-collapse:collapse;font-size:12px}td,th{border:1px solid #000;padding:5px;font-weight:700}</style></head><body><div class="head"><div><img src="${escapeHtml(logo)}"><h1>تقرير المصاريف</h1></div><div class="meta">${escapeHtml(expenseDateRangeLabel(filters.from, filters.to))}<br>${new Date().toLocaleString("ar-IQ-u-nu-latn")}</div></div><div class="total">الإجمالي: ${escapeHtml(formatCurrency(total))}</div><table><thead><tr><th>التاريخ</th><th>العنوان</th><th>التصنيف</th><th>المبلغ</th><th>الدفع</th><th>بواسطة</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}
const EXPENSE_STATUS_LABELS: Record<string, string> = { executed: "معتمد", pending: "بانتظار الموافقة", rejected: "مرفوض", reversed: "معكوس", cancelled: "ملغي" };
/** 58mm / 80mm thermal receipt: one block per expense instead of a squeezed A4 table. */
function buildExpensesReceiptHtml(size: "58mm" | "80mm", expenses: Expense[], filters: { from: string; to: string }, total: number, logo: string, company: string) {
  const rows = expenses.map((e) => {
    const status = e.approvalStatus ?? "executed";
    const meta = [e.date, e.categoryName, paymentLabel(e.paymentMethod), status === "executed" ? "" : EXPENSE_STATUS_LABELS[status] ?? status].filter(Boolean).join(" · ");
    return `<tr><td class="name">${escapeHtml(e.name)}<div class="meta-line">${escapeHtml(meta)}</div></td><td class="amt num">${escapeHtml(formatCurrency(e.amount))}</td></tr>`;
  }).join("");
  const excluded = expenses.filter((e) => (e.approvalStatus ?? "executed") !== "executed").length;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>تقرير المصاريف ${size}</title><style>${thermalReceiptCss(size)}
    table.items td.amt { text-align: left; white-space: nowrap; font-weight: 900; }
    .meta-line { font-weight: 600; font-size: .85em; margin-top: 1px; }
    .grand .num { white-space: nowrap; }
    ${size === "58mm" ? ".grand { font-size: 1.12em; padding: 3px 4px; }" : ""}
  </style></head><body><div class="receipt">
    <div class="r-head">${logo ? `<img class="r-logo" src="${escapeHtml(logo)}" alt="">` : ""}<div class="r-company">${escapeHtml(company)}</div><div class="r-sub">تقرير المصاريف</div></div>
    <hr class="rule">
    <div class="kv"><span>الفترة</span><span class="v">${escapeHtml(expenseDateRangeLabel(filters.from, filters.to))}</span></div>
    <div class="kv"><span>تاريخ الطباعة</span><span class="v num">${escapeHtml(new Date().toLocaleString("ar-IQ-u-nu-latn"))}</span></div>
    <div class="kv"><span>عدد الحركات</span><span class="v num">${expenses.length.toLocaleString("en-US")}</span></div>
    <hr class="rule">
    <table class="items"><thead><tr><th class="name">المصروف</th><th>المبلغ</th></tr></thead><tbody>${rows || `<tr><td class="name" colspan="2">لا توجد مصاريف ضمن الفلاتر الحالية</td></tr>`}</tbody></table>
    <div class="grand"><span>الإجمالي المعتمد</span><span class="num">${escapeHtml(formatCurrency(total))}</span></div>
    ${excluded ? `<div class="center" style="font-size:.88em">لا يشمل الإجمالي ${excluded.toLocaleString("en-US")} مصروفاً غير معتمد</div>` : ""}
    <div class="thanks">نظام AJN</div>
  </div>${printWhenImagesReadyScript()}</body></html>`;
}
type ExpenseVoucherFormat = "a5" | "58mm" | "80mm";
/** One expense on the shared branded receipt. Only an executed expense reads as money paid out. */
export function buildExpenseVoucherHtml(expense: Pick<Expense, "id" | "date" | "name" | "amount" | "categoryName" | "paymentMethod" | "notes" | "approvalStatus" | "createdByName" | "beneficiaryName">, format: ExpenseVoucherFormat, brand?: ReceiptBrand, autoPrint = true) {
  const status = expense.approvalStatus ?? "executed";
  const statusLabel = EXPENSE_STATUS_LABELS[status] ?? status;
  const executed = status === "executed";
  const html = buildBrandedReceiptHtml({
    documentTitle: `سند مصروف #${expense.id}`,
    title: "سند مصروف",
    icon: "cash-out",
    state: executed ? null : { text: `${statusLabel}: هذا السند لا يثبت صرف المبلغ`, tone: status === "pending" ? "warn" : "danger" },
    facts: [
      { label: "رقم المصروف", value: `#${expense.id}`, icon: "receipt" },
      { label: "التاريخ", value: expense.date, icon: "calendar" },
      { label: "التصنيف", value: expense.categoryName, icon: "layers" },
      { label: "طريقة الدفع", value: paymentLabel(expense.paymentMethod), icon: "wallet" },
      { label: "المستفيد", value: expense.beneficiaryName, icon: "user" },
      { label: "الحالة", value: statusLabel, icon: "note" },
      { label: "بواسطة", value: expense.createdByName, icon: "id" },
      { label: "العنوان", value: expense.name, icon: "note", wide: true },
    ],
    totals: [{ label: "المبلغ", value: formatCurrency(expense.amount), tone: executed ? "due" : "strong" }],
    notes: expense.notes,
    signatures: format === "a5" ? ["المستلم", "المحاسب", "المدير"] : ["توقيع المستلم"],
    hideQr: true,
  }, format, brand);
  return autoPrint ? html.replace("</body>", `${printWhenImagesReadyScript()}</body>`) : html;
}
function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char] as string));
}
function recordReportAudit(action: "report_printed" | "report_pdf_exported", title: string, format: string) {
  return adminFetch("/admin/reports/audit", { method: "POST", body: JSON.stringify({ action, title, format }) }).catch(() => null);
}
