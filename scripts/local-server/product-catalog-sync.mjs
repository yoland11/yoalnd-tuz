const SETTING_KEY = "ajn.local.publishedCatalog.v1";
const FIELD_COLUMNS = {
  name: "name", nameAr: "name_ar", description: "description",
  descriptionAr: "description_ar", price: "price",
};
const fields = Object.keys(FIELD_COLUMNS);
const barcodeKey = (value) => value?.trim().toLowerCase() || "";
const nameKey = (value) => value?.trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ") || "";
const snapshot = (row) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null]));

export function normalizePublishedCatalog(rows) {
  if (!Array.isArray(rows)) throw new Error("AJN catalog did not return an array");
  const ids = new Set();
  const items = [];
  let skipped = 0;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || row.id > 2147483647) {
      throw new Error("Invalid published product ID");
    }
    if (ids.has(row.id)) throw new Error("AJN catalog returned a duplicate product ID");
    ids.add(row.id);
    if (row.isActive !== true || row.itemType !== "product" || row.isRental || row.isAsset || row.assetCategoryId != null) {
      skipped++;
      continue;
    }
    const cleanText = (value, limit) => {
      if (value == null || value === "") return null;
      if (typeof value !== "string" || value.length > limit || value.includes("\0")) throw new Error("Invalid published product text");
      return value.trim() || null;
    };
    const name = cleanText(row.name, 300) ?? cleanText(row.nameAr, 300);
    const nameAr = cleanText(row.nameAr, 300) ?? name;
    if (!name || typeof row.price !== "number" || !Number.isFinite(row.price) ||
        row.price < 0 || row.price > 99999999.99 || Number(row.price.toFixed(2)) !== row.price) {
      throw new Error("Invalid published product name or price");
    }
    const remoteBarcode = cleanText(row.barcode, 100);
    const placeholder = !remoteBarcode;
    items.push({
      id: row.id, name, nameAr, price: row.price.toFixed(2),
      description: cleanText(row.description, 12000), descriptionAr: cleanText(row.descriptionAr, 12000),
      barcode: remoteBarcode ?? `AJN-ONLINE-${row.id}`, placeholder,
    });
  }
  return { items, skipped };
}

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function planCatalogPull(items, localRows, previousLinks) {
  const byId = new Map(localRows.map((row) => [row.id, row]));
  const localBarcodes = groupBy(localRows, (row) => barcodeKey(row.barcode));
  const localNames = groupBy(localRows, (row) => nameKey(row.nameAr || row.name));
  const incomingBarcodes = groupBy(items, (row) => barcodeKey(row.barcode));
  const incomingMatches = groupBy(items.filter((row) => row.placeholder), (row) => nameKey(row.nameAr));
  const taken = new Map(Object.entries(previousLinks).map(([id, link]) => [link.localId, Number(id)]));
  const links = { ...previousLinks };
  const inserts = [];
  const updates = [];
  let conflicts = 0;
  for (const item of items) {
    const key = barcodeKey(item.barcode);
    if (incomingBarcodes.get(key).length > 1) {
      conflicts++;
      continue;
    }
    const remote = snapshot(item);
    const previous = links[item.id];
    const matches = localBarcodes.get(key) ?? [];
    if (previous) {
      const local = byId.get(previous.localId);
      if (!local || local.isActive === false || local.archivedAt || local.isRental || local.isAsset ||
          local.itemType !== "product" || barcodeKey(local.barcode) !== key ||
          matches.length !== 1 || taken.get(local.id) !== item.id) {
        conflicts++;
        continue;
      }
      const baseline = { ...previous.baseline };
      const patch = {};
      let conflict = false;
      for (const field of fields) {
        const current = local[field] ?? null;
        if (current === remote[field]) baseline[field] = remote[field];
        else if (current === baseline[field]) {
          patch[field] = remote[field];
          baseline[field] = remote[field];
        } else {
          conflict = true;
        }
      }
      if (conflict) conflicts++;
      if (Object.keys(patch).length) updates.push({ localId: local.id, fields: patch });
      links[item.id] = { localId: local.id, baseline };
      continue;
    }
    if (matches.length) {
      const [local] = matches;
      if (matches.length !== 1 || taken.has(local.id) || local.isActive === false || local.archivedAt ||
          local.isRental || local.isAsset || local.itemType !== "product" ||
          nameKey(local.nameAr || local.name) !== nameKey(item.nameAr) || item.placeholder) {
        conflicts++;
        continue;
      }
      if (fields.some((field) => (local[field] ?? null) !== remote[field])) conflicts++;
      links[item.id] = { localId: local.id, baseline: remote };
      taken.set(local.id, item.id);
      continue;
    }
    const comparableName = nameKey(item.nameAr);
    if (localNames.has(comparableName) || (item.placeholder && incomingMatches.get(comparableName).length > 1)) {
      conflicts++;
      continue;
    }
    inserts.push(item);
  }
  return { inserts, updates, conflicts, links };
}

