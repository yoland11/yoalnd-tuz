import { type MouseEventHandler, useEffect, useState } from "react";
import { ArrowUpLeft, Search, Star, type LucideIcon } from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type PortalLink = { href: string; label: string; icon: LucideIcon; external?: boolean };
export type FavoritePortalGroup = { id: string; label: string; items: PortalLink[] };

const DEFAULT_FAVORITES = ["/staff", "/representative", "/admin/attendance", "/admin/bookings", "/admin/sales", "/admin/finance/master-cash"];

function readFavorites(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (Array.isArray(saved)) return [...new Set(saved.filter((value): value is string => typeof value === "string"))];
  } catch {
    // The defaults also cover disabled storage or an unreadable preference.
  }
  return DEFAULT_FAVORITES;
}

function searchText(text: string) {
  return text.toLowerCase().replace(/[أإآ]/g, "ا").replace(/[\u064b-\u065f\u0670]/g, "");
}

export function PortalFavoritesButton({ onClick }: { onClick: MouseEventHandler<HTMLButtonElement> }) {
  return (
    <Button type="button" variant="ghost" onClick={onClick} aria-label="مفضلة البوابات" aria-haspopup="dialog" title="مفضلة البوابات"
      className="inline-flex h-10 w-10 shrink-0 items-center gap-2 rounded-lg border border-border/40 bg-card p-0 text-primary hover:border-primary/50 hover:text-primary lg:w-auto lg:px-3">
      <Star className="h-4 w-4" aria-hidden="true" />
      <span className="hidden lg:inline">مفضلة البوابات</span>
    </Button>
  );
}

export function PortalFavorites({ userId, groups, open, onOpenChange, opener }: {
  userId: number;
  groups: FavoritePortalGroup[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  opener: HTMLButtonElement | null;
}) {
  const key = `ajn-portal-favorites:${userId}`;
  const [favorites, setFavorites] = useState<string[]>(DEFAULT_FAVORITES);
  const [query, setQuery] = useState("");

  useEffect(() => setFavorites(readFavorites(key)), [key]);

  const allLinks = new Map(groups.flatMap((group) => group.items.map((item) => [item.href, item] as const)));
  const pinned = favorites.flatMap((href) => {
    const item = allLinks.get(href);
    return item ? [item] : [];
  });
  const needle = searchText(query.trim());
  const matchingGroups = groups.map((group) => ({
    ...group,
    items: group.items.filter((item) => searchText(`${group.label} ${item.label}`).includes(needle)),
  })).filter((group) => group.items.length);

  function toggleFavorite(href: string) {
    const next = favorites.includes(href) ? favorites.filter((favorite) => favorite !== href) : [...favorites, href];
    setFavorites(next);
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
    } catch {
      toast.warning("تعذّر حفظ المفضلة على هذا المتصفح");
    }
  }

  function changeOpen(next: boolean) {
    if (!next) setQuery("");
    onOpenChange(next);
  }

  function renderLinks(items: PortalLink[]) {
    return (
      <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {items.map(({ href, label, icon: Icon, external }) => {
          const saved = favorites.includes(href);
          const linkClass = "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring";
          const content = <><Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /><span className="flex-1 py-1.5">{label}</span><ArrowUpLeft className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /></>;
          return (
            <li key={href} className="flex min-w-0 items-center gap-1 rounded-lg border border-border/70 bg-card p-0.5">
              {external ? <a href={href} className={linkClass} onClick={() => changeOpen(false)}>{content}</a>
                : <Link href={href} className={linkClass} onClick={() => changeOpen(false)}>{content}</Link>}
              <Button type="button" variant="ghost" aria-pressed={saved} aria-label={`${saved ? "إزالة من المفضلة" : "إضافة إلى المفضلة"} — ${label}`}
                onClick={() => toggleFavorite(href)} className={cn("h-11 w-11 shrink-0 p-0", saved ? "text-primary hover:text-primary" : "text-muted-foreground")}>
                <Star className={cn("h-4 w-4", saved && "fill-current")} aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="w-[min(calc(100%-2rem),44rem)] gap-4 overflow-hidden motion-reduce:animate-none" onCloseAutoFocus={(event) => {
        if (!opener?.isConnected) return;
        event.preventDefault();
        opener.focus();
      }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Star className="h-5 w-5 text-primary" aria-hidden="true" />مفضلة البوابات</DialogTitle>
          <DialogDescription>اضغط على اسم البوابة لفتحها، أو على النجمة لإضافتها إلى مفضلتك.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input type="search" aria-label="ابحث عن بوابة أو قسم" placeholder="ابحث عن بوابة أو قسم" className="h-11 ps-9" value={query} onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="max-h-[min(58dvh,32rem)] min-h-0 space-y-4 overflow-y-auto overscroll-contain px-1 pb-1">
          {!needle && <section className="rounded-xl border border-primary/15 bg-primary/5 p-2.5">
            <h3 className="mb-2 text-sm font-semibold">المثبتة</h3>
            {pinned.length ? renderLinks(pinned) : <p className="text-sm text-muted-foreground">ثبّت بوابة بالضغط على النجمة بجانب اسمها.</p>}
          </section>}
          {matchingGroups.map((group) => <section key={group.id}>
            <h3 className="mb-2 border-s-2 border-primary/50 ps-2 text-sm font-semibold">{group.label}</h3>
            {renderLinks(group.items)}
          </section>)}
          {!matchingGroups.length && <p className="py-4 text-center text-sm text-muted-foreground" role="status">ماكو بوابة أو قسم يطابق بحثك.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
