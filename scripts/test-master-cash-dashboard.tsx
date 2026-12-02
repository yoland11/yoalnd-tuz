import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AdminMe } from "@/views/admin/_lib";

Object.assign(globalThis, { React });
const require = createRequire(import.meta.url);
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { default: MasterCashBoxPage, CashBoxLedgerTotals, cashboxDateRange } = require("../src/views/admin/master-cash") as typeof import("@/views/admin/master-cash");

test("cashbox periods use calendar boundaries and Saturday starts the shop week", () => {
  assert.deepEqual(cashboxDateRange("yesterday", "2026-01-01"), { from: "2025-12-31", to: "2025-12-31" });
  assert.deepEqual(cashboxDateRange("week", "2026-12-02"), { from: "2026-11-28", to: "2026-12-02" });
  assert.deepEqual(cashboxDateRange("previous-month", "2024-03-01"), { from: "2024-02-01", to: "2024-02-29" });
  assert.deepEqual(cashboxDateRange("year", "2026-12-02"), { from: "2026-01-01", to: "2026-12-02" });
});

test("dashboard read failures show a retry and do not display guessed balances", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  client.getQueryCache().build(client, { queryKey: ["admin", "master-cash", "dashboard"] })
    .setState({ status: "error", error: new Error("Read failed"), errorUpdatedAt: Date.now() });
  const me = { role: "admin", permissions: [] } as unknown as AdminMe;
  try {
    const markup = renderToStaticMarkup(<QueryClientProvider client={client}><MasterCashBoxPage me={me} /></QueryClientProvider>);
    assert.match(markup, /role="alert"[^>]*>[\s\S]*تعذّر تحميل بيانات الصندوق/);
    assert.match(markup, /إعادة المحاولة/);
    assert.doesNotMatch(markup, /الرصيد الحالي|لا توجد حركات/);
  } finally {
    client.clear();
  }
});

test("ledger totals show executed operating amounts separately from pending requests", () => {
  const markup = renderToStaticMarkup(<CashBoxLedgerTotals totals={{ revenue: 115, expenses: 20, net: 95, pending: 70, sumAmount: 205 }} />);
  assert.match(markup, /الإيرادات المنفّذة[\s\S]*115/);
  assert.match(markup, /المصاريف المنفّذة[\s\S]*20/);
  assert.match(markup, /صافي التشغيل المنفّذ[\s\S]*95/);
  assert.match(markup, /مبالغ بانتظار الموافقة[\s\S]*70/);
  assert.doesNotMatch(markup, /205|صافي التدفق النقدي/);
});