export async function fetchPublishedCatalog(origin, fetchPage = fetch) {
  const LIMIT = 120;
  const rows = [];
  for (let page = 0; page < 100; page++) {
    const url = new URL("/api/products", origin);
    url.searchParams.set("limit", String(LIMIT));
    url.searchParams.set("offset", String(page * LIMIT));
    const response = await fetchPage(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(18000) });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json") || !response.body) {
      throw new Error(`Published AJN catalog request failed (HTTP ${response.status})`);
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 6 * 1024 * 1024) throw new Error("Published catalog page exceeds the size limit");
      chunks.push(chunk);
    }
    const current = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!Array.isArray(current) || current.length > LIMIT) throw new Error("Invalid published catalog page");
    rows.push(...current);
    if (current.length < LIMIT) return normalizePublishedCatalog(rows);
  }
  throw new Error("Published catalog exceeds the maximum pull size");
}

export async function syncPublishedCatalog(pool, { origin, items, skipped, apply, expectedDataDirectory }) {
  const client = await pool.connect();
  try {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    if (expectedDataDirectory) {
      const { rows: [identity] } = await client.query("show data_directory");
      const normalize = (value) => value.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase();
      if (normalize(identity.data_directory) !== normalize(expectedDataDirectory))
        throw new Error("Catalog pull connected to an unexpected PostgreSQL cluster");
    }
    if (apply) {
      await client.query("SET LOCAL lock_timeout = '2s'");
      await client.query("SET LOCAL statement_timeout = '15s'");
      // The existing products API checks barcode collisions without a unique
      // index. Keep that check atomic against concurrent normal product edits.
      await client.query("LOCK TABLE products IN SHARE ROW EXCLUSIVE MODE");
    }
    const { rows: [setting] } = await client.query("select value from settings where key=$1", [SETTING_KEY]);
    const state = setting?.value;
    if (state && (state.origin !== origin || !state.links || Array.isArray(state.links))) {
      throw new Error("Existing local product links belong to a different catalog source");
    }
    const { rows } = await client.query(`select id, name, name_ar "nameAr", barcode, price::text as price,
      description, description_ar "descriptionAr", is_active "isActive",
      item_type "itemType", archived_at "archivedAt", is_rental "isRental", is_asset "isAsset" from products`);
    const plan = planCatalogPull(items, rows, state?.links ?? {});
    if (apply) {
      for (const item of plan.inserts) {
        const { rows: [created] } = await client.query(
          `insert into products (name, name_ar, description, description_ar, price, barcode)
            values ($1,$2,$3,$4,$5,$6) returning id`,
          [item.name, item.nameAr, item.description, item.descriptionAr, item.price, item.barcode],
        );
        plan.links[item.id] = { localId: created.id, baseline: snapshot(item) };
      }
      for (const change of plan.updates) {
        const columns = Object.keys(change.fields);
        const assignments = columns.map((field, index) => `${FIELD_COLUMNS[field]}=$${index + 2}`);
        await client.query(`update products set ${assignments.join(",")}, updated_at=now() where id=$1`,
          [change.localId, ...columns.map((field) => change.fields[field])]);
      }
      await client.query(
        `insert into settings (key,value) values ($1,$2::jsonb)
          on conflict (key) do update set value=excluded.value, updated_at=now()`,
        [SETTING_KEY, JSON.stringify({ origin, links: plan.links })],
      );
    }
    await client.query("COMMIT");
    return { mode: apply ? "applied" : "preview", received: items.length + skipped,
      inserted: plan.inserts.length, updated: plan.updates.length, conflicts: plan.conflicts, skipped };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
