import { lazy, Suspense } from "react";
import { CustomerFollowupReminder } from "@/components/customer-followup-reminder";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import {
  Archive, Bell, BellRing, CalendarDays, CheckCircle2, ChevronLeft,
  ClipboardCheck, Clock3, Home, Loader2, LogOut, MapPin,
  MessageCircle, MessagesSquare, PackageSearch, QrCode, ShieldCheck,
  UserRound, UsersRound, WalletCards,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmployeeAvatar } from "@/components/employee-avatar";
import { SessionLoadError } from "@/components/session-load-error";
import { WorkCommandCenter } from "@/components/work-commands/command-center";
import {StaffPreparationGroups} from "@/components/staff-preparation-groups";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TaskFileList, TaskFilePicker, TaskPhotoGallery, TaskPhotoPicker, type TaskFile, type TaskPhoto } from "@/components/task-photo-gallery";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/query-client";
import { getTaskWorkflowStage } from "@/lib/task-workflows";
import {preparationDepartmentLabel} from '@/lib/preparation-departments';
// Legacy print helpers stay inert until the historical payroll code is retired.
// The staff portal no longer exposes a salary tab or calls the payroll endpoint.
import { salarySlipCss } from "@/views/admin/print-helpers";
import { AttendanceTodayCard } from "@/components/attendance-today-card";
import { attendanceReturnQuery } from "@/lib/attendance-client";
import {
  adminFetch, apiErrorMessage, apiErrorStatus, fetchAdminMe, hasPerm,
  isSessionDecision, loginAdmin, logoutAdmin,
  type AdminMe,
} from "@/views/admin/_lib";

const CustomerFollowupsPage = lazy(() => import("@/views/admin/customer-followups"));
type Tab = "home" | "attendance" | "followups" | "tasks" | "work" | "bookings" | "salary" | "notifications" | "account";
type Task = {
  id: number; taskNo?: string | null; title: string; description: string; customerName?: string | null; status: string; priority: string; dueAt: string | null; startAt: string | null;
  relatedType: string | null; relatedId: number | null; department?: string | null; taskType?:string;assignedStaffIds?:number[];archivedAt?:string|null; location?: string | null; notes?: string; completionNotes?: string; submittedAt?: string | null; completedAt?: string | null;
  managerPhotos?: TaskPhoto[]; employeePhotos?: TaskPhoto[]; employeeFiles?: TaskFile[];
  checklistItems?: Array<{ id: number; title: string; requiredQuantity: number; completedQuantity: number }>;
  comments?: Array<{ id: number; body: string; createdAt: string; staff?: { id?: number; fullName?: string; username?: string; photoUrl?: string | null } | null }>;
  timeline?: Array<{ id: number; title: string; body?: string | null; createdAt: string; actorName?: string | null; actorPhotoUrl?: string | null; metadata?: Record<string, unknown> }>;
  completionPercent?: number;
  workflow?: { department: string; label: string; stage: string; stageLabel: string; nextActionLabel: string; steps: Array<{ id: string; label: string }> };
};
type Booking = { id: number; source: string; service: string; customer: string; date: string | null; time: string | null; location: string | null; status: string; href: string };
type Notice = { id: number; type: string; title: string; body: string; href: string | null; readAt: string | null; createdAt: string };
type Payroll = { id: number; runNo: string | null; period: string | null; status: string | null; paidAt: string | null; baseSalary: number; overtimeAmount: number; bonusAmount: number; penaltyAmount: number; advanceDeduction: number; insuranceAmount: number; grossSalary: number; netSalary: number; receivedAt: string | null; receivedBy: string | null; canAcknowledge: boolean };
type SimpleSalaryMovement = { id: number; type: string; amount: number; reason: string; effectiveDate: string; status: string; createdBy: string; createdAt: string | null };
type SimpleSalary = { id: number; month: string; baseSalary: number; bonus: number; deduction: number; netSalary: number; amountPaid: number; remaining: number; paymentStatus: string; paidAt: string | null; movements: SimpleSalaryMovement[] };

const money = new Intl.NumberFormat("ar-IQ-u-nu-latn", { style: "currency", currency: "IQD", maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { dateStyle: "medium", timeStyle: "short" });
const dateOnly = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", { dateStyle: "medium" });

function salaryPaymentLabel(line: SimpleSalary) {
  if (line.amountPaid > 0 && line.remaining <= 0) return "تم الصرف";
  if (line.amountPaid > 0) return "مصروف جزئياً";
  return "غير مصروف";
}

function printEscape(value: unknown) {
  return String(value ?? "—").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] ?? character));
}

function payrollStatusLabel(line: Payroll) {
  if (line.paidAt) return "مدفوع";
  return ({ approved: "بانتظار الصرف", pending_approval: "بانتظار الاعتماد", pending_manager_approval: "بانتظار الاعتماد", partially_paid: "مدفوع جزئياً", paid: "مدفوع", draft: "مسودة" } as Record<string, string>)[line.status ?? ""] ?? "مسودة";
}

function openStaffSalarySlip(line: Payroll, employeeName: string, employeeId: number | string, department?: string | null) {
  const popup = window.open("", "_blank", "width=980,height=760");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  const additions = line.bonusAmount + line.overtimeAmount;
  const deductions = line.penaltyAmount + line.advanceDeduction + line.insuranceAmount;
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>قسيمة راتب ${printEscape(employeeName)}</title><style>${salarySlipCss()}</style></head><body><section class="report-sheet salary-slip"><header class="report-head"><div><div class="report-company">AJN</div><div class="report-title">قسيمة راتب موظف</div></div><div class="report-meta">${printEscape(line.runNo || `PAY-${line.id}`)}<br>${printEscape(line.period || "—")}</div></header><div class="salary-person"><div class="field"><span>الموظف</span><b>${printEscape(employeeName)}</b></div><div class="field"><span>الرقم الوظيفي</span><b>${printEscape(`EMP-${employeeId}`)}</b></div><div class="field"><span>القسم</span><b>${printEscape(department || "—")}</b></div><div class="field"><span>حالة الراتب</span><b>${printEscape(payrollStatusLabel(line))}</b></div></div><table class="salary-components"><thead><tr><th>البيان</th><th>المبلغ</th></tr></thead><tbody><tr><td>الراتب الأساسي</td><td>${printEscape(money.format(line.baseSalary))}</td></tr><tr><td>المكافآت والعمل الإضافي</td><td>${printEscape(money.format(additions))}</td></tr><tr><td>الاستقطاعات والسلف</td><td>${printEscape(money.format(deductions))}</td></tr><tr><td>الإجمالي</td><td>${printEscape(money.format(line.grossSalary))}</td></tr></tbody></table><div class="salary-net"><span>صافي الراتب</span><b>${printEscape(money.format(line.netSalary))}</b></div><div class="salary-signatures"><div>توقيع الموظف</div><div>اعتماد الإدارة</div></div></section><script>window.onload=()=>window.print()<\/script></body></html>`);
  popup.document.close();
}

function openStaffSalaryStatement(lines: Payroll[], employeeName: string) {
  const popup = window.open("", "_blank", "width=1080,height=780");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  const rows = lines.map((line) => `<tr><td>${printEscape(line.period || line.runNo)}</td><td>${printEscape(money.format(line.baseSalary))}</td><td>${printEscape(money.format(line.bonusAmount))}</td><td>${printEscape(money.format(line.overtimeAmount))}</td><td>${printEscape(money.format(line.penaltyAmount + line.advanceDeduction + line.insuranceAmount))}</td><td>${printEscape(money.format(line.netSalary))}</td><td>${printEscape(payrollStatusLabel(line))}</td></tr>`).join("") || '<tr><td colspan="7">لا توجد سجلات راتب</td></tr>';
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>كشف رواتب ${printEscape(employeeName)}</title><style>${salarySlipCss()} .salary-statement{padding:8mm}.salary-statement table{width:100%;border-collapse:collapse;margin-top:12px}.salary-statement th,.salary-statement td{border:1px solid #111;padding:7px;text-align:right}.salary-statement th{background:#f2f2f2}.salary-statement tr{break-inside:avoid;page-break-inside:avoid}</style></head><body><section class="report-sheet salary-statement"><header class="report-head"><div><div class="report-company">AJN</div><div class="report-title">كشف الرواتب السنوي</div></div><div class="report-meta">الموظف: ${printEscape(employeeName)}<br>تاريخ الطباعة: ${printEscape(dateOnly.format(new Date()))}</div></header><table><thead><tr><th>الفترة</th><th>الأساسي</th><th>المكافآت</th><th>الإضافي</th><th>الاستقطاعات</th><th>الصافي</th><th>الحالة</th></tr></thead><tbody>${rows}</tbody></table></section><script>window.onload=()=>window.print()<\/script></body></html>`);
  popup.document.close();
}

