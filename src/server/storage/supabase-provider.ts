import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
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
import { assertStorageCategory } from "./path-safety";

type SupabaseStorageOptions = {
  url: string;
  serviceKey: string;
  bucket: string;
  fetchImpl?: typeof fetch;
};

type ExactObjectInput = {
  bucket?: string;
  path: string;
  mime: string;
  bytes: Buffer | Uint8Array;
  upsert: boolean;
};

function exactObjectPath(value: string): string {
  const raw = String(value ?? "").replace(/^\/+|\/+$/g, "");
  const parts = raw.split("/");
  if (
    !raw ||
    parts.some((part) =>
      !part || part === "." || part === ".." || part.includes("\\") || /[\0-\x1f]/.test(part)
    )
  ) throw new SupabaseStorageError("Invalid storage object path");
  return parts.map((part) => encodeURIComponent(decodeURIComponent(part))).join("/");
}

export class SupabaseStorageError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SupabaseStorageError";
  }
}

export class SupabaseStorageProvider implements AjnStorageProvider {
  private readonly baseUrl: string;
  private readonly serviceKey: string;
  private readonly bucket: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: SupabaseStorageOptions) {
    if (!options.url) throw new SupabaseStorageError("Supabase storage URL is required");
    if (!options.serviceKey) throw new SupabaseStorageError("Supabase service key is required");
    if (!options.bucket) throw new SupabaseStorageError("Supabase storage bucket is required");
    this.baseUrl = options.url.replace(/\/+$/, "");
    this.serviceKey = options.serviceKey;
    this.bucket = assertStorageCategory(options.bucket);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async put(input: StoredObjectInput): Promise<StoredObject> {
    const category = assertStorageCategory(input.category);
    const objectId = randomUUID();
    const objectPath = `${category}/${objectId}`;
    const bytes = await materialize(input.bytes);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum.toLowerCase() !== input.checksum.toLowerCase()) {
      throw new SupabaseStorageError("Storage checksum mismatch");
    }

    const response = await this.fetchImpl(this.objectUrl(objectPath), {
      method: "POST",
      headers: this.headers({ "content-type": input.mime, "x-upsert": "false" }),
      body: new Blob([Uint8Array.from(bytes)], { type: input.mime }),
    });
    if (!response.ok) throw await this.responseError(response, "upload");

    return {
      ref: `ajn-supabase://${this.bucket}/${objectPath}`,
      category,
      objectId,
      originalName: input.originalName,
      mime: input.mime,
      checksum,
      size: bytes.byteLength,
      createdAt: new Date().toISOString(),
      access: input.access,
      metadata: input.metadata ?? {},
      absolutePath: "",
    };
  }

  async uploadObject(input: ExactObjectInput): Promise<Response> {
    const bucket = assertStorageCategory(input.bucket || this.bucket);
    const objectPath = exactObjectPath(input.path);
    return this.fetchImpl(`${this.baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath}`, {
      method: "POST",
      headers: this.headers({
        "content-type": input.mime,
        "x-upsert": input.upsert ? "true" : "false",
      }),
      body: new Blob([Uint8Array.from(input.bytes)], { type: input.mime }),
    });
  }

  async getObject(bucket: string, objectPath: string, method: "GET" | "HEAD" = "GET"): Promise<Response> {
    const safeBucket = assertStorageCategory(bucket);
    return this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(safeBucket)}/${exactObjectPath(objectPath)}`,
      { method, headers: this.headers() },
    );
  }

  async deleteObject(bucket: string, objectPath: string): Promise<Response> {
    const safeBucket = assertStorageCategory(bucket);
    return this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(safeBucket)}/${exactObjectPath(objectPath)}`,
      { method: "DELETE", headers: this.headers() },
    );
  }

  publicObjectUrl(bucket: string, objectPath: string): string {
    const safeBucket = assertStorageCategory(bucket);
    return `${this.baseUrl}/storage/v1/object/public/${encodeURIComponent(safeBucket)}/${exactObjectPath(objectPath)}`;
  }

  async signObject(bucket: string, objectPath: string, expiresIn: number): Promise<string> {
    const safeBucket = assertStorageCategory(bucket);
    if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > 86_400)
      throw new SupabaseStorageError("Invalid signed URL expiry");
    const response = await this.fetchImpl(
      `${this.baseUrl}/storage/v1/object/sign/${encodeURIComponent(safeBucket)}/${exactObjectPath(objectPath)}`,
      {
        method: "POST",
        headers: this.headers({ "content-type": "application/json" }),
        body: JSON.stringify({ expiresIn }),
      },
    );
    if (!response.ok) throw await this.responseError(response, "sign");
    const payload = await response.json() as { signedURL?: string; signedUrl?: string };
    const signed = payload.signedURL || payload.signedUrl;
    if (!signed) throw new SupabaseStorageError("Supabase storage sign response is invalid");
    return new URL(signed, `${this.baseUrl}/`).toString();
  }

  async bucketStatus(bucket = this.bucket, signal?: AbortSignal): Promise<Response> {
    return this.fetchImpl(
      `${this.baseUrl}/storage/v1/bucket/${encodeURIComponent(assertStorageCategory(bucket))}`,
      { headers: this.headers(), signal },
    );
  }

  async startResumable(headers: Record<string, string>): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}/storage/v1/upload/resumable`, {
      method: "POST",
      headers: this.headers(headers),
    });
  }

  async requestResumable(
    remoteUrl: string,
    method: "HEAD" | "PATCH",
    headers: Record<string, string>,
    body?: Buffer | Uint8Array,
  ): Promise<Response> {
    const prefix = `${this.baseUrl}/storage/v1/upload/resumable/`;
    if (!remoteUrl.startsWith(prefix)) throw new SupabaseStorageError("Invalid resumable upload URL");
    return this.fetchImpl(remoteUrl, {
      method,
      headers: this.headers(headers),
      ...(body ? { body: new Blob([Uint8Array.from(body)]) } : {}),
    });
  }

  resumableBaseUrl(): string {
    return `${this.baseUrl}/storage/v1/upload/resumable`;
  }

  async open(input: StoredObjectRef): Promise<StoredObject> {
    const parsed = this.parseRef(input.ref);
    const response = await this.fetchImpl(this.objectUrl(parsed.objectPath), {
      method: "GET",
      headers: this.headers(),
    });
    if (!response.ok) throw await this.responseError(response, "read");
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      ref: input.ref,
      category: parsed.category,
      objectId: parsed.objectId,
      originalName: parsed.objectId,
      mime: response.headers.get("content-type") || "application/octet-stream",
      checksum: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.byteLength,
      createdAt: response.headers.get("last-modified") || new Date(0).toISOString(),
      access: { visibility: "private", ownerId: null },
      metadata: {},
      absolutePath: "",
    };
  }

  async exists(input: StoredObjectRef): Promise<boolean> {
    const parsed = this.parseRef(input.ref);
    const response = await this.fetchImpl(this.objectUrl(parsed.objectPath), {
      method: "HEAD",
      headers: this.headers(),
    });
    if (response.status === 404) return false;
    if (!response.ok) throw await this.responseError(response, "check");
    return true;
  }

  async delete(input: StoredObjectRef): Promise<void> {
    const parsed = this.parseRef(input.ref);
    const response = await this.fetchImpl(`${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}`, {
      method: "DELETE",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ prefixes: [parsed.objectPath] }),
    });
    if (!response.ok) throw await this.responseError(response, "delete");
  }

  async putChunk(_input: StoredChunkInput): Promise<ChunkResult> {
    throw new SupabaseStorageError("Chunk uploads remain owned by the existing AJN cloud upload API");
  }

  async status(_sessionId: string, _actor: StorageActor, _category?: string): Promise<UploadSessionStatus> {
    throw new SupabaseStorageError("Chunk upload status remains owned by the existing AJN cloud upload API");
  }

  async cancelSession(_sessionId: string, _actor: StorageActor): Promise<void> {
    throw new SupabaseStorageError("Chunk upload cancellation remains owned by the existing AJN cloud upload API");
  }

  private headers(extra?: Record<string, string>): Headers {
    return new Headers({
      authorization: `Bearer ${this.serviceKey}`,
      apikey: this.serviceKey,
      ...extra,
    });
  }

  private objectUrl(objectPath: string): string {
    return `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${objectPath
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  }

  private parseRef(ref: string): { category: string; objectId: string; objectPath: string } {
    let parsed: URL;
    try {
      parsed = new URL(ref);
    } catch {
      throw new SupabaseStorageError("Invalid Supabase storage reference");
    }
    if (parsed.protocol !== "ajn-supabase:" || parsed.hostname !== this.bucket) {
      throw new SupabaseStorageError("Storage reference does not belong to the configured bucket");
    }
    const parts = parsed.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts.length !== 2) throw new SupabaseStorageError("Invalid Supabase storage reference");
    const category = assertStorageCategory(parts[0]!);
    const objectId = parts[1]!;
    if (!/^[0-9a-f-]{36}$/i.test(objectId)) throw new SupabaseStorageError("Invalid Supabase object ID");
    return { category, objectId, objectPath: `${category}/${objectId}` };
  }

  private async responseError(response: Response, operation: string): Promise<SupabaseStorageError> {
    const requestId = response.headers.get("x-request-id") || response.headers.get("sb-request-id");
    return new SupabaseStorageError(
      `Supabase storage ${operation} failed (${response.status})${requestId ? ` [request ${requestId}]` : ""}`,
      response.status,
    );
  }
}

async function materialize(bytes: StorageBytes): Promise<Buffer> {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes);
  const chunks: Buffer[] = [];
  const source = bytes instanceof Readable ? bytes : Readable.from(bytes);
  for await (const chunk of source) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}
