import { unstable_cache } from "next/cache";
import { db, settingsTable } from "@workspace/db";
import { DEFAULT_APPEARANCE_SETTINGS, normalizeAppearanceSettings } from "@/lib/appearance";
import { findActiveSeason, normalizeSeasonalThemes } from "@/lib/seasonal-themes";
import { normalizeReceiptBrand } from "@/lib/receipt-brand";
import { HISTORICAL_SUPABASE_PUBLIC_PREFIX } from "@/server/storage/historical-media";

export const PUBLIC_SETTINGS_TAG = "ajn-public-settings";
export const PUBLIC_SETTINGS_REVALIDATE_SECONDS = 300;

export const DEFAULT_SITE_SETTINGS: Record<string, any> = {
  siteName: "مجموعة علي جان",
  logoUrl: "",
  logoMetadata: {},
  phones: ["07701234567"],
  social: { instagram: "", facebook: "", whatsapp: "", tiktok: "" },
  paymentQr: "",
  packagingFee: 2000,
  deliveryFee: 5000,
  deliveryTime: "1-3 أيام",
  address: "طوزخورماتو، العراق",
  city: "طوزخورماتو",
  mapUrl: "",
  website: "",
  email: "",
  imageSettings: {
    productMaxSize: 1600,
    serviceMaxSize: 1600,
    galleryMaxSize: 1800,
    logoMaxSize: 600,
    quality: 0.82,
    cropRatio: "free",
    compression: true,
    watermark: false,
  },
  appearanceSettings: DEFAULT_APPEARANCE_SETTINGS,
  seasonalEnabled: false,
  seasonalThemes: [],
};

export function cleanPublicUrl(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("data:image/")) return raw;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return raw.startsWith("/") && !raw.startsWith("//") ? raw : "";
  }
}

export async function loadSiteSettings(): Promise<Record<string, any>> {
  const rows = await db.query.settingsTable.findMany();
  const result: Record<string, any> = {
    ...DEFAULT_SITE_SETTINGS,
    social: { ...DEFAULT_SITE_SETTINGS.social },
    appearanceSettings: { ...DEFAULT_APPEARANCE_SETTINGS },
  };
  for (const row of rows) result[row.key] = row.value;
  result.social = { ...DEFAULT_SITE_SETTINGS.social, ...(result.social ?? {}) };
  result.appearanceSettings = normalizeAppearanceSettings(result.appearanceSettings);
  result.seasonalEnabled = result.seasonalEnabled === true;
  result.seasonalThemes = normalizeSeasonalThemes(result.seasonalThemes);
  result.phones = Array.isArray(result.phones)
    ? result.phones
    : [String(result.phone ?? "")].filter(Boolean);
  return result;
}

function servesArchivedCloudMedia(url: string): boolean {
  return process.env.AJN_RUNTIME_MODE === "local" && process.env.AJN_HISTORICAL_ARCHIVE_ENABLED === "true" &&
    url.startsWith(HISTORICAL_SUPABASE_PUBLIC_PREFIX);
}

export function publicSettingsPayload(settings: Record<string, any>) {
  const phone = String(settings.phones?.[0] ?? settings.phone ?? "").trim();
  const social = settings.social && typeof settings.social === "object" ? settings.social : {};
  const logoUrl = cleanPublicUrl(settings.logoUrl ?? settings.logo_url ?? "");

  // الثيم الموسمي: إذا كان مفعّلاً ويوجد موسم نشط اليوم، يُطبَّق ثيمه مكان الأساسي تلقائياً
  const baseAppearance = normalizeAppearanceSettings(settings.appearanceSettings);
  const activeSeason = settings.seasonalEnabled === true
    ? findActiveSeason(normalizeSeasonalThemes(settings.seasonalThemes))
    : null;
  const effectiveAppearance = activeSeason ? activeSeason.colors : baseAppearance;
  return {
    site_name: String(settings.siteName ?? DEFAULT_SITE_SETTINGS.siteName),
    phone,
    whatsapp: String(social.whatsapp || settings.whatsapp || phone || ""),
    address: String(settings.address ?? ""),
    city: String(settings.city ?? ""),
    map_url: cleanPublicUrl(settings.mapUrl ?? settings.map_url ?? ""),
    website: cleanPublicUrl(settings.website ?? settings.websiteUrl ?? ""),
    email: String(settings.email ?? settings.contactEmail ?? "").trim(),
    social_links: {
      instagram: cleanPublicUrl(social.instagram),
      facebook: cleanPublicUrl(social.facebook),
      whatsapp: String(social.whatsapp || ""),
      tiktok: cleanPublicUrl(social.tiktok),
    },
    // A data: logo, or (on the shop's local server) a logo still pointing at the retired cloud bucket,
    // is served by the app's own media route, which reads the local archive copy.
    logo_url: logoUrl.startsWith("data:image/") || servesArchivedCloudMedia(logoUrl) ? "/api/media/settings/logo" : logoUrl,
    logo_metadata: settings.logoMetadata && typeof settings.logoMetadata === "object" ? settings.logoMetadata : {},
    image_settings: {
      ...DEFAULT_SITE_SETTINGS.imageSettings,
      ...((settings.imageSettings && typeof settings.imageSettings === "object") ? settings.imageSettings : {}),
    },
    appearance_settings: effectiveAppearance,
    receipt_brand: normalizeReceiptBrand(settings.receiptBrand),
  };
}

export async function loadPublicSettings(
  loader: () => Promise<Record<string, any>> = loadSiteSettings,
) {
  // An empty settings table is legitimate because loadSiteSettings merges the
  // defaults. Database/query failures must propagate to the AJN API boundary;
  // returning defaults here would make an outage look healthy.
  return publicSettingsPayload(await loader());
}

export const getCachedPublicSettings = unstable_cache(
  loadPublicSettings,
  ["ajn-public-settings-v2"],
  {
    revalidate: PUBLIC_SETTINGS_REVALIDATE_SECONDS,
    tags: [PUBLIC_SETTINGS_TAG],
  },
);