function openSimpleSalaryReceipt(line: SimpleSalary, employeeName: string, department?: string | null) {
  const popup = window.open("", "_blank", "width=860,height=720");
  if (!popup) throw new Error("تعذر فتح نافذة الطباعة");
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>وصل راتب ${printEscape(employeeName)}</title><style>${salarySlipCss()}</style></head><body><section class="report-sheet salary-slip"><header class="report-head"><div><div class="report-company">AJN</div><div class="report-title">وصل راتب موظف</div></div><div class="report-meta">${printEscape(line.month)}</div></header><div class="salary-person"><div class="field"><span>الموظف</span><b>${printEscape(employeeName)}</b></div><div class="field"><span>القسم</span><b>${printEscape(department || "—")}</b></div><div class="field"><span>الحالة</span><b>تم الصرف</b></div><div class="field"><span>تاريخ الصرف</span><b>${printEscape(textDate(line.paidAt))}</b></div></div><table class="salary-components"><thead><tr><th>البيان</th><th>المبلغ</th></tr></thead><tbody><tr><td>الراتب الأساسي</td><td>${printEscape(money.format(line.baseSalary))}</td></tr><tr><td>المكافأة</td><td>${printEscape(money.format(line.bonus))}</td></tr><tr><td>الخصم</td><td>${printEscape(money.format(line.deduction))}</td></tr></tbody></table><div class="salary-net"><span>صافي الراتب</span><b>${printEscape(money.format(line.netSalary))}</b></div></section><script>window.onload=()=>window.print()<\/script></body></html>`);
  popup.document.close();
}

function textDate(value: string | null | undefined, withTime = false) {
  if (!value) return "غير محدد";
  const valueDate = new Date(value);
  return Number.isNaN(valueDate.getTime()) ? value : (withTime ? dateTime : dateOnly).format(valueDate);
}

function statusLabel(status: string) {
  return ({ new: "جديدة", accepted: "تم استلام المهمة", in_progress: "جاري العمل", review: "بانتظار اعتماد المدير", completed: "مكتملة", cancelled: "ملغاة", preparing: "تجهيز", ready: "جاهز", active: "نشط" } as Record<string, string>)[status] ?? status;
}

function priorityClass(priority: string) {
  return priority === "urgent" || priority === "high"
    ? "bg-destructive/10 text-destructive"
    : priority === "low" ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary";
}

function WorkflowProgress({ task }: { task: Task }) {
  if (!task.workflow?.steps?.length) return null;
  const current = getTaskWorkflowStage(
    { department: task.workflow.department, label: task.workflow.label, taskTypes: [], steps: task.workflow.steps.map((step) => ({ ...step, actionLabel: "" })) },
    task.workflow.stage,
  );
  const currentIndex = task.workflow.steps.findIndex((step) => step.id === current.id);
  return <section aria-label="مراحل تنفيذ المهمة" className="rounded-xl border border-border bg-muted/25 p-3">
    <div className="mb-3 flex items-center justify-between gap-3">
      <h3 className="text-sm font-extrabold">مسار {task.workflow.label}</h3>
      <span className="text-xs font-bold text-primary">{task.workflow.stageLabel}</span>
    </div>
    <ol className="flex overflow-x-auto pb-1">
      {task.workflow.steps.map((step, index) => <li key={step.id} className="flex min-w-24 flex-1 flex-col items-center gap-2 text-center text-[11px]">
        <span className={`grid size-6 place-items-center rounded-full border text-xs ${index <= currentIndex ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background text-muted-foreground"}`}>{index < currentIndex ? "✓" : index + 1}</span>
        <span className={index <= currentIndex ? "font-bold text-foreground" : "text-muted-foreground"}>{step.label}</span>
      </li>)}
    </ol>
  </section>;
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="flex items-center justify-between gap-3"><h2 className="text-base font-extrabold text-foreground">{children}</h2>{action}</div>;
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-7 text-center text-sm text-muted-foreground">{children}</div>;
}

function Failure({ title, error, onRetry }: { title: string; error: unknown; onRetry?: () => void }) {
  const details = error instanceof Error ? error.message.replace(/^HTTP\s+\d+:\s*/, "") : "تعذر جلب البيانات حالياً";
  const requestId = typeof error === "object" && error && "requestId" in error ? String((error as { requestId?: string }).requestId ?? "") : "";
  return <div className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive"><strong>{title}</strong><div className="mt-1">{details}</div>{requestId ? <div className="mt-2 font-mono text-[11px] text-destructive/80" dir="ltr">Request ID: {requestId}</div> : null}{onRetry ? <Button type="button" size="sm" variant="outline" className="mt-3 min-h-10 border-destructive/30 bg-background text-destructive hover:text-destructive" onClick={onRetry}>إعادة المحاولة</Button> : null}</div>;
}

function WorkspaceSkeleton() {
  return <div className="space-y-4" aria-label="جاري تحميل مساحة العمل"><div className="h-32 animate-pulse rounded-2xl bg-muted" /><div className="grid gap-4 sm:grid-cols-3">{[1, 2, 3].map((item) => <div key={item} className="h-24 animate-pulse rounded-2xl bg-muted" />)}</div></div>;
}

function PortalLogin({ onDone }: { onDone: (user: AdminMe) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const user = await loginAdmin(username.trim(), password);
      onDone(user);
    }
    catch (reason: unknown) {
      if (isSessionDecision(reason) && typeof window !== "undefined" && window.confirm(reason.message)) {
        try {
          const user = await loginAdmin(username.trim(), password, { forceReplace: true });
          onDone(user);
        } catch (retryReason: unknown) {
          setError(apiErrorMessage(retryReason, "تعذر تسجيل الدخول"));
        }
      } else if (!isSessionDecision(reason)) {
        setError(apiErrorMessage(reason, "بيانات الدخول غير صحيحة"));
      }
    }
    finally { setBusy(false); }
  }
  return <main className="grid min-h-dvh place-items-center bg-background px-5" dir="rtl">
    <form onSubmit={submit} className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-sm">
      <div className="mb-6 flex items-center gap-3"><span className="grid h-11 w-11 place-items-center rounded-xl bg-primary text-primary-foreground"><UsersRound className="h-5 w-5" /></span><div><h1 className="font-extrabold">بوابة موظفي AJN</h1><p className="mt-1 text-xs text-muted-foreground">ادخل لمهامك وحجوزاتك ومستحقاتك</p></div></div>
      {error ? <div className="mb-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div> : null}
      <div className="space-y-3"><Input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="اسم المستخدم" autoComplete="username" /><Input value={password} onChange={(event) => setPassword(event.target.value)} placeholder="كلمة المرور" type="password" autoComplete="current-password" /><Button className="h-11 w-full" disabled={busy || !username || !password}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "تسجيل الدخول"}</Button></div>
    </form>
  </main>;
}

