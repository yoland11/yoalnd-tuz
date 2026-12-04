import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  AjnStorageProvider,
  ChunkResult,
  StorageActor,
  StorageBytes,
  StoredChunkInput,
  StoredObject,
  StoredObjectInput,
  StoredObjectRef,
  UploadSessionStatus,
} from "./contracts";
import { assertObjectId, assertStorageCategory, parseLocalRef, resolveBelowRoot } from "./path-safety";

type StoredMetadata = Omit<StoredObject, "absolutePath"> & { completed: true };
type SessionMetadata = {
  sessionId: string;
  category: string;
  originalName: string;
  mime: string;
  checksum: string;
  totalSize: number;
  createdAt: string;
  access: StoredObjectInput["access"];
  metadata: Record<string, unknown>;
};

export type LocalStorageProviderOptions = {
  storageRoot: string;
  tempRoot: string;
};

function canAccess(actor: StorageActor, access: StoredObjectInput["access"]): boolean {
  return access.visibility === "public" || actor.isAdmin || actor.permissions.includes("storage.admin") || access.ownerId === actor.id;
}

async function* chunks(bytes: StorageBytes): AsyncIterable<Uint8Array> {
  if (Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) {
    yield bytes;
    return;
  }
  for await (const chunk of bytes as AsyncIterable<Uint8Array | string>) {
    yield typeof chunk === "string" ? Buffer.from(chunk) : chunk;
  }
}

