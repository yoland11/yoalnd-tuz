import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { LocalStorageProvider } from "../src/server/storage/local-provider";
import { createStorageProvider } from "../src/server/storage";

const root = await mkdtemp(path.join(os.tmpdir(), "ajn-local-storage-test-"));
const storageRoot = path.join(root, "Storage");
const tempRoot = path.join(root, "Temp", "Uploads");
const admin = { id: 1, isAdmin: true, permissions: ["storage.admin"] };
const owner = { id: 22, isAdmin: false, permissions: [] };
const stranger = { id: 23, isAdmin: false, permissions: [] };

try {
  const provider = new LocalStorageProvider({ storageRoot, tempRoot });

  // Regression caught: a traversal category escapes C:\AJN-ERP\Data\Storage.
  for (const unsafe of ["../secret", "..\\secret", "C:\\secret", "\\\\server\\share", "%2e%2e/secret", "documents/../../secret"]) {
    await assert.rejects(
      provider.put({
        category: unsafe,
        originalName: "unsafe.txt",
        mime: "text/plain",
        bytes: Buffer.from("unsafe"),
        checksum: createHash("sha256").update("unsafe").digest("hex"),
        actor: admin,
        access: { visibility: "private", ownerId: admin.id },
      }),
      /invalid storage category/i,
    );
  }

  // Regression caught: large uploads are buffered/truncated instead of streamed durably.
  const oneMiB = Buffer.alloc(1024 * 1024, 0x61);
  const hash = createHash("sha256");
  for (let index = 0; index < 40; index += 1) hash.update(oneMiB);
  const large = await provider.put({
    category: "documents",
    originalName: "forty-megabytes.bin",
    mime: "application/octet-stream",
    bytes: Readable.from(Array.from({ length: 40 }, () => oneMiB)),
    checksum: hash.digest("hex"),
    actor: owner,
    access: { visibility: "private", ownerId: owner.id },
    metadata: { source: "contract-test" },
  });
  assert.match(large.ref, /^ajn-local:\/\/documents\/[0-9a-f-]{36}$/);
  assert.equal(large.size, 40 * 1024 * 1024);
  assert.equal(large.originalName, "forty-megabytes.bin");
  assert.equal((await stat(large.absolutePath)).size, large.size);
  assert.equal((await provider.open({ ref: large.ref, actor: owner })).metadata.source, "contract-test");

  // Regression caught: knowing a local ref bypasses private object authorization.
  await assert.rejects(provider.open({ ref: large.ref, actor: stranger }), /not authorized/i);
  assert.equal((await provider.open({ ref: large.ref, actor: admin })).size, large.size);

  // Regression caught: corrupted input is published despite a checksum mismatch.
  await assert.rejects(
    provider.put({
      category: "documents",
      originalName: "bad.txt",
      mime: "text/plain",
      bytes: Buffer.from("actual"),
      checksum: createHash("sha256").update("different").digest("hex"),
      actor: owner,
      access: { visibility: "private", ownerId: owner.id },
    }),
    /checksum mismatch/i,
  );

  // Regression caught: a partial resumable upload becomes visible before completion.
  const content = Buffer.from("resumable-local-upload");
  const digest = createHash("sha256").update(content).digest("hex");
  const first = await provider.putChunk({
    category: "bookings",
    originalName: "proof.txt",
    mime: "text/plain",
    totalSize: content.length,
    offset: 0,
    chunk: content.subarray(0, 8),
    checksum: digest,
    actor: owner,
    access: { visibility: "private", ownerId: owner.id },
  });
  assert.equal(first.completed, false);
  assert.equal(await provider.exists({ ref: `ajn-local://bookings/${first.sessionId}`, actor: owner }), false);
  const finished = await provider.putChunk({
    sessionId: first.sessionId,
    category: "bookings",
    originalName: "proof.txt",
    mime: "text/plain",
    totalSize: content.length,
    offset: 8,
    chunk: content.subarray(8),
    checksum: digest,
    actor: owner,
    access: { visibility: "private", ownerId: owner.id },
  });
  assert.equal(finished.completed, true);
  assert.ok(finished.object);
  assert.deepEqual(await readFile(finished.object!.absolutePath), content);

  // Regression caught: retrying the final chunk creates a duplicate object.
  const retried = await provider.putChunk({
    sessionId: first.sessionId,
    category: "bookings",
    originalName: "proof.txt",
    mime: "text/plain",
    totalSize: content.length,
    offset: 8,
    chunk: content.subarray(8),
    checksum: digest,
    actor: owner,
    access: { visibility: "private", ownerId: owner.id },
  });
  assert.equal(retried.object?.ref, finished.object?.ref);

  // Regression caught: cleanup deletes unrelated temp files or active sessions.
  const unrelated = path.join(root, "do-not-delete.txt");
  await writeFile(unrelated, "keep", "utf8");
  await provider.cleanupExpiredSessions({ olderThanMs: 0, now: Date.now() + 1_000 });
  assert.equal(await readFile(unrelated, "utf8"), "keep");

  const selected = createStorageProvider({
    mode: "local",
    storageProvider: "local",
    appBaseUrl: "https://ajn.local",
    databaseUrl: "postgresql://ajn:secret@127.0.0.1:5432/ajn",
    dataRoot: root,
    storageRoot,
    backupRoot: path.join(root, "Backups"),
    logsRoot: path.join(root, "Logs"),
  });
  assert.ok(selected instanceof LocalStorageProvider);

  console.log("PASS local storage streams safely, authorizes reads, and finalizes uploads idempotently");
} finally {
  await rm(root, { recursive: true, force: true });
}
