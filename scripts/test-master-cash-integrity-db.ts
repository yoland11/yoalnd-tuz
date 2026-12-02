import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout } from "node:timers/promises";
import pg from "pg";

const testUrl = process.env.TEST_DATABASE_URL;
if (process.env.AJN_ENV !== "test" || process.env.ALLOW_TEST_WRITES !== "true" || !testUrl) {
  throw new Error("An authorized isolated TEST_DATABASE_URL is required");
}
const url = new URL(testUrl);
const testDatabase = url.pathname.slice(1);
if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/(^|[_-])test($|[_-])/i.test(testDatabase)) {
  throw new Error("Master Cash regression requires a loopback test database");
}

const database = `ajn_master_cash_test_${randomUUID().replaceAll("-", "")}`;
const applicationName = `${database}_app`;
const admin = new pg.Pool({ connectionString: testUrl, max: 1 });
let fixture: pg.Pool | undefined;
let closeAppPool: (() => Promise<void>) | undefined;
let created = false;

async function waitForAppLocks(connections: number, queryPattern = "%master_cash_box%") {
  for (let attempt = 0; attempt < 150; attempt++) {
    const { rows } = await admin.query<{ waiting: number }>(`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = $1 AND application_name = $2 AND wait_event_type = 'Lock'
        AND query ILIKE $3
    `, [database, applicationName, queryPattern]);
    if (rows[0].waiting === connections) return;
    await setTimeout(40);
  }
  throw new Error(`Expected ${connections} Master Cash calls to wait on a row lock`);
}

