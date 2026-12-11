/**
 * Splits report rows into printed pages and adds up money columns per page, so every page can
 * end with «مجموع هذه الصفحة» and «المجموع المتراكم» (carried total), the way paper ledgers do.
 *
 * Sums are kept in fils (×100, integers) so long reports do not drift by float rounding.
 */
export type PageTotals<K extends string> = Record<K, number>;

export type TotalledPage<Row, K extends string> = {
  /** 1-based page number. */
  page: number;
  pageCount: number;
  /** Index of the first row of this page inside the full list (for continuous row numbers). */
  start: number;
  rows: Row[];
  pageTotals: PageTotals<K>;
  runningTotals: PageTotals<K>;
  /** Rows counted up to and including this page. */
  runningCount: number;
};

export function moneyNumber(value: unknown): number {
  const parsed = Number(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function paginateWithTotals<Row, K extends string>(
  rows: Row[],
  keys: readonly K[],
  pick: (row: Row, key: K) => unknown,
  size: { firstPage: number; otherPages: number },
): Array<TotalledPage<Row, K>> {
  const firstPage = Math.max(1, Math.floor(size.firstPage));
  const otherPages = Math.max(1, Math.floor(size.otherPages));
  const chunks: Array<{ start: number; rows: Row[] }> = [];
  for (let start = 0; start < rows.length; ) {
    const take = chunks.length === 0 ? firstPage : otherPages;
    chunks.push({ start, rows: rows.slice(start, start + take) });
    start += take;
  }
  const zero = () => Object.fromEntries(keys.map((key) => [key, 0])) as Record<K, number>;
  const running = zero();
  let runningCount = 0;
  return chunks.map((chunk, index) => {
    const pageFils = zero();
    for (const row of chunk.rows) {
      for (const key of keys) pageFils[key] += Math.round(moneyNumber(pick(row, key)) * 100);
    }
    for (const key of keys) running[key] += pageFils[key];
    runningCount += chunk.rows.length;
    const toMoney = (fils: Record<K, number>) =>
      Object.fromEntries(keys.map((key) => [key, fils[key] / 100])) as PageTotals<K>;
    return {
      page: index + 1,
      pageCount: chunks.length,
      start: chunk.start,
      rows: chunk.rows,
      pageTotals: toMoney(pageFils),
      runningTotals: toMoney(running),
      runningCount,
    };
  });
}

/** Sum of one money column, in the same fils-safe way. */
export function sumMoney<Row>(rows: Row[], pick: (row: Row) => unknown): number {
  return rows.reduce((fils, row) => fils + Math.round(moneyNumber(pick(row)) * 100), 0) / 100;
}
