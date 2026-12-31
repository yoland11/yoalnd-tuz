import type { ReactNode } from "react";
import type { AiCsChannel, AiCsSettings } from "@/lib/ai-customer-service";

export type Overview = {
  settings: AiCsSettings;
  channels: AiCsChannel[];
  counts: { open: number; unread: number; needs_human: number; staff: number; suggested: number; pending_requests: number };
  spent: { today: number; month: number };
  queue: Array<{ status: string; n: number; oldest: string | null }>;
  config: Record<string, boolean>;
  capabilities: { canReply: boolean; canManage: boolean; canBook: boolean };
};

export const fmtTime = (value: string | null) =>
  value ? new Date(value).toLocaleString("ar-IQ-u-nu-latn", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
export const newToken = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? `ui-${crypto.randomUUID()}` : `ui-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;

export function Card({ title, icon, children, action }: { title: string; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-xl border border-border/40 bg-card p-3">
      <div className="mb-2 flex items-center gap-2">
        {icon && <span className="text-primary">{icon}</span>}
        <h3 className="text-sm font-semibold">{title}</h3>
        {action && <div className="mr-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