try {
  const { rows } = await admin.query<{ name: string }>("SELECT current_database() AS name");
  assert.equal(rows[0].name, testDatabase);
  await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
  created = true;
  url.pathname = `/${database}`;
  url.searchParams.delete("options");
  fixture = new pg.Pool({ connectionString: url.toString(), max: 2 });
  const migrations = (await readdir(new URL("../lib/db/migrations/", import.meta.url)))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort((left, right) => left.localeCompare(right, "en"));
  for (const name of migrations) {
    await fixture.query(await readFile(new URL(`../lib/db/migrations/${name}`, import.meta.url), "utf8"));
  }

  url.searchParams.set("application_name", applicationName);
  process.env.DATABASE_URL = url.toString();
  process.env.DB_POOL_MAX = "4";
  const requireFromService = createRequire(new URL("../src/server/master-cash-box.ts", import.meta.url));
  const { pool, getPool } = requireFromService("@workspace/db") as typeof import("@workspace/db");
  closeAppPool = () => pool.end();
  const {
    approveAndExecuteFinancialTransaction,
    cancelFinancialTransactionRequest,
    createFinancialTransaction,
    ensureMasterCashBoxTables,
    getMasterCashDashboard,
    listFinancialTransactions,
    recalculateMasterCashBox,
    rejectFinancialTransaction,
    reverseFinancialTransaction,
    submitFinancialTransaction,
    syncSourceFinancialRequest,
    updateFinancialTransaction,
  } = await import("../src/server/master-cash-box");
  const actor = { id: null, name: "Cash regression", role: "admin" };
  await ensureMasterCashBoxTables();

  const balanceFixture = await fixture.connect();
  let recalculated: ReturnType<typeof recalculateMasterCashBox> | undefined;
  let originalId: number;
  try {
    await balanceFixture.query("BEGIN");
    await balanceFixture.query("SELECT id FROM master_cash_box WHERE code = 'MASTER' FOR UPDATE");
    const { rows: posted } = await balanceFixture.query<{ id: number }>(`
      INSERT INTO financial_transactions
        (transaction_no, transaction_date, direction, amount, transaction_type, idempotency_key, approval_status)
      VALUES ('REG-CASH', '2026-12-02', 'revenue', 100, 'test_sale', 'test:cash', 'executed')
      RETURNING id
    `);
    originalId = posted[0].id;
    await balanceFixture.query("UPDATE master_cash_box SET current_balance = 100, available_balance = 100 WHERE code = 'MASTER'");
    recalculated = recalculateMasterCashBox(actor);
    void recalculated.catch(() => undefined);
    await waitForAppLocks(1);
    await balanceFixture.query("COMMIT");
  } finally {
    await balanceFixture.query("ROLLBACK");
    balanceFixture.release();
  }
  assert.ok(recalculated);
  assert.equal((await recalculated).currentBalance, "100.00");
  console.log("PASS  recalculation includes the cash writer that held the row lock");

  await fixture.query("UPDATE master_cash_box SET opening_balance = 99999999999899.95 WHERE code = 'MASTER'");
  const exact = await recalculateMasterCashBox(actor);
  assert.equal(exact.currentBalance, "99999999999999.95");
  assert.equal(exact.availableBalance, "99999999999999.95");
  await fixture.query("UPDATE master_cash_box SET opening_balance = 0 WHERE code = 'MASTER'");
  await recalculateMasterCashBox(actor);
  console.log("PASS  recalculation keeps both decimal places throughout the schema range");

  await reverseFinancialTransaction(originalId, actor, "First partial", undefined, undefined, { amount: 20, idempotencyKey: "test:partial" });
  const remainder = await reverseFinancialTransaction(originalId, actor, "Remaining amount");
  assert.equal(remainder.reverse.amount, "80.00");
  assert.equal((await recalculateMasterCashBox(actor)).currentBalance, "0.00");
  console.log("PASS  generic reversal uses the remaining balance after a partial reversal");

  const second = await createFinancialTransaction({ transactionDate: "2026-12-02", direction: "revenue", amount: 100, transactionType: "race_sale" }, actor);
  await approveAndExecuteFinancialTransaction(second.id, actor);
  const reversalFixture = await fixture.connect();
  let reversing: Promise<PromiseSettledResult<Awaited<ReturnType<typeof reverseFinancialTransaction>>>[]> | undefined;
  try {
    await reversalFixture.query("BEGIN");
    await reversalFixture.query("SELECT id FROM master_cash_box WHERE code = 'MASTER' FOR UPDATE");
    reversing = Promise.allSettled(["a", "b"].map((key) =>
      reverseFinancialTransaction(second.id, actor, "Concurrent partial", undefined, undefined, { amount: 60, idempotencyKey: `test:race:${key}` }),
    ));
    await waitForAppLocks(2, "%for update%");
    await reversalFixture.query("COMMIT");
  } finally {
    await reversalFixture.query("ROLLBACK");
    reversalFixture.release();
  }
  assert.ok(reversing);
  const results = await reversing;
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.ok(results.some((result) => result.status === "rejected" && /يتجاوز المبلغ المتبقي/.test(String(result.reason))));
  assert.equal((await recalculateMasterCashBox(actor)).currentBalance, "40.00");
  console.log("PASS  concurrent reversal requests cannot exceed the posted amount");

  for (const [amount, approvalStatus] of [[30, "pending"], [25, "draft"], [4, "draft"], [3, "draft"], [2, "draft"]] as const) {
    await createFinancialTransaction({ transactionDate: "2026-12-02", direction: "expense", amount, transactionType: "race_sale", approvalStatus }, actor);
  }
  const page = await listFinancialTransactions({ voucherType: "race_sale", page: 2, limit: 5 });
  assert.equal(page.total, 6);
  assert.equal(page.data[0].approvalStatus, "executed");
  assert.deepEqual(page.totals, { revenue: 100, expenses: 0, net: 100, pending: 30, sumAmount: 164 });
  const beyondEnd = await listFinancialTransactions({ voucherType: "race_sale", page: 3, limit: 5 });
  assert.deepEqual(beyondEnd.data, []);
  assert.equal(beyondEnd.total, page.total);
  assert.deepEqual(beyondEnd.totals, page.totals);
  console.log("PASS  list totals retain filters and cover all pages including an empty one");

  const { rows: calendar } = await fixture.query<{ today: string }>("SELECT (now() AT TIME ZONE 'Asia/Baghdad')::date::text AS today");
  const today = calendar[0].today;
  await fixture.query(`
    INSERT INTO daily_cash_reports (report_date, status, closed_at, closed_by_name) VALUES
      ('2026-11-24', 'closed', '2026-11-24 21:10:00', 'Previous fixture'),
      ('2026-11-25', 'closed', '2026-11-25 21:09:00', 'Last closer'),
      ('2026-12-02', 'open', NULL, '');
  `);
  const activity = await getMasterCashDashboard();
  assert.ok(activity.lastPosted?.id);
  assert.equal(activity.lastClosing?.reportDate, "2026-11-25");
  assert.equal(activity.lastClosing?.closedByName, "Last closer");
  console.log("PASS dashboard shows last executed activity and last closed day");
  const beforeToday = (await getMasterCashDashboard()).today;
  await fixture.query(`
    INSERT INTO financial_transactions
      (transaction_no, transaction_date, direction, amount, transaction_type, idempotency_key, approval_status)
    VALUES
      ('TODAY-SALE', $1::date, 'revenue', 100, 'sale', 'dashboard-test:sale', 'executed'),
      ('TODAY-REFUND', $1::date, 'expense', 50, 'manual_reversal', 'dashboard-test:refund', 'executed'),
      ('TODAY-PENDING', $1::date, 'revenue', 200, 'sale', 'dashboard-test:pending', 'pending'),
      ('TODAY-LOAN', $1::date, 'revenue', 1000, 'company_loan_received', 'dashboard-test:loan', 'executed'),
      ('PREVIOUS-SALE', $1::date - 1, 'revenue', 25, 'sale', 'dashboard-test:yesterday', 'executed')
  `, [today]);
  assert.deepEqual((await getMasterCashDashboard()).today, {
    revenue: beforeToday.revenue + 50,
    expenses: beforeToday.expenses,
    net: beforeToday.net + 50,
  });
  await fixture.query(`
    INSERT INTO financial_transactions
      (transaction_no, transaction_date, direction, amount, transaction_type, idempotency_key, approval_status)
    VALUES
      ('TODAY-EXPENSE', $1::date, 'expense', 70, 'expense', 'dashboard-test:expense', 'executed'),
      ('TODAY-EXPENSE-REV', $1::date, 'revenue', 30, 'manual_reversal', 'dashboard-test:expense-reversal', 'executed')
  `, [today]);
  const cashToday = (await getMasterCashDashboard()).today;
  const listToday = (await listFinancialTransactions({ from: today, to: today })).totals;
  assert.deepEqual(cashToday, {
    revenue: beforeToday.revenue + 50,
    expenses: beforeToday.expenses + 40,
    net: beforeToday.net + 10,
  });
  assert.deepEqual(cashToday, { revenue: listToday.revenue, expenses: listToday.expenses, net: listToday.net });
  console.log("PASS  dashboard daily operating totals net reversals against the original category and match the list");

  const editable = await createFinancialTransaction({ direction: "revenue", amount: 20, transactionType: "approval_race" }, actor);
  const changeFixture = await fixture.connect();
  let approving: ReturnType<typeof approveAndExecuteFinancialTransaction> | undefined;
  let expectedBalance: string;
  try {
    await changeFixture.query("BEGIN");
    const { rows: balance } = await changeFixture.query<{ expected: string }>(`
      SELECT (current_balance + 75)::text AS expected FROM master_cash_box WHERE code = 'MASTER'
    `);
    expectedBalance = balance[0].expected;
    await changeFixture.query("SELECT id FROM financial_transactions WHERE id = $1 FOR UPDATE", [editable.id]);
    approving = approveAndExecuteFinancialTransaction(editable.id, actor);
    void approving.catch(() => undefined);
    await waitForAppLocks(1, "%financial_transactions%");
    await changeFixture.query("UPDATE financial_transactions SET amount = 75 WHERE id = $1", [editable.id]);
    await changeFixture.query("COMMIT");
  } finally {
    await changeFixture.query("ROLLBACK");
    changeFixture.release();
  }
  assert.ok(approving);
  const posted = await approving;
  assert.equal(posted.amount, "75.00");
  const { rows: approvalJournal } = await fixture.query<{ entry_side: string; amount: string }>(
    "SELECT entry_side, amount FROM financial_ledger_entries WHERE transaction_id = $1 ORDER BY entry_side",
    [editable.id],
  );
  assert.deepEqual(approvalJournal, [{ entry_side: "credit", amount: "75.00" }, { entry_side: "debit", amount: "75.00" }]);
  const { rows: approvedCash } = await fixture.query<{ current_balance: string; available_balance: string }>(
    "SELECT current_balance, available_balance FROM master_cash_box WHERE code = 'MASTER'",
  );
  assert.equal(posted.balanceAfter, expectedBalance);
  assert.deepEqual(approvedCash[0], { current_balance: expectedBalance, available_balance: expectedBalance });
  console.log("PASS  approval posts the edited pending amount to both journal sides and cash after locking the financial request");

  const transitionInput = { direction: "revenue", amount: 20, transactionType: "transition_race" };
  const transitions = [
    { name: "reject", status: "pending", run: (id: number) => rejectFinancialTransaction(id, actor, "Reject request") },
    { name: "cancel", status: "pending", run: (id: number) => cancelFinancialTransactionRequest(id, actor, "Cancel request") },
    { name: "sync", status: "pending", run: (id: number) => syncSourceFinancialRequest(id, { ...transitionInput, amount: 40 }, actor, "Sync request") },
    { name: "edit", status: "draft", run: (id: number) => updateFinancialTransaction(id, { reason: "Edit request", amount: 40 }, actor) },
    { name: "submit", status: "draft", run: (id: number) => submitFinancialTransaction(id, actor) },
  ];
  for (const transition of transitions) {
    const request = await createFinancialTransaction({ ...transitionInput, approvalStatus: transition.status }, actor);
    const stateFixture = await fixture.connect();
    let transitioning: Promise<PromiseSettledResult<unknown>[]> | undefined;
    try {
      await stateFixture.query("BEGIN");
      await stateFixture.query("UPDATE financial_transactions SET approval_status = 'executed' WHERE id = $1", [request.id]);
      transitioning = Promise.allSettled([transition.run(request.id)]);
      await waitForAppLocks(1, "%financial_transactions%");
      await stateFixture.query("COMMIT");
    } finally {
      await stateFixture.query("ROLLBACK");
      stateFixture.release();
    }
    assert.ok(transitioning);
    const [completion] = await transitioning;
    assert.equal(completion.status, "rejected", `${transition.name} must refuse the changed state`);
    assert.match(String(completion.reason), /تغيّرت حالة المعاملة|يمكن رفض المعاملات المعلّقة فقط|لا يمكن حذف أو إلغاء حركة مالية منفذة/);
    const { rows: finalState } = await fixture.query<{ approval_status: string; amount: string; audit_count: number }>(`
      SELECT approval_status, amount, (SELECT count(*)::int FROM financial_audit_logs WHERE transaction_id = $1) AS audit_count
      FROM financial_transactions WHERE id = $1
    `, [request.id]);
    assert.deepEqual(finalState[0], { approval_status: "executed", amount: "20.00", audit_count: 1 });
    console.log(`PASS  ${transition.name} refuses a stale status without updating the amount or adding an audit entry`);
  }

  await fixture.query(`
    INSERT INTO photography_events (client_token, groom_name, event_date) VALUES ('test-event', 'Test', '2026-12-02');
    INSERT INTO photography_orders (client_token, order_no, event_id, customer_name, phone, total_amount, remaining_amount)
    VALUES ('test-order', 'PHOTO-TEST', 1, 'Test', '0000', 100, 100);
  `);
  const makePhotographyRequest = async (amount: number) => {
    const financial = await createFinancialTransaction({ direction: "revenue", amount, transactionType: "photography_collection", sourceType: "photography_order", sourceId: "1" }, actor);
    await fixture!.query("INSERT INTO photography_payment_requests (order_id, amount, financial_transaction_id) VALUES (1, $1, $2)", [amount, financial.id]);
    return financial.id;
  };
  const photographySnapshot = async (financialId: number) => (await fixture!.query(`
    SELECT o.paid_amount, o.remaining_amount, o.payment_status, p.status, f.approval_status,
      p.reviewed_at IS NOT NULL AS reviewed,
      (SELECT count(*)::int FROM photography_order_events WHERE order_id = o.id) AS events,
      (SELECT count(*)::int FROM financial_ledger_entries WHERE transaction_id = $1) AS ledger_entries
    FROM photography_orders o JOIN photography_payment_requests p ON p.order_id = o.id
    JOIN financial_transactions f ON f.id = p.financial_transaction_id
    WHERE p.financial_transaction_id = $1
  `, [financialId])).rows[0];
  const { rows: photographyCash } = await fixture.query<{ expected: string }>(
    "SELECT (current_balance + 30)::text AS expected FROM master_cash_box WHERE code = 'MASTER'",
  );
  const photographyPayment = await makePhotographyRequest(30);
  let photographyNotifications = 0;
  await approveAndExecuteFinancialTransaction(photographyPayment, actor, "Approved test payment", () => { photographyNotifications++; });
  await approveAndExecuteFinancialTransaction(photographyPayment, actor, "Retry payment", () => { photographyNotifications++; });
  assert.deepEqual(await photographySnapshot(photographyPayment), {
    paid_amount: "30.00", remaining_amount: "70.00", payment_status: "partial", status: "approved",
    approval_status: "executed", reviewed: true, events: 1, ledger_entries: 2,
  });
  assert.equal(photographyNotifications, 1);
  console.log("PASS  photography approval updates payment once and stages one post-commit notification across retries");

  const failingPhotographyPayment = await makePhotographyRequest(20);
  await fixture.query("ALTER TABLE photography_order_events ADD CONSTRAINT test_fail_photography_event CHECK (note <> 'Force rollback')");
  await assert.rejects(approveAndExecuteFinancialTransaction(failingPhotographyPayment, actor, "Force rollback", () => { photographyNotifications++; }));
  assert.deepEqual(await photographySnapshot(failingPhotographyPayment), {
    paid_amount: "30.00", remaining_amount: "70.00", payment_status: "partial", status: "pending",
    approval_status: "pending", reviewed: false, events: 1, ledger_entries: 0,
  });
  assert.equal(photographyNotifications, 1);
  const { rows: cashAfterPhotography } = await fixture.query<{ current_balance: string }>(
    "SELECT current_balance FROM master_cash_box WHERE code = 'MASTER'",
  );
  assert.equal(cashAfterPhotography[0].current_balance, photographyCash[0].expected);
  console.log("PASS  photography event failure rolls back request, ledger, paid amount and cash");

  const { computeCashboxDrift } = await import("../src/server/integration-health");
  const initialCash = Number((await recalculateMasterCashBox(actor)).currentBalance);
  const soldAssets = await fixture.query<{ id: number }>(`
    INSERT INTO financial_transactions
      (transaction_no, transaction_date, direction, amount, transaction_type, source_type,
       payment_method, idempotency_key, approval_status, balance_before, balance_after)
    VALUES
      ('ASSET-CASH', '2026-12-01', 'revenue', 100, 'asset_sale', 'asset_sale', 'other', 'test:asset-cash', 'executed', NULL, NULL),
      ('ASSET-BANK', '2026-12-01', 'revenue', 125, 'asset_sale', 'asset_sale', 'transfer', 'test:asset-bank', 'executed', NULL, NULL),
      ('ASSET-CREDIT', '2026-12-01', 'revenue', 80, 'asset_sale', 'asset_sale', 'other', 'test:asset-credit', 'executed', NULL, NULL),
      ('ASSET-LEGACY', '2026-12-01', 'revenue', 85, 'asset_sale', 'asset_sale', 'other', 'test:asset-legacy', 'executed', 200, 225)
    RETURNING id
  `);
  await fixture.query(`
    INSERT INTO financial_ledger_entries (transaction_id, account_id, entry_side, amount)
    SELECT $1::int, id, 'debit', 40 FROM financial_accounts WHERE code = '1000'
    UNION ALL SELECT $1::int, id, 'debit', 60 FROM financial_accounts WHERE code = '1200'
    UNION ALL SELECT $1::int, id, 'credit', 100 FROM financial_accounts WHERE code = '4000'
  `, [soldAssets.rows[0].id]);
  const verifiedCash = Number((await recalculateMasterCashBox(actor)).currentBalance);
  assert.equal(verifiedCash, initialCash + 65);
  assert.deepEqual(await computeCashboxDrift(), { stored: verifiedCash, expected: verifiedCash, drift: 0 });
  console.log("PASS  asset sale reconciliation counts actual journal cash and exact legacy snapshots, excluding bank and receivables");
  const assetReversal = await reverseFinancialTransaction(soldAssets.rows[0].id, actor, "Return of asset sale");
  assert.equal(Number(assetReversal.reverse.balanceBefore), verifiedCash);
  assert.equal(Number(assetReversal.reverse.balanceAfter), verifiedCash - 40);
  assert.deepEqual(await computeCashboxDrift(), { stored: verifiedCash - 40, expected: verifiedCash - 40, drift: 0 });
  await assert.rejects(reverseFinancialTransaction(soldAssets.rows[3].id, actor, "Review old sale"), /قيد|مراجعة/);
  assert.deepEqual(await computeCashboxDrift(), { stored: verifiedCash - 40, expected: verifiedCash - 40, drift: 0 });
  console.log("PASS  asset reversal returns only actual cash and flags a missing legacy journal");

  await fixture.query(`
    INSERT INTO financial_transactions
      (transaction_no, transaction_date, direction, amount, transaction_type, idempotency_key, approval_status, department)
    SELECT 'PERF-' || n, DATE '2026-10-01' + (n % 90),
      CASE WHEN n % 4 = 0 THEN 'expense' ELSE 'revenue' END,
      (n % 8750 + 1)::numeric / 100,
      CASE WHEN n % 17 = 0 THEN 'company_loan_received' WHEN n % 11 = 0 THEN 'manual_reversal' ELSE 'sale' END,
      'perf:' || n, CASE WHEN n % 5 = 0 THEN 'pending' ELSE 'executed' END,
      CASE WHEN n % 3 = 0 THEN 'benchmark' ELSE 'other' END
    FROM generate_series(1, 150000) AS dataset(n);
  `);
  await fixture.query("VACUUM (ANALYZE) financial_transactions");

  const appPool = getPool();
  const originalQuery = appPool.query;
  const summaryQueries: { text: string; values: unknown[] }[] = [];
  appPool.query = ((query: string | pg.QueryConfig, ...args: unknown[]) => {
    if (typeof query !== "string" && query.text.startsWith("select count(*)::int, ")) {
      summaryQueries.push({ text: query.text, values: (args[0] ?? query.values ?? []) as unknown[] });
    }
    return Reflect.apply(originalQuery, appPool, [query, ...args]);
  }) as typeof appPool.query;
  const benchmarkFilters = { from: "2026-10-01", to: "2026-12-29", department: "benchmark", limit: 20 };
  try {
    const summaryPage = await listFinancialTransactions(benchmarkFilters);
    assert.equal(summaryPage.total, 50000);
  } finally {
    appPool.query = originalQuery;
  }
  assert.equal(summaryQueries.length, 1);
  const { text: combined, values } = summaryQueries[0];
  const from = combined.slice(combined.indexOf(' from "financial_transactions"'));
  const countValues: unknown[] = [];
  const countFrom = from.replace(/\$(\d+)/g, (_placeholder, originalIndex: string) => {
    countValues.push(values[Number(originalIndex) - 1]);
    return `$${countValues.length}`;
  });
  const statements = [
    { text: `select count(*)::int${countFrom}`, params: countValues },
    { text: combined.replace("select count(*)::int, ", "select "), params: values },
    { text: combined, params: values },
  ];

  type PgPlan = {
    "Node Type": string;
    "Actual Rows": number;
    "Actual Loops": number;
    "Shared Hit Blocks"?: number;
    "Shared Read Blocks"?: number;
    "Relation Name"?: string;
    Plans?: PgPlan[];
  };
  type Explain = { Plan: PgPlan; "Execution Time": number };
  async function explain(statement: typeof statements[number]) {
    assert.ok(fixture);
    const { rows } = await fixture.query<{ "QUERY PLAN": Explain[] }>(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.text}`, statement.params);
    return rows[0]["QUERY PLAN"][0];
  }
  function relationScans(plan: PgPlan): { type: string; rows: number }[] {
    const own = plan["Relation Name"] === "financial_transactions"
      ? [{ type: plan["Node Type"], rows: plan["Actual Rows"] * plan["Actual Loops"] }]
      : [];
    return own.concat((plan.Plans ?? []).flatMap(relationScans));
  }
  const measures: Explain[][] = statements.map(() => []);
  for (const statement of statements) await explain(statement);
  for (let run = 0; run < 7; run++) {
    for (const order of run % 2 === 0 ? [0, 1, 2] : [2, 1, 0]) {
      measures[order].push(await explain(statements[order]));
    }
  }
  const med = (samples: number[]) => samples.slice().sort((left, right) => left - right)[Math.floor(samples.length / 2)];
  console.log("Master Cash aggregate EXPLAIN", JSON.stringify({
    datasetRows: 150000,
    filteredRows: 50000,
    runs: 7,
    oldCombinedMedianMs: med(measures[0].map((count, index) => count["Execution Time"] + measures[1][index]["Execution Time"])),
    statements: ["old count", "old totals", "combined"].map((name, index) => ({
      name,
      medianMs: med(measures[index].map((plan) => plan["Execution Time"])),
      scans: relationScans(measures[index][0].Plan),
      hitBlocks: measures[index][0].Plan["Shared Hit Blocks"],
      readBlocks: measures[index][0].Plan["Shared Read Blocks"],
    })),
  }));
} finally {
  await closeAppPool?.();
  await fixture?.end();
  if (created) await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
  await admin.end();
}
