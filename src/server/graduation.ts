import { databaseErrorCode } from "./database-error";
import {
  SASH_TYPES,
  combineSashName,
  isGroupSashSelectionAllowed,
  resolveGroupSashPolicy,
  studentSashOverrides,
  validateGroupSashOptions,
  withoutStudentReferencePreview,
} from "../lib/graduation-student-flow";
import { createHash, randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import QRCode from "qrcode";
import { z } from "zod/v4";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { readRequestBody } from "@/server/request-body";
import { createApiErrorPayload, makeRequestId, type ApiErrorCode } from "@/server/write-safety";
import { safeServerError } from "@/server/safe-server-log";
import { GraduationOrderWriteConflict } from "@/server/graduation-write-guard";
import { getAjnRuntimeConfig } from "@/server/local-runtime";
import { createStorageProvider, createSupabaseStorageProvider, localStorageHttpPath } from "@/server/storage";
import { applyGroupSashPricing, GroupSashPricingError, groupSashPrice, validateGroupSashPricing } from "@/lib/graduation-group-pricing";
import { handleGraduationGroupPricing } from "@/server/graduation-group-pricing";
import { canManageGraduationGroupPricing } from "@/lib/graduation-group-pricing-access";
import {
  adminActivityLogsTable,
  customersTable,
  db,
  entityTimelineTable,
  entityDocumentsTable,
  graduationGroupsTable,
  graduationGroupStudentsTable,
  graduationPackagesTable,
  graduationPackageItemsTable,
  graduationMediaLinksTable,
  graduationOrdersTable,
  galleryItemsTable,
  graduationOrderItemsTable,
  graduationApprovalsTable,
  graduationPreviewsTable,
  graduationReceiptsTable,
  graduationResourcesTable,
  graduationTemplatesTable,
  notificationsTable,
  productsTable,
  qrTokensTable,
  salesInvoiceItemsTable,
  salesInvoicesTable,
  serviceOrdersTable,
  servicesTable,
  settingsTable,
  staffTable,
  stockMovementsTable,
  tasksTable,
} from "@workspace/db";
import {
  syncCentralBookingToPhotography,
} from "@/server/photography-booking-integration";
import { validateBookingResourceCreation } from "@/server/booking-resource-period";
import { normalizeIraqiPhone, normalizePhoneDigits } from "@/lib/phone";
import {
  DEFAULT_GRADUATION_CONFIG,
  GRADUATION_STAGES,
  GRADUATION_STAGE_LABELS,
  customPackagePriceSummary,
  estimateGraduationProduction,
  graduationAdminPatchSchema,
  graduationInventoryItems,
  graduationOrderInputSchema,
  graduationPriceSummary,
  normalizeGraduationConfig,
  recommendedGraduationSize,
  type GraduationCatalogProduct,
  type GraduationConfig,
  type GraduationCustomItem,
  type GraduationOrderInput,
} from "@/lib/graduation";
import {
  getGraduationMeasurementFilter,
  getGraduationMeasurementStatus,
  withGraduationMeasurementStatus,
} from "@/lib/graduation-measurements";
import {
  ensureMasterCashBoxTables,
  syncSourcePaymentTarget,
  type FinancialActor,
} from "@/server/master-cash-box";
import { sendTelegramMessage } from "@/server/telegram";
import { ensureGraduationOperationsTables } from "@/server/graduation-schema";
import { ensureGraduationMediaTables } from "@/server/graduation-media-schema";
import {
  getGraduationEnterpriseCatalog,
  syncGraduationEnterpriseOrder,
  releaseGraduationMaterialReservations,
} from "@/server/graduation-enterprise";
import { getGraduationProductionMeasurementBlock } from "@/server/graduation-measurements";
import { hasDuplicateGroupStudentName } from "@/lib/graduation-group-student-identity";
import { cleanStudentSashName, isLikelySameStudent, isTitleOnlyPrefix, tidySashPrefix } from "@/lib/graduation-sash-name";
import { decorationPositionImages, GRADUATION_DECORATION_POSITIONS, type GraduationDecorationImages } from "@/lib/graduation-decoration-photos";
import { handleStudentSelfEdit, StudentEditImageError } from "@/server/graduation-student-edit";
import { reconcilePaymentState } from "@/server/payment-state";

export type GraduationAdminUser = {
  id: number;
  username: string;
  fullName: string;
  role: string;
  permissions: string[];
  isActive: boolean;
};

const SETTING_KEY = "graduationConfig";
const STORAGE_BUCKET =
  process.env.SUPABASE_STORAGE_BUCKET ||
  process.env.SUPABASE_BUCKET ||
  "ajn-assets";
const STORAGE_URL =
  process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const STORAGE_SERVICE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE ||
  "";
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const QC_KEYS = [
  "measurements",
  "fabric",
  "printing",
  "embroidery",
  "accessories",
  "cleaning",
  "packaging",
];

const graduationGroupInputSchema = z.object({
  title: z.string().trim().min(2, "اسم المجموعة مطلوب").max(180),
  university: z.string().trim().max(180).optional().default(""),
  college: z.string().trim().max(180).optional().default(""),
  department: z.string().trim().max(180).optional().default(""),
  graduationBatch: z.string().trim().max(40).optional().default(""),
  graduationYear: z.string().trim().max(10).optional().default(""),
  representativeName: z
    .string()
    .trim()
    .min(2, "اسم ممثل المجموعة مطلوب")
    .max(160),
  representativePhone: z.string().trim().min(10).max(30),
  expectedStudentCount: z.coerce.number().int().min(1).max(5000).default(1),
  deliveryDate: z.string().trim().max(20).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
  defaultConfiguration: z.record(z.string(), z.unknown()).default({}),
});

const graduationTailorInputSchema = z.object({
  name: z.string().trim().min(2, "اسم الخياط مطلوب").max(160),
  code: z.string().trim().max(80).optional().default(""),
  phone: z.string().trim().max(30).optional().default(""),
  address: z.string().trim().max(500).optional().default(""),
  specialization: z.string().trim().max(200).optional().default(""),
  dailyCapacity: z.coerce.number().int().min(1).max(1000).default(1),
  status: z.enum(["active", "inactive", "leave"]).default("active"),
  notes: z.string().trim().max(2000).optional().default(""),
  photoUrl: z.string().optional().default(""),
  operatorId: z.coerce.number().int().positive().nullable().optional(),
  isActive: z.boolean().optional().default(true),
});

const graduationMediaCategorySchema = z.enum([
  "gown", "sash", "cap", "package", "custom_package", "work", "promotion",
]);
const graduationMediaCreateSchema = z.object({
  mediaType: z.enum(["image", "video"]),
  mediaUrl: z.string().trim().min(1),
  thumbnailUrl: z.string().trim().optional().default(""),
  title: z.string().trim().max(200).optional().default(""),
  description: z.string().trim().max(2000).optional().default(""),
  category: graduationMediaCategorySchema.default("work"),
  displayLocation: z.enum(["gallery", "builder", "both"]).default("both"),
  displayOrder: z.coerce.number().int().min(0).max(100000).default(0),
  isActive: z.boolean().default(true),
  isFeatured: z.boolean().default(false),
  customerVisible: z.boolean().default(true),
  imageMetadata: z.record(z.string(), z.unknown()).default({}),
  templateIds: z.array(z.coerce.number().int().positive()).max(200).default([]),
  packageIds: z.array(z.coerce.number().int().positive()).max(200).default([]),
  isPrimary: z.boolean().default(false),
});
const graduationMediaPatchSchema = graduationMediaCreateSchema.partial();
const GRADUATION_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const GRADUATION_VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const GRADUATION_IMAGE_BYTES = 10 * 1024 * 1024;
const GRADUATION_VIDEO_BYTES = 18 * 1024 * 1024;

let graduationTablesReady: Promise<void> | null = null;

export async function ensureGraduationTables() {
  if (!graduationTablesReady) {
    graduationTablesReady = db
      .execute(
        sql`select 1`,
      )
      .then(() => undefined)
      .catch((error) => {
        graduationTablesReady = null;
        throw error;
      });
  }
  await graduationTablesReady;
  await ensureGraduationOperationsTables();
}

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}
function error(message: string, status = 400, details?: unknown) {
  return json({ error: message, ...(details ? { details } : {}) }, status);
}
function studentReferenceError(message: string, status: number, requestId: string, code?: ApiErrorCode) {
  const payload = createApiErrorPayload({
    message,
    status,
    requestId,
    code: code ?? (status >= 500 ? "NETWORK_ERROR" : undefined),
  });
  return NextResponse.json(payload, {
    status,
    headers: { "x-request-id": requestId },
  });
}
async function requestBody(req: NextRequest) {
  return readRequestBody(req);
}
function money(value: unknown) {
  const number = Number(String(value ?? 0).replace(/,/g, ""));
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : 0;
}
function phoneLast4(phone: string) {
  const digits = normalizePhoneDigits(phone);
  return digits.length >= 4 ? digits.slice(-4) : "";
}
function today() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baghdad" }).format(
    new Date(),
  );
}
function actor(user?: GraduationAdminUser | null): FinancialActor {
  return {
    id: user?.id ?? null,
    name: user ? user.fullName || user.username : "النظام",
    role: user?.role ?? "system",
  };
}
function safeJson(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

function groupMeta(row: { defaultConfiguration?: unknown }) {
  return safeJson(safeJson(row.defaultConfiguration).groupMeta);
}

// ---------------------------------------------------------------------------
// Graduation group color voting (additive — stored inside
// graduation_groups.default_configuration.colorVote, so no schema/migration).
// The representative proposes candidate palettes; classmates vote; the winning
// palette is locked into the group's inherited `colors` when voting closes.
// Legacy groups without this key simply have voting disabled.
// ---------------------------------------------------------------------------
const COLOR_VOTE_KEYS = [
  "robe",
  "sash",
  "cap",
  "tassel",
  "embroidery",
] as const;

type ColorVoteOption = {
  id: string;
  label: string;
  colors: Record<string, string>;
};
type ColorVoteState = {
  enabled: boolean;
  closed: boolean;
  winnerId: string | null;
  options: ColorVoteOption[];
  votes: Record<string, { optionId: string; name?: string; at: string }>;
};

function sanitizeHexColor(value: unknown, fallback = "#111111"): string {
  const raw = String(value ?? "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : fallback;
}

function normalizeColorVoteOptions(input: unknown): ColorVoteOption[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const options: ColorVoteOption[] = [];
  for (const item of input) {
    if (options.length >= 6) break;
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    let id = String(raw.id ?? "").trim().slice(0, 40);
    if (!id || seen.has(id)) id = `opt-${options.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const colorsRaw = safeJson(raw.colors);
    const colors: Record<string, string> = {};
    for (const key of COLOR_VOTE_KEYS) colors[key] = sanitizeHexColor(colorsRaw[key]);
    options.push({
      id,
      label:
        String(raw.label ?? "").trim().slice(0, 60) ||
        `خيار ${options.length + 1}`,
      colors,
    });
  }
  return options;
}

function normalizeColorVote(input: unknown): ColorVoteState {
  const raw = safeJson(input);
  const options = normalizeColorVoteOptions(raw.options);
  const optionIds = new Set(options.map((option) => option.id));
  const votes: ColorVoteState["votes"] = {};
  const rawVotes = safeJson(raw.votes);
  for (const [voter, value] of Object.entries(rawVotes)) {
    const vote = safeJson(value);
    const optionId = String(vote.optionId ?? "");
    if (!optionIds.has(optionId)) continue;
    votes[String(voter).slice(0, 120)] = {
      optionId,
      name: vote.name ? String(vote.name).slice(0, 60) : undefined,
      at: typeof vote.at === "string" ? vote.at : new Date().toISOString(),
    };
  }
  const winnerRaw = String(raw.winnerId ?? "");
  return {
    enabled: Boolean(raw.enabled),
    closed: Boolean(raw.closed),
    winnerId: optionIds.has(winnerRaw) ? winnerRaw : null,
    options,
    votes,
  };
}

function colorVoteTally(state: ColorVoteState): Record<string, number> {
  const tally: Record<string, number> = {};
  for (const option of state.options) tally[option.id] = 0;
  for (const vote of Object.values(state.votes)) {
    if (tally[vote.optionId] !== undefined) tally[vote.optionId] += 1;
  }
  return tally;
}

function colorVoteLeader(state: ColorVoteState): string {
  const tally = colorVoteTally(state);
  let leader = state.options[0]?.id ?? "";
  let best = -1;
  for (const option of state.options) {
    const count = tally[option.id] ?? 0;
    if (count > best) {
      best = count;
      leader = option.id;
    }
  }
  return leader;
}

// Public projection — exposes aggregate counts only, never raw voter identities.
function publicColorVote(state: ColorVoteState) {
  const tally = colorVoteTally(state);
  const totalVotes = Object.values(tally).reduce((sum, n) => sum + n, 0);
  return {
    enabled: state.enabled,
    closed: state.closed,
    winnerId: state.winnerId,
    options: state.options,
    tally,
    totalVotes,
  };
}

function tailorAssignment(row: { productionEstimate?: unknown }) {
  return safeJson(safeJson(row.productionEstimate).tailorAssignment);
}

function graduationStageProgress(stage: string) {
  const index = GRADUATION_STAGES.indexOf(stage as any);
  return index < 0
    ? 0
    : Math.round((index / Math.max(1, GRADUATION_STAGES.length - 1)) * 100);
}

async function getConfig() {
  const row = await db.query.settingsTable.findFirst({
    where: eq(settingsTable.key, SETTING_KEY),
  });
  return normalizeGraduationConfig(row?.value);
}

async function saveConfig(value: unknown) {
  const config = normalizeGraduationConfig(value);
  for (const [key, folder] of [
    ["styles", "styles"],
    ["fabrics", "fabrics"],
    ["accessories", "accessories"],
    ["packages", "packages"],
  ] as const) {
    config[key] = (await Promise.all(
      config[key].map(async (item: any) => ({
        ...item,
        imageUrl: item.imageUrl
          ? await persistMedia(item.imageUrl, `graduation/${folder}`)
          : "",
        textureUrl: item.textureUrl
          ? await persistMedia(item.textureUrl, `graduation/${folder}/textures`)
          : item.textureUrl,
      })),
    )) as any;
  }
  config.universities = await Promise.all(
    config.universities.map(async (item) => ({
      ...item,
      logoUrl: item.logoUrl
        ? ((await persistMedia(item.logoUrl, "graduation/universities")) ?? "")
        : "",
    })),
  );
  await db
    .insert(settingsTable)
    .values({ key: SETTING_KEY, value: config as any })
    .onConflictDoUpdate({
      target: settingsTable.key,
      set: { value: config as any, updatedAt: new Date() },
    });
  return config;
}

function parseDataUrl(value: string) {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(value);
  if (!match) return null;
  try {
    return {
      mime: match[1] || "application/octet-stream",
      bytes: match[2]
        ? Buffer.from(match[3] || "", "base64")
        : Buffer.from(decodeURIComponent(match[3] || "")),
    };
  } catch {
    return null;
  }
}

function storageExtension(mime: string) {
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("svg")) return "svg";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime")) return "mov";
  return "bin";
}

async function persistMedia(value: unknown, folder: string) {
  const raw = String(value ?? "").trim();
  if (!raw || !raw.startsWith("data:")) return raw || null;
  const parsed = parseDataUrl(raw);
  if (!parsed) return raw;
  const runtime = getAjnRuntimeConfig();
  if (runtime.mode === "local") {
    const checksum = createHash("sha256").update(parsed.bytes).digest("hex");
    const stored = await createStorageProvider(runtime).put({
      category: "graduation",
      originalName: `${Date.now()}-${randomUUID()}.${storageExtension(parsed.mime)}`,
      mime: parsed.mime,
      bytes: parsed.bytes,
      checksum,
      actor: { id: 0, isAdmin: true, permissions: ["storage.admin"] },
      access: { visibility: "public", ownerId: null },
      metadata: { legacyFolder: folder },
    });
    return localStorageHttpPath(stored.ref);
  }
  if (!STORAGE_URL || !STORAGE_SERVICE_KEY) return raw;
  const path = `${folder}/${today()}/${Date.now()}-${randomUUID()}.${storageExtension(parsed.mime)}`;
  const cloudStorage = createSupabaseStorageProvider(runtime);
  const response = await cloudStorage.uploadObject({
    bucket: STORAGE_BUCKET,
    path,
    mime: parsed.mime,
    bytes: parsed.bytes,
    upsert: true,
  });
  if (!response.ok) throw new Error("تعذر رفع ملف تصميم التخرج");
  return cloudStorage.publicObjectUrl(STORAGE_BUCKET, path);
}

/** A photo the student replaces from the tracking link: same checks and storage as registration. */
async function persistStudentEditImage(dataUrl: string) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || !GRADUATION_IMAGE_MIMES.has(parsed.mime) || parsed.bytes.byteLength > GRADUATION_IMAGE_BYTES)
    throw new StudentEditImageError("الصورة غير صالحة أو حجمها كبير", 400);
  let url = "";
  try {
    url = String(await persistMedia(dataUrl, "graduation/student-references") ?? "");
  } catch (cause) {
    console.error("graduation student edit photo upload failed", safeServerError(cause));
    throw new StudentEditImageError("تعذر رفع الصورة، حاول مرة أخرى", 503);
  }
  if (!url || url.startsWith("data:")) throw new StudentEditImageError("خدمة رفع الصور غير متاحة حالياً", 503);
  return url;
}

/** The tracking link can be shared, so it never carries the phone (whose last digits open self-edit). */
function trackOrder(row: any) {
  return { ...publicOrder(row), phone: null, phone2: null };
}

function canManageGraduationMedia(user: GraduationAdminUser) {
  return user.role === "admin" || user.permissions.includes("graduation") || user.permissions.includes("graduation.preview.manage");
}

function canDeleteIndividualGraduationOrder(user: GraduationAdminUser) {
  return (
    user.role === "admin" ||
    user.permissions.includes("graduation") ||
    user.permissions.includes("graduation.delete")
  );
}

function canDeleteGraduationGroup(user: GraduationAdminUser) {
  return (
    user.role === "admin" ||
    user.permissions.includes("graduation") ||
    user.permissions.includes("graduation.delete")
  );
}

function graduationMediaUrl(row: typeof galleryItemsTable.$inferSelect) {
  if (row.mediaUrl.startsWith("ajn-local://"))
    return localStorageHttpPath(row.mediaUrl);
  return row.mediaUrl.startsWith("data:")
    ? `/api/media/gallery/${row.id}?v=${row.updatedAt.getTime()}`
    : row.mediaUrl;
}

function videoLinkSupported(value: string) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    return host.includes("youtube.com") || host === "youtu.be" || host.includes("vimeo.com") || /\.(mp4|webm|mov|m4v)(?:$|\?)/i.test(url.pathname + url.search);
  } catch {
    return false;
  }
}

function validateGraduationMediaValue(value: string, mediaType: "image" | "video", label = "الملف") {
  const data = parseDataUrl(value);
  if (data) {
    const allowed = mediaType === "image" ? GRADUATION_IMAGE_MIMES : GRADUATION_VIDEO_MIMES;
    const max = mediaType === "image" ? GRADUATION_IMAGE_BYTES : GRADUATION_VIDEO_BYTES;
    if (!allowed.has(data.mime)) throw new Error(`${label}: صيغة غير مدعومة`);
    if (data.bytes.byteLength > max) throw new Error(`${label}: الحجم يتجاوز ${Math.round(max / 1024 / 1024)}MB`);
    return;
  }
  if (mediaType === "video" ? !videoLinkSupported(value) : !/^https?:\/\//i.test(value))
    throw new Error(`${label}: الرابط غير مدعوم`);
}

async function auditGraduationMedia(user: GraduationAdminUser, action: string, id: number, metadata: Record<string, unknown> = {}) {
  await db.insert(adminActivityLogsTable).values({
    staffId: user.id,
    userName: user.fullName || user.username,
    action,
    entityType: "graduation_media",
    entityId: id,
    metadata,
  });
}

function graduationMediaPoster(row: typeof galleryItemsTable.$inferSelect) {
  return row.mediaType === "video" ? row.thumbnailUrl || "" : row.mediaUrl;
}

async function graduationMediaTargets() {
  const [templates, packages] = await Promise.all([
    db.select({ id: graduationTemplatesTable.id, name: graduationTemplatesTable.name, type: graduationTemplatesTable.templateType, active: graduationTemplatesTable.isActive }).from(graduationTemplatesTable).orderBy(asc(graduationTemplatesTable.templateType), asc(graduationTemplatesTable.name)),
    db.select({ id: graduationPackagesTable.id, name: graduationPackagesTable.name, type: sql<string>`'package'`, active: graduationPackagesTable.isActive }).from(graduationPackagesTable).orderBy(asc(graduationPackagesTable.name)),
  ]);
  return { templates, packages };
}

async function listGraduationMedia(publicOnly: boolean, includeArchived = false) {
  await ensureGraduationMediaTables();
  const visibility = and(
    eq(galleryItemsTable.scope, "graduation"),
    publicOnly ? eq(galleryItemsTable.isActive, true) : undefined,
    publicOnly ? eq(galleryItemsTable.customerVisible, true) : undefined,
    publicOnly || !includeArchived ? isNull(galleryItemsTable.archivedAt) : undefined,
    publicOnly || !includeArchived ? isNull(galleryItemsTable.deletedAt) : undefined,
  );
  const rows = await db.select().from(galleryItemsTable).where(visibility).orderBy(desc(galleryItemsTable.isFeatured), asc(galleryItemsTable.displayOrder), desc(galleryItemsTable.createdAt));
  const links = rows.length ? await db.select().from(graduationMediaLinksTable).where(inArray(graduationMediaLinksTable.mediaId, rows.map((row) => row.id))).orderBy(asc(graduationMediaLinksTable.sortOrder)) : [];
  const items = rows.map((row) => ({
    ...row,
    mediaUrl: graduationMediaUrl(row),
    thumbnailUrl: row.thumbnailUrl || (row.mediaType === "image" ? graduationMediaUrl(row) : null),
    links: links.filter((link) => link.mediaId === row.id),
  }));
  return publicOnly ? { items } : { items, targets: await graduationMediaTargets() };
}

async function repairPrimaryMediaTarget(
  link: typeof graduationMediaLinksTable.$inferSelect,
  affected: typeof galleryItemsTable.$inferSelect,
  excludeMediaId?: number,
) {
  const current = link.targetType === "template"
    ? await db.query.graduationTemplatesTable.findFirst({ where: eq(graduationTemplatesTable.id, Number(link.templateId)) })
    : await db.query.graduationPackagesTable.findFirst({ where: eq(graduationPackagesTable.id, Number(link.packageId)) });
  const currentPreview = current?.previewImageUrl || "";
  if (![affected.mediaUrl, affected.thumbnailUrl || ""].filter(Boolean).includes(currentPreview)) return;
  const targetCondition = link.targetType === "template"
    ? eq(graduationMediaLinksTable.templateId, Number(link.templateId))
    : eq(graduationMediaLinksTable.packageId, Number(link.packageId));
  const [replacement] = await db
    .select({ media: galleryItemsTable, link: graduationMediaLinksTable })
    .from(graduationMediaLinksTable)
    .innerJoin(galleryItemsTable, eq(galleryItemsTable.id, graduationMediaLinksTable.mediaId))
    .where(and(targetCondition, eq(galleryItemsTable.scope, "graduation"), eq(galleryItemsTable.isActive, true), eq(galleryItemsTable.customerVisible, true), isNull(galleryItemsTable.archivedAt), isNull(galleryItemsTable.deletedAt), excludeMediaId ? ne(galleryItemsTable.id, excludeMediaId) : undefined))
    .orderBy(desc(graduationMediaLinksTable.isPrimary), asc(graduationMediaLinksTable.sortOrder), asc(galleryItemsTable.displayOrder))
    .limit(1);
  const replacementUrl = replacement ? graduationMediaPoster(replacement.media) || null : null;
  if (link.targetType === "template") await db.update(graduationTemplatesTable).set({ previewImageUrl: replacementUrl, updatedAt: new Date() }).where(eq(graduationTemplatesTable.id, Number(link.templateId)));
  else await db.update(graduationPackagesTable).set({ previewImageUrl: replacementUrl, updatedAt: new Date() }).where(eq(graduationPackagesTable.id, Number(link.packageId)));
}

async function replaceGraduationMediaLinks(media: typeof galleryItemsTable.$inferSelect, templateIds: number[], packageIds: number[], isPrimary: boolean) {
  const previous = await db.select().from(graduationMediaLinksTable).where(eq(graduationMediaLinksTable.mediaId, media.id));
  await db.delete(graduationMediaLinksTable).where(eq(graduationMediaLinksTable.mediaId, media.id));
  const rows = [
    ...[...new Set(templateIds)].map((templateId, sortOrder) => ({ mediaId: media.id, targetType: "template", templateId, packageId: null, isPrimary, sortOrder })),
    ...[...new Set(packageIds)].map((packageId, sortOrder) => ({ mediaId: media.id, targetType: "package", templateId: null, packageId, isPrimary, sortOrder })),
  ];
  if (isPrimary) {
    for (const templateId of templateIds) await db.update(graduationMediaLinksTable).set({ isPrimary: false }).where(eq(graduationMediaLinksTable.templateId, templateId));
    for (const packageId of packageIds) await db.update(graduationMediaLinksTable).set({ isPrimary: false }).where(eq(graduationMediaLinksTable.packageId, packageId));
  }
  if (rows.length) await db.insert(graduationMediaLinksTable).values(rows).onConflictDoNothing();
  const primaryUrl = graduationMediaPoster(media) || null;
  if (isPrimary) {
    if (!primaryUrl) throw new Error("الفيديو الرئيسي يحتاج صورة مصغرة");
    for (const templateId of templateIds) await db.update(graduationTemplatesTable).set({ previewImageUrl: primaryUrl, updatedAt: new Date() }).where(eq(graduationTemplatesTable.id, templateId));
    for (const packageId of packageIds) await db.update(graduationPackagesTable).set({ previewImageUrl: primaryUrl, updatedAt: new Date() }).where(eq(graduationPackagesTable.id, packageId));
  }
  const retained = new Set(rows.map((row) => `${row.targetType}:${row.templateId || row.packageId}`));
  for (const link of previous) if (!retained.has(`${link.targetType}:${link.templateId || link.packageId}`)) await repairPrimaryMediaTarget(link, media);
  if (!isPrimary) {
    for (const link of previous) {
      if (link.isPrimary && retained.has(`${link.targetType}:${link.templateId || link.packageId}`))
        await repairPrimaryMediaTarget(link, media, media.id);
    }
  }
}

async function createGraduationGroup(
  raw: unknown,
  user: GraduationAdminUser | null,
  origin: string,
) {
  const parsed = graduationGroupInputSchema.safeParse(raw);
  if (!parsed.success)
    return {
      response: error(
        "تحقق من بيانات المجموعة",
        400,
        parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      ),
    };
  const data = parsed.data;
  const configuration = safeJson(data.defaultConfiguration);
  if (configuration.sashSelectionMode === "restricted" && !validateGroupSashOptions(configuration.sashOptions))
    return { response: studentReferenceError("اختر نوعاً أو نوعين مختلفين من الوشاح", 400, makeRequestId()) };
  const groupPricing = validateGroupSashPricing(configuration.sashPricing, configuration);
  if (!groupPricing.success)
    return { response: studentReferenceError(groupPricing.error, 400, makeRequestId()) };
  if (groupPricing.pricing && (!user || !canManageGraduationGroupPricing(user)))
    return { response: studentReferenceError("تحديد أسعار المجموعة يتطلب حساباً مخوّلاً بالتسعير", 403, makeRequestId()) };
  if (groupPricing.pricing) configuration.sashPricing = groupPricing.pricing;
  const representativePhone = normalizeIraqiPhone(data.representativePhone);
  if (!representativePhone)
    return { response: error("رقم هاتف ممثل المجموعة غير صحيح", 400) };
  const representativeCustomer = await ensureCustomer(
    representativePhone,
    data.representativeName,
  );

  const universityTemplate = safeJson(configuration.universityTemplate);
  const decoration = safeJson(configuration.decoration);
  const persistedConfiguration = {
    ...configuration,
    decoration: {
      ...decoration,
      universityLogo: decoration.universityLogo
        ? await persistMedia(
            decoration.universityLogo,
            "graduation/groups/logos",
          )
        : "",
      collegeLogo: decoration.collegeLogo
        ? await persistMedia(decoration.collegeLogo, "graduation/groups/logos")
        : "",
    },
    universityTemplate: {
      ...universityTemplate,
      logoUrl: universityTemplate.logoUrl
        ? await persistMedia(
            universityTemplate.logoUrl,
            "graduation/groups/logos",
          )
        : "",
      collegeLogoUrl: universityTemplate.collegeLogoUrl
        ? await persistMedia(
            universityTemplate.collegeLogoUrl,
            "graduation/groups/logos",
          )
        : "",
      defaultDesign: universityTemplate.defaultDesign
        ? await persistMedia(
            universityTemplate.defaultDesign,
            "graduation/groups/designs",
          )
        : "",
    },
    groupMeta: {
      graduationBatch: data.graduationBatch,
      expectedStudentCount: data.expectedStudentCount,
      deliveryDate: data.deliveryDate,
      notes: data.notes,
      lockedAt: new Date().toISOString(),
    },
  };

  const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  const [row] = await db
    .insert(graduationGroupsTable)
    .values({
      groupNo: `GRP-TMP-${randomUUID()}`,
      joinToken: token,
      title: data.title,
      representativeName: data.representativeName,
      representativePhone,
      university: data.university || null,
      college: data.college || null,
      department: data.department || null,
      graduationYear:
        data.graduationYear || data.graduationBatch.slice(0, 10) || null,
      eventDate: data.deliveryDate || null,
      defaultConfiguration: persistedConfiguration as any,
      createdBy: user?.id ?? null,
    })
    .returning();
  const groupYear = String(
    data.graduationYear || data.graduationBatch.match(/\d{4}/)?.[0] || new Date().getFullYear(),
  ).slice(0, 4);
  const groupNo = `AJN-GROUP-${groupYear}-${String(row.id).padStart(4, "0")}`;
  const [saved] = await db
    .update(graduationGroupsTable)
    .set({ groupNo, updatedAt: new Date() })
    .where(eq(graduationGroupsTable.id, row.id))
    .returning();
  const joinUrl = `/graduation?group=${token}`;
  const absoluteJoinUrl = `${origin.replace(/\/$/, "")}${joinUrl}`;
  const qrDataUrl = await QRCode.toDataURL(absoluteJoinUrl, {
    width: 320,
    margin: 1,
  });

  await addTimeline(
    saved.id,
    "group_created",
    "تم إنشاء مجموعة التخرج وقفل الإعدادات المشتركة",
    user,
    { groupNo, expectedStudentCount: data.expectedStudentCount },
    "graduation_group",
  );
  await addActivity(
    user,
    "graduation_group_created",
    saved.id,
    { groupNo, expectedStudentCount: data.expectedStudentCount },
    "graduation_group",
  );
  await notify({
    type: "graduation_group_created",
    title: "تم إنشاء طلب تخرج جماعي",
    body: `${saved.title} - ${saved.representativeName}`,
    entityId: saved.id,
    entityType: "graduation_group",
    href: "/admin/graduation/groups",
    metadata: { representativePhone, groupNo },
  });
  if (representativeCustomer)
    await notify({
      audienceType: "customer",
      customerId: representativeCustomer.id,
      type: "graduation_group_created",
      title: "تم إنشاء مجموعة التخرج",
      body: `${saved.title} - رمز المجموعة ${groupNo}`,
      entityId: saved.id,
      entityType: "graduation_group",
      href: joinUrl,
      metadata: { groupNo },
    });
  void sendTelegramMessage(
    `🎓 <b>تم إنشاء مجموعة تخرج</b>\n\nالمجموعة: ${saved.title}\nالرمز: ${groupNo}\nالممثل: ${saved.representativeName}\nالهاتف: ${representativePhone}\nالعدد المتوقع: ${data.expectedStudentCount}\n\n${absoluteJoinUrl}`,
  );

  return {
    group: {
      ...saved,
      groupMeta: groupMeta(saved),
      joinUrl,
      qrDataUrl,
    },
  };
}

async function ensureCustomer(phone: string, name: string, executor: Pick<typeof db, "query" | "insert"> = db) {
  const normalized = normalizeIraqiPhone(phone);
  if (!normalized) throw new Error("رقم الهاتف غير صحيح");
  const existing = await executor.query.customersTable.findFirst({
    where: eq(customersTable.phone, normalized),
  });
  if (existing) return existing;
  const [created] = await executor
    .insert(customersTable)
    .values({ phone: normalized, name, fullName: name })
    .onConflictDoNothing()
    .returning();
  return (
    created ??
    (await executor.query.customersTable.findFirst({
      where: eq(customersTable.phone, normalized),
    }))
  );
}

async function addTimeline(
  entityId: number,
  type: string,
  title: string,
  user?: GraduationAdminUser | null,
  metadata: Record<string, unknown> = {},
  entityType = "graduation_order",
  executor: Pick<typeof db, "insert"> = db,
) {
  await executor.insert(entityTimelineTable).values({
    entityType,
    entityId,
    type,
    title,
    actorId: user?.id ?? null,
    actorName: user ? user.fullName || user.username : "النظام",
    metadata,
  });
}

async function addActivity(
  user: GraduationAdminUser | null | undefined,
  action: string,
  entityId?: number,
  metadata: Record<string, unknown> = {},
  entityType = "graduation_order",
  executor: Pick<typeof db, "insert"> = db,
) {
  await executor.insert(adminActivityLogsTable).values({
    staffId: user?.id ?? null,
    userName: user ? user.fullName || user.username : "النظام",
    action,
    entityType,
    entityId: entityId ?? null,
    metadata,
  });
}

async function notify(input: {
  audienceType?: "admin" | "customer" | "staff";
  customerId?: number | null;
  staffId?: number | null;
  type: string;
  title: string;
  body?: string;
  entityId?: number;
  href?: string;
  entityType?: string;
  metadata?: Record<string, unknown>;
}, executor: Pick<typeof db, "insert"> = db) {
  return executor.insert(notificationsTable).values({
    audienceType: input.audienceType ?? "admin",
    customerId: input.customerId ?? null,
    staffId: input.staffId ?? null,
    type: input.type,
    title: input.title,
    body: input.body ?? "",
    entityType: input.entityType ?? "graduation_order",
    entityId: input.entityId ?? null,
    href: input.href ?? null,
    metadata: input.metadata ?? {},
  });
}

export async function notifyTailorsMeasurementsPending(order: {
  id: number;
  orderNo: string;
  customerName: string;
}) {
  const tailors = await db
    .select({ staffId: graduationResourcesTable.operatorId })
    .from(graduationResourcesTable)
    .where(
      and(
        eq(graduationResourcesTable.resourceType, "tailor"),
        eq(graduationResourcesTable.isActive, true),
      ),
    );
  const staffIds = [
    ...new Set(
      tailors
        .map((tailor) => Number(tailor.staffId))
        .filter((staffId) => Number.isFinite(staffId) && staffId > 0),
    ),
  ];
  if (!staffIds.length) {
    await notify({
      type: "graduation_measurements_pending",
      title: "طلب تخرج بانتظار إدخال القياسات",
      body: `${order.orderNo} - ${order.customerName}`,
      entityId: order.id,
      href: "/admin/graduation/measurements",
    });
    return;
  }
  await Promise.all(
    staffIds.map((staffId) =>
      notify({
        audienceType: "staff",
        staffId,
        type: "graduation_measurements_pending",
        title: "طلب جديد بانتظار إدخال القياسات",
        body: `${order.orderNo} - ${order.customerName}`,
        entityId: order.id,
        href: "/staff/tailors",
      }),
    ),
  );
}

async function stockOwner(productId: number, executor?: GraduationWriteExecutor) {
  const connection = executor ?? db;
  const origin = await connection.query.productsTable.findFirst({
    where: eq(productsTable.id, productId),
  });
  if (!origin) return null;
  let current = origin;
  const visited = new Set([origin.id]);
  while (
    current.sharedStockProductId &&
    !visited.has(current.sharedStockProductId)
  ) {
    visited.add(current.sharedStockProductId);
    const next = await connection.query.productsTable.findFirst({
      where: eq(productsTable.id, current.sharedStockProductId),
    });
    if (!next) break;
    current = next;
  }
  return { origin, owner: current };
}

async function aggregateByStockOwner(
  items: Array<{ productId: number; quantity: number; label: string }>,
  executor?: GraduationWriteExecutor,
) {
  const grouped = new Map<
    number,
    {
      productId: number;
      stockSourceProductId: number;
      quantity: number;
      label: string;
      available: number;
    }
  >();
  for (const item of items) {
    const resolved = await stockOwner(item.productId, executor);
    if (!resolved) throw new Error(`مادة المخزون غير موجودة: ${item.label}`);
    const key = resolved.owner.id;
    const previous = grouped.get(key);
    grouped.set(key, {
      productId: item.productId,
      stockSourceProductId: key,
      quantity: (previous?.quantity ?? 0) + item.quantity,
      label: previous ? `${previous.label}، ${item.label}` : item.label,
      available: Number(resolved.owner.stock ?? 0),
    });
  }
  return [...grouped.values()];
}

type GraduationWriteExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function applyInventory(
  orderId: number,
  items: Array<{ productId: number; quantity: number; label: string }>,
  direction: -1 | 1,
  user?: GraduationAdminUser | null,
  executor?: GraduationWriteExecutor,
  originalOwners?: Awaited<ReturnType<typeof aggregateByStockOwner>>,
) {
  const grouped = originalOwners ?? await aggregateByStockOwner(items, executor);
  if (direction < 0) {
    const missing = grouped.find((item) => item.available < item.quantity);
    if (missing)
      throw new Error(
        `المخزون غير كافٍ للمادة: ${missing.label} (المتاح ${missing.available})`,
      );
  }
  const apply = async (tx: GraduationWriteExecutor) => {
    for (const item of grouped) {
      const change = direction * item.quantity;
      const changed = await tx.execute(sql`
        UPDATE products
        SET stock = stock + ${change}, updated_at = now()
        WHERE id = ${item.stockSourceProductId}
          AND (${direction} = 1 OR stock >= ${item.quantity})
        RETURNING id, stock
      `);
      if (!changed.rows?.length) {
        throw new Error(
          `المخزون تغيّر أثناء الحفظ للمادة: ${item.label}، أعد المحاولة`,
        );
      }
      await tx.insert(stockMovementsTable).values({
        productId: item.productId,
        stockSourceProductId: item.stockSourceProductId,
        quantityChange: String(change),
        reason:
          direction < 0
            ? "graduation_order_deducted"
            : "graduation_order_restored",
        relatedType: "graduation_order",
        relatedId: orderId,
        createdBy: user?.id ?? null,
        createdByName: user ? user.fullName || user.username : "النظام",
      });
    }
  };
  if (executor) await apply(executor);
  else await db.transaction(apply);
}

/** Restore outstanding deductions to their recorded physical stock owner.
 * Shared-stock links may have changed since checkout; never follow them here. */
async function restoreGraduationInventoryFromMovements(order: any, user: GraduationAdminUser, tx: GraduationWriteExecutor) {
  const result = await tx.execute(sql`SELECT product_id, stock_source_product_id, quantity_change FROM stock_movements
    WHERE related_type = 'graduation_order' AND related_id = ${order.id}
      AND reason IN ('graduation_order_deducted', 'graduation_order_restored') ORDER BY id`);
  const owners = new Map<number, {productId:number; units:number}>();
  const conflict = () => new GraduationOrderWriteConflict("سجل حركة مخزون الطلب غير مكتمل أو غير متطابق؛ يلزم مراجعة المخزون قبل الإلغاء");
  for (const row of result.rows as any[]) {
    const owner = Number(row.stock_source_product_id), product = Number(row.product_id);
    const quantity = Number(row.quantity_change), units = Math.round(quantity * 1000);
    if (!Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(product) || product <= 0 ||
        !Number.isFinite(quantity) || !Number.isSafeInteger(units) || Math.abs(quantity * 1000 - units) > 0.00001)
      throw conflict();
    const sum = (owners.get(owner)?.units ?? 0) + units;
    if (!Number.isSafeInteger(sum)) throw conflict();
    owners.set(owner, {productId:product, units:sum});
  }
  if ((!result.rows.length && order.inventoryApplied) || [...owners.values()].some(item => item.units > 0 || (item.units < 0 && !order.inventoryApplied)))
    throw conflict();
  const outstanding = [...owners.entries()].filter(([,item]) => item.units < 0).sort(([a],[b]) => a-b)
    .map(([owner,item]) => ({productId:item.productId, stockSourceProductId:owner, quantity:-item.units/1000, label:`مادة ${item.productId}`, available:0}));
  if (outstanding.length) await applyInventory(order.id, [], 1, user, tx, outstanding);
}

async function createProductionTasks(
  order: any,
  user?: GraduationAdminUser | null,
) {
  const due = order.dueDate ? new Date(`${order.dueDate}T10:00:00`) : null;
  await db
    .insert(tasksTable)
    .values(
      GRADUATION_STAGES.map((stage, index) => ({
        title: `${GRADUATION_STAGE_LABELS[stage]} - ${order.orderNo}`,
        description: `مرحلة إنتاج طلب التخرج للزبون ${order.customerName}`,
        status: index === 0 ? "in_progress" : "new",
        priority: index <= 2 ? "high" : "medium",
        dueAt: due
          ? new Date(
              due.getTime() -
                Math.max(0, GRADUATION_STAGES.length - index - 2) *
                  12 *
                  60 *
                  60 *
                  1000,
            )
          : null,
        assignedStaffIds: order.assignedStaffId ? [order.assignedStaffId] : [],
        relatedType: "graduation_order",
        relatedId: order.id,
        templateKey: `graduation_${stage}`,
        sequence: index + 1,
        autoGenerated: 1,
        notes: "تم إنشاؤها تلقائياً من وحدة تجهيزات التخرج",
        attachments: [],
        createdBy: user?.id ?? null,
      })) as any,
    )
    .onConflictDoNothing();
}

function publicOrder(row: any) {
  const { submissionFingerprint: _privateSubmissionFingerprint, ...templateSnapshot } = safeJson(row.templateSnapshot);
  return {
    id: row.id,
    orderNo: row.orderNo,
    studentCode: row.studentCode ?? row.orderNo,
    orderType: row.orderType ?? (row.groupId ? "group" : "individual"),
    groupId: row.groupId ?? null,
    barcodeValue: row.barcodeValue ?? row.studentCode ?? row.orderNo,
    receiptNo: row.receiptNo ?? null,
    qrValue: row.qrToken,
    status: row.status,
    productionStage: row.productionStage,
    stageLabel:
      GRADUATION_STAGE_LABELS[
        row.productionStage as keyof typeof GRADUATION_STAGE_LABELS
      ] ?? row.productionStage,
    customerName: row.customerName,
    phone: row.phone,
    phone2: row.phone2 ?? null,
    styleKey: row.styleKey,
    packageKey: row.packageKey,
    measurements: row.measurements,
    measurementStatus: getGraduationMeasurementFilter(row.measurements),
    colors: row.colors,
    fabric: row.fabric,
    decoration: row.decoration,
    customText: row.customText,
    accessories: row.accessories,
    studentProfile: row.studentProfile ?? {},
    garmentDetails: row.garmentDetails ?? {},
    templateVersionId: row.templateVersionId ?? null,
    templateSnapshot,
    previewAssets: row.previewAssets,
    pricing: row.pricing,
    totalAmount: money(row.totalAmount),
    paidAmount: money(row.paidAmount),
    remainingAmount: money(row.remainingAmount),
    paymentStatus: row.paymentStatus,
    qualityChecklist: row.qualityChecklist,
    designApprovedAt: row.designApprovedAt,
    delivery: row.delivery,
    dueDate: row.dueDate,
    createdAt: row.createdAt,
    trackingUrl: `/graduation/track/${row.qrToken}`,
  };
}

async function createInvoice(
  order: any,
  pricing: ReturnType<typeof graduationPriceSummary>,
  user?: GraduationAdminUser | null,
  executor?: GraduationWriteExecutor,
) {
  const connection = executor ?? db;
  const [invoice] = await connection
    .insert(salesInvoicesTable)
    .values({
      invoiceNo: `GR-TMP-${randomUUID().replace(/-/g, "")}`,
      qrToken: order.qrToken,
      date: today(),
      customerName: order.customerName,
      customerPhone: order.phone,
      customerId: order.customerId,
      subtotal: String(pricing.subtotal),
      discountAmount: String(pricing.discount),
      total: String(pricing.total),
      paidAmount: "0",
      remainingAmount: String(pricing.total),
      paymentMethod: "cash",
      paymentStatus: pricing.total > 0 ? "unpaid" : "paid",
      dueDate: order.dueDate ?? null,
      status: "active",
      isInternal: 0,
      stockApplied: 0,
      notes: `فاتورة طلب تجهيزات التخرج ${order.orderNo}`,
      createdBy: user?.id ?? null,
      createdByName: user ? user.fullName || user.username : "الموقع",
    })
    .returning();
  const invoiceNo = `AJN-GR-${String(invoice.id).padStart(6, "0")}`;
  await connection
    .update(salesInvoicesTable)
    .set({ invoiceNo })
    .where(eq(salesInvoicesTable.id, invoice.id));
  await connection.insert(salesInvoiceItemsTable).values({
    invoiceId: invoice.id,
    productId: null,
    productName: `تجهيزات تخرج - ${order.styleKey}`,
    quantity: "1",
    unitPrice: String(pricing.subtotal),
    discount: String(pricing.discount),
    total: String(pricing.total),
    costPrice: String(pricing.cost),
  });
  return { ...invoice, invoiceNo };
}

// Valid measurement ranges (cm), mirrored from graduationMeasurementsSchema, so
// a rejected submission tells the student exactly which field is out of range
// instead of the opaque "تحقق من بيانات طلب التخرج".
const GRADUATION_MEASUREMENT_RANGES: Record<string, [number, number, string]> = {
  height: [80, 250, "الطول"],
  weight: [20, 300, "الوزن"],
  shoulder: [20, 100, "عرض الكتف"],
  chest: [40, 220, "محيط الصدر"],
  waist: [35, 220, "محيط الخصر"],
  hip: [35, 240, "محيط الورك"],
  sleeveLength: [20, 120, "طول ردن"],
  neck: [20, 80, "محيط الرقبة"],
  sashWidth: [3, 100, "عرض الوشاح"],
  americanSashBack: [20, 250, "خلف الوشاح الأمريكي"],
};
const GRADUATION_FIELD_LABELS: Record<string, string> = {
  customerName: "اسم الزبون",
  phone: "رقم الهاتف",
  styleKey: "نوع التخرج",
  "fabric.key": "القماش",
  "measurements.gender": "الجنس",
};

function describeGraduationIssues(
  issues: readonly { path: PropertyKey[]; message: string }[],
): string {
  const messages = issues.map((issue) => {
    const path = issue.path.map(String);
    const range = path[0] === "measurements" ? GRADUATION_MEASUREMENT_RANGES[path[1]] : undefined;
    if (range) return `${range[2]}: القيمة يجب أن تكون بين ${range[0]} و${range[1]} سم`;
    const key = path.join(".");
    const label = GRADUATION_FIELD_LABELS[key] ?? GRADUATION_FIELD_LABELS[path[0]] ?? key;
    return `${label} غير صحيح`;
  });
  const unique = Array.from(new Set(messages)).slice(0, 5);
  return unique.length
    ? `تحقق من البيانات: ${unique.join(" • ")}`
    : "تحقق من بيانات طلب التخرج";
}

export async function createOrder(raw: unknown, user?: GraduationAdminUser | null, requestKey?: string | null) {
  await ensureGraduationTables();
  const parsed = graduationOrderInputSchema.safeParse(raw);
  if (!parsed.success)
    return {
      response: error(
        describeGraduationIssues(parsed.error.issues),
        400,
        parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      ),
    };
  let data = parsed.data;
  const normalizedPhone = normalizeIraqiPhone(data.phone);
  if (!normalizedPhone) return { response: error("رقم الهاتف غير صحيح", 400) };
  const idempotencyKey = requestKey?.trim() || null;
  if (idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))
    return { response: studentReferenceError("رمز محاولة الحفظ غير صالح؛ حدّث الصفحة وأعد المحاولة", 400, makeRequestId()) };
  const idempotencyToken = idempotencyKey
    ? createHash("sha256").update("ajn-graduation-order\0").update(idempotencyKey).digest("hex")
    : null;
  const submissionFingerprint = idempotencyKey
    ? createHash("sha256").update(idempotencyKey).update("\0").update(JSON.stringify(raw)).digest("hex")
    : null;
  const previouslySaved = async () => {
    if (!idempotencyToken) return null;
    const existing = await db.query.graduationOrdersTable.findFirst({
      where: eq(graduationOrdersTable.qrToken, idempotencyToken),
    });
    if (!existing) return null;
    if (safeJson(existing.templateSnapshot).submissionFingerprint !== submissionFingerprint)
      return { response: studentReferenceError("رمز الحفظ مستخدم لطلب مختلف؛ حدّث الصفحة قبل المحاولة", 409, makeRequestId(), "CONFLICT") };
    const qrDataUrl = await QRCode.toDataURL(
      `${process.env.APP_BASE_URL || ""}/graduation/track/${existing.qrToken}`,
      { width: 320, margin: 1 },
    );
    return { order: { ...publicOrder(existing), qrDataUrl } };
  };
  const previous = await previouslySaved();
  if (previous) return previous;
  let group: typeof graduationGroupsTable.$inferSelect | null = null;
  if (data.groupToken) {
    group =
      (await db.query.graduationGroupsTable.findFirst({
        where: and(
          or(
            eq(graduationGroupsTable.joinToken, data.groupToken),
            eq(graduationGroupsTable.groupNo, data.groupToken),
          ),
          eq(graduationGroupsTable.status, "open"),
        ),
      })) ?? null;
    if (!group)
      return {
        response: error("رابط أو رمز الطلب الجماعي غير صالح أو مغلق", 404),
      };

    const locked = safeJson(group.defaultConfiguration);
    const lockedMeta = groupMeta(group);
    const lockedCustomText = safeJson(locked.customText);
    const studentCustomText = safeJson(data.customText);
    const sashPolicy = resolveGroupSashPolicy(locked);
    if (!isGroupSashSelectionAllowed(studentCustomText.sashType, sashPolicy))
      return { response: studentReferenceError("نوع الوشاح تغيّر؛ حدّث صفحة المجموعة واختر أحد الأنواع المعتمدة", 409, makeRequestId()) };
    // Under a group title the sash must carry the student's own name: a title-only
    // sash (or one inheriting another person's name) is never accepted.
    const groupSashPrefix = typeof lockedCustomText.sashNamePrefix === "string" ? lockedCustomText.sashNamePrefix : "";
    if (groupSashPrefix.trim() && !cleanStudentSashName(typeof studentCustomText.text === "string" ? studentCustomText.text : "", groupSashPrefix))
      return { response: studentReferenceError("اكتب اسمك على الوشاح (اسمك فقط، والكنية تُضاف تلقائياً)", 400, makeRequestId(), "VALIDATION_ERROR") };
    const personalSash = studentSashOverrides(
      studentCustomText,
      sashPolicy,
    );
    try {
      const selectedType = personalSash.sashType || sashPolicy.sashType;
      const approvedPrice = groupSashPrice(locked, selectedType);
      // The submitted snapshot is only compared, never used to authorize money.
      const displayedPrice = groupSashPrice({ ...locked, sashPricing: safeJson(raw).sashPricing }, selectedType);
      if (approvedPrice !== displayedPrice)
        return { response: studentReferenceError("سعر تجهيزات المجموعة تغيّر؛ حدّث الصفحة وراجع السعر قبل تأكيد الطلب", 409, makeRequestId(), "STALE_DATA") };
    } catch (cause) {
      if (cause instanceof GroupSashPricingError)
        return { response: studentReferenceError(cause.message, 409, makeRequestId()) };
      throw cause;
    }
    const lockedFabric = safeJson(locked.fabric);
    const lockedDecoration = safeJson(locked.decoration);
    const submittedDecorationImages = decorationPositionImages(data.decoration);
    const lockedUniversity = safeJson(locked.universityTemplate);
    const lockedColors = safeJson(locked.colors);
    const lockedPreview = safeJson(locked.previewAssets);
    data = {
      ...data,
      styleKey: String(locked.styleKey || data.styleKey),
      packageKey:
        String(locked.packageKey || data.packageKey || "") || undefined,
      colors: {
        ...(Object.keys(lockedColors).length ? lockedColors : data.colors),
        ...(personalSash.sashColor ? { sash: personalSash.sashColor } : {}),
        ...(personalSash.embroideryColor ? { embroidery: personalSash.embroideryColor } : {}),
      },
      fabric: Object.keys(lockedFabric).length
        ? ({
            ...lockedFabric,
            key: String(lockedFabric.key || data.fabric.key),
          } as any)
        : data.fabric,
      decoration: Object.keys(lockedDecoration).length
        ? ({ ...lockedDecoration, positionFiles: {
            ...decorationPositionImages(lockedDecoration as typeof data.decoration),
            ...submittedDecorationImages,
          } } as any)
        : data.decoration,
      accessories: Array.isArray(locked.accessories)
        ? locked.accessories.map(String)
        : data.accessories,
      universityTemplate: Object.keys(lockedUniversity).length
        ? lockedUniversity
        : data.universityTemplate,
      previewAssets: Object.keys(lockedPreview).length
        ? lockedPreview
        : data.previewAssets,
      customPackage:
        locked.customPackage && typeof locked.customPackage === "object"
          ? ({ ...data.customPackage, ...(locked.customPackage as Record<string, unknown>) } as typeof data.customPackage)
          : data.customPackage,
      dueDate:
        String(
          lockedMeta.deliveryDate || group.eventDate || data.dueDate || "",
        ) || undefined,
      customText: {
        ...studentCustomText,
        ...lockedCustomText,
        ...personalSash,
        ...(personalSash.embroideryColor ? { color: personalSash.embroideryColor } : {}),
        studentName:
          studentCustomText.studentName || data.customerName || undefined,
        department:
          studentCustomText.department || group.department || undefined,
        text: combineSashName(
          typeof lockedCustomText.sashNamePrefix === "string" ? lockedCustomText.sashNamePrefix : "",
          typeof studentCustomText.text === "string" ? studentCustomText.text : "",
        ) || undefined,
        studentId: studentCustomText.studentId || undefined,
        university:
          group.university || lockedCustomText.university || undefined,
        college: group.college || lockedCustomText.college || undefined,
        graduationYear:
          group.graduationYear || lockedCustomText.graduationYear || undefined,
      } as any,
    };
    if (locked.sashPricing != null) {
      // A quoted kit cannot be enlarged by client-selected paid templates.
      data = {
        ...data,
        styleKey: String(locked.styleKey || "standard"),
        packageKey: String(locked.packageKey || "") || undefined,
        fabric: typeof lockedFabric.key === "string" ? data.fabric : { key: DEFAULT_GRADUATION_CONFIG.fabrics[0].key },
        decoration: Object.keys(lockedDecoration).length ? data.decoration : { ...data.decoration, type: "none", position: "front", file: "", fileName: "" },
        accessories: Array.isArray(locked.accessories) ? locked.accessories.map(String) : [],
        customPackage: locked.customPackage && typeof locked.customPackage === "object"
          ? locked.customPackage as typeof data.customPackage
          : { ...data.customPackage, enabled: false },
        customText: { ...data.customText, sashType: personalSash.sashType || sashPolicy.sashType } as any,
      };
    }
  }
  data = {
    ...data,
    previewAssets: withoutStudentReferencePreview(data.previewAssets),
  };
  const config = await getConfig();
  if (!config.styles.some((item) => item.key === data.styleKey))
    return { response: error("نوع التخرج المختار غير متاح", 400) };
  if (!config.fabrics.some((item) => item.key === data.fabric.key))
    return { response: error("نوع القماش المختار غير متاح", 400) };
  const customPackage = data.customPackage;
  let selectedTemplates: Array<typeof graduationTemplatesTable.$inferSelect> = [];
  let enterprisePackage: typeof graduationPackagesTable.$inferSelect | null = null;
  let enterprisePackageItems: Array<typeof graduationPackageItemsTable.$inferSelect> = [];
  // Pricing lines contributed by the custom package, plus the per-item snapshot
  // rows we persist into graduation_order_items after the order row exists.
  let customLines: Array<{ key: string; name: string; amount: number; cost: number }> = [];
  let orderItemsPlan: Array<
    Omit<typeof graduationOrderItemsTable.$inferInsert, "graduationOrderId">
  > = [];
  // Normalize the custom-package selection to items[]: prefer the multi-item
  // payload, otherwise reconstruct from the legacy single-id shape.
  const customItems: GraduationCustomItem[] = customPackage.enabled
    ? customPackage.items && customPackage.items.length
      ? (customPackage.items as GraduationCustomItem[])
      : ([
          customPackage.robeTemplateId && {
            itemType: "robe",
            templateId: customPackage.robeTemplateId,
            quantity: 1,
          },
          customPackage.sashTemplateId && {
            itemType: "sash",
            templateId: customPackage.sashTemplateId,
            quantity: 1,
          },
          customPackage.capTemplateId && {
            itemType: "cap",
            templateId: customPackage.capTemplateId,
            quantity: 1,
          },
        ].filter(Boolean) as GraduationCustomItem[])
    : [];
  if (customPackage.enabled) {
    if (customPackage.enterprisePackageId) {
      enterprisePackage =
        (await db.query.graduationPackagesTable.findFirst({
          where: and(
            eq(graduationPackagesTable.id, customPackage.enterprisePackageId),
            eq(graduationPackagesTable.isActive, true),
            eq(graduationPackagesTable.isArchived, false),
          ),
        })) ?? null;
      if (!enterprisePackage)
        return { response: error("باقة التخرج المختارة غير متاحة", 400) };
      enterprisePackageItems = await db
        .select()
        .from(graduationPackageItemsTable)
        .where(eq(graduationPackageItemsTable.packageId, enterprisePackage.id));
    }
    const requestedIds = [...new Set(customItems.map((item) => item.templateId))];
    selectedTemplates = requestedIds.length
      ? await db
          .select()
          .from(graduationTemplatesTable)
          .where(
            and(
              inArray(graduationTemplatesTable.id, requestedIds),
              eq(graduationTemplatesTable.isActive, true),
              sql`${graduationTemplatesTable.archivedAt} is null`,
            ),
          )
      : [];
    const byId = new Map(selectedTemplates.map((item) => [item.id, item]));
    for (const item of customItems) {
      const template = byId.get(item.templateId);
      if (!template)
        return { response: error("أحد منتجات الباقة غير متاح", 400) };
      if (template.templateType !== item.itemType)
        return {
          response: error("أحد منتجات الباقة لا يطابق نوع القطعة المختارة", 400),
        };
    }
    if (!enterprisePackage && !customItems.some((item) => item.itemType === "robe"))
      return { response: error("يجب اختيار روب واحد على الأقل ضمن الباقة", 400) };

    // Authoritative server-side recompute (client prices are display-only).
    const products: GraduationCatalogProduct[] = selectedTemplates.map(
      (template) => ({
        id: template.id,
        code: template.code,
        name: template.name,
        templateType: template.templateType,
        previewImageUrl: template.previewImageUrl,
        modelUrl: template.modelUrl,
        images: template.images as string[],
        defaultPrice: Number(template.defaultPrice || 0),
        discountPrice:
          template.discountPrice != null ? Number(template.discountPrice) : null,
        trackStock: template.trackStock,
        stock: template.stock,
        available: template.isActive !== false && !template.archivedAt,
        configuration: template.configuration as GraduationCatalogProduct["configuration"],
        ...({ sku: template.sku } as Record<string, unknown>),
      }),
    );
    const summary = customPackagePriceSummary(customItems, products, 0);
    if (enterprisePackage) {
      customLines = [
        {
          key: `enterprise-package:${enterprisePackage.id}`,
          name: enterprisePackage.name,
          amount: Number(enterprisePackage.defaultPrice || 0),
          cost: Number(enterprisePackage.defaultCost || 0),
        },
      ];
      orderItemsPlan = enterprisePackageItems.map((row, index) => ({
        groupId: group?.id ?? null,
        itemType: row.itemType,
        templateId: row.templateId ?? null,
        productId: row.productId ?? null,
        productName: row.name,
        quantity: String(Number(row.quantity || 1)),
        originalUnitPrice: String(Number(row.unitPrice || 0)),
        finalUnitPrice: String(Number(row.unitPrice || 0)),
        lineTotal: String(Number(row.unitPrice || 0) * Number(row.quantity || 1)),
        snapshot: {
          source: "enterprise_package",
          packageId: enterprisePackage!.id,
          packageName: enterprisePackage!.name,
        },
        sortOrder: index,
      }));
    } else {
      const costById = new Map(
        selectedTemplates.map((template) => [
          template.id,
          Number(template.costPrice || 0),
        ]),
      );
      customLines = summary.lines.map((line) => ({
        key: line.key,
        name: line.quantity > 1 ? `${line.name} × ${line.quantity}` : line.name,
        amount: line.lineTotal,
        cost: (costById.get(line.templateId) || 0) * line.quantity,
      }));
      orderItemsPlan = summary.lines.map((line, index) => {
        const template = byId.get(line.templateId);
        return {
          groupId: group?.id ?? null,
          itemType: line.itemType,
          templateId: line.templateId,
          productId: line.productId,
          productName: line.name,
          productSku: line.sku ?? template?.sku ?? null,
          variantLabel: line.variantLabel,
          size: line.size,
          color: line.color,
          quantity: String(line.quantity),
          originalUnitPrice: String(line.originalUnitPrice),
          finalUnitPrice: String(line.finalUnitPrice),
          customizationCharge: String(line.customizationCharge),
          lineTotal: String(line.lineTotal),
          customization: line.customization,
          imageUrl: line.imageUrl,
          snapshot: {
            source: "custom_package",
            templateCode: template?.code,
            templateVersion: template?.currentVersion,
            configuration: template?.configuration,
          },
          notes: line.notes,
          sortOrder: index,
        };
      });
    }
  }
  // ── Graduation Extras: flowers become snapshotted order items priced into the
  // graduation invoice, with Flower Store stock reserved through the existing
  // inventoryItems → applyInventory path. (Photography is handled after insert.)
  const extrasInput = ((data as Record<string, unknown>).extras ?? {}) as {
    flowers?: Array<{ productId: number; variantId?: number; quantity?: number; color?: string; wrapColor?: string; ribbonColor?: string; giftCard?: string }>;
    photography?: { serviceId: number; session?: string; date?: string; time?: string; photographerId?: number; location?: string; notes?: string } | null;
  };
  const flowerInputs = Array.isArray(extrasInput.flowers) ? extrasInput.flowers : [];
  const flowerLines: Array<{ key: string; name: string; amount: number; cost: number }> = [];
  if (flowerInputs.length) {
    const flowerIds = [...new Set(flowerInputs.map((f) => Number(f.productId)).filter(Boolean))];
    const flowerProducts = flowerIds.length
      ? await db.select().from(productsTable).where(inArray(productsTable.id, flowerIds))
      : [];
    const flowerById = new Map(flowerProducts.map((p) => [p.id, p]));
    flowerInputs.forEach((f, index) => {
      const product = flowerById.get(Number(f.productId));
      if (!product) return;
      const qty = Math.max(1, Number(f.quantity) || 1);
      const unit = Number(product.price || 0);
      const cost = Number(product.costPrice || 0);
      const firstImage = Array.isArray(product.images) ? product.images[0] : null;
      const image = typeof firstImage === "string" ? firstImage : (firstImage as { url?: string } | null)?.url ?? null;
      flowerLines.push({
        key: `flower:${product.id}:${index}`,
        name: qty > 1 ? `${product.nameAr} × ${qty}` : product.nameAr,
        amount: unit * qty,
        cost: cost * qty,
      });
      orderItemsPlan.push({
        groupId: group?.id ?? null,
        itemType: "flower",
        productId: product.id,
        productName: product.nameAr,
        quantity: String(qty),
        originalUnitPrice: String(unit),
        finalUnitPrice: String(unit),
        lineTotal: String(unit * qty),
        customization: {
          color: f.color ?? null,
          wrapColor: f.wrapColor ?? null,
          ribbonColor: f.ribbonColor ?? null,
          giftCard: f.giftCard ?? null,
        },
        imageUrl: image,
        snapshot: { source: "graduation_extra", kind: "flower", variantId: f.variantId ?? null },
        sortOrder: 1000 + index,
      });
    });
  }
  const basePricing = graduationPriceSummary(data, config);
  const kitLines = [...basePricing.lines, ...customLines];
  const kitSubtotal = kitLines.reduce((sum, line) => sum + line.amount, 0);
  const kitCost = kitLines.reduce((sum, line) => sum + line.cost, 0);
  const pricing = applyGroupSashPricing(
    group ? safeJson(group.defaultConfiguration) : {},
    studentSashOverrides(data.customText).sashType,
    { lines: kitLines, subtotal: kitSubtotal, discount: Math.max(0, Number(data.discountAmount || 0)),
      total: kitSubtotal, cost: kitCost, profit: kitSubtotal - kitCost },
    flowerLines,
  );
  const estimate = estimateGraduationProduction(data, config);
  const baseInventoryItems = graduationInventoryItems(data, config);
  const enterpriseInventoryItems = orderItemsPlan
    .map((row) => ({
      productId: Number(row.productId || 0),
      quantity: Number(row.quantity || 1),
      label: row.productName || "",
    }))
    .filter((item) => item.productId > 0);
  const groupedInventory = new Map<number, { productId: number; quantity: number; label: string }>();
  for (const item of [...baseInventoryItems, ...enterpriseInventoryItems]) {
    const current = groupedInventory.get(item.productId);
    groupedInventory.set(item.productId, {
      ...item,
      quantity: Number(current?.quantity || 0) + Number(item.quantity || 0),
    });
  }
  const inventoryItems = [...groupedInventory.values()];
  const groupId = group?.id ?? null;
  const incomingReferences = data.studentReferences?.length
    ? data.studentReferences
    : data.studentReference ? [data.studentReference] : [];
  if (incomingReferences.length) {
    const requestId = makeRequestId();
    for (const reference of incomingReferences) {
      if (!reference.imageData) continue;
      const parsedImage = parseDataUrl(reference.imageData);
      if (!parsedImage || !GRADUATION_IMAGE_MIMES.has(parsedImage.mime) || parsedImage.bytes.byteLength > GRADUATION_IMAGE_BYTES)
        return { response: studentReferenceError("صورة الطالب غير صالحة أو حجمها كبير", 400, requestId) };
    }
    const storedReferences: Array<{ placement: string; note: string; imageUrl?: string; fileName?: string }> = [];
    for (const reference of incomingReferences) {
      let imageUrl = "";
      if (reference.imageData) {
        try {
          imageUrl = String(await persistMedia(reference.imageData, "graduation/student-references"));
        } catch (uploadError) {
          console.error("graduation student reference upload failed", {
            requestId,
            error: safeServerError(uploadError),
          });
          return { response: studentReferenceError("تعذر رفع الصورة المرجعية، حاول مرة أخرى", 503, requestId) };
        }
        if (imageUrl.startsWith("data:")) {
          console.error("graduation student reference storage unavailable", { requestId });
          return { response: studentReferenceError("خدمة رفع الصور غير متاحة حالياً", 503, requestId) };
        }
      }
      storedReferences.push({
        placement: reference.placement,
        note: reference.note,
        ...(imageUrl ? { imageUrl, fileName: reference.fileName || "" } : {}),
      });
    }
    data = {
      ...data,
      previewAssets: {
        ...data.previewAssets,
        studentReferences: storedReferences,
        ...(data.studentReference && !data.studentReferences?.length ? { studentReference: storedReferences[0] } : {}),
      },
    };
  }
  const submittedPositionFiles = decorationPositionImages(data.decoration);
  const storedPositionFiles: GraduationDecorationImages = {};
  await Promise.all(GRADUATION_DECORATION_POSITIONS.map(async (position) => {
    const image = submittedPositionFiles[position];
    if (!image?.file) return;
    const file = await persistMedia(image.file, "graduation/designs");
    if (file) storedPositionFiles[position] = { file, fileName: image.fileName };
  }));
  const decoration = {
    ...data.decoration,
    positionFiles: storedPositionFiles,
    file: storedPositionFiles[data.decoration.position]?.file || "",
    fileName: storedPositionFiles[data.decoration.position]?.fileName || "",
  };
  const orderMeasurements = withGraduationMeasurementStatus(data.measurements);
  const qrToken = idempotencyToken ??
    randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  const saved = await db.transaction(async (tx) => {
  // Serialize group sequences and keep invoice/receipt/order writes atomic.
  if (groupId) {
    const [lockedGroup] = await tx.select().from(graduationGroupsTable)
      .where(eq(graduationGroupsTable.id, groupId)).for("update");
    if (!lockedGroup || lockedGroup.status !== "open" ||
      JSON.stringify(lockedGroup.defaultConfiguration) !== JSON.stringify(group?.defaultConfiguration))
      return { response: studentReferenceError("إعدادات أو أسعار المجموعة تغيرت؛ حدّث الصفحة قبل تأكيد الطلب", 409, makeRequestId(), "STALE_DATA") };
    const existingStudents = await tx.select({
      id: graduationOrdersTable.id,
      customerName: graduationOrdersTable.customerName,
      phone: graduationOrdersTable.phone,
      status: graduationOrdersTable.status,
      archivedAt: graduationOrdersTable.archivedAt,
    }).from(graduationOrdersTable).where(eq(graduationOrdersTable.groupId, groupId));
    if (hasDuplicateGroupStudentName(data.customerName, existingStudents))
      return { response: studentReferenceError("اسم الطالب مسجل مسبقاً في هذه الدفعة؛ أدخل الاسم الكامل الصحيح", 409, makeRequestId(), "CONFLICT") };
    // The same student re-registering with a name variant (same phone, same first name).
    if (isLikelySameStudent(
      { customerName: data.customerName, phone: normalizedPhone },
      existingStudents.filter((student) => !student.archivedAt),
    ))
      return { response: studentReferenceError("هذا الطالب مسجل مسبقاً بنفس رقم الهاتف في هذه الدفعة؛ للتعديل راجع ممثل الدفعة", 409, makeRequestId(), "CONFLICT") };
  }
  const customer = await ensureCustomer(normalizedPhone, data.customerName, tx);
  if (!customer) return { response: error("تعذر إنشاء ملف الزبون", 500) };
  const [draft] = await tx
    .insert(graduationOrdersTable)
    .values({
      orderNo: `GR-TMP-${randomUUID()}`,
      qrToken,
      customerId: customer.id,
      groupId,
      customerName: data.customerName,
      phone: normalizedPhone,
      phoneLast4: phoneLast4(normalizedPhone),
      status: data.status,
      productionStage: "new",
      styleKey: data.styleKey,
      packageKey: data.packageKey ?? null,
      measurements: orderMeasurements as any,
      colors: data.colors as any,
      fabric: data.fabric as any,
      decoration: decoration as any,
      customText: data.customText as any,
      accessories: data.accessories as any,
      universityTemplate: data.universityTemplate as any,
      previewAssets: data.previewAssets as any,
      templateSnapshot: {
        ...(customPackage.enabled ? {
            mode: enterprisePackage ? "enterprise_package" : "custom_package",
            selected: customPackage,
            package: enterprisePackage,
            items: enterprisePackageItems,
            templates: selectedTemplates.map((item) => ({
              id: item.id,
              code: item.code,
              name: item.name,
              type: item.templateType,
              version: item.currentVersion,
              price: Number(item.defaultPrice || 0),
              configuration: item.configuration,
              previewImageUrl: item.previewImageUrl,
              modelUrl: item.modelUrl,
            })),
          } : {}),
        ...(submissionFingerprint ? { submissionFingerprint } : {}),
      },
      inventoryItems: inventoryItems as any,
      pricing: pricing as any,
      subtotal: String(pricing.subtotal),
      discountAmount: String(pricing.discount),
      totalAmount: String(pricing.total),
      paidAmount: "0",
      remainingAmount: String(pricing.total),
      paymentMethod: "cash",
      paymentStatus: pricing.total > 0 ? "unpaid" : "paid",
      inventoryApplied: false,
      productionEstimate: estimate as any,
      qualityChecklist: Object.fromEntries(
        QC_KEYS.map((key) => [key, false]),
      ) as any,
      dueDate: data.dueDate ?? null,
      notes: data.notes ?? null,
      submittedAt: data.status === "submitted" ? new Date() : null,
      createdBy: user?.id ?? null,
      createdByName: user ? user.fullName || user.username : "الموقع",
    })
    .returning();
  const year = new Date().getFullYear();
  const orderNo = `AJN-GRAD-${year}-${String(draft.id).padStart(5, "0")}`;
  const studentCode = groupId
    ? `AJN-GR-G${String(groupId).padStart(3, "0")}-${String(draft.id).padStart(6, "0")}`
    : `AJN-GR-${year}-${String(draft.id).padStart(6, "0")}`;
  const receiptNo = `AJN-GR-R-${year}-${String(draft.id).padStart(6, "0")}`;
  const [order] = await tx
    .update(graduationOrdersTable)
    .set({
      orderNo,
      studentCode,
      orderType: groupId ? "group" : "individual",
      barcodeValue: studentCode,
      receiptNo,
      phone2: String((raw as any)?.phone2 ?? "").trim() || null,
      studentProfile: {
        gender: data.measurements.gender ?? "unspecified",
        university: data.customText.university ?? group?.university ?? "",
        college: data.customText.college ?? group?.college ?? "",
        department: data.customText.department ?? group?.department ?? "",
        graduationYear:
          data.customText.graduationYear ?? group?.graduationYear ?? "",
      },
      garmentDetails: {
        robeType:
          selectedTemplates.find((item) => item.templateType === "robe")?.name ||
          data.styleKey,
        sashType:
          SASH_TYPES.find(item => item.key === studentSashOverrides(data.customText).sashType)?.label ||
          selectedTemplates.find((item) => item.templateType === "sash")?.name ||
          "",
        capType:
          selectedTemplates.find((item) => item.templateType === "cap")?.name ||
          "",
        packageKey: data.packageKey ?? "",
        robeColor: data.colors.robe ?? "",
        sashColor: data.colors.sash ?? "",
        sashName: data.customText.text ?? "",
        rightText: data.customText.text ?? "",
        font: data.customText.font ?? "",
        embroideryColor: data.colors.embroidery ?? "",
        capColor: data.colors.cap ?? "",
        decorationType: data.decoration.type,
        decorationPosition: data.decoration.position,
      },
      extras: flowerLines.length
        ? {
            flowers: {
              count: flowerInputs.reduce((sum, f) => sum + (Number(f.quantity) || 1), 0),
              names: flowerLines.map((line) => line.name),
            },
          }
        : {},
      updatedAt: new Date(),
    })
    .where(eq(graduationOrdersTable.id, draft.id))
    .returning();
  if (orderItemsPlan.length) {
    await tx.insert(graduationOrderItemsTable).values(
      orderItemsPlan.map((row) => ({
        ...row,
        graduationOrderId: order.id,
        groupId: groupId ?? row.groupId ?? null,
      })),
    );
  }
  if (groupId) {
    const [sequenceRow] = await tx
      .select({ next: sql<number>`coalesce(max(${graduationGroupStudentsTable.sequence}), 0)::int + 1` })
      .from(graduationGroupStudentsTable)
      .where(eq(graduationGroupStudentsTable.groupId, groupId));
    await tx
      .insert(graduationGroupStudentsTable)
      .values({
        groupId,
        graduationOrderId: order.id,
        customerId: order.customerId,
        studentCode,
        sequence: Number(sequenceRow?.next ?? 1),
      })
      .onConflictDoNothing();
  }
  await tx
    .insert(graduationReceiptsTable)
    .values({
      receiptNo,
      receiptType: "student",
      graduationOrderId: order.id,
      groupId,
      snapshot: {
        orderNo,
        studentCode,
        studentName: order.customerName,
        phone: order.phone,
        total: pricing.total,
        paid: 0,
        remaining: pricing.total,
      },
      issuedBy: user?.id ?? null,
      issuedByName: user ? user.fullName || user.username : "النظام",
    })
    .onConflictDoNothing();
  await tx
    .insert(qrTokensTable)
    .values({
      entityType: "graduation_order",
      entityId: order.id,
      token: qrToken,
      targetUrl: `/graduation/track/${qrToken}`,
    })
    .onConflictDoNothing();
  let invoice: any = null;
  if (data.status === "submitted") {
    if (inventoryItems.length) {
      await applyInventory(order.id, inventoryItems, -1, user, tx);
      await tx
        .update(graduationOrdersTable)
        .set({ inventoryApplied: true })
        .where(eq(graduationOrdersTable.id, order.id));
    }
    invoice = await createInvoice(order, pricing, user, tx);
    await tx
      .update(graduationOrdersTable)
      .set({ invoiceId: invoice.id })
      .where(eq(graduationOrdersTable.id, order.id));
  }
  return { order, invoice, orderNo, customer };
  }).catch(async (cause) => {
    if (idempotencyToken && databaseErrorCode(cause) === "23505") {
      const replay = await previouslySaved();
      if (replay) return { replay };
    }
    throw cause;
  });
  if ("replay" in saved) return saved.replay;
  if ("response" in saved) return saved;
  const { order, invoice, orderNo, customer } = saved;
  try {
  if (data.status === "submitted") {
    await createProductionTasks(order, user);
    const designDocuments = GRADUATION_DECORATION_POSITIONS.flatMap((position) => {
      const image = storedPositionFiles[position];
      if (!image) return [];
      const label = { front: "الواجهة الأمامية", back: "الخلف", sleeve: "الكم", sash: "الوشاح", cap: "القبعة", cap_edge: "طرف القبعة" }[position];
      return [{
        entityType: "graduation_order" as const,
        entityId: order.id,
        documentType: "design" as const,
        title: `تصميم ${label}: ${image.fileName || "صورة مرجعية"}`,
        fileUrl: image.file,
        fileName: image.fileName || null,
        mimeType: null,
        metadata: { decorationType: decoration.type, position },
        uploadedBy: user?.id ?? null,
        uploadedByName: user ? user.fullName || user.username : "الزبون",
      }];
    });
    if (designDocuments.length) await db.insert(entityDocumentsTable).values(designDocuments);
    await notify({
      type: "graduation_order_new",
      title: "طلب تجهيزات تخرج جديد",
      body: `${orderNo} - ${order.customerName}`,
      entityId: order.id,
      href: "/admin/graduation/orders",
    });
    if (getGraduationMeasurementStatus(order.measurements) === "not_started")
      await notifyTailorsMeasurementsPending(order);
    await notify({
      audienceType: "customer",
      customerId: customer.id,
      type: "graduation_order_created",
      title: "تم استلام طلب التخرج",
      body: `رقم طلبك ${orderNo}`,
      entityId: order.id,
      href: `/graduation/track/${qrToken}`,
    });
    if (group)
      await notify({
        audienceType: "customer",
        customerId: customer.id,
        type: "graduation_group_measurements_confirmed",
        title: "تم تأكيد قياساتك",
        body: `تم ربط قياساتك بمجموعة ${group.title}`,
        entityId: order.id,
        href: `/graduation/track/${qrToken}`,
      });
    void sendTelegramMessage(
      `🎓 <b>طلب تجهيزات تخرج جديد</b>\n\nرقم الطلب: ${orderNo}\nالزبون: ${order.customerName}\nالهاتف: ${normalizedPhone}\nالإجمالي: ${pricing.total.toLocaleString("en-US")} د.ع\n\n${process.env.APP_BASE_URL || ""}/admin/graduation/orders`,
    );
  }
  await addTimeline(
    order.id,
    data.status === "submitted" ? "submitted" : "draft_saved",
    data.status === "submitted" ? "تم إرسال طلب التخرج" : "تم حفظ المسودة",
    user,
    { orderNo },
  );
  await addActivity(user, "graduation_order_created", order.id, {
    orderNo,
    status: data.status,
    total: pricing.total,
  });
  if (group) {
    await addTimeline(
      group.id,
      "student_registered",
      `انضم ${order.customerName} إلى المجموعة`,
      user,
      { orderId: order.id, orderNo, customerId: customer.id },
      "graduation_group",
    );
    await addActivity(
      user,
      "graduation_group_student_registered",
      group.id,
      { orderId: order.id, orderNo, customerId: customer.id },
      "graduation_group",
    );
    await notify({
      type: "graduation_group_student_registered",
      title: "تسجيل طالب في طلب جماعي",
      body: `${group.title} - ${order.customerName}`,
      entityId: group.id,
      entityType: "graduation_group",
      href: "/admin/graduation/groups",
      metadata: { orderId: order.id, orderNo },
    });
  }
  // ── Graduation Extras: photography session → a linked service_order the
  // existing pipeline surfaces in the Photographers Portal (student, university,
  // group, date/time, photographer, notes travel in customFields). Priced by
  // staff at fulfillment (services carry no catalog price). A student's date/
  // time is a request, NOT a complete preparation-to-return resource period.
  // Keep it pending, unassigned, until Booking Center confirms the real period.
  // A failure never rolls back the already confirmed graduation order/invoice.
  let extrasWarning: string | undefined;
  const photo = extrasInput.photography;
  if (photo && Number(photo.serviceId) > 0 && data.status === "submitted") {
    try {
      const photographerId = Number(photo.photographerId) || 0;
      const eventDate = String(photo.date || "").slice(0, 10) || null;
      extrasWarning="تم تسجيل طلب التصوير؛ المصور والموعد مطلوبان فقط ولم يُثبت إسناده قبل تحديد فترة التشغيل ومراجعة توفره من الإدارة.";
      const serviceOrder=await db.transaction(async tx=>{
        const [created] = await tx
          .insert(serviceOrdersTable)
          .values({
            serviceId: Number(photo.serviceId),
            customerName: order.customerName,
            phone: order.phone,
            eventDate,
            eventLocation: photo.location ?? null,
            notes: photo.notes ?? null,
            status: "pending",
            customFields: {
              bookingSource: "graduation",
              graduationOrderId: order.id,
              studentName: order.customerName,
              university: (order.studentProfile as Record<string, unknown> | null)?.university ?? "",
              group: group?.title ?? "",
              session: photo.session ?? "",
              eventStartTime: photo.time ?? "",
              requestedPhotographerId: photographerId || undefined,
              photographyAssignmentPending: true,
              departments: ["photography"],
              notes: photo.notes ?? "",
            },
          })
          .returning();
        if(!created)throw new Error("Graduation photography request was not created");
          await validateBookingResourceCreation(tx,{source:"service",id:created.id});
          await syncCentralBookingToPhotography(created.id, {
              id: user?.id,
              name: user ? user.fullName || user.username : "الموقع",
            },tx);
          await tx
            .update(graduationOrdersTable)
            .set({
              extras: {
                ...((order.extras as Record<string, unknown> | null) ?? {}),
                photography: { ...photo,serviceOrderId: created.id,assignmentPending:true },
              },
            })
            .where(eq(graduationOrdersTable.id, order.id));
          return created;
      });
          void addActivity(user, "graduation_photography_booked", order.id, {
            serviceOrderId: serviceOrder.id,
            serviceId: photo.serviceId,
            date: eventDate,
            assignmentPending: true,
          });
    } catch (photoError) {
      const requestId=makeRequestId();
      console.warn("[graduation-extras] photography booking failed", {requestId,orderId:order.id,...safeServerError(photoError)});
      extrasWarning = `تعذر تثبيت طلب التصوير، وبقي طلب التخرج محفوظاً. رقم المتابعة: ${requestId}`;
    }
  }
  const qrDataUrl = await QRCode.toDataURL(
    `${process.env.APP_BASE_URL || ""}/graduation/track/${qrToken}`,
    { width: 320, margin: 1 },
  );
  return {
    order: {
      ...publicOrder({ ...order, invoiceId: invoice?.id }),
      invoiceId: invoice?.id ?? null,
      qrDataUrl,
    },
    ...(extrasWarning ? { warning: extrasWarning } : {}),
  };
  } catch (cause) {
    const requestId = makeRequestId();
    console.error("graduation order integration deferred after atomic save", { requestId, orderId: order.id, ...safeServerError(cause) });
    return {
      order: { ...publicOrder({ ...order, invoiceId: invoice?.id }), invoiceId: invoice?.id ?? null },
      warning: "تم حفظ الطلب والبيانات المالية المرتبطة به. تعذر إكمال إجراء تشغيلي داخلي؛ راجع الإدارة ولا تُعد إرسال الطلب.",
      requestId,
    };
  }
}

export async function updateOrder(
  order: any,
  raw: unknown,
  user: GraduationAdminUser,
  executor?: GraduationWriteExecutor,
) {
  if (!executor) await ensureMasterCashBoxTables();
  const apply = async (tx: GraduationWriteExecutor) => {
  const [fresh] = await tx.select().from(graduationOrdersTable).where(eq(graduationOrdersTable.id, order.id)).limit(1).for("update");
  if (!fresh || (fresh.groupId ?? null) !== (order.groupId ?? null)) return { response: error("سجل الطالب غير موجود ضمن هذا النطاق", 404) };
  if (fresh.archivedAt) return { response: error("لا يمكن تعديل طلب مؤرشف", 409) };
  order = fresh;
  const parsed = graduationAdminPatchSchema.safeParse(raw);
  if (!parsed.success)
    return {
      response: error("تحقق من بيانات التعديل", 400, parsed.error.issues),
    };
  const data = parsed.data;
  if (data.productionStage) {
    const measurementBlock = await getGraduationProductionMeasurementBlock(
      order,
      data.productionStage, tx
    );
    if (measurementBlock) {
      await notify({
        type: "graduation_production_measurements_blocked",
        title: "تعذر بدء الإنتاج قبل استكمال القياسات",
        body: `${order.orderNo} - ${order.customerName}`,
        entityId: order.id,
        href: `/admin/graduation/orders`,
        metadata: {
          attemptedStage: data.productionStage,
          measurementStatus: measurementBlock.measurementStatus,
          attemptedBy: user.id,
        },
      }, tx);
      await addActivity(user, "graduation_production_measurements_blocked", order.id, {
        attemptedStage: data.productionStage,
        measurementStatus: measurementBlock.measurementStatus,
      }, "graduation_order", tx);
      return {
        response: error(
          "يجب إكمال القياسات قبل بدء مرحلة القص والخياطة.",
          409,
        ),
      };
    }
  }
  const oldStatus = order.status;
  const oldStage = order.productionStage;
  const total = data.totalAmount ?? money(order.totalAmount);
  const discount = data.discountAmount ?? money(order.discountAmount);
  const paid = Math.min(data.paidAmount ?? money(order.paidAmount), total);
  const remaining = Math.max(0, total - paid);
  const previousTailor = tailorAssignment(order);
  let selectedTailor: any = null;
  let nextProductionEstimate = safeJson(order.productionEstimate);
  if (data.assignedTailorId !== undefined) {
    if (data.assignedTailorId) {
      selectedTailor = await tx.query.graduationResourcesTable.findFirst({
        where: and(
          eq(graduationResourcesTable.id, data.assignedTailorId),
          eq(graduationResourcesTable.resourceType, "tailor"),
          eq(graduationResourcesTable.isActive, true),
        ),
      });
      if (!selectedTailor)
        return { response: error("الخياط المختار غير موجود أو غير مفعل", 404) };
    }
    const history = Array.isArray(previousTailor.history)
      ? previousTailor.history
      : [];
    nextProductionEstimate = {
      ...nextProductionEstimate,
      tailorAssignment: data.assignedTailorId
        ? {
            tailorId: selectedTailor.id,
            tailorName: selectedTailor.name,
            assignmentDate:
              Number(previousTailor.tailorId) === Number(selectedTailor.id)
                ? previousTailor.assignmentDate || new Date().toISOString()
                : new Date().toISOString(),
            completionDate: previousTailor.completionDate || null,
            status: data.tailorStatus || previousTailor.status || "new",
            history: [
              ...history,
              {
                tailorId: selectedTailor.id,
                tailorName: selectedTailor.name,
                assignedAt: new Date().toISOString(),
                assignedBy: user.id,
              },
            ].slice(-25),
          }
        : {
            history,
            tailorId: null,
            tailorName: "",
            assignmentDate: null,
            completionDate: null,
            status: "new",
          },
    };
  } else if (data.tailorStatus || data.tailorCompletionDate) {
    nextProductionEstimate = {
      ...nextProductionEstimate,
      tailorAssignment: {
        ...previousTailor,
        ...(data.tailorStatus ? { status: data.tailorStatus } : {}),
        ...(data.tailorCompletionDate
          ? { completionDate: data.tailorCompletionDate }
          : {}),
      },
    };
  }
  if (
    data.productionStage &&
    ["ready", "delivered"].includes(data.productionStage) &&
    Number(previousTailor.tailorId || selectedTailor?.id)
  ) {
    const assignment = safeJson(nextProductionEstimate.tailorAssignment);
    nextProductionEstimate = {
      ...nextProductionEstimate,
      tailorAssignment: {
        ...assignment,
        status: "completed",
        completionDate: assignment.completionDate || new Date().toISOString(),
      },
    };
  } else if (
    data.productionStage === "tailoring" &&
    Number(previousTailor.tailorId || selectedTailor?.id)
  ) {
    nextProductionEstimate = {
      ...nextProductionEstimate,
      tailorAssignment: {
        ...safeJson(nextProductionEstimate.tailorAssignment),
        status: "sewing",
      },
    };
  }
  if (
    data.productionStage &&
    ["ready", "delivered"].includes(data.productionStage)
  ) {
    const checklist = {
      ...safeJson(order.qualityChecklist),
      ...(data.qualityChecklist ?? {}),
    };
    if (!QC_KEYS.every((key) => checklist[key] === true))
      return {
        response: error(
          "أكمل قائمة فحص الجودة قبل نقل الطلب إلى الجاهز أو التسليم",
          409,
        ),
      };
  }
  const update: any = {
    ...(data.status ? { status: data.status } : {}),
    ...(data.productionStage ? { productionStage: data.productionStage } : {}),
    ...(data.totalAmount !== undefined
      ? { totalAmount: String(total), subtotal: String(total + discount) }
      : {}),
    ...(data.discountAmount !== undefined
      ? { discountAmount: String(discount) }
      : {}),
    ...(data.paidAmount !== undefined ? { paidAmount: String(paid) } : {}),
    ...(data.paymentMethod ? { paymentMethod: data.paymentMethod } : {}),
    paymentStatus: remaining <= 0 ? "paid" : paid > 0 ? "partial" : "unpaid",
    remainingAmount: String(remaining),
    ...(data.assignedStaffId !== undefined
      ? { assignedStaffId: data.assignedStaffId }
      : {}),
    ...((data.assignedTailorId !== undefined ||
      data.tailorStatus ||
      data.tailorCompletionDate ||
      data.productionStage) &&
    safeJson(nextProductionEstimate.tailorAssignment).tailorId !== undefined
      ? { productionEstimate: nextProductionEstimate }
      : {}),
    ...(data.dueDate !== undefined ? { dueDate: data.dueDate ?? null } : {}),
    ...(data.notes !== undefined ? { notes: data.notes ?? null } : {}),
    ...(data.internalNotes !== undefined
      ? { internalNotes: data.internalNotes ?? null }
      : {}),
    ...(data.qualityChecklist
      ? {
          qualityChecklist: {
            ...safeJson(order.qualityChecklist),
            ...data.qualityChecklist,
          },
        }
      : {}),
    ...(data.delivery
      ? { delivery: { ...safeJson(order.delivery), ...data.delivery } }
      : {}),
    ...(data.designApproved !== undefined
      ? { designApprovedAt: data.designApproved ? new Date() : null }
      : {}),
    ...(data.productionStage === "ready"
      ? { readyAt: new Date(), status: "ready" }
      : {}),
    ...(data.productionStage === "delivered"
      ? { deliveredAt: new Date(), status: "delivered" }
      : {}),
    updatedAt: new Date(),
  };
  const inventoryItems = Array.isArray(order.inventoryItems)
    ? order.inventoryItems
    : [];
  if (
    data.status === "cancelled" &&
    oldStatus !== "cancelled" &&
    order.inventoryApplied
  ) {
    await restoreGraduationInventoryFromMovements(order, user, tx);
    update.inventoryApplied = false;
  } else if (
    oldStatus === "cancelled" &&
    data.status &&
    data.status !== "cancelled" &&
    !order.inventoryApplied
  ) {
    await applyInventory(order.id, inventoryItems, -1, user, tx);
    update.inventoryApplied = true;
  }
  const [saved] = await tx
    .update(graduationOrdersTable)
    .set(update)
    .where(eq(graduationOrdersTable.id, order.id))
    .returning();
  if (saved.invoiceId) {
    await tx
      .update(salesInvoicesTable)
      .set({
        total: String(total),
        discountAmount: String(discount),
        paymentMethod: data.paymentMethod ?? order.paymentMethod,
        status: saved.status === "cancelled" ? "cancelled" : "active",
        updatedAt: new Date(),
      })
      .where(eq(salesInvoicesTable.id, saved.invoiceId));
    await tx
      .update(salesInvoiceItemsTable)
      .set({
        unitPrice: String(total + discount),
        discount: String(discount),
        total: String(total),
      })
      .where(eq(salesInvoiceItemsTable.invoiceId, saved.invoiceId));
  }
  if (data.assignedTailorId !== undefined) {
    const newAssignment = tailorAssignment(saved);
    const action = data.assignedTailorId
      ? Number(previousTailor.tailorId) === Number(data.assignedTailorId)
        ? "tailor_assignment_confirmed"
        : previousTailor.tailorId
          ? "tailor_changed"
          : "tailor_assigned"
      : "tailor_unassigned";
    const title = data.assignedTailorId
      ? previousTailor.tailorId
        ? `تم تغيير الخياط إلى ${newAssignment.tailorName}`
        : `تم تعيين الخياط ${newAssignment.tailorName}`
      : "تم إلغاء تعيين الخياط";
    await addTimeline(saved.id, action, title, user, {
      previousTailorId: previousTailor.tailorId ?? null,
      tailorId: newAssignment.tailorId ?? null,
    }, "graduation_order", tx);
    await addActivity(user, `graduation_${action}`, saved.id, {
      previousTailorId: previousTailor.tailorId ?? null,
      tailorId: newAssignment.tailorId ?? null,
      orderNo: saved.orderNo,
    }, "graduation_order", tx);
    if (selectedTailor?.operatorId) {
      await notify({
        audienceType: "staff",
        staffId: selectedTailor.operatorId,
        type: "graduation_tailor_assignment",
        title: "تم تعيين طلب تخرج جديد",
        body: `${saved.orderNo} - ${saved.customerName}`,
        entityId: saved.id,
        href: `/staff/tailors/order/${saved.id}`,
        metadata: { tailorId: selectedTailor.id },
      }, tx);
      await tx
        .update(tasksTable)
        .set({
          assignedStaffIds: [selectedTailor.operatorId],
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(tasksTable.relatedType, "graduation_order"),
            eq(tasksTable.relatedId, saved.id),
            inArray(tasksTable.templateKey, [
              "graduation_fabric_cutting",
              "graduation_tailoring",
              "graduation_ironing",
              "graduation_quality_check",
              "graduation_packaging",
            ]),
          ),
        );
    }
  }
  if (
    data.dueDate !== undefined &&
    data.dueDate !== order.dueDate &&
    Number(tailorAssignment(saved).tailorId)
  ) {
    const assignedTailor = await tx.query.graduationResourcesTable.findFirst({
      where: eq(
        graduationResourcesTable.id,
        Number(tailorAssignment(saved).tailorId),
      ),
    });
    if (assignedTailor?.operatorId)
      await notify({
        audienceType: "staff",
        staffId: assignedTailor.operatorId,
        type: "graduation_deadline_changed",
        title: "تم تغيير موعد تسليم طلب التخرج",
        body: `${saved.orderNo} - الموعد الجديد ${saved.dueDate || "غير محدد"}`,
        entityId: saved.id,
        href: "/admin/graduation/orders",
      }, tx);
  }
  if (
    data.paidAmount !== undefined ||
    (data.status !== undefined && data.status !== oldStatus)
  ) {
    const financialTarget = saved.status === "cancelled" ? 0 : paid;
    const financial = await syncSourcePaymentTarget(
      {
        sourceType: "graduation_order",
        sourceId: saved.id,
        sourceEvent: "payment",
        targetAmount: financialTarget,
        normalDirection: "revenue",
        department: "graduation",
        transactionType: "graduation_payment",
        description: `دفعة طلب تجهيزات التخرج ${saved.orderNo}`,
        paymentMethod: (data.paymentMethod ?? saved.paymentMethod) as any,
        customerId: saved.customerId,
        customerName: saved.customerName,
        customerPhone: saved.phone,
        dueDate: saved.dueDate,
      },
      actor(user), tx
    );
    update.financialTransactionId = financial?.id ?? null;
    if (financial?.id)
      await tx
        .update(graduationOrdersTable)
        .set({ financialTransactionId: financial.id })
        .where(eq(graduationOrdersTable.id, saved.id));
  }
  if (data.productionStage && data.productionStage !== oldStage) {
    const stageIndex = GRADUATION_STAGES.indexOf(data.productionStage);
    await tx
      .update(tasksTable)
      .set({ status: "completed", updatedAt: new Date() })
      .where(
        and(
          eq(tasksTable.relatedType, "graduation_order"),
          eq(tasksTable.relatedId, saved.id),
          lte(tasksTable.sequence, stageIndex + 1),
        ),
      );
    await tx
      .update(tasksTable)
      .set({ status: "in_progress", updatedAt: new Date() })
      .where(
        and(
          eq(tasksTable.relatedType, "graduation_order"),
          eq(tasksTable.relatedId, saved.id),
          eq(tasksTable.sequence, stageIndex + 1),
        ),
      );
    await notify({
      audienceType: "customer",
      customerId: saved.customerId,
      type: "graduation_stage_changed",
      title: "تحديث طلب التخرج",
      body: `أصبح طلبك في مرحلة: ${GRADUATION_STAGE_LABELS[data.productionStage]}`,
      entityId: saved.id,
      href: `/graduation/track/${saved.qrToken}`,
    }, tx);
    await addTimeline(
      saved.id,
      "stage_changed",
      `تم نقل الطلب إلى ${GRADUATION_STAGE_LABELS[data.productionStage]}`,
      user,
      { from: oldStage, to: data.productionStage }, "graduation_order", tx
    );
    if (saved.groupId) {
      const group = await tx.query.graduationGroupsTable.findFirst({
        where: eq(graduationGroupsTable.id, saved.groupId),
      });
      const representative = group
        ? await ensureCustomer(
            group.representativePhone,
            group.representativeName, tx
          )
        : null;
      if (group && representative && oldStage === "new") {
        const started = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(graduationOrdersTable)
          .where(
            and(
              eq(graduationOrdersTable.groupId, group.id),
              sql`${graduationOrdersTable.productionStage} <> 'new'`,
              sql`${graduationOrdersTable.status} <> 'cancelled'`,
            ),
          );
        if (Number(started[0]?.count ?? 0) === 1)
          await notify({
            audienceType: "customer",
            customerId: representative.id,
            type: "graduation_group_production_started",
            title: "بدأ إنتاج مجموعة التخرج",
            body: group.title,
            entityId: group.id,
            entityType: "graduation_group",
            href: `/graduation?group=${group.joinToken}`,
          }, tx);
      }
      if (
        group &&
        representative &&
        ["ready", "delivered"].includes(data.productionStage)
      ) {
        const pending = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(graduationOrdersTable)
          .where(
            and(
              eq(graduationOrdersTable.groupId, group.id),
              sql`${graduationOrdersTable.productionStage} not in ('ready','delivered')`,
              sql`${graduationOrdersTable.status} <> 'cancelled'`,
            ),
          );
        if (Number(pending[0]?.count ?? 0) === 0)
          await notify({
            audienceType: "customer",
            customerId: representative.id,
            type: "graduation_group_production_completed",
            title: "اكتمل إنتاج مجموعة التخرج",
            body: `${group.title} جاهزة للاستلام`,
            entityId: group.id,
            entityType: "graduation_group",
            href: `/graduation?group=${group.joinToken}`,
          }, tx);
      }
    }
  }
  if (data.delivery) {
    const deliveryStatus = String(data.delivery.status ?? "assigned");
    const labels: Record<string, string> = {
      pending: "بانتظار تعيين موظف",
      assigned: "تم تعيين موظف التسليم",
      out_for_delivery: "طلبك في طريقه إليك",
      delivered: "تم تسليم طلبك",
    };
    await notify({
      audienceType: "customer",
      customerId: saved.customerId,
      type: "graduation_delivery_updated",
      title: "تحديث تسليم طلب التخرج",
      body: labels[deliveryStatus] || "تم تحديث بيانات التسليم",
      entityId: saved.id,
      href: `/graduation/track/${saved.qrToken}`,
    }, tx);
    await addTimeline(
      saved.id,
      "delivery_updated",
      labels[deliveryStatus] || "تم تحديث بيانات التسليم",
      user,
      { delivery: data.delivery }, "graduation_order", tx
    );
  }
  await addActivity(user, "graduation_order_updated", saved.id, {
    oldStatus,
    newStatus: saved.status,
    oldStage,
    newStage: saved.productionStage,
    total,
    paid,
    remaining,
  }, "graduation_order", tx);
  await reconcilePaymentState(tx, { sourceType: "graduation_order", sourceId: saved.id });
  const current = await tx.query.graduationOrdersTable.findFirst({where:eq(graduationOrdersTable.id,saved.id)});
  if (!current) throw new Error("تعذر قراءة الطلب بعد تحديثه");
  return { order: publicOrder(current) };
  };
  return executor ? apply(executor) : db.transaction(apply);
}

async function orderDetail(id: number, origin = "") {
  const [order] = await db
    .select()
    .from(graduationOrdersTable)
    .where(eq(graduationOrdersTable.id, id))
    .limit(1);
  if (!order) return null;
  const assignment = tailorAssignment(order);
  const [timeline, tasks, invoice, group, tailor] = await Promise.all([
    db
      .select()
      .from(entityTimelineTable)
      .where(
        and(
          eq(entityTimelineTable.entityType, "graduation_order"),
          eq(entityTimelineTable.entityId, id),
        ),
      )
      .orderBy(desc(entityTimelineTable.createdAt)),
    db
      .select()
      .from(tasksTable)
      .where(
        and(
          eq(tasksTable.relatedType, "graduation_order"),
          eq(tasksTable.relatedId, id),
        ),
      )
      .orderBy(asc(tasksTable.sequence)),
    order.invoiceId
      ? db.query.salesInvoicesTable.findFirst({
          where: eq(salesInvoicesTable.id, order.invoiceId),
        })
      : null,
    order.groupId
      ? db.query.graduationGroupsTable.findFirst({
          where: eq(graduationGroupsTable.id, order.groupId),
        })
      : null,
    Number(assignment.tailorId)
      ? db.query.graduationResourcesTable.findFirst({
          where: eq(graduationResourcesTable.id, Number(assignment.tailorId)),
        })
      : null,
  ]);
  const qrUrl = `${origin || process.env.APP_BASE_URL || ""}/graduation/track/${order.qrToken}`;
  const qrDataUrl = await QRCode.toDataURL(qrUrl, { width: 360, margin: 1 });
  return {
    ...publicOrder(order),
    qrDataUrl,
    internalNotes: order.internalNotes,
    assignedStaffId: order.assignedStaffId,
    inventoryItems: order.inventoryItems,
    productionEstimate: order.productionEstimate,
    tailorAssignment: {
      ...assignment,
      profile: tailor ? safeJson(tailor.metrics) : null,
    },
    group: group
      ? {
          id: group.id,
          groupNo: group.groupNo,
          title: group.title,
          university: group.university,
          college: group.college,
          department: group.department,
        }
      : null,
    invoice,
    timeline,
    tasks,
  };
}

function graduationMeasurementCompleteCondition() {
  return sql<boolean>`(
    coalesce(${graduationOrdersTable.measurements}->>'status', '') in ('complete', 'needs_review', 'approved')
    or (
      coalesce(nullif(${graduationOrdersTable.measurements}->>'height', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'shoulder', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'chest', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'waist', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'sleeveLength', ''), '') <> ''
    )
    or (
      coalesce(nullif(${graduationOrdersTable.measurements}->>'robeLength', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'sashLength', ''), '') <> ''
      and (
        coalesce(nullif(${graduationOrdersTable.measurements}->>'sleeveLength', ''), '') <> ''
        or coalesce(nullif(${graduationOrdersTable.measurements}->>'sashWidth', ''), '') <> ''
      )
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'americanSashBack', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'shoulder', ''), '') <> ''
      and coalesce(nullif(${graduationOrdersTable.measurements}->>'capSize', ''), '') <> ''
    )
    or (
      ${graduationOrdersTable.measurements}->>'method' = 'ready'
      and coalesce(
        nullif(${graduationOrdersTable.measurements}->>'readySize', ''),
        nullif(${graduationOrdersTable.measurements}->>'standardSize', ''),
        ''
      ) <> ''
    )
  )`;
}

function graduationMeasurementNoneCondition() {
  return sql<boolean>`(
    coalesce(nullif(${graduationOrdersTable.measurements}->>'height', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'shoulder', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'chest', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'waist', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'sleeveLength', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'robeLength', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'sashLength', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'sashWidth', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'americanSashBack', ''), '') = ''
    and coalesce(nullif(${graduationOrdersTable.measurements}->>'capSize', ''), '') = ''
    and not (
      coalesce(${graduationOrdersTable.measurements}->>'status', '') in ('complete', 'needs_review', 'approved')
      or (
        ${graduationOrdersTable.measurements}->>'method' = 'ready'
        and coalesce(
          nullif(${graduationOrdersTable.measurements}->>'readySize', ''),
          nullif(${graduationOrdersTable.measurements}->>'standardSize', ''),
          ''
        ) <> ''
      )
    )
  )`;
}

function orderFilters(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const page = Math.max(1, Number(sp.get("page") || 1));
  const limit = Math.min(100, Math.max(10, Number(sp.get("limit") || 25)));
  const search = (sp.get("search") || "").trim();
  const status = (sp.get("status") || "").trim();
  const stage = (sp.get("stage") || "").trim();
  const orderType = (sp.get("orderType") || "").trim();
  const measurementStatus = (sp.get("measurementStatus") || "").trim();
  const conditions: any[] = [sql`${graduationOrdersTable.archivedAt} is null`];
  if (search)
    conditions.push(
      or(
        ilike(graduationOrdersTable.customerName, `%${search}%`),
        ilike(graduationOrdersTable.phone, `%${normalizePhoneDigits(search)}%`),
        ilike(graduationOrdersTable.orderNo, `%${search}%`),
      ),
    );
  if (status) conditions.push(eq(graduationOrdersTable.status, status));
  if (stage) conditions.push(eq(graduationOrdersTable.productionStage, stage));
  if (orderType === "individual")
    conditions.push(sql`${graduationOrdersTable.groupId} is null`);
  if (orderType === "group")
    conditions.push(sql`${graduationOrdersTable.groupId} is not null`);
  if (measurementStatus === "none")
    conditions.push(graduationMeasurementNoneCondition());
  if (measurementStatus === "partial")
    conditions.push(
      and(
        sql`not (${graduationMeasurementCompleteCondition()})`,
        sql`not (${graduationMeasurementNoneCondition()})`,
      ),
    );
  if (measurementStatus === "complete")
    conditions.push(graduationMeasurementCompleteCondition());
  return { page, limit, where: and(...conditions) };
}

async function openAiJson(messages: any[]) {
  const key = process.env.OPENAI_API_KEY;
  if (!key)
    throw new Error("ميزة الذكاء الاصطناعي غير مفعلة في إعدادات الخادم");
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages,
      temperature: 0.2,
      response_format: { type: "json_object" },
    }),
  });
  const payload = (await response.json()) as any;
  if (!response.ok)
    throw new Error(payload?.error?.message || "تعذر تشغيل التحليل الذكي");
  return JSON.parse(payload?.choices?.[0]?.message?.content || "{}");
}

export async function handleGraduationPublic(
  req: NextRequest,
  parts: string[],
): Promise<NextResponse | null> {
  await ensureGraduationTables();
  const method = req.method;
  const resource = parts[1] ?? "config";
  if (method === "GET" && resource === "media") return json(await listGraduationMedia(true));
  if (method === "GET" && resource === "config") {
    const [config, enterpriseCatalog] = await Promise.all([
      getConfig(),
      getGraduationEnterpriseCatalog(),
    ]);
    return json({
      ...config,
      enterpriseCatalog,
      aiAvailable: Boolean(process.env.OPENAI_API_KEY) && config.aiEnabled,
    });
  }
  // Graduation Extras — read-only catalogues for the customer "extras" step.
  if (method === "GET" && resource === "photography-services") {
    const rows = await db
      .select()
      .from(servicesTable)
      .where(eq(servicesTable.isActive, true))
      .orderBy(asc(servicesTable.sortOrder));
    const isPhoto = (value: string) => /(photo|photograph|تصوير|فوتو|فيديو|video|album|ألبوم|فريم|frame|drone|درون)/i.test(value);
    const services = rows
      .filter((service) => {
        const meta = (service.imageMetadata ?? {}) as Record<string, unknown>;
        const dept = String(meta.department ?? meta.departmentCode ?? "").toLowerCase();
        return (
          dept === "photography" ||
          isPhoto(service.type || "") ||
          isPhoto(`${service.nameAr} ${service.name}`)
        );
      })
      .map((service) => {
        const meta = (service.imageMetadata ?? {}) as Record<string, unknown>;
        return {
          id: service.id,
          name: service.nameAr || service.name,
          description: service.descriptionAr || service.description || "",
          image: service.image || null,
          duration: (meta.duration ?? meta.durationLabel ?? null) as string | null,
          price: Number(meta.price ?? meta.basePrice ?? 0) || null,
        };
      });
    return json({ services });
  }
  if (method === "GET" && resource === "photographers") {
    const rows = await db
      .select({ id: staffTable.id, name: staffTable.fullName, role: staffTable.role, permissions: staffTable.permissions, isActive: staffTable.isActive })
      .from(staffTable)
      .where(eq(staffTable.isActive, true));
    const photographers = rows
      .filter((row) => {
        const perms = Array.isArray(row.permissions) ? (row.permissions as string[]) : [];
        return row.role === "admin" || perms.some((p) => p.startsWith("photography"));
      })
      .map((row) => ({ id: row.id, name: row.name }));
    return json({ photographers });
  }
  if (method === "POST" && resource === "orders") {
    const payload = await requestBody(req);
    // Core writes are atomic; failures must never reuse another recent order.
    const result = await createOrder(payload, null, req.headers.get("x-idempotency-key"));
    if (result.response || !result.order?.id)
      return result.response ?? json(result, 201);

    // The order is already durable at this point. Enterprise kit/material
    // projection must never turn a successful customer booking into a false
    // 500 response; it is idempotent and is retried by the production flows.
    let warning: string | undefined;
    try {
      await syncGraduationEnterpriseOrder(result.order.id);
    } catch (syncError) {
      console.error("graduation enterprise projection deferred", {
        orderId: result.order.id,
        error: syncError instanceof Error ? syncError.message : syncError,
      });
      warning = "تم استلام الطلب بنجاح. سيُستكمل تجهيز ملف الإنتاج تلقائياً من مركز الحجوزات.";
    }
    return json({ ...result, ...(warning ? { warning } : {}) }, 201);
  }
  // Student self-edit from the tracking link (link + last 4 digits of the phone).
  if (resource === "track" && parts[2] && parts[3] === "edit" && parts.length <= 5)
    return handleStudentSelfEdit(req, parts[2], parts[4], {
      persistImage: persistStudentEditImage,
      notify,
    });
  if (method === "GET" && resource === "track" && parts[2]) {
    const order = await db.query.graduationOrdersTable.findFirst({
      where: eq(graduationOrdersTable.qrToken, parts[2]),
    });
    if (!order) return error("طلب التخرج غير موجود", 404);
    const [timeline, previews, approvals] = await Promise.all([
      db
        .select()
        .from(entityTimelineTable)
        .where(
          and(
            eq(entityTimelineTable.entityType, "graduation_order"),
            eq(entityTimelineTable.entityId, order.id),
          ),
        )
        .orderBy(asc(entityTimelineTable.createdAt)),
      db
        .select()
        .from(graduationPreviewsTable)
        .where(eq(graduationPreviewsTable.graduationOrderId, order.id))
        .orderBy(desc(graduationPreviewsTable.version)),
      db
        .select()
        .from(graduationApprovalsTable)
        .where(eq(graduationApprovalsTable.graduationOrderId, order.id))
        .orderBy(desc(graduationApprovalsTable.createdAt)),
    ]);
    const qrDataUrl = await QRCode.toDataURL(
      `${req.nextUrl.origin}/graduation/track/${order.qrToken}`,
      { width: 300, margin: 1 },
    );
    return json({
      order: trackOrder(order),
      timeline: timeline.map((row) => ({
        type: row.type,
        title: row.title,
        body: row.body,
        createdAt: row.createdAt,
      })),
      preview: previews[0] ?? null,
      approval: approvals[0]
        ? {
            status: approvals[0].status,
            note: approvals[0].note,
            approvedVersion: approvals[0].approvedVersion,
            respondedAt: approvals[0].respondedAt,
          }
        : null,
      qrDataUrl,
    });
  }
  if (
    method === "POST" &&
    resource === "track" &&
    parts[2] &&
    parts[3] === "approve-design"
  ) {
    const order = await db.query.graduationOrdersTable.findFirst({
      where: eq(graduationOrdersTable.qrToken, parts[2]),
    });
    if (!order) return error("طلب التخرج غير موجود", 404);
    const payload = await requestBody(req);
    const action = payload?.action === "correction" ? "correction" : "approve";
    const latestPreview = await db.query.graduationPreviewsTable.findFirst({
      where: eq(graduationPreviewsTable.graduationOrderId, order.id),
      orderBy: [desc(graduationPreviewsTable.version)],
    });
    let approval = await db.query.graduationApprovalsTable.findFirst({
      where: eq(graduationApprovalsTable.graduationOrderId, order.id),
      orderBy: [desc(graduationApprovalsTable.createdAt)],
    });
    if (!approval) {
      [approval] = await db
        .insert(graduationApprovalsTable)
        .values({
          graduationOrderId: order.id,
          previewId: latestPreview?.id ?? null,
          approvalToken:
            randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""),
          status: "pending",
        })
        .returning();
    }
    const nextStatus =
      action === "approve" ? "approved" : "correction_requested";
    await db
      .update(graduationApprovalsTable)
      .set({
        status: nextStatus,
        note: String(payload?.note ?? "").trim() || null,
        signatureDataUrl: String(payload?.signature ?? "").trim() || null,
        approvedVersion:
          action === "approve" ? latestPreview?.version ?? null : null,
        respondedAt: new Date(),
      })
      .where(eq(graduationApprovalsTable.id, approval.id));
    const [saved] = await db
      .update(graduationOrdersTable)
      .set({
        designApprovedAt: action === "approve" ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(eq(graduationOrdersTable.id, order.id))
      .returning();
    await addTimeline(
      order.id,
      action === "approve"
        ? "design_approved"
        : "design_correction_requested",
      action === "approve"
        ? "وافق الطالب على التصميم"
        : "طلب الطالب تصحيح التصميم",
      null,
      {
        note: String(payload?.note ?? ""),
        previewVersion: latestPreview?.version ?? null,
      },
    );
    return json({ order: trackOrder(saved) });
  }
  if (method === "POST" && resource === "groups" && !parts[2]) {
    const result = await createGraduationGroup(
      await requestBody(req),
      null,
      req.nextUrl.origin,
    );
    return result.response ?? json(result, 201);
  }
  if (method === "GET" && resource === "groups" && parts[2] && !parts[3]) {
    const identifier = decodeURIComponent(parts[2]);
    const group = await db.query.graduationGroupsTable.findFirst({
      where: and(
        or(
          eq(graduationGroupsTable.joinToken, identifier),
          eq(graduationGroupsTable.groupNo, identifier.toUpperCase()),
        ),
        eq(graduationGroupsTable.status, "open"),
      ),
    });
    if (!group) return error("رابط الطلب الجماعي غير صالح أو مغلق", 404);
    // Only a yes/no: the title is locked once anyone has registered.
    const registrationStarted = Boolean((await db.execute(sql`
      SELECT 1 FROM graduation_orders
      WHERE group_id = ${group.id} AND archived_at IS NULL AND status <> 'cancelled' LIMIT 1
    `)).rows?.length);
    // Never expose the raw votes map publicly; return an aggregate projection.
    const groupConfig = safeJson(group.defaultConfiguration);
    const voteState = normalizeColorVote(groupConfig.colorVote);
    const publicVote = voteState.options.length
      ? publicColorVote(voteState)
      : null;
    const safeConfig = publicVote
      ? { ...groupConfig, colorVote: publicVote }
      : groupConfig;
    return json({
      group: {
        title: group.title,
        university: group.university,
        college: group.college,
        department: group.department,
        graduationYear: group.graduationYear,
        eventDate: group.eventDate,
        defaultConfiguration: safeConfig,
        colorVote: publicVote,
        joinToken: group.joinToken,
        groupNo: group.groupNo,
        representativeName: group.representativeName,
        groupMeta: groupMeta(group),
        sashPrefixLocked: registrationStarted,
      },
    });
  }
  if (method === "POST" && resource === "groups" && parts[2] && parts[3] === "sash-name-prefix") {
    const requestId = makeRequestId();
    const identifier = decodeURIComponent(parts[2]);
    const payload = await requestBody(req);
    const prefix = tidySashPrefix(payload?.prefix);
    if (prefix.length > 40 || /[\r\n\x00-\x1f]/.test(prefix))
      return studentReferenceError("اللقب الثابت يجب أن يكون نصاً قصيراً من سطر واحد", 400, requestId);
    if (prefix && !isTitleOnlyPrefix(prefix))
      return studentReferenceError("الكنية لقب فقط مثل «المهندس» أو «الدكتور» — بدون اسم شخص. اسم كل طالب يكتبه بنفسه عند التسجيل", 422, requestId, "VALIDATION_ERROR");
    const claimedPhone = normalizeIraqiPhone(String(payload?.repPhone ?? ""));
    const result = await db.transaction(async (tx) => {
      const found = await tx.query.graduationGroupsTable.findFirst({
        where: and(
          or(eq(graduationGroupsTable.joinToken, identifier), eq(graduationGroupsTable.groupNo, identifier.toUpperCase())),
          eq(graduationGroupsTable.status, "open"),
        ),
        columns: { id: true, representativePhone: true },
      });
      if (!found) return { status: 404, message: "رابط الطلب الجماعي غير صالح أو مغلق" };
      if (!claimedPhone || claimedPhone !== found.representativePhone)
        return { status: 403, message: "تثبيت اللقب يتطلب هاتف ممثل الدفعة" };
      const locked = await tx.execute(sql`
        SELECT default_configuration AS cfg FROM graduation_groups WHERE id = ${found.id} FOR UPDATE
      `);
      // Changing the title between registrations printed one student's name on
      // another's sash. Once anyone has registered, only the administration may
      // change it (and correct existing sashes) from the group workspace.
      const started = await tx.execute(sql`
        SELECT 1 FROM graduation_orders
        WHERE group_id = ${found.id} AND archived_at IS NULL AND status <> 'cancelled' LIMIT 1
      `);
      if (started.rows?.length)
        return { status: 409, message: "الكنية مقفلة بعد بدء تسجيل الطلبة؛ لتعديلها راجع إدارة AJN" };
      const configuration = safeJson((locked.rows?.[0] as any)?.cfg);
      configuration.customText = { ...safeJson(configuration.customText), sashNamePrefix: prefix };
      await tx.update(graduationGroupsTable)
        .set({ defaultConfiguration: configuration as any, updatedAt: new Date() })
        .where(eq(graduationGroupsTable.id, found.id));
      await tx.insert(entityTimelineTable).values({
        entityType: "graduation_group", entityId: found.id, type: "group_sash_name_prefix_updated",
        title: prefix ? "تم تثبيت لقب اسم الوشاح" : "تمت إزالة لقب اسم الوشاح",
        actorName: "ممثل الدفعة", metadata: { prefix },
      });
      return { prefix };
    });
    if ("status" in result) return studentReferenceError(result.message || "تعذر تحديث لقب الوشاح", result.status || 400, requestId);
    return json(result);
  }
  if (method === "POST" && resource === "groups" && parts[2] && parts[3] === "sash-options") {
    const requestId = makeRequestId();
    const identifier = decodeURIComponent(parts[2]);
    const payload = await requestBody(req);
    const sashOptions = validateGroupSashOptions(payload?.sashOptions);
    if (!sashOptions)
      return studentReferenceError("اختر نوعاً أو نوعين مختلفين من الوشاح", 400, requestId);
    const claimedPhone = normalizeIraqiPhone(String(payload?.repPhone ?? ""));
    if (!claimedPhone)
      return studentReferenceError("أدخل هاتف ممثل الدفعة للتحقق", 400, requestId);
    const result = await db.transaction(async (tx) => {
      const found = await tx.query.graduationGroupsTable.findFirst({
        where: and(
          or(eq(graduationGroupsTable.joinToken, identifier), eq(graduationGroupsTable.groupNo, identifier.toUpperCase())),
          eq(graduationGroupsTable.status, "open"),
        ),
        columns: { id: true, representativePhone: true },
      });
      if (!found) return { status: 404, message: "رابط الطلب الجماعي غير صالح أو مغلق" };
      if (claimedPhone !== found.representativePhone)
        return { status: 403, message: "تعديل خيارات الوشاح يتطلب هاتف ممثل الدفعة" };
      const locked = await tx.execute(sql`
        SELECT default_configuration AS cfg FROM graduation_groups WHERE id = ${found.id} FOR UPDATE
      `);
      const configuration = safeJson((locked.rows?.[0] as any)?.cfg);
      const previous = resolveGroupSashPolicy(configuration);
      configuration.sashSelectionMode = "restricted";
      configuration.sashOptions = sashOptions;
      configuration.sashType = sashOptions[0];
      const pricingValidation = validateGroupSashPricing(configuration.sashPricing, configuration);
      if (!pricingValidation.success)
        return { status: 409, message: "حدد سعر كل نوع جديد من حساب الإدارة أو ممثل المجموعة قبل اعتماده" };
      await tx.update(graduationGroupsTable)
        .set({ defaultConfiguration: configuration as any, updatedAt: new Date() })
        .where(eq(graduationGroupsTable.id, found.id));
      await tx.insert(entityTimelineTable).values({
        entityType: "graduation_group", entityId: found.id, type: "group_sash_options_updated",
        title: "تم تحديث أنواع الوشاح المعتمدة للدفعة",
        actorName: "ممثل الدفعة",
        metadata: {
          previous: previous.mode === "per_student" ? SASH_TYPES.map((type) => type.key) : previous.sashOptions || [previous.sashType],
          current: sashOptions,
        },
      });
      return { sashOptions };
    });
    if ("status" in result)
      return studentReferenceError(result.message || "تعذر تحديث خيارات الوشاح", result.status || 400, requestId);
    return json(result);
  }
  if (
    method === "POST" &&
    resource === "groups" &&
    parts[2] &&
    parts[3] === "color-vote"
  ) {
    const identifier = decodeURIComponent(parts[2]);
    const payload = await requestBody(req);
    const action = String(payload?.action ?? "vote");
    const result = await db.transaction(async (tx) => {
      const found = await tx.query.graduationGroupsTable.findFirst({
        where: and(
          or(
            eq(graduationGroupsTable.joinToken, identifier),
            eq(graduationGroupsTable.groupNo, identifier.toUpperCase()),
          ),
          eq(graduationGroupsTable.status, "open"),
        ),
        columns: { id: true, representativePhone: true },
      });
      if (!found)
        return { error: "رابط الطلب الجماعي غير صالح أو مغلق", status: 404 };
      // Lock the row and re-read the authoritative configuration so concurrent
      // votes/edits serialize instead of clobbering each other.
      const locked = await tx.execute(sql`
        SELECT default_configuration AS cfg
        FROM graduation_groups
        WHERE id = ${found.id}
        FOR UPDATE
      `);
      const baseConfig = safeJson((locked.rows?.[0] as any)?.cfg);
      const state = normalizeColorVote(baseConfig.colorVote);
      // Managing options / closing is a representative action. The join link and
      // QR both embed the join token, so it is not a secret — we verify the
      // representative's phone instead (never exposed by the public group read).
      const claimedPhone = normalizeIraqiPhone(String(payload?.repPhone ?? ""));
      const isRep = Boolean(
        claimedPhone &&
          found.representativePhone &&
          claimedPhone === found.representativePhone,
      );

      if (action === "vote") {
        if (!state.enabled)
          return {
            error: "التصويت على الألوان غير مُفعّل لهذه المجموعة",
            status: 409,
          };
        if (state.closed)
          return { error: "انتهى التصويت على الألوان لهذه المجموعة", status: 409 };
        const optionId = String(payload?.optionId ?? "");
        if (!state.options.some((option) => option.id === optionId))
          return { error: "خيار اللون غير صالح", status: 400 };
        const voterKey = String(payload?.voterKey ?? "").trim().slice(0, 120);
        if (!voterKey)
          return { error: "تعذّر تحديد هوية الناخب", status: 400 };
        state.votes[voterKey] = {
          optionId,
          name: String(payload?.voterName ?? "").trim().slice(0, 60) || undefined,
          at: new Date().toISOString(),
        };
      } else if (action === "set-options") {
        if (!isRep)
          return {
            error: "إدارة خيارات الألوان تتطلب هاتف ممثل المجموعة",
            status: 403,
          };
        const options = normalizeColorVoteOptions(payload?.options);
        if (options.length < 2)
          return { error: "أضف خيارين لونيين على الأقل للتصويت", status: 400 };
        state.options = options;
        state.enabled = payload?.enabled !== false;
        state.closed = false;
        state.winnerId = null;
        const ids = new Set(options.map((option) => option.id));
        for (const key of Object.keys(state.votes)) {
          if (!ids.has(state.votes[key].optionId)) delete state.votes[key];
        }
      } else if (action === "close") {
        if (!isRep)
          return {
            error: "إغلاق التصويت يتطلب هاتف ممثل المجموعة",
            status: 403,
          };
        if (!state.options.length)
          return { error: "لا توجد خيارات للتصويت", status: 400 };
        const requested = String(payload?.winnerId ?? "");
        const winnerId = state.options.some((option) => option.id === requested)
          ? requested
          : colorVoteLeader(state);
        const winner = state.options.find((option) => option.id === winnerId);
        if (!winner)
          return { error: "تعذّر تحديد اللون الفائز", status: 400 };
        state.closed = true;
        state.winnerId = winnerId;
        // Lock the winning palette as the group's inherited colors so every
        // student order (existing individual flow) picks it up automatically.
        baseConfig.colors = { ...safeJson(baseConfig.colors), ...winner.colors };
      } else if (action === "reopen") {
        if (!isRep)
          return {
            error: "إعادة فتح التصويت تتطلب هاتف ممثل المجموعة",
            status: 403,
          };
        state.closed = false;
        state.winnerId = null;
      } else {
        return { error: "إجراء غير معروف", status: 400 };
      }

      baseConfig.colorVote = state;
      await tx
        .update(graduationGroupsTable)
        .set({ defaultConfiguration: baseConfig as any, updatedAt: new Date() })
        .where(eq(graduationGroupsTable.id, found.id));
      return {
        colorVote: publicColorVote(state),
        colors: baseConfig.colors ?? {},
      };
    });
    if ("error" in result)
      return error(String(result.error), (result as any).status ?? 400);
    return json(result);
  }
  if (method === "POST" && resource === "ai" && parts[2] === "size") {
    const data = await requestBody(req);
    if (!data?.image) return error("ارفع صورة واضحة للجسم بالكامل", 400);
    try {
      const result = await openAiJson([
        {
          role: "system",
          content:
            "Estimate graduation gown measurements conservatively from the image. Return JSON: height, shoulder, sleeveLength, suggestedSize, confidence (0..1), noteArabic. Never identify the person.",
        },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Known height if supplied: ${data.height || "unknown"}. Return metric centimeters.`,
            },
            { type: "image_url", image_url: { url: data.image } },
          ],
        },
      ]);
      return json({
        ...result,
        suggestedSize:
          result.suggestedSize || recommendedGraduationSize(result),
      });
    } catch (err: any) {
      return error(err?.message || "تعذر تقدير القياسات", 502);
    }
  }
  if (method === "POST" && resource === "ai" && parts[2] === "designer") {
    const data = await requestBody(req);
    if (!String(data?.prompt ?? "").trim())
      return error("اكتب وصف التصميم المطلوب", 400);
    try {
      const config = await getConfig();
      const result = await openAiJson([
        {
          role: "system",
          content: `You design graduation robes for AJN. Return JSON {concepts:[{nameAr,descriptionAr,styleKey,robeColor,sashColor,capColor,tasselColor,embroideryColor,fabricKey,decorationType,decorationPosition}]}. Exactly 3 practical concepts. Only use style keys: ${config.styles.map((x) => x.key).join(",")} and fabric keys: ${config.fabrics.map((x) => x.key).join(",")}.`,
        },
        { role: "user", content: String(data.prompt) },
      ]);
      return json(result);
    } catch (err: any) {
      return error(err?.message || "تعذر إنشاء التصاميم", 502);
    }
  }
  if (method === "POST" && resource === "ai" && parts[2] === "try-on") {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return error("ميزة المعاينة الافتراضية غير مفعلة في الخادم", 503);
    const data = await requestBody(req);
    const parsed = parseDataUrl(String(data?.image ?? ""));
    if (!parsed || !parsed.mime.startsWith("image/"))
      return error("ارفع صورة شخصية واضحة", 400);
    const colors = safeJson(data?.colors);
    const prompt = [
      "Edit this photo into a realistic graduation outfit preview while preserving the person's identity, face, pose, body proportions and background.",
      `Graduation robe style: ${String(data?.styleName ?? "standard")}.`,
      `Robe color ${String(colors.robe ?? "black")}, sash ${String(colors.sash ?? "gold")}, cap ${String(colors.cap ?? "black")}, tassel ${String(colors.tassel ?? "gold")}.`,
      "The result must be a respectful, photorealistic full-body product try-on without adding text, logos or changing the person's appearance.",
    ].join(" ");
    try {
      const form = new FormData();
      form.set("model", "gpt-image-1");
      form.set(
        "image",
        new Blob([new Uint8Array(parsed.bytes)], { type: parsed.mime }),
        `try-on.${storageExtension(parsed.mime)}`,
      );
      form.set("prompt", prompt);
      form.set("size", "1024x1536");
      form.set("quality", "medium");
      const response = await fetch("https://api.openai.com/v1/images/edits", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: form,
      });
      const payload = (await response.json()) as any;
      if (!response.ok || !payload?.data?.[0]?.b64_json)
        throw new Error(payload?.error?.message || "لم ترجع خدمة الصور نتيجة");
      const imageUrl = await persistMedia(
        `data:image/png;base64,${payload.data[0].b64_json}`,
        "graduation/try-on",
      );
      return json({ imageUrl });
    } catch (err: any) {
      return error(err?.message || "تعذر إنشاء المعاينة الافتراضية", 502);
    }
  }
  return null;
}