const PORTAL_TABS = ["attendance", "followups", "tasks", "work", "bookings", "salary", "notifications", "account"] as const;

/** "?tab=…" for a valid requested portal tab in the current URL, else "". */
function requestedTabQuery(): string {
  return attendanceReturnQuery(window.location.search);
}

export default function UnifiedStaffPortal() {
  const [, navigate] = useLocation();
  const portalSearch = useSearch();
  const [me, setMe] = useState<AdminMe | null | undefined>(undefined);
  const [sessionLoadError, setSessionLoadError] = useState<unknown>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>(() => {
    const value = new URLSearchParams(window.location.search).get("tab");
    return (PORTAL_TABS as readonly string[]).includes(value ?? "") ? value as Tab : "home";
  });
  useEffect(() => {
    const requested = new URLSearchParams(portalSearch).get("tab");
    setTab((PORTAL_TABS as readonly string[]).includes(requested ?? "") ? requested as Tab : "home");
  }, [portalSearch]);
  const { toast } = useToast();
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [salaryDetails, setSalaryDetails] = useState<SimpleSalary | null>(null);
  useEffect(() => {
    let active = true;
    void fetchAdminMe({ force: true }).then((user) => {
      if (!active) return;
      setMe(user);
      const onLoginRoute = window.location.pathname === "/staff/login";
      // Carry the requested tab (e.g. "راتبي" links to ?tab=salary) through the
      // login screen so the employee lands where they were going.
      if (user && onLoginRoute) navigate(`/staff${requestedTabQuery()}`, { replace: true });
      if (!user && !onLoginRoute) navigate(`/staff/login${requestedTabQuery()}`, { replace: true });
    }).catch((cause) => { if (active) setSessionLoadError(cause); });
    return () => { active = false; };
  }, [navigate, sessionAttempt]);
  const dashboard = useQuery({ queryKey: ["staff-portal", "dashboard"], queryFn: () => adminFetch<any>("/staff/portal/dashboard"), enabled: Boolean(me) });
  const bookings = useQuery({ queryKey: ["staff-portal", "bookings"], queryFn: () => adminFetch<{ today: string; data: Booking[] }>("/staff/portal/bookings"), enabled: Boolean(me) });
  const notifications = useQuery({ queryKey: ["staff-portal", "notifications"], queryFn: () => adminFetch<{ data: Notice[] }>("/staff/portal/notifications"), enabled: Boolean(me) });
  const salary = useQuery({ queryKey: ["staff-portal", "salary"], queryFn: () => adminFetch<{ data: SimpleSalary[]; current: SimpleSalary | null }>("/staff/portal/salary"), enabled: Boolean(me) });
  const tasks = (dashboard.data?.tasks ?? []) as Task[];
  const bookingRows = bookings.data?.data ?? [];
  const unread = (notifications.data?.data ?? []).filter((notice) => !notice.readAt).length;
  const today = dashboard.data?.today ?? "";
  const todayBookings = bookingRows.filter((booking) => booking.date === today);
  const upcomingBookings = bookingRows.filter((booking) => booking.date && booking.date >= today).slice(0, 6);
  const nextTask = tasks.find((task) => ["new", "accepted", "in_progress"].includes(task.status));
  const sessionError = dashboard.error ?? bookings.error ?? notifications.error;

  useEffect(() => {
    if (apiErrorStatus(sessionError) !== 401) return;
    void logoutAdmin().finally(() => {
      setMe(null);
      navigate("/staff/login", { replace: true });
    });
  }, [navigate, sessionError]);

  const taskAction = useMutation({
    mutationFn: async ({ task, statusAction }: { task: Task; statusAction: "accept" | "start" }) => adminFetch(`/admin/tasks/${task.id}/progress`, { method: "POST", body: JSON.stringify({ items: [], statusAction }) }),
    onSuccess: (_data, variables) => { queryClient.invalidateQueries({ queryKey: ["staff-portal", "dashboard"] }); toast({ title: variables.statusAction === "accept" ? "تم استلام المهمة" : "بدأ العمل بالمهمة" }); },
    onError: (error: any) => toast({ variant: "destructive", title: "تعذر تحديث المهمة", description: error?.message }),
  });
  const signOut = async () => {
    await logoutAdmin();
    setMe(null);
    navigate("/staff/login", { replace: true });
  };

  const selectTab = (next: Tab) => { setTab(next); window.history.replaceState(null, "", next === "home" ? "/staff" : `/staff?tab=${next}`); };
  const navigation = useMemo(() => [
    { id: "home" as Tab, label: "الرئيسية", icon: Home }, { id: "attendance" as Tab, label: "حضوري", icon: Clock3 }, { id: "followups" as Tab, label: "متابعات العملاء", icon: CalendarDays }, { id: "tasks" as Tab, label: "مهامي", icon: ClipboardCheck }, { id: "work" as Tab, label: "الأوامر", icon: MessagesSquare }, { id: "bookings" as Tab, label: "حجوزاتي", icon: CalendarDays }, { id: "salary" as Tab, label: "راتبي", icon: WalletCards }, { id: "notifications" as Tab, label: "الإشعارات", icon: Bell }, { id: "account" as Tab, label: "حسابي", icon: UserRound },
  ], []);

  if (sessionLoadError) return <SessionLoadError error={sessionLoadError} onRetry={() => { setSessionLoadError(null); setSessionAttempt((value) => value + 1); }} />;
  if (me === undefined) return <div className="grid min-h-dvh place-items-center bg-background"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>;
  if (!me) return <PortalLogin onDone={(user) => { setMe(user); navigate(`/staff${requestedTabQuery()}`, { replace: true }); }} />;

  const account = dashboard.data?.staff;
  return <div className="min-h-dvh bg-muted/35 text-foreground" dir="rtl">
    <aside className="fixed inset-y-0 right-0 z-20 hidden w-64 border-l border-border bg-card p-4 lg:flex lg:flex-col">
      <div className="mb-7 flex items-center gap-3 px-2"><span className="grid h-10 w-10 place-items-center rounded-xl bg-primary text-primary-foreground"><UsersRound className="h-5 w-5" /></span><div><div className="font-extrabold">بوابة موظفي AJN</div><div className="text-xs text-muted-foreground">مساحة العمل اليومية</div></div></div>
      <nav className="space-y-1">{navigation.map((item) => <Button variant="ghost" key={item.id} type="button" onClick={() => selectTab(item.id)} className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-right text-sm font-semibold transition-colors ${tab === item.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}><item.icon className="h-4 w-4" />{item.label}{item.id === "notifications" && unread ? <span className="mr-auto rounded-full bg-destructive px-2 py-0.5 text-[11px] text-destructive-foreground">{unread}</span> : null}</Button>)}</nav>
      <div className="mt-5 border-t border-border pt-4 text-xs text-muted-foreground">
        {hasPerm(me, "koshas") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/staff/koshas"><PackageSearch className="h-4 w-4" />بوابة الكوشات</a> : null}
        {hasPerm(me, "photography") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/staff/photography"><QrCode className="h-4 w-4" />بوابة التصوير</a> : null}
        {hasPerm(me, "warehouse_issue") || hasPerm(me, "booking_assets_manage") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/admin/assets"><Archive className="h-4 w-4" />المخزون و QR</a> : null}
        {hasPerm(me, "staff") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/admin/attendance"><Clock3 className="h-4 w-4" />الحضور</a> : null}
        {hasPerm(me, "approvals.view") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/admin/approvals?tab=requests"><ShieldCheck className="h-4 w-4" />الطلبات الإدارية</a> : null}
        {hasPerm(me, "staff") ? <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/admin/hr/performance"><UsersRound className="h-4 w-4" />أدائي</a> : null}
        <a className="mb-3 flex min-h-10 items-center gap-3 hover:text-foreground" href="/admin/messages"><MessageCircle className="h-4 w-4" />الرسائل</a>
      </div>
      <Button variant="ghost" type="button" onClick={() => void signOut()} className="mt-auto flex min-h-11 items-center gap-3 px-3 text-sm font-semibold text-muted-foreground hover:text-destructive"><LogOut className="h-4 w-4" />تسجيل الخروج</Button>
    </aside>

    <main className="mx-auto max-w-7xl px-4 pb-24 pt-5 lg:mr-64 lg:px-8 lg:pb-10">
      <header className="mb-6 flex items-start justify-between gap-4"><div className="flex min-w-0 items-center gap-3"><EmployeeAvatar name={account?.name || me.fullName || me.username} photoUrl={account?.photoUrl ?? me.photoUrl} size={64} /><div className="min-w-0"><div className="mb-1 text-sm text-muted-foreground">مرحباً، {account?.name || me.fullName || me.username}</div><h1 className="text-2xl font-black tracking-tight">{tab === "home" ? "ما الذي لدي اليوم؟" : ({ attendance: "حضوري", followups: "متابعات العملاء", tasks: "مهامي", work: "أوامر العمل والمحادثات", bookings: "حجوزاتي", notifications: "الإشعارات", account: "حسابي" } as Record<string, string>)[tab]}</h1><p className="mt-1 text-sm text-muted-foreground">{[account?.jobTitle || me.jobTitle, account?.department || me.department].filter(Boolean).join(" · ") || "بوابة عملك الموحدة"}</p></div></div><Button variant="ghost" type="button" onClick={() => selectTab("notifications")} className="relative grid h-11 w-11 place-items-center rounded-xl border border-border bg-card text-muted-foreground hover:text-foreground"><Bell className="h-5 w-5" />{unread ? <span className="absolute left-1 top-1 h-2.5 w-2.5 rounded-full bg-destructive" /> : null}</Button></header>

      {dashboard.isError ? <Failure title="تعذر تحميل مساحة العمل" error={dashboard.error} onRetry={() => void dashboard.refetch()} /> : null}
      {tab === "followups" ? <Suspense fallback={<WorkspaceSkeleton />}><CustomerFollowupsPage mode="staff" /></Suspense> : null}
      {tab === "attendance" ? <AttendanceTodayCard detailed /> : null}
      {tab === "home" ? <CustomerFollowupReminder /> : null}
      {tab === "home" && dashboard.isLoading ? <WorkspaceSkeleton /> : null}
      {tab === "home" && !dashboard.isLoading ? <div className="space-y-6">
        <section className="grid gap-4 lg:grid-cols-[1.25fr_.75fr]">
          <div className="rounded-2xl bg-primary p-5 text-primary-foreground"><div className="flex items-start justify-between gap-3"><div><p className="text-sm text-primary-foreground/75">الخطوة التالية</p><h2 className="mt-2 text-xl font-black">{nextTask?.title ?? todayBookings[0]?.customer ?? "يومك مرتب"}</h2><p className="mt-2 max-w-xl text-sm leading-6 text-primary-foreground/80">{nextTask ? (nextTask.dueAt ? `موعد الإنجاز: ${textDate(nextTask.dueAt, true)}` : "هذه المهمة بانتظار البدء") : todayBookings[0] ? `${todayBookings[0].service} · ${todayBookings[0].location ?? "الموقع سيظهر في التفاصيل"}` : "لا توجد مهمة أو حجز عاجل الآن."}</p></div><CalendarDays className="h-6 w-6 text-primary-foreground/80" /></div>{nextTask ? <Button variant="secondary" className="mt-5 min-h-11" onClick={() => nextTask.status === "new" ? taskAction.mutate({ task: nextTask, statusAction: "accept" }) : nextTask.status === "accepted" ? taskAction.mutate({ task: nextTask, statusAction: "start" }) : setSelectedTaskId(nextTask.id)} disabled={taskAction.isPending}>{taskAction.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : nextTask.status === "new" ? "استلام المهمة" : nextTask.status === "accepted" ? "بدء العمل" : "فتح تفاصيل المهمة"}</Button> : null}</div>
          <dl className="grid grid-cols-3 divide-x divide-x-reverse divide-border rounded-2xl border border-border bg-card"><div className="p-4"><dt className="text-xs text-muted-foreground">مهام اليوم</dt><dd className="mt-2 text-2xl font-black">{dashboard.data?.summary.todayTasks ?? "—"}</dd></div><div className="p-4"><dt className="text-xs text-muted-foreground">حجوزات اليوم</dt><dd className="mt-2 text-2xl font-black">{bookings.isLoading ? "…" : todayBookings.length}</dd></div><div className="p-4"><dt className="text-xs text-muted-foreground">متأخرة</dt><dd className="mt-2 text-2xl font-black text-destructive">{dashboard.data?.summary.overdueTasks ?? "—"}</dd></div></dl>
        </section>
        <AttendanceTodayCard onOpenHistory={() => selectTab("attendance")} />
        <section className="grid gap-6 xl:grid-cols-[1.25fr_.75fr]">
          <div className="rounded-2xl border border-border bg-card p-5"><SectionTitle action={<Button variant="ghost" className="text-sm font-bold text-primary" onClick={() => selectTab("tasks")}>كل المهام</Button>}>جدول اليوم</SectionTitle><div className="mt-4 divide-y divide-border">{[...tasks.filter((task) => task.dueAt?.slice(0, 10) === today), ...todayBookings.map((booking) => ({ ...booking, kind: "booking" as const }))].slice(0, 8).map((item: any) => <div key={`${item.kind ?? "task"}-${item.id}`} className="flex items-center gap-3 py-3"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">{item.kind === "booking" ? <CalendarDays className="h-4 w-4" /> : <ClipboardCheck className="h-4 w-4" />}</span><div className="min-w-0 flex-1"><div className="truncate font-bold">{item.kind === "booking" ? item.customer : item.title}</div><div className="mt-1 text-xs text-muted-foreground">{item.kind === "booking" ? `${item.service} · ${item.time ?? "الوقت يحدد لاحقاً"}` : textDate(item.dueAt, true)}</div></div><span className="text-xs font-semibold text-muted-foreground">{item.kind === "booking" ? statusLabel(item.status) : statusLabel(item.status)}</span></div>)}</div>{!tasks.length && !todayBookings.length ? <Empty>لا توجد مواعيد أو مهام مسجلة اليوم.</Empty> : null}</div>
          <div className="space-y-6"><div className="rounded-2xl border border-border bg-card p-5"><SectionTitle action={<Button variant="ghost" className="text-sm font-bold text-primary" onClick={() => selectTab("notifications")}>عرض الكل</Button>}>إشعارات جديدة</SectionTitle><div className="mt-3 space-y-1">{notifications.isError ? <Failure title="تعذر تحميل الإشعارات" error={notifications.error} onRetry={() => void notifications.refetch()} /> : (notifications.data?.data ?? []).slice(0, 4).map((notice) => <Button variant="ghost" key={notice.id} type="button" onClick={() => { if (!notice.readAt) void adminFetch(`/staff/portal/notifications/${notice.id}/read`, { method: "POST" }).then(() => queryClient.invalidateQueries({ queryKey: ["staff-portal", "notifications"] })); if (notice.href) window.location.href = notice.href; }} className={`w-full rounded-lg px-2 py-3 text-right ${notice.readAt ? "text-muted-foreground" : "bg-primary/5 text-foreground"}`}><div className="flex gap-2"><BellRing className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><div className="min-w-0"><div className="truncate text-sm font-bold">{notice.title}</div><div className="mt-1 line-clamp-2 text-xs">{notice.body}</div></div></div></Button>)}{notifications.isSuccess && !(notifications.data?.data ?? []).length ? <Empty>لا توجد إشعارات جديدة.</Empty> : null}</div></div>
          <div className="rounded-2xl border border-border bg-card p-5"><SectionTitle>الحضور</SectionTitle><div className="mt-3 flex items-center gap-3 text-sm"><span className={`h-2.5 w-2.5 rounded-full ${dashboard.data?.attendance?.checkOutAt ? "bg-muted-foreground" : "bg-status-success"}`} /><div><div className="font-bold">{dashboard.data?.attendance ? (dashboard.data.attendance.checkOutAt ? "اكتمل دوامك الأخير" : "أنت مسجل حضوراً") : "لا يوجد تسجيل حضور حديث"}</div><div className="mt-1 text-xs text-muted-foreground">{dashboard.data?.attendance ? textDate(dashboard.data.attendance.checkInAt, true) : ""}</div></div></div></div></div>
        </section>
      </div> : null}

      {tab === "tasks" && dashboard.isSuccess ? <div className="mb-5"><StaffPreparationGroups tasks={tasks} actorId={me.id} busy={taskAction.isPending} onOpen={setSelectedTaskId} onProgress={(task,statusAction)=>taskAction.mutate({task,statusAction})} departmentLabel={preparationDepartmentLabel} statusLabel={statusLabel}/></div> : null}
      {tab === "tasks" && dashboard.isLoading ? <WorkspaceSkeleton /> : null}
      {tab === "tasks" && dashboard.isError ? <Failure title="تعذر تحميل المهام المعيّنة" error={dashboard.error} onRetry={() => void dashboard.refetch()} /> : null}
      {tab === "tasks" && dashboard.isSuccess ? <section className="rounded-2xl border border-border bg-card"><div className="border-b border-border p-5"><SectionTitle action={hasPerm(me, "task_create") ? <a className="text-sm font-bold text-primary" href="/admin/tasks">إسناد وإدارة المهام</a> : undefined}>المهام المعيّنة لك</SectionTitle><p className="mt-1 text-sm text-muted-foreground">تُحفظ كل الإجراءات في سجل المهمة الأصلي.</p><Button type="button" variant="outline" size="compact" className="mt-3 gap-1.5" onClick={() => selectTab("work")}><MessagesSquare className="h-4 w-4" />أوامر العمل ومحادثات القسم</Button></div><div className="divide-y divide-border">{tasks.map((task) => <div key={task.id} className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><h3 className="font-extrabold">{task.title}</h3><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${priorityClass(task.priority)}`}>{task.priority === "urgent" ? "عاجلة" : task.priority === "high" ? "عالية" : task.priority === "low" ? "منخفضة" : "متوسطة"}</span></div>{task.customerName ? <p className="mt-1 text-sm font-bold text-foreground">الزبون: {task.customerName}</p> : null}{task.description ? <p className="mt-1 line-clamp-3 whitespace-pre-line rounded-lg bg-muted/50 px-2.5 py-1.5 text-sm leading-6 text-foreground">{task.description}</p> : null}<p className="mt-2 text-xs text-muted-foreground">{task.dueAt ? `موعد الإنجاز: ${textDate(task.dueAt, true)}` : "بدون موعد محدد"}</p></div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-muted px-2 py-1 text-xs font-bold text-muted-foreground">{statusLabel(task.status)}</span>{task.status === "new" ? <Button size="sm" className="min-h-10" onClick={() => taskAction.mutate({ task, statusAction: "accept" })} disabled={taskAction.isPending}>استلام</Button> : null}{task.status === "accepted" ? <Button size="sm" className="min-h-10" onClick={() => taskAction.mutate({ task, statusAction: "start" })} disabled={taskAction.isPending}>بدء العمل</Button> : null}<Button size="sm" variant="outline" className="min-h-10" onClick={() => setSelectedTaskId(task.id)}>التفاصيل</Button></div></div>)}{!tasks.length ? <div className="p-5"><Empty>لا توجد مهام معينة لك الآن.</Empty></div> : null}</div></section> : null}

      {tab === "work" ? <WorkCommandCenter mode="staff" /> : null}

      {tab === "bookings" ? <section className="space-y-4"><div className="rounded-2xl border border-border bg-card p-5"><SectionTitle>الحجوزات المعينة لك</SectionTitle><p className="mt-1 text-sm text-muted-foreground">تُعرض الحجوزات الأصلية فقط؛ فتح التفاصيل ينقلك إلى بوابة الخدمة المناسبة.</p></div>{bookings.isLoading ? <WorkspaceSkeleton /> : null}{bookings.isError ? <Failure title="تعذر تحميل الحجوزات" error={bookings.error} onRetry={() => void bookings.refetch()} /> : null}<div className="grid gap-4 md:grid-cols-2">{upcomingBookings.map((booking) => <a key={`${booking.source}-${booking.id}`} href={booking.href} className="rounded-2xl border border-border bg-card p-5 transition-colors hover:border-primary/50"><div className="flex items-start justify-between gap-3"><div className="min-w-0"><div className="text-xs font-bold text-primary">{booking.service}</div><h3 className="mt-1 truncate text-lg font-extrabold">{booking.customer}</h3></div><ChevronLeft className="h-5 w-5 text-muted-foreground" /></div><div className="mt-5 space-y-2 text-sm text-muted-foreground"><div className="flex items-center gap-2"><CalendarDays className="h-4 w-4" />{booking.date ?? "غير محدد"}{booking.time ? ` · ${booking.time}` : ""}</div><div className="flex items-center gap-2"><MapPin className="h-4 w-4" />{booking.location ?? "الموقع غير محدد"}</div></div><div className="mt-4 text-xs font-bold text-muted-foreground">{statusLabel(booking.status)}</div></a>)}</div>{bookings.isSuccess && !upcomingBookings.length ? <Empty>لا توجد حجوزات مخصصة لك حالياً.</Empty> : null}</section> : null}

      {tab === "notifications" ? <section className="rounded-2xl border border-border bg-card"><div className="border-b border-border p-5"><SectionTitle>كل الإشعارات</SectionTitle></div><div className="divide-y divide-border">{notifications.isLoading ? <div className="p-5"><WorkspaceSkeleton /></div> : null}{notifications.isError ? <div className="p-5"><Failure title="تعذر تحميل الإشعارات" error={notifications.error} onRetry={() => void notifications.refetch()} /></div> : null}{(notifications.data?.data ?? []).map((notice) => <Button variant="ghost" key={notice.id} type="button" onClick={() => { if (!notice.readAt) void adminFetch(`/staff/portal/notifications/${notice.id}/read`, { method: "POST" }).then(() => queryClient.invalidateQueries({ queryKey: ["staff-portal", "notifications"] })); if (notice.href) window.location.href = notice.href; }} className={`flex w-full gap-3 p-5 text-right hover:bg-muted/35 ${notice.readAt ? "text-muted-foreground" : "bg-primary/5"}`}><Bell className="mt-0.5 h-5 w-5 shrink-0 text-primary" /><div className="min-w-0 flex-1"><div className="font-extrabold">{notice.title}</div><p className="mt-1 text-sm leading-6">{notice.body}</p><div className="mt-2 text-xs">{textDate(notice.createdAt, true)}</div></div></Button>)}{notifications.isSuccess && !(notifications.data?.data ?? []).length ? <div className="p-5"><Empty>لا توجد إشعارات.</Empty></div> : null}</div></section> : null}

      {tab === "salary" ? <section className="space-y-4"><div className="rounded-2xl border border-border bg-card p-5"><SectionTitle>راتبي</SectionTitle><p className="mt-1 text-sm text-muted-foreground">هذه البيانات تخصك فقط.</p></div>{salary.isLoading ? <WorkspaceSkeleton /> : null}{salary.isError ? <Failure title="تعذر تحميل بيانات الراتب" error={salary.error} onRetry={() => void salary.refetch()} /> : null}{salary.data?.current ? <><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[["الشهر", salary.data.current.month], ["الراتب الأساسي", money.format(salary.data.current.baseSalary)], ["المكافأة", money.format(salary.data.current.bonus)], ["الخصم", money.format(salary.data.current.deduction)], ["الصافي", money.format(salary.data.current.netSalary)], ["المستلم من الراتب", money.format(salary.data.current.amountPaid)], ["المتبقي من الراتب", money.format(salary.data.current.remaining)]].map(([label, value]) => <div key={String(label)} className="rounded-xl border border-border bg-card p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 font-extrabold">{value}</p></div>)}</div><div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 text-sm"><div><b>{salaryPaymentLabel(salary.data.current)}</b>{salary.data.current.paidAt ? <p className="mt-2 text-muted-foreground">تاريخ الصرف: {textDate(salary.data.current.paidAt)}</p> : null}</div>{salary.data.current.paymentStatus === "paid" ? <Button type="button" variant="outline" className="min-h-11" onClick={() => openSimpleSalaryReceipt(salary.data.current!, account?.name ?? me.fullName ?? me.username, account?.department)}>عرض وصل الراتب</Button> : null}</div></> : salary.isSuccess ? <Empty>لا يوجد راتب مسجل لك حالياً.</Empty> : null}<section className="rounded-2xl border border-border bg-card"><div className="border-b border-border p-5"><SectionTitle>سجل الرواتب</SectionTitle></div><div className="overflow-x-auto"><table className="w-full min-w-[730px] text-sm"><thead className="bg-muted/40 text-right"><tr>{["الشهر", "الأساسي", "المكافأة", "الخصم", "الصافي", "المستلم", "المتبقي", "الحالة", "تاريخ الصرف", ""].map((label, index) => <th key={`${label}-${index}`} className="p-3">{label}</th>)}</tr></thead><tbody>{salary.data?.data.map((line) => <tr key={line.id} className="border-t border-border"><td className="p-3">{line.month}</td><td>{money.format(line.baseSalary)}</td><td>{money.format(line.bonus)}</td><td>{money.format(line.deduction)}</td><td className="font-bold">{money.format(line.netSalary)}</td><td>{money.format(line.amountPaid)}</td><td>{money.format(line.remaining)}</td><td>{salaryPaymentLabel(line)}</td><td>{textDate(line.paidAt)}</td><td><Button type="button" size="sm" variant="outline" onClick={() => setSalaryDetails(line)}>التفاصيل</Button></td></tr>)}</tbody></table></div></section></section> : null}
      {tab === "account" ? <section className="space-y-5"><div className="rounded-2xl border border-border bg-card p-5"><div className="flex items-center gap-3"><EmployeeAvatar name={account?.name || me.fullName || me.username} photoUrl={account?.photoUrl ?? me.photoUrl} size={96} /><div className="min-w-0"><h2 className="break-words text-lg font-extrabold">{account?.name || me.fullName || me.username}</h2><p className="mt-1 text-sm text-muted-foreground">{[account?.jobTitle || me.jobTitle, account?.department || me.department].filter(Boolean).join(" · ") || me.role}</p></div></div><dl className="mt-4 grid grid-cols-2 gap-3 text-sm"><div><dt className="text-xs text-muted-foreground">الرقم الوظيفي</dt><dd className="mt-1 font-bold">#{account?.id ?? me.id}</dd></div><div><dt className="text-xs text-muted-foreground">القسم</dt><dd className="mt-1 font-bold">{account?.department || "عام"}</dd></div><div><dt className="text-xs text-muted-foreground">الدور</dt><dd className="mt-1 font-bold">{account?.role ?? me.role}</dd></div><div><dt className="text-xs text-muted-foreground">الصلاحيات</dt><dd className="mt-1 font-bold">{(account?.permissions ?? me.permissions).length}</dd></div></dl><Button type="button" variant="outline" className="mt-5 min-h-11 w-full lg:hidden" onClick={() => void signOut()}><LogOut className="h-4 w-4" />تسجيل الخروج</Button></div></section> : null}
      <StaffTaskDialog taskId={selectedTaskId} open={selectedTaskId !== null} onOpenChange={(open) => { if (!open) setSelectedTaskId(null); }} />
      <Dialog open={Boolean(salaryDetails)} onOpenChange={(open) => { if (!open) setSalaryDetails(null); }}><DialogContent dir="rtl"><DialogHeader><DialogTitle>تفاصيل الراتب</DialogTitle></DialogHeader>{salaryDetails ? <div className="space-y-3 text-sm"><p>الشهر: <b>{salaryDetails.month}</b></p><dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 p-4"><div><dt>الراتب الأساسي</dt><dd className="mt-1 font-bold">{money.format(salaryDetails.baseSalary)}</dd></div><div><dt>المكافأة</dt><dd className="mt-1 font-bold">{money.format(salaryDetails.bonus)}</dd></div><div><dt>الخصم</dt><dd className="mt-1 font-bold">{money.format(salaryDetails.deduction)}</dd></div><div><dt>الصافي</dt><dd className="mt-1 font-bold text-primary">{money.format(salaryDetails.netSalary)}</dd></div><div><dt>المستلم من الراتب</dt><dd className="mt-1 font-bold text-emerald-700">{money.format(salaryDetails.amountPaid)}</dd></div><div><dt>المتبقي من الراتب</dt><dd className="mt-1 font-bold text-primary">{money.format(salaryDetails.remaining)}</dd></div></dl><p>الحالة: <b>{salaryPaymentLabel(salaryDetails)}</b></p>{salaryDetails.paidAt ? <p>تاريخ الصرف: <b>{textDate(salaryDetails.paidAt)}</b></p> : null}<section className="rounded-xl border"><div className="border-b p-3 font-bold">حركات الراتب</div>{salaryDetails.movements.length ? <div className="divide-y">{salaryDetails.movements.map((movement) => <div key={movement.id} className="p-3"><div className="flex items-center justify-between gap-3"><b>{movement.type === "bonus" ? "مكافأة" : movement.type === "deduction" ? "استقطاع" : "تعديل راتب"}</b><span className={movement.type === "deduction" ? "text-destructive" : "text-emerald-700"}>{movement.type === "deduction" ? "−" : "+"}{money.format(movement.amount)}</span></div><p className="mt-1 text-muted-foreground">{movement.reason}</p><p className="mt-1 text-xs text-muted-foreground">{movement.effectiveDate} · {movement.status}</p></div>)}</div> : <p className="p-3 text-muted-foreground">لا توجد حركات منفصلة لهذا الراتب.</p>}</section></div> : null}</DialogContent></Dialog>
    </main>
    <nav aria-label="أقسام بوابة الموظف" className="fixed inset-x-0 bottom-0 z-30 flex overflow-x-auto border-t border-border bg-card pb-[env(safe-area-inset-bottom)] lg:hidden">{navigation.map((item) => <Button variant="ghost" key={item.id} type="button" onClick={() => selectTab(item.id)} className={`relative flex min-h-16 min-w-20 shrink-0 flex-col items-center justify-center gap-1 text-[10px] font-bold ${tab === item.id ? "text-primary" : "text-muted-foreground"}`}><item.icon className="h-5 w-5" />{item.label}{item.id === "notifications" && unread ? <span className="absolute top-2 h-2 w-2 rounded-full bg-destructive" /> : null}</Button>)}</nav>
  </div>;
}

function StaffTaskDialog({ taskId, open, onOpenChange }: { taskId: number | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { toast } = useToast();
  const detail = useQuery<Task>({
    queryKey: ["staff-portal", "task", taskId],
    queryFn: () => adminFetch(`/admin/tasks/${taskId}`),
    enabled: open && Boolean(taskId),
  });
  const [photos, setPhotos] = useState<TaskPhoto[]>([]);
  const [files, setFiles] = useState<TaskFile[]>([]);
  const [progressNote, setProgressNote] = useState("");
  const [completionNotes, setCompletionNotes] = useState("");
  const [completionPercent, setCompletionPercent] = useState(0);
  const [showProblem, setShowProblem] = useState(false);
  const [problemCategory, setProblemCategory] = useState("missing_item");
  const [problemNote, setProblemNote] = useState("");
  const [items, setItems] = useState<Array<{ id: number; title: string; requiredQuantity: number; completedQuantity: number }>>([]);
  useEffect(() => {
    setPhotos([]);
    setFiles([]);
    setProgressNote("");
    setCompletionNotes("");
    setCompletionPercent(0);
    setItems([]);
  }, [taskId]);
  useEffect(() => {
    if (!detail.data) return;
    setItems(detail.data.checklistItems ?? []);
    setCompletionNotes(detail.data.completionNotes ?? "");
    setCompletionPercent(detail.data.completionPercent ?? 0);
  }, [detail.data]);
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["staff-portal", "task", taskId] }),
      queryClient.invalidateQueries({ queryKey: ["staff-portal", "dashboard"] }),
      queryClient.invalidateQueries({ queryKey: ["staff-portal", "notifications"] }),
    ]);
  };
  const transition = useMutation({
    mutationFn: (action: "accept" | "advance") => adminFetch(`/admin/tasks/${taskId}/progress`, { method: "POST", body: JSON.stringify(action === "advance" ? { items: [], workflowAction: "advance" } : { items: [], statusAction: "accept" }) }),
    onSuccess: async (_data, action) => { await refresh(); toast({ title: action === "accept" ? "تم استلام المهمة" : "تم تحديث مرحلة التنفيذ" }); },
    onError: (error: any) => toast({ title: "تعذر تحديث حالة المهمة", description: error?.message, variant: "destructive" }),
  });
  const saveProgress = useMutation({
    mutationFn: async () => {
      await adminFetch(`/admin/tasks/${taskId}/progress`, { method: "POST", body: JSON.stringify({ items: items.map((item) => ({ id: item.id, completedQuantity: Number(item.completedQuantity) })), progressPercent: completionPercent }) });
      if (photos.length || files.length || progressNote.trim()) await adminFetch(`/admin/tasks/${taskId}/photos`, { method: "POST", body: JSON.stringify({ photos, files, progressNote }) });
    },
    onSuccess: async () => { setPhotos([]); setFiles([]); setProgressNote(""); await refresh(); toast({ title: "تم حفظ تقدم المهمة" }); },
    onError: (error: any) => toast({ title: "تعذر حفظ التقدم", description: error?.message, variant: "destructive" }),
  });
  const complete = useMutation({
    mutationFn: async () => {
      await adminFetch(`/admin/tasks/${taskId}/progress`, { method: "POST", body: JSON.stringify({ items: items.map((item) => ({ id: item.id, completedQuantity: Number(item.completedQuantity) })), progressPercent: 100 }) });
      return adminFetch(`/admin/tasks/${taskId}/complete`, { method: "POST", body: JSON.stringify({ photos, files, completionNotes }) });
    },
    onSuccess: async () => { setPhotos([]); setFiles([]); await refresh(); toast({ title: "تم تأكيد الإنجاز وإرسال المهمة للمراجعة" }); },
    onError: (error: any) => toast({ title: "تعذر تأكيد الإنجاز", description: error?.message, variant: "destructive" }),
  });
  const reportProblem = useMutation({
    mutationFn: () => adminFetch(`/admin/tasks/${taskId}/problem`, {
      method: "POST",
      body: JSON.stringify({ category: problemCategory, note: problemNote }),
    }),
    onSuccess: async () => {
      setShowProblem(false);
      setProblemNote("");
      await refresh();
      toast({ title: "تم إرسال المشكلة إلى المدير" });
    },
    onError: (error: any) =>
      toast({ title: "تعذر إرسال المشكلة", description: error?.message, variant: "destructive" }),
  });
  const removePhoto = useMutation({
    mutationFn: (photoId: number) => adminFetch(`/admin/tasks/${taskId}/photos/${photoId}`, { method: "DELETE" }),
    onSuccess: async () => { await refresh(); toast({ title: "تم حذف مرفق الإنجاز" }); },
    onError: (error: any) => toast({ title: "تعذر حذف المرفق", description: error?.message, variant: "destructive" }),
  });
  const task = detail.data;
  const locked = !task || ["review", "completed", "cancelled"].includes(task.status);

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent dir="rtl" className="max-w-3xl gap-0 p-0">
      <DialogHeader className="border-b border-border px-5 py-4 text-right">
        <DialogTitle>{task?.title || "تفاصيل المهمة"}</DialogTitle>
        <DialogDescription>{task?.taskNo || (taskId ? `المهمة #${taskId}` : "")}</DialogDescription>
      </DialogHeader>
      {detail.isLoading ? <div className="space-y-3 p-5"><div className="h-10 animate-pulse rounded-lg bg-muted" /><div className="h-36 animate-pulse rounded-lg bg-muted" /></div> : detail.isError ? <div className="p-5"><Failure title="تعذر تحميل تفاصيل المهمة" error={detail.error} onRetry={() => void detail.refetch()} /></div> : task ? <div className="space-y-5 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${priorityClass(task.priority)}`}>{task.priority === "urgent" ? "عاجلة" : task.priority === "high" ? "عالية" : task.priority === "low" ? "منخفضة" : "متوسطة"}</span><span className="rounded-full bg-muted px-2.5 py-1 text-xs font-bold text-muted-foreground">{statusLabel(task.status)}</span>{task.status === "new" ? <Button type="button" size="sm" className="min-h-10" disabled={transition.isPending} onClick={() => transition.mutate("accept")}>استلام المهمة</Button> : null}</div>
        <WorkflowProgress task={task} />
        <section className="space-y-3"><p className="text-sm leading-7 text-foreground">{task.description || "لا يوجد وصف إضافي."}</p><dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/35 p-3 text-sm"><div><dt className="text-xs text-muted-foreground">وقت البدء</dt><dd className="mt-1 font-bold">{textDate(task.startAt, true)}</dd></div><div><dt className="text-xs text-muted-foreground">الموعد النهائي</dt><dd className="mt-1 font-bold">{textDate(task.dueAt, true)}</dd></div><div><dt className="text-xs text-muted-foreground">القسم</dt><dd className="mt-1 font-bold">{task.department || "غير محدد"}</dd></div><div><dt className="text-xs text-muted-foreground">الموقع</dt><dd className="mt-1 font-bold">{task.location || "غير محدد"}</dd></div></dl>{task.notes ? <div className="rounded-lg border-r-4 border-primary bg-primary/5 p-3 text-sm"><strong>تعليمات المدير:</strong> {task.notes}</div> : null}</section>
        <section className="space-y-3"><h3 className="text-sm font-extrabold">صور وتوضيحات من المدير</h3><TaskPhotoGallery photos={task.managerPhotos ?? []} emptyText="لم يرفق المدير صوراً لهذه المهمة" /></section>
        {items.length ? <section className="space-y-2"><h3 className="text-sm font-extrabold">تقدم قائمة التنفيذ</h3>{items.map((item, index) => <label key={item.id} className="flex min-h-12 items-center gap-3 rounded-lg border border-border p-3"><span className="min-w-0 flex-1 text-sm font-bold">{item.title}</span><input disabled={locked} type="number" min="0" max={item.requiredQuantity} value={item.completedQuantity} onChange={(event) => setItems(items.map((current, currentIndex) => currentIndex === index ? { ...current, completedQuantity: Math.min(current.requiredQuantity, Math.max(0, Number(event.target.value))) } : current))} className="h-11 w-24 rounded-lg border bg-background px-2 text-center text-sm" /><span className="text-xs text-muted-foreground">/ {item.requiredQuantity}</span></label>)}</section> : null}
        <section className="space-y-3"><h3 className="text-sm font-extrabold">صور إنجاز الموظف</h3>{(task.employeePhotos ?? []).length ? <div className="space-y-3"><TaskPhotoGallery photos={task.employeePhotos ?? []} />{!locked ? <div className="flex flex-wrap gap-2">{(task.employeePhotos ?? []).filter((photo) => photo.id).map((photo, index) => <Button key={photo.id} type="button" size="sm" variant="outline" className="min-h-10 text-destructive hover:text-destructive" disabled={removePhoto.isPending} onClick={() => photo.id && removePhoto.mutate(photo.id)}>حذف صورة {index + 1}</Button>)}</div> : null}</div> : <p className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-sm text-muted-foreground">لم تتم إضافة صور إنجاز بعد</p>}</section>
        <section className="space-y-3"><h3 className="text-sm font-extrabold">فيديوهات ومستندات الإنجاز</h3><TaskFileList files={task.employeeFiles ?? []} onRemove={!locked ? (file) => file.id && removePhoto.mutate(file.id) : undefined} removing={removePhoto.isPending} /></section>
        {!locked ? <>
          {task.status !== "new" && task.workflow?.stage !== "executed" ? <Button type="button" className="min-h-12 w-full" disabled={transition.isPending} onClick={() => transition.mutate("advance")}>{transition.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : task.workflow?.nextActionLabel ?? "متابعة التنفيذ"}</Button> : null}
          <section className="rounded-xl border border-border p-3">
            <Button type="button" variant="outline" className="min-h-11 w-full" onClick={() => setShowProblem((current) => !current)}>يوجد مشكلة</Button>
            {showProblem ? <div className="mt-3 flex flex-col gap-3">
              <label htmlFor="task-problem-category" className="text-sm font-bold">نوع المشكلة</label>
              <select id="task-problem-category" value={problemCategory} onChange={(event) => setProblemCategory(event.target.value)} className="min-h-11 rounded-lg border bg-background px-3 text-sm">
                <option value="missing_item">عنصر ناقص</option><option value="delay">تأخير</option><option value="customer_absent">العميل غير موجود</option><option value="location_problem">مشكلة بالموقع</option><option value="equipment_problem">عطل بالمعدات</option><option value="need_help">أحتاج مساعدة</option><option value="other">أخرى</option>
              </select>
              <label htmlFor="task-problem-note" className="text-sm font-bold">ملاحظة مختصرة (اختياري)</label>
              <textarea id="task-problem-note" value={problemNote} onChange={(event) => setProblemNote(event.target.value)} rows={2} className="rounded-lg border bg-background p-3 text-sm" placeholder="اشرح المشكلة باختصار…" />
              <Button type="button" variant="destructive" className="min-h-11" disabled={reportProblem.isPending} onClick={() => reportProblem.mutate()}>{reportProblem.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "إرسال المشكلة"}</Button>
            </div> : null}
          </section>
          <TaskPhotoPicker photos={photos} onChange={setPhotos} label="صور إنجاز المهمة (اختياري)" description="يمكن التقاط عدة صور أو اختيارها من المعرض. الصور اختيارية ولا تمنع إكمال المهمة." />
          <TaskFilePicker files={files} onChange={setFiles} />
          <section className="space-y-3 rounded-xl border border-border p-3"><div className="flex items-center justify-between gap-3"><label htmlFor="task-progress-percent" className="text-sm font-extrabold">نسبة الإنجاز</label><output htmlFor="task-progress-percent" className="text-sm font-black text-primary">{completionPercent}%</output></div><input id="task-progress-percent" type="range" min="0" max="100" step="5" value={completionPercent} onChange={(event) => setCompletionPercent(Number(event.target.value))} className="min-h-11 w-full accent-primary" /><label htmlFor="task-progress-note" className="text-sm font-extrabold">ملاحظة تقدم (اختياري)</label><textarea id="task-progress-note" value={progressNote} onChange={(event) => setProgressNote(event.target.value)} rows={2} className="w-full rounded-lg border bg-background p-3 text-sm" placeholder="ما الذي تم إنجازه حتى الآن؟" /><Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" disabled={saveProgress.isPending} onClick={() => saveProgress.mutate()}>{saveProgress.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "حفظ التقدم"}</Button></section>
          <section className="space-y-3 rounded-xl border-2 border-primary/25 bg-primary/5 p-4"><div><h3 className="text-base font-extrabold">تم إنجاز المهمة</h3><p className="mt-1 text-xs text-muted-foreground">صور إنجاز المهمة وملاحظاتها اختيارية.</p></div><label className="space-y-2"><span className="text-sm font-bold">ملاحظات الإنجاز (اختياري)</span><textarea value={completionNotes} onChange={(event) => setCompletionNotes(event.target.value)} rows={3} className="w-full rounded-lg border bg-background p-3 text-sm" /></label><Button type="button" className="min-h-12 w-full gap-2" disabled={complete.isPending} onClick={() => complete.mutate()}>{complete.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCircle2 className="h-4 w-4" />تأكيد الإنجاز</>}</Button></section>
        </> : null}
        {(task.submittedAt || task.completedAt || task.completionNotes) ? <div className="rounded-lg bg-primary/5 p-3 text-sm">{task.submittedAt ? <p><strong>وقت إرسال الإنجاز:</strong> {textDate(task.submittedAt, true)}</p> : null}{task.completedAt ? <p className="mt-1"><strong>وقت الاعتماد:</strong> {textDate(task.completedAt, true)}</p> : null}{task.completionNotes ? <p className="mt-2"><strong>ملاحظات الإنجاز:</strong> {task.completionNotes}</p> : null}</div> : null}
        {(task.comments?.length ?? 0) > 0 ? <section><h3 className="mb-2 text-sm font-extrabold">ملاحظات وتحديثات المهمة</h3><div className="space-y-2">{task.comments?.map((comment) => <div key={comment.id} className="rounded-lg bg-muted/40 p-3 text-sm"><div className="flex items-center gap-2"><EmployeeAvatar name={comment.staff?.fullName || comment.staff?.username || "الموظف"} photoUrl={comment.staff?.photoUrl} size={32} /><b>{comment.staff?.fullName || comment.staff?.username || "الموظف"}</b></div><p className="mt-1 leading-6">{comment.body}</p><time className="mt-1 block text-xs text-muted-foreground">{textDate(comment.createdAt, true)}</time></div>)}</div></section> : null}
        {(task.timeline?.length ?? 0) > 0 ? <section><h3 className="mb-2 text-sm font-extrabold">سجل تنفيذ المهمة</h3><div className="space-y-2">{task.timeline?.map((entry) => <div key={entry.id} className="rounded-lg bg-muted/35 p-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><b>{entry.title}</b>{entry.metadata?.status ? <span className="rounded-full bg-background px-2 py-0.5 text-xs text-muted-foreground">{statusLabel(String(entry.metadata.status))}</span> : null}</div>{entry.body ? <p className="mt-1 leading-6">{entry.body}</p> : null}<div className="mt-2 flex items-center gap-2"><EmployeeAvatar name={entry.actorName || "النظام"} photoUrl={entry.actorPhotoUrl} size={32} /><p className="text-xs text-muted-foreground">{entry.actorName || "النظام"} · {textDate(entry.createdAt, true)}</p></div></div>)}</div></section> : null}
      </div> : null}
    </DialogContent>
  </Dialog>;
}
