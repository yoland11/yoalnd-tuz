import type { Readable } from "node:stream";

export type StorageActor = {
  id: number;
  isAdmin: boolean;
  permissions: readonly string[];
};

export type StorageAccess = {
  visibility: "private" | "public";
  ownerId: number | null;
};

export type StorageBytes = Buffer | Uint8Array | Readable | AsyncIterable<Uint8Array>;

export type StoredObjectInput = {
  category: string;
  originalName: string;
  mime: string;
  bytes: StorageBytes;
  checksum: string;
  actor: StorageActor;
  access: StorageAccess;
  metadata?: Record<string, unknown>;
};

export type StoredObject = {
  ref: string;
  category: string;
  objectId: string;
  originalName: string;
  mime: string;
  checksum: string;
  size: number;
  createdAt: string;
  access: StorageAccess;
  metadata: Record<string, unknown>;
  /** Server-only physical path. Never serialize this field to an API client. */
  absolutePath: string;
};

export type StoredObjectRef = {
  ref: string;
  actor: StorageActor;
};

export type StoredChunkInput = {
  sessionId?: string;
  category: string;
  originalName: string;
  mime: string;
  totalSize: number;
  offset: number;
  chunk: Buffer | Uint8Array;
  checksum: string;
  actor: StorageActor;
  access: StorageAccess;
  metadata?: Record<string, unknown>;
};

export type ChunkResult = {
  sessionId: string;
  offset: number;
  completed: boolean;
  object?: StoredObject;
};

export type UploadSessionStatus = {
  sessionId: string;
  offset: number;
  totalSize: number;
  completed: boolean;
  object?: StoredObject;
};

export interface AjnStorageProvider {
  put(input: StoredObjectInput): Promise<StoredObject>;
  putChunk(input: StoredChunkInput): Promise<ChunkResult>;
  status(sessionId: string, actor: StorageActor, category?: string): Promise<UploadSessionStatus>;
  open(input: StoredObjectRef): Promise<StoredObject>;
  exists(input: StoredObjectRef): Promise<boolean>;
  delete(input: StoredObjectRef): Promise<void>;
  cancelSession(sessionId: string, actor: StorageActor): Promise<void>;
}