/**
 * The one approved way to remove an unstarted, unpaid graduation booking:
 * All eligibility, stock restoration, invoice cancellation and history belong
 * to one transaction. Never call updateOrder here: it is a separate workflow
 * and a stale preflight must not authorize an archive or a second stock return.
 */
export async function cancelAndArchiveGraduationOrder(
  order: any,
  user: GraduationAdminUser,
  context: { timelineType: string; timelineTitle: string; activity: string; metadata?: Record<string, unknown> },
): Promise<{ response?: NextResponse; order?: any }> {
  return db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(graduationOrdersTable)
      .where(eq(graduationOrdersTable.id, order.id)).limit(1).for("update");
    if (!fresh || (fresh.groupId ?? null) !== (order.groupId ?? null))
      return { response: error("سجل الطالب غير موجود ضمن هذا النطاق", 404) };
    if (fresh.archivedAt) return { response: error("تمت أرشفة هذا الطلب مسبقاً", 409) };
    if ((fresh.productionStage ?? "new") !== "new" || ["ready", "delivered"].includes(fresh.status))
      return { response: error("لا يمكن أرشفة طلب بدأ إنتاجه أو أصبح جاهزاً للتسليم", 409) };
    // Preserve positive legacy snapshots too; reconciliation must never erase
    // evidence that should route the administrator to financial review.
    if (!Number.isFinite(Number(fresh.paidAmount)) || Number(fresh.paidAmount) > 0)
      return { response: error("لا يمكن أرشفة طلب عليه دفعة؛ راجع سجل الدفعات أولاً", 409) };
    if (fresh.invoiceId) {
      const [invoice] = await tx.select().from(salesInvoicesTable)
        .where(eq(salesInvoicesTable.id, fresh.invoiceId)).limit(1).for("update");
      if (!invoice) return { response: error("الفاتورة المرتبطة غير موجودة؛ يلزم مراجعة الربط قبل الأرشفة", 409) };
      if (!Number.isFinite(Number(invoice.paidAmount)) || Number(invoice.paidAmount) > 0)
        return { response: error("لا يمكن أرشفة طلب مرتبط بفاتورة عليها دفعة", 409) };
    }
    const evidence = await tx.execute(sql`
      SELECT
        ((SELECT count(*) FROM graduation_student_payments WHERE graduation_order_id = ${fresh.id}) +
         (SELECT count(*) FROM financial_transactions WHERE
            (source_type = 'graduation_order' AND source_id = ${String(fresh.id)}) OR
            (source_type = 'sales_invoice' AND source_id = ${String(fresh.invoiceId ?? 0)})) +
         (SELECT count(*) FROM receipt_voucher_allocations WHERE
            (source_type = 'graduation_order' AND source_id = ${fresh.id}) OR
            (source_type = 'sales_invoice' AND source_id = ${fresh.invoiceId ?? 0})) +
         (SELECT count(*) FROM installment_contracts WHERE sales_invoice_id = ${fresh.invoiceId ?? 0}) +
         (SELECT count(*) FROM representative_payment_requests WHERE graduation_order_id = ${fresh.id}
            AND status IN ('pending', 'processing', 'approved')))::int AS payment_count,
        ((SELECT count(*) FROM graduation_production_events WHERE graduation_order_id = ${fresh.id}
            AND (stage <> 'new' OR previous_stage <> 'new' OR scan_type IN ('tailor_start', 'tailor_mark_ready'))) +
         (SELECT count(*) FROM entity_timeline WHERE entity_type = 'graduation_order' AND entity_id = ${fresh.id}
            AND type = 'stage_changed' AND (coalesce(metadata->>'to', 'new') <> 'new'
              OR coalesce(metadata->>'from', 'new') <> 'new')) +
         (SELECT count(*) FROM graduation_packaging_events WHERE graduation_order_id = ${fresh.id}
            AND result = 'accepted' AND event_type IN ('component_scan', 'packaging_completed')))::int AS production_count
    `);
    const counts = evidence.rows?.[0] as { payment_count: number; production_count: number } | undefined;
    if (!counts || !Number.isFinite(Number(counts.payment_count)) || !Number.isFinite(Number(counts.production_count)))
      throw new Error("تعذر التحقق من سجل دفعات وإنتاج طلب التخرج");
    if (Number(counts.payment_count) > 0)
      return { response: error("لا يمكن الأرشفة: توجد دفعة أو مطالبة مالية مسجلة، بما فيها الدفعات المعلقة", 409) };
    if (Number(counts.production_count) > 0)
      return { response: error("لا يمكن الأرشفة: سجل الطلب يثبت بدء الإنتاج", 409) };
    await restoreGraduationInventoryFromMovements(fresh, user, tx);
    await releaseGraduationMaterialReservations(tx, fresh.id);
    const now = new Date();
    if (fresh.invoiceId)
      await tx.update(salesInvoicesTable).set({ status: "cancelled", updatedAt: now })
        .where(eq(salesInvoicesTable.id, fresh.invoiceId));
    await tx
      .update(tasksTable)
      .set({ status: "cancelled", updatedAt: now })
      .where(
        and(
          eq(tasksTable.relatedType, "graduation_order"),
          eq(tasksTable.relatedId, fresh.id),
          sql`${tasksTable.status} not in ('completed', 'cancelled')`,
        ),
      );
    const [archived] = await tx
      .update(graduationOrdersTable)
      .set({ status: "cancelled", inventoryApplied: false, archivedAt: now, updatedAt: now })
      .where(
        and(
          eq(graduationOrdersTable.id, fresh.id),
          isNull(graduationOrdersTable.archivedAt),
        ),
      )
      .returning();
    if (!archived) throw new Error("تغير الطلب أثناء الأرشفة");
    await reconcilePaymentState(tx, { sourceType: "graduation_order", sourceId: fresh.id });
    await addTimeline(archived.id, context.timelineType, context.timelineTitle, user, {
      orderNo: archived.orderNo, archivedAt: now.toISOString(), ...(context.metadata ?? {}),
    }, "graduation_order", tx);
    await addActivity(user, context.activity, archived.id, {
      orderNo: archived.orderNo, cancelledBeforeArchive: true, ...(context.metadata ?? {}),
    }, "graduation_order", tx);
    return { order: archived };
  });
}

