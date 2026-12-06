import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CornerDownLeft, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import type { ChartAccount } from "@/server/accounting-chart";
import { adminFetch, apiErrorMessage } from "./_lib";

const accountTypes = {
  asset: "الأصول", liability: "الالتزامات", equity: "حقوق الملكية", revenue: "الإيرادات", expense: "المصاريف",
};
type Balance = Pick<ChartAccount, "id" | "code" | "name" | "type" | "active"> & {
  opening: string; debit: string; credit: string; closing: string;
};
type Props = {
  canManage: boolean;
  balances?: ReadonlyArray<Balance>;
  formatMoney?: (value: string) => ReactNode;
  onOpenLedger?: (id: number) => void;
};
type ChartForm = { mode: "create"; code: string; name: string; type: string; parentId: number | null }
  | { mode: "move"; account: ChartAccount; parentId: number | null };

const chartKey = ["admin", "accounting", "chart"] as const;
const endpoint = "/admin/accounting/chart";
const selectClass = "mt-1 h-10 w-full rounded-md border border-input bg-background px-2 text-sm";
/** Display names also cover legacy seeded types that cannot be created here (1590 is a contra asset). */
const accountTypeName = (type: string) => accountTypes[type as keyof typeof accountTypes] ?? (type === "contra_asset" ? "مقابل الأصول" : type);
const formatChartMoney = (value: string) => `${value} د.ع`;

