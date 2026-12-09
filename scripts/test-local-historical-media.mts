import assert from "node:assert/strict";
import { restoreHistoricalMediaLinks, rewriteHistoricalMediaResponse } from "../src/server/storage/historical-media";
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
// Files every visitor sees: the site logo, the website gallery (older uploads stored as .bin) and the graduation gallery.
const logo = `${origin}/settings/logo/2026-06-05/logo.webp`;
const galleryBin = `${origin}/gallery/2026-09-07/clip.bin`;
const graduationGallery = `${origin}/graduation/gallery/cap.webp`;
const graduationPrivate = `${origin}/graduation/orders/form.webp`;
const visitorRefs = {
  logo: "ajn-local://archive/0f8a1c52-4c0e-4d8e-9a77-3a6b1f6f0a01",
  galleryBin: "ajn-local://archive/0f8a1c52-4c0e-4d8e-9a77-3a6b1f6f0a02",
  graduationGallery: "ajn-local://archive/0f8a1c52-4c0e-4d8e-9a77-3a6b1f6f0a03",
  graduationPrivate: "ajn-local://archive/0f8a1c52-4c0e-4d8e-9a77-3a6b1f6f0a04",
};
const visitorArchive = new Map([
  ["ajn-assets/settings/logo/2026-06-05/logo.webp", visitorRefs.logo],
  ["ajn-assets/gallery/2026-09-07/clip.bin", visitorRefs.galleryBin],
  ["ajn-assets/graduation/gallery/cap.webp", visitorRefs.graduationGallery],
  ["ajn-assets/graduation/orders/form.webp", visitorRefs.graduationPrivate],
]);
const visitor = await (await rewriteHistoricalMediaResponse(Response.json({ logo, galleryBin, graduationGallery, graduationPrivate }), visitorArchive, secret, async () => false)).json();
assert.equal(verifySignedLocalStorageRequest(toUrl(visitor.logo), secret), visitorRefs.logo);
assert.equal(verifySignedLocalStorageRequest(toUrl(visitor.galleryBin), secret), visitorRefs.galleryBin);
assert.equal(verifySignedLocalStorageRequest(toUrl(visitor.graduationGallery), secret), visitorRefs.graduationGallery);
assert.equal(visitor.graduationPrivate, graduationPrivate, "other graduation files stay private");

// Saving a loaded record sends the signed links back: they become the original archived links again.
const saved = restoreHistoricalMediaLinks({
  logoUrl: visitor.logo,
  nested: { images: [employeeData.image, `https://127.0.0.1:18443${employeeData.invoice.attachments[0]}`, "plain text"] },
  untouched: "/api/local-files/abc?expires=1&signature=x",
  count: 3,
}, new Map([...archive, ...visitorArchive]));
assert.equal(saved.restored, 3);
const restoredValue = saved.value as { logoUrl: string; nested: { images: string[] }; untouched: string; count: number };
assert.equal(restoredValue.logoUrl, logo);
assert.equal(restoredValue.nested.images[0], photo);
assert.equal(restoredValue.nested.images[1], document);
assert.equal(restoredValue.nested.images[2], "plain text");
assert.equal(restoredValue.untouched, "/api/local-files/abc?expires=1&signature=x", "a link outside the archive is left as sent");
assert.equal(restoredValue.count, 3);
const unsignedLocal = `/api/local-files/${Buffer.from(publicRef).toString("base64url")}`;
assert.equal(restoreHistoricalMediaLinks({ url: unsignedLocal }, archive).restored, 0, "unsigned local links are already permanent");
console.log("PASS AJN archived media rewrites only exact verified local objects and authorizes protected attachments; saved forms keep permanent archived links");