export async function handleAdminGraduation(
  req: NextRequest,
  parts: string[],
  user: GraduationAdminUser,
): Promise<NextResponse | null> {
  await Promise.all([ensureGraduationTables(), ensureMasterCashBoxTables()]);
  const method = req.method;
  const resource = parts[0] ?? "dashboard";

  if (resource === "groups" && parts[1] && parts[2] === "sash-pricing" && !parts[3])
    return handleGraduationGroupPricing(req, parts[1], user);

  if (resource === "media") {
    await ensureGraduationMediaTables();
    if (method !== "GET" && !canManageGraduationMedia(user)) return error("لا تملك صلاحية إدارة معرض التخرج", 403);
    if (method === "GET" && !parts[1]) return json(await listGraduationMedia(false, req.nextUrl.searchParams.get("includeArchived") === "true"));
    if (method === "POST" && parts[1] === "reorder") {
      const payload = await requestBody(req);
      const ids: number[] = Array.isArray(payload?.ids)
        ? Array.from(
            new Set<number>(
              payload.ids
                .map(Number)
                .filter((id: number) => Number.isFinite(id) && id > 0),
            ),
          )
        : [];
      if (!ids.length) return error("لم يتم إرسال ترتيب صالح", 400);
      await Promise.all(ids.map((id, displayOrder) => db.update(galleryItemsTable).set({ displayOrder, updatedAt: new Date() }).where(and(eq(galleryItemsTable.id, id), eq(galleryItemsTable.scope, "graduation")))));
      await auditGraduationMedia(user, "graduation_media_reordered", ids[0], { ids });
      return json({ items: (await listGraduationMedia(false, true)).items });
    }
    if (method === "POST" && !parts[1]) {
      const payload = await requestBody(req); const values = Array.isArray(payload?.items) ? payload.items : [payload];
      if (!values.length || values.length > 20) return error("يمكن رفع 20 ملفاً في العملية الواحدة", 400);
      const [maxOrder] = await db.select({ value: sql<number>`coalesce(max(${galleryItemsTable.displayOrder}),-1)::int` }).from(galleryItemsTable).where(eq(galleryItemsTable.scope, "graduation"));
      const created = [];
      try {
        for (let index = 0; index < values.length; index++) {
          const parsed = graduationMediaCreateSchema.safeParse(values[index]);
          if (!parsed.success) return error("تحقق من بيانات الوسائط", 400, parsed.error.issues);
          const data = parsed.data;
          validateGraduationMediaValue(data.mediaUrl, data.mediaType, "الوسيط");
          if (data.mediaType === "video" && !data.thumbnailUrl) return error("أضف صورة مصغرة للفيديو", 400);
          if (data.thumbnailUrl) validateGraduationMediaValue(data.thumbnailUrl, "image", "الصورة المصغرة");
          const mediaUrl = await persistMedia(data.mediaUrl, `graduation/gallery/${data.mediaType === "video" ? "videos" : "images"}`);
          const thumbnailUrl = data.thumbnailUrl ? await persistMedia(data.thumbnailUrl, "graduation/gallery/thumbnails") : null;
          const [row] = await db.insert(galleryItemsTable).values({
            mediaUrl: String(mediaUrl), mediaType: data.mediaType, imageMetadata: data.imageMetadata,
            title: data.title || null, titleAr: data.title || null, description: data.description || null,
            thumbnailUrl, category: data.category, scope: "graduation", displayLocation: data.displayLocation,
            displayOrder: data.displayOrder || Number(maxOrder?.value ?? -1) + index + 1,
            isActive: data.isActive, isFeatured: data.isFeatured, customerVisible: data.customerVisible,
          }).returning();
          await replaceGraduationMediaLinks(row, data.templateIds, data.packageIds, data.isPrimary);
          await auditGraduationMedia(user, "graduation_media_uploaded", row.id, { mediaType: row.mediaType, category: row.category, templateIds: data.templateIds, packageIds: data.packageIds });
          created.push(row);
        }
      } catch (err: any) { return error(err?.message || "تعذر حفظ الوسائط", 400); }
      return json({ items: created }, 201);
    }
    const mediaId = Number(parts[1]);
    if (!Number.isFinite(mediaId)) return error("معرف الوسيط غير صحيح", 400);
    const current = await db.query.galleryItemsTable.findFirst({ where: and(eq(galleryItemsTable.id, mediaId), eq(galleryItemsTable.scope, "graduation")) });
    if (!current) return error("الوسيط غير موجود", 404);
    if (method === "POST" && parts[2] === "action") {
      const payload = await requestBody(req); const action = String(payload?.action || ""); const now = new Date();
      if (!["archive", "restore", "delete"].includes(action)) return error("الإجراء غير مدعوم", 400);
      const restoredState = current.deletedAt
        ? { archivedAt: null, deletedAt: null, isActive: true, customerVisible: true, updatedAt: now }
        : { archivedAt: null, deletedAt: null, updatedAt: now };
      const [saved] = await db.update(galleryItemsTable).set(action === "archive" ? { archivedAt: now, updatedAt: now } : action === "delete" ? { deletedAt: now, isActive: false, customerVisible: false, updatedAt: now } : restoredState).where(eq(galleryItemsTable.id, mediaId)).returning();
      const links = await db.select().from(graduationMediaLinksTable).where(eq(graduationMediaLinksTable.mediaId, mediaId));
      if (action !== "restore") for (const link of links) await repairPrimaryMediaTarget(link, saved);
      await auditGraduationMedia(user, `graduation_media_${action}d`, mediaId, { linkedTargets: links.length, softDelete: action === "delete" });
      return json({ item: saved });
    }
    if (method === "PATCH") {
      const parsed = graduationMediaPatchSchema.safeParse(await requestBody(req));
      if (!parsed.success) return error("تحقق من بيانات الوسيط", 400, parsed.error.issues);
      const data = parsed.data; const effectiveType = data.mediaType || (current.mediaType as "image" | "video");
      try {
        if (data.mediaUrl) validateGraduationMediaValue(data.mediaUrl, effectiveType, "الوسيط");
        if (data.thumbnailUrl) validateGraduationMediaValue(data.thumbnailUrl, "image", "الصورة المصغرة");
        const mediaUrl = data.mediaUrl ? await persistMedia(data.mediaUrl, `graduation/gallery/${effectiveType === "video" ? "videos" : "images"}`) : current.mediaUrl;
        const thumbnailUrl = data.thumbnailUrl !== undefined ? (data.thumbnailUrl ? await persistMedia(data.thumbnailUrl, "graduation/gallery/thumbnails") : null) : current.thumbnailUrl;
        if (effectiveType === "video" && !thumbnailUrl) return error("أضف صورة مصغرة للفيديو", 400);
        const [saved] = await db.update(galleryItemsTable).set({
          mediaType: effectiveType, mediaUrl: String(mediaUrl), thumbnailUrl,
          title: data.title === undefined ? current.title : data.title || null,
          titleAr: data.title === undefined ? current.titleAr : data.title || null,
          description: data.description === undefined ? current.description : data.description || null,
          category: data.category ?? current.category, displayLocation: data.displayLocation ?? current.displayLocation,
          displayOrder: data.displayOrder ?? current.displayOrder, isActive: data.isActive ?? current.isActive,
          isFeatured: data.isFeatured ?? current.isFeatured, customerVisible: data.customerVisible ?? current.customerVisible,
          imageMetadata: data.imageMetadata ?? current.imageMetadata, updatedAt: new Date(),
        }).where(eq(galleryItemsTable.id, mediaId)).returning();
        const oldLinks = await db.select().from(graduationMediaLinksTable).where(eq(graduationMediaLinksTable.mediaId, mediaId));
        const templateIds = data.templateIds ?? oldLinks.map((link) => link.templateId).filter((id): id is number => Boolean(id));
        const packageIds = data.packageIds ?? oldLinks.map((link) => link.packageId).filter((id): id is number => Boolean(id));
        const isPrimary = data.isPrimary ?? oldLinks.some((link) => link.isPrimary);
        if (data.templateIds || data.packageIds || data.isPrimary !== undefined || data.mediaUrl || data.thumbnailUrl !== undefined) await replaceGraduationMediaLinks(saved, templateIds, packageIds, isPrimary);
        if (!saved.isActive || !saved.customerVisible) for (const link of oldLinks) await repairPrimaryMediaTarget(link, saved);
        await auditGraduationMedia(user, "graduation_media_updated", mediaId, { changes: Object.keys(data), old: { title: current.title, category: current.category, isActive: current.isActive, customerVisible: current.customerVisible }, next: { title: saved.title, category: saved.category, isActive: saved.isActive, customerVisible: saved.customerVisible } });
        return json({ item: saved });
      } catch (err: any) { return error(err?.message || "تعذر تحديث الوسيط", 400); }
    }
    return null;
  }

  if (method === "GET" && resource === "dashboard") {
    const [stageRows, totals, delayed, resources, todayCount, measurementRows] =
      await Promise.all([
        db
          .select({
            stage: graduationOrdersTable.productionStage,
            count: sql<number>`count(*)::int`,
          })
          .from(graduationOrdersTable)
          .where(
            sql`${graduationOrdersTable.archivedAt} is null and ${graduationOrdersTable.status} <> 'cancelled'`,
          )
          .groupBy(graduationOrdersTable.productionStage),
        db
          .select({
            revenue: sql<number>`coalesce(sum(${graduationOrdersTable.totalAmount}::numeric),0)::float`,
            paid: sql<number>`coalesce(sum(${graduationOrdersTable.paidAmount}::numeric),0)::float`,
            profit: sql<number>`coalesce(sum((${graduationOrdersTable.pricing}->>'profit')::numeric),0)::float`,
            orders: sql<number>`count(*)::int`,
          })
          .from(graduationOrdersTable)
          .where(
            sql`${graduationOrdersTable.archivedAt} is null and ${graduationOrdersTable.status} <> 'cancelled'`,
          ),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(graduationOrdersTable)
          .where(
            sql`${graduationOrdersTable.dueDate} < current_date and ${graduationOrdersTable.productionStage} not in ('ready','delivered') and ${graduationOrdersTable.status} <> 'cancelled'`,
          ),
        db
          .select({
            type: graduationResourcesTable.resourceType,
            status: graduationResourcesTable.status,
            count: sql<number>`count(*)::int`,
          })
          .from(graduationResourcesTable)
          .where(eq(graduationResourcesTable.isActive, true))
          .groupBy(
            graduationResourcesTable.resourceType,
            graduationResourcesTable.status,
          ),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(graduationOrdersTable)
          .where(sql`date(${graduationOrdersTable.createdAt}) = current_date`),
        db
          .select({
            none: sql<number>`count(*) filter (where ${graduationMeasurementNoneCondition()})::int`,
            partial: sql<number>`count(*) filter (where not (${graduationMeasurementCompleteCondition()}) and not (${graduationMeasurementNoneCondition()}))::int`,
            complete: sql<number>`count(*) filter (where ${graduationMeasurementCompleteCondition()})::int`,
          })
          .from(graduationOrdersTable)
          .where(
            sql`${graduationOrdersTable.archivedAt} is null and ${graduationOrdersTable.status} <> 'cancelled'`,
          ),
      ]);
    const total = totals[0] ?? { revenue: 0, paid: 0, profit: 0, orders: 0 };
    const stages = Object.fromEntries(
      stageRows.map((row) => [row.stage, row.count]),
    );
    const recommendations = [
      ...(Number(delayed[0]?.count ?? 0) > 0
        ? [`يوجد ${delayed[0]?.count} طلب متأخر يحتاج إعادة جدولة`]
        : []),
      ...(Number(stages.quality_check ?? 0) > 5
        ? ["طابور فحص الجودة مرتفع؛ خصص موظفاً إضافياً"]
        : []),
      ...(resources.some((row) => row.status === "maintenance")
        ? ["توجد معدات إنتاج في الصيانة؛ راجع الطاقة المتاحة"]
        : []),
    ];
    return json({
      cards: {
        today: todayCount[0]?.count ?? 0,
        inProduction: stageRows
          .filter((r) => !["new", "ready", "delivered"].includes(r.stage))
          .reduce((s, r) => s + r.count, 0),
        ready: stages.ready ?? 0,
        delayed: delayed[0]?.count ?? 0,
        revenue: money(total.revenue),
        paid: money(total.paid),
        profit: money(total.profit),
        orders: total.orders,
        measurementsNone: measurementRows[0]?.none ?? 0,
        measurementsPartial: measurementRows[0]?.partial ?? 0,
        measurementsComplete: measurementRows[0]?.complete ?? 0,
      },
      stages,
      resources,
      recommendations,
    });
  }
  if (method === "GET" && resource === "orders") {
    if (parts[1]) {
      const detail = await orderDetail(Number(parts[1]), req.nextUrl.origin);
      return detail
        ? json({ order: detail })
        : error("طلب التخرج غير موجود", 404);
    }
    const { page, limit, where } = orderFilters(req);
    const [rows, count] = await Promise.all([
      db
        .select()
        .from(graduationOrdersTable)
        .where(where)
        .orderBy(desc(graduationOrdersTable.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(graduationOrdersTable)
        .where(where),
    ]);
    return json({
      items: rows.map(publicOrder),
      page,
      limit,
      total: count[0]?.count ?? 0,
    });
  }
  if (method === "DELETE" && resource === "orders" && parts[1]) {
    if (!canDeleteIndividualGraduationOrder(user))
      return error("لا تملك صلاحية حذف حجوزات التخرج الفردية", 403);

    const id = Number(parts[1]);
    if (!Number.isInteger(id) || id <= 0)
      return error("معرف طلب التخرج غير صحيح", 400);

    const order = await db.query.graduationOrdersTable.findFirst({
      where: eq(graduationOrdersTable.id, id),
    });
    if (!order) return error("طلب التخرج غير موجود", 404);
    if (order.groupId)
      return error("لا يمكن حذف حجز جماعي من شاشة الحجوزات الفردية", 409);
    const result = await cancelAndArchiveGraduationOrder(order, user, {
      timelineType: "individual_booking_deleted",
      timelineTitle: "تم إلغاء وأرشفة الحجز الفردي",
      activity: "graduation_individual_booking_deleted",
    });
    if (result.response) return result.response;
    const archived = result.order;
    return json({ order: publicOrder(archived), archived: true });
  }
  if (
    (method === "PATCH" || method === "PUT") &&
    resource === "orders" &&
    parts[1]
  ) {
    const order = await db.query.graduationOrdersTable.findFirst({
      where: eq(graduationOrdersTable.id, Number(parts[1])),
    });
    if (!order) return error("طلب التخرج غير موجود", 404);
    const result = await updateOrder(order, await requestBody(req), user);
    return result.response ?? json(result);
  }
  if (method === "POST" && resource === "orders") {
    const result = await createOrder(await requestBody(req), user);
    if (!result.response && result.order?.id)
      await syncGraduationEnterpriseOrder(result.order.id, user);
    return result.response ?? json(result, 201);
  }
  if (method === "GET" && resource === "production") {
    const allRows = await db
      .select()
      .from(graduationOrdersTable)
      .where(
        sql`${graduationOrdersTable.archivedAt} is null and ${graduationOrdersTable.status} not in ('cancelled','delivered')`,
      )
      .orderBy(
        asc(graduationOrdersTable.dueDate),
        desc(graduationOrdersTable.createdAt),
      );
    const requestedTailorId = Number(
      req.nextUrl.searchParams.get("tailorId") || 0,
    );
    const rows = requestedTailorId
      ? allRows.filter(
          (row) => Number(tailorAssignment(row).tailorId) === requestedTailorId,
        )
      : allRows;
    const groupIds = [
      ...new Set(
        rows
          .map((row) => Number(row.groupId))
          .filter((id) => Number.isFinite(id) && id > 0),
      ),
    ];
    const groups = groupIds.length
      ? await db
          .select()
          .from(graduationGroupsTable)
          .where(inArray(graduationGroupsTable.id, groupIds))
      : [];
    const groupMap = new Map(groups.map((group) => [group.id, group]));
    const enriched = rows.map((row) => {
      const group = row.groupId ? groupMap.get(row.groupId) : null;
      return {
        ...publicOrder(row),
        groupId: row.groupId,
        group: group
          ? {
              id: group.id,
              groupNo: group.groupNo,
              title: group.title,
              university: group.university,
              college: group.college,
              department: group.department,
            }
          : null,
        tailorAssignment: tailorAssignment(row),
        preferredSize: String(
          safeJson(row.measurements).suggestedSize ||
            safeJson(row.measurements).preferredSize ||
            "",
        ),
      };
    });
    return json({
      columns: GRADUATION_STAGES.map((stage) => ({
        stage,
        label: GRADUATION_STAGE_LABELS[stage],
        items: enriched.filter((row) => row.productionStage === stage),
      })),
    });
  }
  if (method === "GET" && resource === "customers") {
    const rows = await db
      .select({
        customerId: graduationOrdersTable.customerId,
        name: graduationOrdersTable.customerName,
        phone: graduationOrdersTable.phone,
        orders: sql<number>`count(*)::int`,
        total: sql<number>`coalesce(sum(${graduationOrdersTable.totalAmount}::numeric),0)::float`,
        paid: sql<number>`coalesce(sum(${graduationOrdersTable.paidAmount}::numeric),0)::float`,
        lastOrderAt: sql<Date>`max(${graduationOrdersTable.createdAt})`,
      })
      .from(graduationOrdersTable)
      .groupBy(
        graduationOrdersTable.customerId,
        graduationOrdersTable.customerName,
        graduationOrdersTable.phone,
      )
      .orderBy(desc(sql`max(${graduationOrdersTable.createdAt})`));
    return json({
      items: rows.map((row) => ({
        ...row,
        total: money(row.total),
        paid: money(row.paid),
        remaining: money(row.total) - money(row.paid),
      })),
    });
  }
  if (resource === "groups") {
    if (method === "DELETE" && parts[1]) {
      if (!canDeleteGraduationGroup(user))
        return error("لا تملك صلاحية حذف الحجوزات الجماعية", 403);
      const groupId = Number(parts[1]);
      if (!Number.isInteger(groupId) || groupId <= 0)
        return error("معرف المجموعة غير صحيح", 400);
      const group = await db.query.graduationGroupsTable.findFirst({
        where: eq(graduationGroupsTable.id, groupId),
      });
      if (!group) return error("المجموعة غير موجودة", 404);
      const [usage] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(graduationOrdersTable)
        .where(eq(graduationOrdersTable.groupId, groupId));
      if ((usage?.count ?? 0) > 0)
        return error(
          `لا يمكن حذف المجموعة لأنها مرتبطة بـ ${usage?.count ?? 0} طلب طالب. أغلق التسجيل أو ألغِ الطلبات وفق إجراءاتها أولاً.`,
          409,
        );
      await db.delete(graduationGroupsTable).where(eq(graduationGroupsTable.id, groupId));
      await addActivity(user, "graduation_group_deleted", groupId, {
        groupNo: group.groupNo,
        title: group.title,
      }, "graduation_group");
      return json({ ok: true, id: groupId });
    }
    if (method === "GET") {
      const [groups, orders] = await Promise.all([
        db
          .select()
          .from(graduationGroupsTable)
          .orderBy(desc(graduationGroupsTable.createdAt)),
        db
          .select({
            groupId: graduationOrdersTable.groupId,
            stage: graduationOrdersTable.productionStage,
            status: graduationOrdersTable.status,
          })
          .from(graduationOrdersTable)
          .where(sql`${graduationOrdersTable.groupId} is not null
            and ${graduationOrdersTable.archivedAt} is null
            and ${graduationOrdersTable.status} <> 'cancelled'`),
      ]);
      return json({
        items: groups.map((group) => {
          const members = orders.filter((order) => order.groupId === group.id);
          const meta = groupMeta(group);
          const expected = Math.max(
            Number(meta.expectedStudentCount ?? members.length),
            members.length,
          );
          const registered = members.length;
          const averageProgress = registered
            ? Math.round(
                members.reduce(
                  (sum, order) => sum + graduationStageProgress(order.stage),
                  0,
                ) / registered,
              )
            : 0;
          return {
            ...group,
            groupMeta: meta,
            joinUrl: `/graduation?group=${group.joinToken}`,
            stats: {
              expected,
              registered,
              pending: Math.max(0, expected - registered),
              productionProgress: averageProgress,
              printingProgress: registered
                ? Math.round(
                    (members.filter(
                      (order) =>
                        GRADUATION_STAGES.indexOf(order.stage as any) >=
                        GRADUATION_STAGES.indexOf("printing"),
                    ).length /
                      registered) *
                      100,
                  )
                : 0,
              embroideryProgress: registered
                ? Math.round(
                    (members.filter(
                      (order) =>
                        GRADUATION_STAGES.indexOf(order.stage as any) >=
                        GRADUATION_STAGES.indexOf("embroidery"),
                    ).length /
                      registered) *
                      100,
                  )
                : 0,
              delivered: members.filter((order) => order.stage === "delivered")
                .length,
            },
          };
        }),
      });
    }
    if (method === "POST") {
      const result = await createGraduationGroup(
        await requestBody(req),
        user,
        req.nextUrl.origin,
      );
      return result.response ?? json(result, 201);
    }
    if ((method === "PATCH" || method === "PUT") && parts[1]) {
      const data = await requestBody(req);
      return db.transaction(async (tx) => {
      const [existing] = await tx.select().from(graduationGroupsTable)
        .where(eq(graduationGroupsTable.id, Number(parts[1]))).for("update");
      if (!existing) return error("المجموعة غير موجودة", 404);
      const update: Record<string, unknown> = { updatedAt: new Date() };
      if (["open", "closed", "completed"].includes(String(data?.status)))
        update.status = String(data.status);
      if (String(data?.title ?? "").trim())
        update.title = String(data.title).trim();
      if (data?.eventDate !== undefined)
        update.eventDate = data.eventDate || null;
      if (data?.defaultConfiguration !== undefined) {
        const previous = safeJson(existing.defaultConfiguration);
        const configuration = safeJson(data.defaultConfiguration);
        if (Object.hasOwn(configuration, "sashPricing") &&
          JSON.stringify(configuration.sashPricing ?? null) !== JSON.stringify(previous.sashPricing ?? null))
          return studentReferenceError("عدّل أسعار الوشاح من إعداد أسعار الدفعة المخصص", 403, makeRequestId());
        configuration.sashPricing = previous.sashPricing ?? null;
        const validation = validateGroupSashPricing(configuration.sashPricing, configuration);
        if (!validation.success) return studentReferenceError(validation.error, 409, makeRequestId());
        update.defaultConfiguration = configuration;
      }
      const [saved] = await tx
        .update(graduationGroupsTable)
        .set(update as any)
        .where(eq(graduationGroupsTable.id, Number(parts[1])))
        .returning();
      if (saved) {
        const metadata = { previousStatus: existing.status, status: saved.status };
        await tx.insert(entityTimelineTable).values({ entityId: saved.id, entityType: "graduation_group",
          type: "group_updated", title: saved.status === "closed" ? "تم إغلاق تسجيل المجموعة" : "تم تحديث المجموعة",
          actorId: user.id, actorName: user.fullName || user.username, metadata });
        await tx.insert(adminActivityLogsTable).values({ entityId: saved.id, entityType: "graduation_group",
          action: "graduation_group_updated", staffId: user.id, userName: user.fullName || user.username, metadata });
      }
      return saved ? json({ group: saved }) : error("المجموعة غير موجودة", 404);
      });
    }
  }
  if (resource === "resources") {
    if (method === "GET") {
      const type = req.nextUrl.searchParams.get("type");
      const rows = await db
        .select()
        .from(graduationResourcesTable)
        .where(
          type ? eq(graduationResourcesTable.resourceType, type) : undefined,
        )
        .orderBy(
          asc(graduationResourcesTable.resourceType),
          asc(graduationResourcesTable.name),
        );
      if (type === "tailor") {
        const orders = await db
          .select()
          .from(graduationOrdersTable)
          .where(sql`${graduationOrdersTable.status} <> 'cancelled'`);
        const now = Date.now();
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const weekStart = new Date(dayStart);
        weekStart.setDate(weekStart.getDate() - 6);
        const monthStart = new Date(dayStart);
        monthStart.setDate(1);
        return json({
          items: rows.map((row) => {
            const assigned = orders.filter(
              (order) =>
                Number(tailorAssignment(order).tailorId) === Number(row.id),
            );
            const completed = assigned.filter((order) =>
              ["ready", "delivered"].includes(order.productionStage),
            );
            const delayed = assigned.filter(
              (order) =>
                Boolean(order.dueDate) &&
                new Date(`${order.dueDate}T23:59:59`).getTime() < now &&
                !["ready", "delivered"].includes(order.productionStage),
            );
            const completionHours = completed
              .map((order) => {
                const end =
                  order.deliveredAt ?? order.readyAt ?? order.updatedAt;
                return Math.max(
                  0,
                  (new Date(end).getTime() -
                    new Date(order.createdAt).getTime()) /
                    3_600_000,
                );
              })
              .filter(Number.isFinite);
            const qualityIssues = assigned.filter((order) => {
              const checklist = safeJson(order.qualityChecklist);
              return (
                Object.keys(checklist).length > 0 &&
                Object.values(checklist).some((value) => value === false)
              );
            }).length;
            const completionRate = assigned.length
              ? (completed.length / assigned.length) * 100
              : 0;
            const delayRate = assigned.length
              ? (delayed.length / assigned.length) * 100
              : 0;
            const qualityRate = assigned.length
              ? (qualityIssues / assigned.length) * 100
              : 0;
            const productivityScore = Math.max(
              0,
              Math.min(
                100,
                Math.round(
                  55 +
                    completionRate * 0.45 -
                    delayRate * 0.35 -
                    qualityRate * 0.2,
                ),
              ),
            );
            const completedAfter = (date: Date) =>
              completed.filter((order) => {
                const end =
                  order.deliveredAt ?? order.readyAt ?? order.updatedAt;
                return new Date(end).getTime() >= date.getTime();
              }).length;
            return {
              ...row,
              profile: safeJson(row.metrics),
              stats: {
                totalOrders: assigned.length,
                assignedOrders: assigned.filter(
                  (order) =>
                    !["ready", "delivered"].includes(order.productionStage),
                ).length,
                inProgress: assigned.filter(
                  (order) =>
                    !["new", "ready", "delivered"].includes(
                      order.productionStage,
                    ),
                ).length,
                completed: completed.length,
                delayed: delayed.length,
                dailyProduction: completedAfter(dayStart),
                weeklyProduction: completedAfter(weekStart),
                monthlyProduction: completedAfter(monthStart),
                averageCompletionHours: completionHours.length
                  ? Math.round(
                      completionHours.reduce((sum, value) => sum + value, 0) /
                        completionHours.length,
                    )
                  : 0,
                delayRate: Math.round(delayRate),
                qualityIssues,
                productivityScore,
              },
            };
          }),
        });
      }
      return json({ items: rows });
    }
    if (method === "POST") {
      const data = await requestBody(req);
      if (String(data?.resourceType) === "tailor") {
        const parsed = graduationTailorInputSchema.safeParse(data);
        if (!parsed.success)
          return error("تحقق من بيانات الخياط", 400, parsed.error.issues);
        const profile = parsed.data;
        const phone = profile.phone ? normalizeIraqiPhone(profile.phone) : null;
        if (profile.phone && !phone)
          return error("رقم هاتف الخياط غير صحيح", 400);
        const photoUrl = profile.photoUrl
          ? await persistMedia(profile.photoUrl, "graduation/tailors")
          : "";
        const [tailor] = await db
          .insert(graduationResourcesTable)
          .values({
            resourceType: "tailor",
            code: profile.code || `TLR-${Date.now()}`,
            name: profile.name,
            operatorId: profile.operatorId ?? null,
            operatorName: profile.name,
            status: profile.status,
            metrics: {
              phone,
              address: profile.address,
              specialization: profile.specialization,
              dailyCapacity: profile.dailyCapacity,
              photoUrl,
            },
            notes: profile.notes || null,
            isActive: profile.isActive && profile.status !== "inactive",
            createdBy: user.id,
          })
          .returning();
        await addActivity(
          user,
          "graduation_tailor_created",
          tailor.id,
          { name: tailor.name, status: tailor.status },
          "graduation_tailor",
        );
        return json(
          { resource: { ...tailor, profile: safeJson(tailor.metrics) } },
          201,
        );
      }
      if (
        !String(data?.name ?? "").trim() ||
        !["fabric_roll", "sewing_machine", "heat_press"].includes(
          String(data?.resourceType),
        )
      )
        return error("الاسم ونوع مورد الإنتاج مطلوبان", 400);
      const [row] = await db
        .insert(graduationResourcesTable)
        .values({
          resourceType: data.resourceType,
          code: String(data.code ?? "").trim() || `GRR-${Date.now()}`,
          name: String(data.name).trim(),
          productId: Number(data.productId) || null,
          operatorId: Number(data.operatorId) || null,
          operatorName: String(data.operatorName ?? "").trim(),
          status: data.status || "available",
          metrics: safeJson(data.metrics) as any,
          usageCount: Number(data.usageCount) || 0,
          maintenanceDueAt: data.maintenanceDueAt
            ? new Date(data.maintenanceDueAt)
            : null,
          notes: String(data.notes ?? "").trim() || null,
          createdBy: user.id,
        })
        .returning();
      return json({ resource: row }, 201);
    }
    if ((method === "PATCH" || method === "PUT") && parts[1]) {
      const data = await requestBody(req);
      const existing = await db.query.graduationResourcesTable.findFirst({
        where: eq(graduationResourcesTable.id, Number(parts[1])),
      });
      if (!existing) return error("مورد الإنتاج غير موجود", 404);
      if (existing.resourceType === "tailor") {
        const current = safeJson(existing.metrics);
        const parsed = graduationTailorInputSchema.safeParse({
          name: data?.name ?? existing.name,
          code: data?.code ?? existing.code,
          phone: data?.phone ?? current.phone ?? "",
          address: data?.address ?? current.address ?? "",
          specialization: data?.specialization ?? current.specialization ?? "",
          dailyCapacity: data?.dailyCapacity ?? current.dailyCapacity ?? 1,
          status: data?.status ?? existing.status,
          notes: data?.notes ?? existing.notes ?? "",
          photoUrl: data?.photoUrl ?? current.photoUrl ?? "",
          operatorId: data?.operatorId ?? existing.operatorId,
          isActive: data?.isActive ?? existing.isActive,
        });
        if (!parsed.success)
          return error("تحقق من بيانات الخياط", 400, parsed.error.issues);
        const profile = parsed.data;
        const phone = profile.phone ? normalizeIraqiPhone(profile.phone) : null;
        if (profile.phone && !phone)
          return error("رقم هاتف الخياط غير صحيح", 400);
        const photoUrl = profile.photoUrl
          ? await persistMedia(profile.photoUrl, "graduation/tailors")
          : "";
        const [tailor] = await db
          .update(graduationResourcesTable)
          .set({
            code: profile.code || existing.code,
            name: profile.name,
            operatorId: profile.operatorId ?? null,
            operatorName: profile.name,
            status: profile.status,
            metrics: {
              phone,
              address: profile.address,
              specialization: profile.specialization,
              dailyCapacity: profile.dailyCapacity,
              photoUrl,
            },
            notes: profile.notes || null,
            isActive: profile.isActive && profile.status !== "inactive",
            updatedAt: new Date(),
          })
          .where(eq(graduationResourcesTable.id, existing.id))
          .returning();
        await addActivity(
          user,
          "graduation_tailor_updated",
          tailor.id,
          {
            previousStatus: existing.status,
            status: tailor.status,
            isActive: tailor.isActive,
          },
          "graduation_tailor",
        );
        return json({
          resource: { ...tailor, profile: safeJson(tailor.metrics) },
        });
      }
      const [row] = await db
        .update(graduationResourcesTable)
        .set({
          ...data,
          maintenanceDueAt: data.maintenanceDueAt
            ? new Date(data.maintenanceDueAt)
            : null,
          updatedAt: new Date(),
        } as any)
        .where(eq(graduationResourcesTable.id, Number(parts[1])))
        .returning();
      return row
        ? json({ resource: row })
        : error("مورد الإنتاج غير موجود", 404);
    }
  }
  if (method === "GET" && resource === "settings")
    return json({ config: await getConfig() });
  if ((method === "PUT" || method === "PATCH") && resource === "settings") {
    const payload = await requestBody(req);
    const config = await saveConfig(payload?.config ?? payload);
    await addActivity(user, "graduation_settings_updated", undefined, {
      styles: config.styles.length,
      fabrics: config.fabrics.length,
      accessories: config.accessories.length,
    });
    return json({ config });
  }
  if (method === "GET" && resource === "reports") {
    const from =
      req.nextUrl.searchParams.get("from") ||
      `${new Date().getFullYear()}-01-01`;
    const to = req.nextUrl.searchParams.get("to") || today();
    const rows = await db
      .select()
      .from(graduationOrdersTable)
      .where(
        and(
          gte(graduationOrdersTable.createdAt, new Date(`${from}T00:00:00`)),
          lte(graduationOrdersTable.createdAt, new Date(`${to}T23:59:59`)),
          sql`${graduationOrdersTable.status} <> 'cancelled'`,
        ),
      )
      .orderBy(desc(graduationOrdersTable.createdAt));
    const styleMap = new Map<
      string,
      { style: string; count: number; revenue: number }
    >();
    for (const row of rows) {
      const current = styleMap.get(row.styleKey) ?? {
        style: row.styleKey,
        count: 0,
        revenue: 0,
      };
      current.count += 1;
      current.revenue += money(row.totalAmount);
      styleMap.set(row.styleKey, current);
    }
    return json({
      from,
      to,
      items: rows.map(publicOrder),
      totals: {
        orders: rows.length,
        revenue: rows.reduce((s, r) => s + money(r.totalAmount), 0),
        paid: rows.reduce((s, r) => s + money(r.paidAmount), 0),
        remaining: rows.reduce((s, r) => s + money(r.remainingAmount), 0),
        profit: rows.reduce((s, r) => s + money(safeJson(r.pricing).profit), 0),
        fabricMeters: rows.reduce(
          (s, r) => s + money(safeJson(r.productionEstimate).fabricMeters),
          0,
        ),
      },
      styles: [...styleMap.values()].sort((a, b) => b.count - a.count),
    });
  }
  if (method === "GET" && resource === "staff-options") {
    const rows = await db
      .select({
        id: staffTable.id,
        name: staffTable.fullName,
        role: staffTable.role,
      })
      .from(staffTable)
      .where(eq(staffTable.isActive, true))
      .orderBy(asc(staffTable.fullName));
    return json({ items: rows });
  }
  if (method === "GET" && resource === "product-options") {
    const search = String(req.nextUrl.searchParams.get("search") ?? "").trim();
    const rows = await db
      .select({
        id: productsTable.id,
        name: productsTable.nameAr,
        stock: productsTable.stock,
        costPrice: productsTable.costPrice,
      })
      .from(productsTable)
      .where(
        and(
          eq(productsTable.isActive, true),
          search
            ? or(
                ilike(productsTable.nameAr, `%${search}%`),
                ilike(productsTable.name, `%${search}%`),
              )
            : undefined,
        ),
      )
      .orderBy(asc(productsTable.nameAr))
      .limit(100);
    return json({ items: rows });
  }
  // ── Warehouse (المخزن): materials reserved by active graduation orders ──
  // Aggregates each order's `inventoryItems` (fabric, caps, sashes, accessories,
  // printing materials) and joins live product stock so the crew can see
  // reservations vs. availability and spot shortages. Read-only; the actual
  // stock deduction stays owned by the order lifecycle (`inventoryApplied`).
  if (method === "GET" && resource === "warehouse") {
    const orders = await db
      .select({
        inventoryItems: graduationOrdersTable.inventoryItems,
        inventoryApplied: graduationOrdersTable.inventoryApplied,
      })
      .from(graduationOrdersTable)
      .where(
        sql`${graduationOrdersTable.archivedAt} is null
          and ${graduationOrdersTable.status} <> 'cancelled'
          and ${graduationOrdersTable.productionStage} <> 'delivered'`,
      );
    const reserved = new Map<
      number,
      { productId: number; label: string; reserved: number; applied: number; orders: number }
    >();
    for (const order of orders) {
      const items = Array.isArray(order.inventoryItems) ? order.inventoryItems : [];
      for (const item of items) {
        const productId = Number(item?.productId);
        if (!productId) continue;
        const quantity = Math.max(0, Number(item?.quantity ?? 0));
        const entry =
          reserved.get(productId) ??
          { productId, label: String(item?.label ?? ""), reserved: 0, applied: 0, orders: 0 };
        entry.reserved += quantity;
        if (order.inventoryApplied) entry.applied += quantity;
        entry.orders += 1;
        if (!entry.label && item?.label) entry.label = String(item.label);
        reserved.set(productId, entry);
      }
    }
    const ids = [...reserved.keys()];
    const products = ids.length
      ? await db
          .select({
            id: productsTable.id,
            name: productsTable.name,
            nameAr: productsTable.nameAr,
            stock: productsTable.stock,
            minStock: productsTable.minStock,
          })
          .from(productsTable)
          .where(inArray(productsTable.id, ids))
      : [];
    const productById = new Map(products.map((product) => [product.id, product]));
    const items = [...reserved.values()]
      .map((entry) => {
        const product = productById.get(entry.productId);
        const stock = Number(product?.stock ?? 0);
        return {
          productId: entry.productId,
          name: product?.nameAr || product?.name || entry.label || `#${entry.productId}`,
          label: entry.label,
          reserved: entry.reserved,
          applied: entry.applied,
          stock,
          minStock: Number(product?.minStock ?? 0),
          shortage: Math.max(0, entry.reserved - stock),
          orders: entry.orders,
        };
      })
      .sort((a, b) => b.reserved - a.reserved);
    return json({
      items,
      summary: {
        materials: items.length,
        totalReserved: items.reduce((sum, item) => sum + item.reserved, 0),
        shortages: items.filter((item) => item.shortage > 0).length,
      },
    });
  }
  // ── Invoices (الفواتير): financial roll-up of graduation orders ──
  // Reuses the amounts already posted on each order (linked to sales invoices +
  // the unified accounting ledger via invoiceId / financialTransactionId).
  if (method === "GET" && resource === "invoices") {
    const activeWhere = sql`${graduationOrdersTable.archivedAt} is null and ${graduationOrdersTable.status} <> 'cancelled'`;
    const [totals, statusRows, rows] = await Promise.all([
      db
        .select({
          revenue: sql<number>`coalesce(sum(${graduationOrdersTable.totalAmount}::numeric),0)::float`,
          collected: sql<number>`coalesce(sum(${graduationOrdersTable.paidAmount}::numeric),0)::float`,
          outstanding: sql<number>`coalesce(sum(${graduationOrdersTable.remainingAmount}::numeric),0)::float`,
          count: sql<number>`count(*)::int`,
        })
        .from(graduationOrdersTable)
        .where(activeWhere),
      db
        .select({
          status: graduationOrdersTable.paymentStatus,
          count: sql<number>`count(*)::int`,
        })
        .from(graduationOrdersTable)
        .where(activeWhere)
        .groupBy(graduationOrdersTable.paymentStatus),
      db
        .select()
        .from(graduationOrdersTable)
        .where(activeWhere)
        .orderBy(desc(graduationOrdersTable.createdAt))
        .limit(200),
    ]);
    const total = totals[0] ?? { revenue: 0, collected: 0, outstanding: 0, count: 0 };
    return json({
      summary: {
        revenue: money(total.revenue),
        collected: money(total.collected),
        outstanding: money(total.outstanding),
        invoices: total.count,
        byStatus: Object.fromEntries(statusRows.map((row) => [row.status, row.count])),
      },
      items: rows.map((row) => ({
        id: row.id,
        orderNo: row.orderNo,
        customerName: row.customerName,
        invoiceId: row.invoiceId,
        total: money(row.totalAmount),
        paid: money(row.paidAmount),
        remaining: money(row.remainingAmount),
        paymentStatus: row.paymentStatus,
        paymentMethod: row.paymentMethod,
        createdAt: row.createdAt,
        trackingUrl: `/graduation/track/${row.qrToken}`,
      })),
    });
  }
  return null;
}
