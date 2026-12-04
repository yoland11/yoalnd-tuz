import assert from "node:assert/strict";
import {
  localStorageHttpPath,
  isLocalStorageHttpPath,
  parseLocalStorageHttpToken,
  signedLocalStorageHttpPath,
  verifySignedLocalStorageRequest,
} from "../src/server/storage/local-file-serving";

const ref = "ajn-local://products/123e4567-e89b-42d3-a456-426614174000";
const route = localStorageHttpPath(ref);
assert.match(route, /^\/api\/local-files\/[A-Za-z0-9_-]+$/);
assert.equal(parseLocalStorageHttpToken(route.split("/").at(-1)!), ref);
assert.equal(isLocalStorageHttpPath(route), true);
assert.equal(isLocalStorageHttpPath("/api/local-files/not-a-reference"), false);
assert.equal(isLocalStorageHttpPath(`${route}?signature=untrusted`), false);

for (const bad of ["", "%%%", Buffer.from("https://evil.test/file").toString("base64url"), Buffer.from("ajn-local://products/../secret").toString("base64url")]) {
  assert.throws(() => parseLocalStorageHttpToken(bad), /invalid local storage/i);
}

const signed = new URL(signedLocalStorageHttpPath(ref, "test-secret", 2_000), "https://ajn.local");
assert.equal(verifySignedLocalStorageRequest(signed, "test-secret", 1_999), ref);
assert.throws(() => verifySignedLocalStorageRequest(signed, "wrong-secret", 1_999), /invalid local storage signature/i);
assert.throws(() => verifySignedLocalStorageRequest(signed, "test-secret", 2_001), /expired local storage signature/i);

console.log("PASS local file routes expose opaque references without exposing filesystem paths");
