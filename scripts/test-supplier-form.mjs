import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// «إضافة مورد» / «تعديل» crashed the page: the form was always mounted, so its state was
// initialised from the empty selection (null) and stayed null after a supplier was opened.
const page = readFileSync("src/views/admin/suppliers.tsx", "utf8");
const mounts = page.match(/<SupplierForm\b[^>]*>/g) ?? [];
assert.equal(mounts.length, 1, "the suppliers page mounts one supplier form");
assert.match(page, /\{editing \? <SupplierForm key=\{editing\.id \?\? "new"\} item=\{editing\}/, "the form mounts only while a supplier is open, keyed per supplier");
assert.match(page, /function SupplierForm\(\{ item, onClose, onSave \}: any\) \{ const \[form, setForm\] = useState\(item\);/, "the form state starts from the opened supplier");
assert.match(page, /<Button onClick=\{\(\) => setEditing\(blank\(\)\)\}>/, "«إضافة مورد» opens a blank supplier");
// The status column speaks Arabic with the same words as the form's choices.
assert.match(page, /<td>\{supplierStatusLabel\(s\.status\)\}<\/td>/);
for (const [value, label] of [["active", "نشط"], ["inactive", "غير نشط"], ["blocked", "محظور"]]) {
  assert.ok(page.includes(`${value}: "${label}"`), `status ${value} reads ${label}`);
  assert.ok(page.includes(`<option value="${value}">${label}</option>`), `the form offers ${label}`);
}
console.log("PASS supplier form: «إضافة مورد» and «تعديل» open a form whose state starts from the chosen supplier; status shown in Arabic");