function chartOrder(accounts: ChartAccount[]) {
  const children = new Map<number | null, ChartAccount[]>();
  for (const account of accounts) {
    const group = children.get(account.parentId) ?? [];
    group.push(account);
    children.set(account.parentId, group);
  }

  const ordered: { account: ChartAccount; depth: number }[] = [];
  const visited = new Set<number>();
  function visit(account: ChartAccount, depth: number) {
    if (visited.has(account.id)) return;
    visited.add(account.id);
    ordered.push({ account, depth });
    for (const child of children.get(account.id) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const account of accounts) visit(account, 0);
  return ordered;
}

function availableParents(accounts: ChartAccount[], form: ChartForm) {
  const type = form.mode === "move" ? form.account.type : form.type;
  const id = form.mode === "move" ? form.account.id : null;
  const known = new Map(accounts.map((account) => [account.id, account]));
  return accounts.filter((candidate) => {
    if (!candidate.active || candidate.type !== type) return false;
    const visited = new Set<number>();
    let account: ChartAccount | undefined = candidate;
    while (account) {
      if (id === account.id || visited.has(account.id)) return false;
      if (account.parentId == null) return true;
      visited.add(account.id);
      account = known.get(account.parentId);
    }
    return false;
  });
}

export function AccountingChartControls({ canManage, onOpenLedger, balances, formatMoney = formatChartMoney }: Props) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<ChartForm | null>(null);
  const chart = useQuery({
    queryKey: chartKey,
    queryFn: () => adminFetch<{ accounts: ChartAccount[] }>(endpoint),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (details: ChartForm) => {
      const body = details.mode === "create"
        ? { code: details.code, name: details.name, type: details.type, parentId: details.parentId }
        : { accountId: details.account.id, parentId: details.parentId };
      return adminFetch<{ account: ChartAccount }>(endpoint, {
        method: details.mode === "create" ? "POST" : "PATCH", body: JSON.stringify(body),
      });
    },
    async onSuccess(_, details) {
      await Promise.all([
        client.invalidateQueries({ queryKey: chartKey }),
        client.invalidateQueries({ queryKey: ["admin", "accounting", "books"] }),
      ]);
      setForm(null);
      toast({ title: details.mode === "create" ? "تمت إضافة الحساب" : "تم تعديل الحساب الأب" });
    },
  });
  const accounts = chart.data?.accounts ?? (balances ?? []).map(({ id, code, name, type, active }) => ({ id, code, name, type, active, parentId: null, system: true }));
  const ordered = chartOrder(accounts);
  const balanceById = new Map(balances?.map((balance) => [balance.id, balance]));
  const namesById = new Map(accounts.map((account) => [account.id, account.name]));
  const manage = canManage && !!chart.data && !chart.error;
  const parents = form && availableParents(accounts, form);
  const currentParentIsUnavailable = form && form.parentId !== null && parents && !parents.some((parent) => parent.id === form.parentId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (form && manage) save.mutate(form);
  }

  return (
    <section aria-label="هيكل دليل الحسابات" className="space-y-3" dir="rtl">
      {manage && <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={() => {
          save.reset();
          setForm({ mode: "create", code: "", name: "", type: "asset", parentId: null });
        }}><Plus className="size-4" aria-hidden="true" /> إضافة حساب</Button>
      </div>}
      {chart.error && <p role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
        {apiErrorMessage(chart.error, "تعذّر تحميل هيكل دليل الحسابات.")}
        {balances && <span className="ms-1">الأرصدة المتاحة معروضة حسب ترتيب الرموز.</span>}
      </p>}
      {chart.isPending ? <Skeleton className="h-40 rounded-xl" /> : (chart.data || balances) && (
        <div className="max-w-full overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[38rem] text-sm">
            <thead className="bg-muted/70"><tr className="[&_th]:px-3 [&_th]:py-2 [&_th]:text-start">
              <th scope="col">الرمز</th><th scope="col">الحساب</th><th scope="col">النوع والحالة</th>
              {balances && <><th scope="col">الافتتاح</th><th scope="col">مدين الفترة</th><th scope="col">دائن الفترة</th><th scope="col">الختام</th></>}
              {manage && <th scope="col">الهيكل</th>}
            </tr></thead>
            <tbody className="divide-y divide-border/60 [&_td]:px-3 [&_td]:py-2">
              {ordered.map(({ account, depth }) => {
                const balance = balanceById.get(account.id);
                return <tr key={account.id}>
                  <td><bdi>{account.code}</bdi></td>
                  <td>
                    <div style={{ paddingInlineStart: `${Math.min(depth, 8)}rem` }}>
                      {onOpenLedger ? <Button variant="ghost" className="h-auto whitespace-normal p-0 text-start text-primary" onClick={() => onOpenLedger(account.id)}>{account.name}</Button> : account.name}
                      {account.parentId !== null && <div className="text-xs text-muted-foreground">الحساب الأب {namesById.get(account.parentId) ?? account.parentId}</div>}
                    </div>
                  </td>
                  <td>{accountTypeName(account.type)} · {account.active ? "نشط" : "غير نشط"}</td>
                  {balances && (["opening", "debit", "credit", "closing"] as const).map((field) => (
                    <td key={field}><bdi className="whitespace-nowrap tabular-nums">{balance ? formatMoney(balance[field]) : "—"}</bdi></td>
                  ))}
                  {manage && <td><Button type="button" size="sm" variant="ghost" aria-label={`تغيير الحساب الأب لـ ${account.code}`} onClick={() => {
                    save.reset();
                    setForm({ mode: "move", account, parentId: account.parentId });
                  }}><CornerDownLeft className="size-4" aria-hidden="true" /> الحساب الأب</Button></td>}
                </tr>;
              })}
              {!ordered.length && <tr><td colSpan={3 + (balances ? 4 : 0) + (manage ? 1 : 0)}>لا توجد حسابات في الدليل.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      <Dialog open={!!form} onOpenChange={(open) => { if (!open && !save.isPending) setForm(null); }}>
        <DialogContent dir="rtl" className="ajn-dinar-dialog">
          {form && <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{form.mode === "create" ? "إضافة حساب" : `الحساب الأب لـ ${form.account.name}`}</DialogTitle>
              <DialogDescription>{form.mode === "create" ? "اختر رمزاً فريداً ونوع الحساب. حساب الأب اختياري." : "اختر حساباً نشطاً من النوع نفسه، أو اعرض الحساب في المستوى الرئيسي."}</DialogDescription>
            </DialogHeader>
            {form.mode === "create" && <>
              <label className="block text-sm">رمز الحساب<Input dir="ltr" className="mt-1" required maxLength={30} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} disabled={save.isPending} /></label>
              <label className="block text-sm">اسم الحساب<Input className="mt-1" required maxLength={150} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} disabled={save.isPending} /></label>
              <label className="block text-sm">نوع الحساب<select className={selectClass} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value, parentId: null })} disabled={save.isPending}>
                {Object.entries(accountTypes).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
              </select></label>
            </>}
            <label className="block text-sm">الحساب الأب<select className={selectClass} value={form.parentId ?? ""} onChange={(e) => setForm({ ...form, parentId: e.target.value ? Number(e.target.value) : null })} disabled={save.isPending}>
              <option value="">المستوى الرئيسي</option>
              {currentParentIsUnavailable && <option value={form.parentId ?? ""}>{namesById.get(form.parentId!) ?? form.parentId} · الرابط الحالي</option>}
              {parents && parents.map((parent) => <option key={parent.id} value={parent.id}>{parent.code} · {parent.name}</option>)}
            </select></label>
            {save.error && <p role="alert" className="text-sm text-destructive">{apiErrorMessage(save.error, "تعذّر حفظ دليل الحسابات.")}</p>}
            <DialogFooter><Button type="submit" disabled={save.isPending || !manage}>{save.isPending ? "جاري الحفظ…" : "حفظ"}</Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
    </section>
  );
}