async function checksumFile(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

export class LocalStorageProvider implements AjnStorageProvider {
  readonly storageRoot: string;
  readonly tempRoot: string;

  constructor(options: LocalStorageProviderOptions) {
    this.storageRoot = path.resolve(options.storageRoot);
    this.tempRoot = path.resolve(options.tempRoot);
  }

  private objectDirectory(category: string, objectId: string) {
    return resolveBelowRoot(this.storageRoot, assertStorageCategory(category), assertObjectId(objectId));
  }

  private sessionDirectory(sessionId: string) {
    return resolveBelowRoot(this.tempRoot, assertObjectId(sessionId));
  }

  private async storedObject(category: string, objectId: string): Promise<StoredObject> {
    const directory = this.objectDirectory(category, objectId);
    const metadata = JSON.parse(await readFile(path.join(directory, "metadata.json"), "utf8")) as StoredMetadata;
    if (!metadata.completed || metadata.category !== category || metadata.objectId !== objectId)
      throw new Error("Stored object metadata is invalid");
    return { ...metadata, absolutePath: path.join(directory, "content") };
  }

  async put(input: StoredObjectInput): Promise<StoredObject> {
    const category = assertStorageCategory(input.category);
    const objectId = randomUUID();
    const categoryRoot = resolveBelowRoot(this.storageRoot, category);
    await mkdir(categoryRoot, { recursive: true });
    const staging = resolveBelowRoot(categoryRoot, `.staging-${objectId}`);
    const finalDirectory = this.objectDirectory(category, objectId);
    await mkdir(staging, { recursive: false });
    const contentPath = path.join(staging, "content");
    const handle = await open(contentPath, "wx");
    const hash = createHash("sha256");
    let size = 0;
    try {
      for await (const chunk of chunks(input.bytes)) {
        const data = Buffer.from(chunk);
        await handle.write(data, 0, data.length, null);
        hash.update(data);
        size += data.length;
      }
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => undefined);
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    await handle.close();
    const digest = hash.digest("hex");
    if (digest !== input.checksum.toLowerCase()) {
      await rm(staging, { recursive: true, force: true });
      throw new Error("Storage checksum mismatch");
    }
    const createdAt = new Date().toISOString();
    const metadata: StoredMetadata = {
      ref: `ajn-local://${category}/${objectId}`,
      category,
      objectId,
      originalName: input.originalName,
      mime: input.mime,
      checksum: digest,
      size,
      createdAt,
      access: input.access,
      metadata: input.metadata ?? {},
      completed: true,
    };
    await writeFile(path.join(staging, "metadata.json"), `${JSON.stringify(metadata)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(staging, finalDirectory);
    return { ...metadata, absolutePath: path.join(finalDirectory, "content") };
  }

  async putChunk(input: StoredChunkInput): Promise<ChunkResult> {
    const category = assertStorageCategory(input.category);
    const sessionId = input.sessionId ? assertObjectId(input.sessionId) : randomUUID();
    const finalDirectory = this.objectDirectory(category, sessionId);
    const alreadyComplete = await stat(finalDirectory).then((item) => item.isDirectory()).catch(() => false);
    if (alreadyComplete) {
      const object = await this.storedObject(category, sessionId);
      if (!canAccess(input.actor, object.access)) throw new Error("Not authorized to access stored object");
      if (object.checksum !== input.checksum.toLowerCase() || object.size !== input.totalSize)
        throw new Error("Completed upload does not match retry metadata");
      return { sessionId, offset: object.size, completed: true, object };
    }

    await mkdir(this.tempRoot, { recursive: true });
    const directory = this.sessionDirectory(sessionId);
    const sessionPath = path.join(directory, "session.json");
    const contentPath = path.join(directory, "content.part");
    let session: SessionMetadata;
    if (!input.sessionId) {
      await mkdir(directory, { recursive: false });
      session = {
        sessionId,
        category,
        originalName: input.originalName,
        mime: input.mime,
        checksum: input.checksum.toLowerCase(),
        totalSize: input.totalSize,
        createdAt: new Date().toISOString(),
        access: input.access,
        metadata: input.metadata ?? {},
      };
      await writeFile(sessionPath, `${JSON.stringify(session)}\n`, { encoding: "utf8", flag: "wx" });
      const initial = await open(contentPath, "wx");
      await initial.close();
    } else {
      session = JSON.parse(await readFile(sessionPath, "utf8")) as SessionMetadata;
    }
    if (!canAccess(input.actor, session.access)) throw new Error("Not authorized to continue upload");
    if (session.category !== category || session.totalSize !== input.totalSize || session.checksum !== input.checksum.toLowerCase())
      throw new Error("Upload session metadata mismatch");
    const currentSize = (await stat(contentPath)).size;
    if (input.offset !== currentSize) throw new Error(`Upload offset mismatch: expected ${currentSize}`);
    const data = Buffer.from(input.chunk);
    if (currentSize + data.length > session.totalSize) throw new Error("Upload exceeds declared size");
    const handle = await open(contentPath, "r+");
    await handle.write(data, 0, data.length, input.offset);
    await handle.sync();
    await handle.close();
    const nextOffset = currentSize + data.length;
    if (nextOffset < session.totalSize) return { sessionId, offset: nextOffset, completed: false };
    const digest = await checksumFile(contentPath);
    if (digest !== session.checksum) throw new Error("Storage checksum mismatch");

    const categoryRoot = resolveBelowRoot(this.storageRoot, category);
    await mkdir(categoryRoot, { recursive: true });
    const metadata: StoredMetadata = {
      ref: `ajn-local://${category}/${sessionId}`,
      category,
      objectId: sessionId,
      originalName: session.originalName,
      mime: session.mime,
      checksum: digest,
      size: session.totalSize,
      createdAt: session.createdAt,
      access: session.access,
      metadata: session.metadata,
      completed: true,
    };
    await writeFile(path.join(directory, "metadata.json"), `${JSON.stringify(metadata)}\n`, { encoding: "utf8", flag: "wx" });
    await rm(sessionPath, { force: true });
    await rename(contentPath, path.join(directory, "content"));
    await rename(directory, finalDirectory);
    return { sessionId, offset: nextOffset, completed: true, object: { ...metadata, absolutePath: path.join(finalDirectory, "content") } };
  }

  async status(sessionId: string, actor: StorageActor, category?: string): Promise<UploadSessionStatus> {
    const id = assertObjectId(sessionId);
    if (category) {
      const normalizedCategory = assertStorageCategory(category);
      const finalDirectory = this.objectDirectory(normalizedCategory, id);
      if (await stat(finalDirectory).then((item) => item.isDirectory()).catch(() => false)) {
        const object = await this.storedObject(normalizedCategory, id);
        if (!canAccess(actor, object.access)) throw new Error("Not authorized to access stored object");
        return { sessionId: id, offset: object.size, totalSize: object.size, completed: true, object };
      }
    }
    const directory = this.sessionDirectory(id);
    const session = JSON.parse(await readFile(path.join(directory, "session.json"), "utf8")) as SessionMetadata;
    if (!canAccess(actor, session.access)) throw new Error("Not authorized to inspect upload");
    const offset = (await stat(path.join(directory, "content.part"))).size;
    return { sessionId: id, offset, totalSize: session.totalSize, completed: false };
  }

  async open(input: StoredObjectRef): Promise<StoredObject> {
    const { category, objectId } = parseLocalRef(input.ref);
    const object = await this.storedObject(category, objectId);
    if (!canAccess(input.actor, object.access)) throw new Error("Not authorized to access stored object");
    return object;
  }

  async exists(input: StoredObjectRef): Promise<boolean> {
    let parsed: { category: string; objectId: string };
    try {
      parsed = parseLocalRef(input.ref);
    } catch {
      return false;
    }
    const exists = await stat(this.objectDirectory(parsed.category, parsed.objectId)).then((item) => item.isDirectory()).catch(() => false);
    if (!exists) return false;
    await this.open(input);
    return true;
  }

  async delete(input: StoredObjectRef): Promise<void> {
    const object = await this.open(input);
    await rm(this.objectDirectory(object.category, object.objectId), { recursive: true, force: false });
  }

  async cancelSession(sessionId: string, actor: StorageActor): Promise<void> {
    const directory = this.sessionDirectory(assertObjectId(sessionId));
    const session = await readFile(path.join(directory, "session.json"), "utf8")
      .then((text) => JSON.parse(text) as SessionMetadata)
      .catch(() => null);
    if (!session) return;
    if (!canAccess(actor, session.access)) throw new Error("Not authorized to cancel upload");
    await rm(directory, { recursive: true, force: true });
  }

  async cleanupExpiredSessions(input: { olderThanMs: number; now?: number }): Promise<number> {
    const now = input.now ?? Date.now();
    const names = await readdir(this.tempRoot).catch(() => [] as string[]);
    let removed = 0;
    for (const name of names) {
      let id: string;
      try { id = assertObjectId(name); } catch { continue; }
      const directory = this.sessionDirectory(id);
      const session = await readFile(path.join(directory, "session.json"), "utf8")
        .then((text) => JSON.parse(text) as SessionMetadata)
        .catch(() => null);
      if (!session) continue;
      if (now - new Date(session.createdAt).getTime() <= input.olderThanMs) continue;
      await rm(directory, { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}
