import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

Object.assign(globalThis, { React });
const require = createRequire(import.meta.url);
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { default: ExpensesPage, ExpenseCategoriesPage } = require("../src/views/admin/expenses") as typeof import("@/views/admin/expenses");

const expensesKey = ["admin", "expenses", { from: "", to: "", categoryId: "", paymentMethod: "", search: "", user: "" }];
const categoriesKey = ["admin", "expense-categories", "all"];

function render(page: typeof ExpensesPage | typeof ExpenseCategoriesPage, queryKey: readonly unknown[], failed: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } });
  const cache = client.getQueryCache().build(client, { queryKey });
  if (failed) cache.setState({ status: "error", error: new Error("Read failed"), errorUpdatedAt: Date.now() });
  else client.setQueryData(queryKey, []);
  try {
    return renderToStaticMarkup(<QueryClientProvider client={client}>{page === ExpensesPage ? <ExpensesPage /> : <ExpenseCategoriesPage />}</QueryClientProvider>);
  } finally {
    client.clear();
  }
}

test("an expense read failure displays a retry and suppresses zero metrics and empty exports", () => {
  const markup = render(ExpensesPage, expensesKey, true);
  assert.match(markup, /role="alert"[^>]*>[\s\S]*تعذر تحميل المصاريف/);
  assert.match(markup, /إعادة المحاولة/);
  assert.doesNotMatch(markup, /إجمالي المصاريف|لا توجد مصاريف ضمن الفلاتر/);
  const pdfButton = [...markup.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].find(([button]) => button.endsWith(" PDF</button>"));
  assert.match(pdfButton?.[0] ?? "", /^<button[^>]*\sdisabled=""/);
});

test("a successful empty expense response shows the empty message and zero metrics", () => {
  const markup = render(ExpensesPage, expensesKey, false);
  assert.doesNotMatch(markup, /تعذر تحميل المصاريف/);
  assert.match(markup, /لا توجد مصاريف ضمن الفلاتر/);
  assert.match(markup, /إجمالي المصاريف/);
});

test("a category read failure displays a retry without an empty category message", () => {
  const markup = render(ExpenseCategoriesPage, categoriesKey, true);
  assert.match(markup, /role="alert"[^>]*>[\s\S]*تعذر تحميل التصنيفات/);
  assert.match(markup, /إعادة المحاولة/);
  assert.doesNotMatch(markup, /لا توجد تصنيفات/);
});
