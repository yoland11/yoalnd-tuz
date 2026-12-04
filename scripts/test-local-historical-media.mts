import assert from "node:assert/strict";
import { rewriteHistoricalMediaResponse } from "../src/server/storage/historical-media";
import { parseLocalStorageHttpToken, verifySignedLocalStorageRequest } from "../src/server/storage/local-file-serving";

const origin = "https://lmchfjycehhwdqnprhxn.supabase.co/storage/v1/object/public/ajn-assets";
const photo = `${origin}/products/test%20photo.webp`;
const document = `${origin}/documents/receipt.pdf`;
const publicRef = "ajn-local://archive/1b44c904-12da-492b-abe3-421624274820";
const privateRef = "ajn-local://archive/602ddc72-92b0-4b9c-a787-ce33a17997b1";
const secret = "test-only-local-signing-secret-for-historical-media";
const archive = new Map([["ajn-assets/products/test photo.webp", publicRef], ["ajn-assets/documents/receipt.pdf", privateRef]]);
const encoded = new Response(JSON.stringify({ image: photo, invoice: { attachments: [document] }, caption: `found ${photo}` }), {
  headers: { "content-type": "application/json", etag: '"original"', "x-request-id": "test-request" },
});

let checked = 0;
const anonymous = await rewriteHistoricalMediaResponse(encoded, archive, secret, async () => { checked++; return false; });
const anonymousData = await anonymous.json();
const toUrl = (value: string) => new URL(value, "https://127.0.0.1:18443");
assert.equal(verifySignedLocalStorageRequest(toUrl(anonymousData.image), secret), publicRef);
assert.equal(anonymousData.invoice.attachments[0], document);
assert.equal(anonymousData.caption, `found ${photo}`);
assert.equal(checked, 1);
assert.equal(anonymous.headers.get("cache-control"), "private, no-store");
assert.equal(anonymous.headers.get("etag"), null);
assert.equal(anonymous.headers.get("x-request-id"), "test-request");
const employee = await rewriteHistoricalMediaResponse(encoded, archive, secret, async () => true);
const employeeData = await employee.json();
assert.equal(verifySignedLocalStorageRequest(toUrl(employeeData.invoice.attachments[0]), secret), privateRef);
assert.equal(parseLocalStorageHttpToken(toUrl(employeeData.image).pathname.split("/").at(-1)!), publicRef);

const redirect = new Response(null, { status: 302, headers: { location: photo } });
const patchedRedirect = await rewriteHistoricalMediaResponse(redirect, archive, secret, async () => { throw new Error("public route touched authentication"); });
assert.equal(verifySignedLocalStorageRequest(toUrl(patchedRedirect.headers.get("location")!), secret), publicRef);
assert.equal(patchedRedirect.status, 302);

for (const value of [
  document.replace("supabase.co", "supabase.co.evil.invalid"),
  `${origin}/products/missing.webp`,
  `${photo}?token=unknown`,
  `${origin}/products/../documents/receipt.pdf`,
]) {
  const original = Response.json({ value });
  const result = await rewriteHistoricalMediaResponse(original, archive, secret, async () => false);
  assert.deepEqual(await result.json(), { value });
}
const failure = Response.json({ value: photo }, { status: 500 });
assert.equal(await rewriteHistoricalMediaResponse(failure, archive, secret, async () => true), failure);
console.log("PASS AJN archived media rewrites only exact verified local objects and authorizes protected attachments");
