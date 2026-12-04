import assert from "node:assert/strict";
import {
  fetchPublishedCatalog, normalizePublishedCatalog, planCatalogPull, syncPublishedCatalog,
} from "./local-server/product-catalog-sync.mjs";

const online = (id, fields = {}) => ({
  id, isActive: true, itemType: "product", name: `item ${id}`,
  nameAr: `منتج ${id}`, barcode: `ABC-${id}`, price: 15.25,
  description: null, descriptionAr: null, ...fields,
});
const { items, skipped } = normalizePublishedCatalog([
  online(1), online(2, { itemType: "service" }), online(3, { isRental: true }),
  online(4, { assetCategoryId: 99 }), online(5, { barcode: null }),
]);
assert.equal(skipped, 3);
assert.equal(items[0].price, "15.25");
assert.equal(items[1].barcode, "AJN-ONLINE-5");
assert.throws(() => normalizePublishedCatalog([online(1, { price: -1 })]), /Invalid published product/);
assert.throws(() => normalizePublishedCatalog([online(1), online(1)]), /duplicate product ID/);

const preexisting = [
  { id: 41, name: "item 1", nameAr: "منتج 1", barcode: "abc-1", price: "18.00",
    description: null, descriptionAr: null, isActive: true, itemType: "product", stock: "31.200" },
  { id: 42, name: "item 2", nameAr: "منتج 2", barcode: "ABC-5", price: "12.00",
    description: null, descriptionAr: null, isActive: true, itemType: "product" },
];
const initial = planCatalogPull(items, preexisting, {});
assert.deepEqual(initial.inserts.map((p) => p.id), [5]);
assert.deepEqual(initial.updates, []);
assert.equal(initial.links["1"].localId, 41);
assert.equal(initial.conflicts, 1, "keeps a differing existing local price");
const nextSnapshot = normalizePublishedCatalog([online(1, { price: 19.5, description: "New text" })]);
const changed = planCatalogPull(nextSnapshot.items, preexisting, initial.links);
assert.equal(changed.conflicts, 1);
assert.deepEqual(changed.updates, [{ localId: 41, fields: { description: "New text" } }]);
assert.equal(changed.links["1"].baseline.price, "15.25", "a conflict remains on the next run");
const duplicate = normalizePublishedCatalog([online(1), online(2, { barcode: "abc-1" })]);
assert.equal(planCatalogPull(duplicate.items, [], {}).conflicts, 2, "duplicate remote barcodes are never inserted");
assert.equal(planCatalogPull(items, [{ ...preexisting[0], nameAr: "غير مطابق" }], {}).conflicts, 1);
assert.equal(planCatalogPull(items, [{ ...preexisting[1], nameAr: "منتج 5" }], {}).conflicts, 1,
  "a missing remote barcode cannot silently duplicate a like-named local record");
assert.equal(planCatalogPull([items[0]], [{ ...preexisting[0], barcode: "different" }], {}).conflicts, 1,
  "a changed barcode cannot silently duplicate a like-named local record");

const origin = "https://alijan-koshat.vercel.app";
const offsets = [];
const pageOne = Array.from({ length: 120 }, (_, i) => online(i + 1));
const paged = await fetchPublishedCatalog(origin, async (url, options) => {
  assert.equal(url.pathname, "/api/products");
  assert.equal(url.searchParams.get("limit"), "120");
  assert.equal(options.redirect, "error");
  const offset = Number(url.searchParams.get("offset"));
  offsets.push(offset);
  return Response.json(offset === 0 ? pageOne : [online(121)]);
});
assert.deepEqual(offsets, [0, 120]);
assert.equal(paged.items.length, 121);
await assert.rejects(fetchPublishedCatalog(origin, async (url) => url.searchParams.get("offset") === "0"
  ? Response.json(pageOne) : Response.json({}, { status: 503 })), /HTTP 503/);
await assert.rejects(fetchPublishedCatalog(origin, async (url) => Response.json(url.searchParams.get("offset") === "0"
  ? pageOne : [online(120)])), /duplicate product ID/);

if (process.argv.includes("--database")) {
  const { assertSafeTestDatabase } = await import("./lib/test-database-guard.mjs");
  const target = assertSafeTestDatabase();
  assert.match(target.identity, /^127\.0\.0\.1:\d+\/ajn_source_test_[a-f0-9]{32}$/);
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: target.url });
  try {
    const sample = { origin, items: normalizePublishedCatalog([online(1)]).items, skipped: 0, apply: true };
    await assert.rejects(syncPublishedCatalog(pool, { ...sample, expectedDataDirectory: "not-this-cluster" }), /unexpected PostgreSQL cluster/);
    assert.equal((await pool.query("select id from products where barcode='ABC-1'")).rowCount, 0);
    const { rows: [identity] } = await pool.query("show data_directory");
    const first = await syncPublishedCatalog(pool, { ...sample, expectedDataDirectory: identity.data_directory });
    assert.equal(first.inserted, 1);
    const { rows: [product] } = await pool.query("select id, stock, cost_price from products where barcode='ABC-1'");
    assert.equal(Number(product.stock), 0);
    assert.equal(Number(product.cost_price), 0);
    await pool.query("update products set stock=12.125, cost_price=2.50 where id=$1", [product.id]);
    const second = await syncPublishedCatalog(pool, { origin, items: normalizePublishedCatalog([online(1, { price: 27.5 })]).items, skipped: 0, apply: true });
    assert.equal(second.updated, 1);
    const third = await syncPublishedCatalog(pool, { origin, items: normalizePublishedCatalog([online(1, { price: 27.5 })]).items, skipped: 0, apply: true });
    assert.equal(third.inserted + third.updated, 0, "rerun does not duplicate writes");
    const { rows: [after] } = await pool.query("select price, stock, cost_price from products where id=$1", [product.id]);
    assert.equal(Number(after.price), 27.5);
    assert.equal(Number(after.stock), 12.125);
    assert.equal(Number(after.cost_price), 2.5);
    const preview = await syncPublishedCatalog(pool, { origin, items: normalizePublishedCatalog([online(99)]).items, skipped: 0, apply: false });
    assert.equal(preview.inserted, 1);
    assert.equal((await pool.query("select id from products where barcode='ABC-99'")).rowCount, 0);
    console.log("PASS real PostgreSQL catalog pull, changed price, unchanged stock and cost, idempotency, and read-only preview");
  } finally {
    await pool.end();
  }
}
console.log("PASS catalog validation, linking, exclusions, and local conflicts");
