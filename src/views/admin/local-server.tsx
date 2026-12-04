import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import {
  Activity,
  CheckCircle2,
  Clock3,
  Database,
  HardDrive,
  Laptop,
  Loader2,
  Network,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { adminFetch } from "./_lib";

type ProbeStatus = "ok" | "degraded" | "down" | "unknown";
type LocalServerHealth = {
  generatedAt: string;
  overallStatus: "healthy" | "degraded";
  application: { status: "online"; version: string; uptimeSeconds: number };
  database: { status: ProbeStatus; latencyMs: number | null; message: string };
  storage: { status: ProbeStatus; usedBytes: number | null; freeBytes: number | null; totalBytes: number | null; message: string };
  backup: { status: ProbeStatus; lastBackupAt: string | null; fileCount: number; message: string };
  localAddresses: string[];
  connectedDevices: Array<{ id: string; label: string; portal: string | null; lastActiveAt: string }>;
};

export default function LocalServerPage() {
  const desktop = typeof window !== "undefined" ? window.ajnDesktop : undefined;
  const [desktopLocal, setDesktopLocal] = useState(false);
  const [qr, setQr] = useState("");
  const query = useQuery<LocalServerHealth>({
    queryKey: ["admin", "local-server", "status"],
    queryFn: () => adminFetch("/admin/local-server/status"),
    refetchInterval: 30_000,
  });
  const check = useMutation({
    mutationFn: () => adminFetch<LocalServerHealth>("/admin/local-server/health-check", { method: "POST" }),
    onSuccess: (data) => query.refetch().then(() => data),
  });
  const backup = useMutation({
    mutationFn: () => adminFetch<{ ok: true; backupId: string; createdAt: string }>("/admin/local-server/backup", { method: "POST" }),
    onSuccess: () => { void query.refetch(); },
  });
  const serviceControl = useMutation({
    mutationFn: (action: "start" | "stop" | "restart") => {
      if (!desktop) throw new Error("Desktop control unavailable");
      return desktop.serviceControl(action);
    },
    onSuccess: () => { window.setTimeout(() => void query.refetch(), 2500); },
  });
  const primaryAddress = query.data?.localAddresses[0] ?? "";

  useEffect(() => {
    let active = true;
    if (desktop) void desktop.info().then((info) => { if (active) setDesktopLocal(info.runtimeMode === "local-authority"); }).catch(() => undefined);
    return () => { active = false; };
  }, [desktop]);

  useEffect(() => {
    let active = true;
    if (!primaryAddress) { setQr(""); return; }
    QRCode.toDataURL(primaryAddress, { width: 220, margin: 1, errorCorrectionLevel: "M" })
      .then((value) => { if (active) setQr(value); })
      .catch(() => { if (active) setQr(""); });
    return () => { active = false; };
  }, [primaryAddress]);

  if (query.isLoading) return <Skeleton className="h-[520px] rounded-2xl" />;
  if (query.isError || !query.data) return (
    <div className="rounded-2xl border border-status-danger/30 bg-status-danger/10 p-6 text-status-danger" dir="rtl">
      <div className="flex items-center gap-2 font-semibold"><TriangleAlert className="h-5 w-5" />تعذر تحميل حالة السيرفر المحلي</div>
      <p className="mt-2 text-sm">تحقق من تشغيل السيرفر ومن إعداد وضع التشغيل المحلي.</p>
      <Button className="mt-4" variant="outline" onClick={() => query.refetch()}><RefreshCw />إعادة المحاولة</Button>
    </div>
  );

  const data = query.data;
  const healthy = data.overallStatus === "healthy";
  return (
    <main className="space-y-5" dir="rtl">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold text-primary">مركز تشغيل AJN داخل المحل</p>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-foreground"><Server className="h-6 w-6 text-primary" />إدارة السيرفر المحلي</h1>
          <p className="mt-1 text-sm text-muted-foreground">حالة النظام الذي تتصل به أجهزة الموظفين عبر شبكة المحل.</p>
        </div>
        <Button variant="outline" onClick={() => check.mutate()} disabled={check.isPending}>
          {check.isPending ? <Loader2 className="animate-spin" /> : <Activity />}فحص النظام
        </Button>
      </header>

      <section className={`relative overflow-hidden rounded-2xl border p-5 ${healthy ? "border-status-success/30 bg-status-success/5" : "border-status-warning/30 bg-status-warning/5"}`}>
        <div className="absolute inset-y-0 right-0 w-1.5 bg-primary" />
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className={`grid h-11 w-11 place-items-center rounded-full ${healthy ? "bg-status-success/15 text-status-success" : "bg-status-warning/15 text-status-warning"}`}>
              {healthy ? <CheckCircle2 /> : <TriangleAlert />}
            </span>
            <div><p className="font-bold">{healthy ? "السيرفر يعمل بصورة طبيعية" : "السيرفر يعمل مع تنبيه يحتاج مراجعة"}</p><p className="text-xs text-muted-foreground">آخر فحص {dateTime(data.generatedAt)}</p></div>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="h-4 w-4 text-primary" />اتصال محلي محمي · الإصدار {data.application.version}</div>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatusCard icon={Server} label="حالة السيرفر" value="متصل" detail={`مدة التشغيل ${duration(data.application.uptimeSeconds)}`} status="ok" />
        <StatusCard icon={Database} label="قاعدة البيانات" value={data.database.message} detail={data.database.latencyMs === null ? "لا توجد استجابة" : `${data.database.latencyMs} ms`} status={data.database.status} />
        <StatusCard icon={HardDrive} label="التخزين المحلي" value={data.storage.message} detail={data.storage.usedBytes === null ? "الحجم غير متاح" : `${bytes(data.storage.usedBytes)} مستخدم`} status={data.storage.status} />
        <StatusCard icon={RotateCcw} label="آخر نسخة احتياطية" value={data.backup.lastBackupAt ? dateTime(data.backup.lastBackupAt) : "لا توجد نسخة بعد"} detail={`${data.backup.fileCount} ملف محفوظ`} status={data.backup.status} />
      </section>

      <section className="grid grid-cols-1 gap-4 xl:grid-cols-[1.15fr_.85fr]">
        <div id="connected-devices" className="rounded-2xl border border-border/40 bg-card p-5">
          <div className="flex items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 font-bold"><Network className="h-5 w-5 text-primary" />عنوان الشبكة المحلية</h2><p className="mt-1 text-xs text-muted-foreground">افتح هذا العنوان من أي جهاز متصل بواي فاي المحل.</p></div></div>
          {primaryAddress ? <div className="mt-5 grid gap-5 sm:grid-cols-[1fr_auto] sm:items-center"><div className="space-y-2">{data.localAddresses.map((address) => <a key={address} href={address} className="block rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 text-left font-mono text-sm text-primary hover:bg-primary/10" dir="ltr">{address}</a>)}<p className="text-xs text-muted-foreground">العنوان يعمل داخل شبكة المحل فقط ولا يفتح السيرفر للإنترنت العام.</p></div>{qr && <img src={qr} alt="رمز QR لفتح AJN على شبكة المحل" className="mx-auto h-40 w-40 rounded-xl border bg-white p-2" />}</div> : <p className="mt-5 rounded-xl bg-muted p-4 text-sm text-muted-foreground">لم يُكتشف عنوان شبكة خاص. تحقق من اتصال السيرفر بالراوتر.</p>}
        </div>

        <div className="rounded-2xl border border-border/40 bg-card p-5">
          <h2 className="flex items-center gap-2 font-bold"><Laptop className="h-5 w-5 text-primary" />الأجهزة المتصلة</h2>
          <p className="mt-1 text-xs text-muted-foreground">الجلسات النشطة خلال آخر 15 دقيقة.</p>
          <div className="mt-4 max-h-64 space-y-2 overflow-auto">
            {data.connectedDevices.length ? data.connectedDevices.map((device) => <div key={device.id} className="flex items-center gap-3 rounded-xl border border-border/30 p-3"><Smartphone className="h-4 w-4 text-primary" /><div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold">{device.label}</p><p className="text-xs text-muted-foreground">{device.portal || "AJN"} · {dateTime(device.lastActiveAt)}</p></div><span className="h-2 w-2 rounded-full bg-status-success" /></div>) : <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">لا توجد أجهزة نشطة غير هذا السيرفر حالياً.</p>}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-border/40 bg-card p-5">
        <h2 className="font-bold">إجراءات السيرفر</h2>
        <p className="mt-1 text-xs text-muted-foreground">النسخة اليدوية تُفحص قبل اعتمادها. الاستعادة تبقى معزولة ولا تُبدّل البيانات الفعالة من هذه الشاشة.</p>
        <div className="mt-4 flex flex-wrap gap-2"><Button disabled={backup.isPending} onClick={() => backup.mutate()}>{backup.isPending ? <Loader2 className="animate-spin" /> : <RotateCcw />}إنشاء نسخة احتياطية</Button><Button disabled variant="outline"><HardDrive />فحص نسخة للاستعادة</Button><Button variant="outline" onClick={() => document.getElementById("connected-devices")?.scrollIntoView({ behavior: "smooth" })}><Laptop />عرض الأجهزة المتصلة</Button></div>
        {desktopLocal ? <div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" disabled={serviceControl.isPending} onClick={() => serviceControl.mutate("start")}>تشغيل</Button><Button variant="outline" disabled={serviceControl.isPending} onClick={() => serviceControl.mutate("restart")}>إعادة تشغيل</Button><Button variant="destructive" disabled={serviceControl.isPending} onClick={() => { if (window.confirm("سيتم إيقاف AJN على جميع أجهزة المحل. هل تريد المتابعة؟")) serviceControl.mutate("stop"); }}>إيقاف</Button></div> : null}
        {backup.isSuccess ? <p className="mt-3 text-xs text-status-success">تم إنشاء النسخة والتحقق منها: {backup.data.backupId}</p> : null}
        {backup.isError ? <p className="mt-3 text-xs text-status-danger">تعذر إنشاء النسخة. راجع سجل السيرفر وإعداد pg_dump.</p> : null}
      </section>
    </main>
  );
}

function StatusCard({ icon: Icon, label, value, detail, status }: { icon: typeof Server; label: string; value: string; detail: string; status: ProbeStatus }) {
  const tone = status === "ok" ? "text-status-success" : status === "down" ? "text-status-danger" : "text-status-warning";
  return <article className="rounded-2xl border border-border/40 bg-card p-4"><div className="flex items-center justify-between"><span className="grid h-9 w-9 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="h-4 w-4" /></span><span className={`text-xs font-semibold ${tone}`}>{status === "ok" ? "سليم" : status === "down" ? "متوقف" : "تنبيه"}</span></div><p className="mt-4 text-xs text-muted-foreground">{label}</p><p className="mt-1 truncate font-bold text-foreground">{value}</p><p className="mt-1 text-xs text-muted-foreground">{detail}</p></article>;
}

function bytes(value: number) { const units = ["B", "KB", "MB", "GB", "TB"]; let size = value; let index = 0; while (size >= 1024 && index < units.length - 1) { size /= 1024; index += 1; } return `${size.toFixed(index ? 1 : 0)} ${units[index]}`; }
function duration(seconds: number) { const hours = Math.floor(seconds / 3600); const minutes = Math.floor((seconds % 3600) / 60); return hours ? `${hours}س ${minutes}د` : `${minutes} دقيقة`; }
function dateTime(value: string) { return new Date(value).toLocaleString("ar-IQ-u-nu-latn", { dateStyle: "medium", timeStyle: "short" }); }
