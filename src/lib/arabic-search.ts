/**
 * Arabic names are typed several ways for the same person: احمد / أحمد / إحمد, علي / على,
 * فاطمة / فاطمه, with or without tatweel or short vowels. Searches compare a folded form
 * of both sides so any spelling finds the saved name.
 *
 * Keep FOLD_FROM / FOLD_TO / DROP in sync with the SQL translate() that uses them.
 */
export const ARABIC_FOLD_FROM = "أإآٱىةؤئ";
export const ARABIC_FOLD_TO = "اااايهوي";
/** Tatweel and harakat: removed before comparing. */
export const ARABIC_DROP = "ـًٌٍَُِّْ";

const FOLD_MAP = new Map<string, string>([...ARABIC_FOLD_FROM].map((char, index) => [char, ARABIC_FOLD_TO[index]]));
const DROP_SET = new Set([...ARABIC_DROP]);

export function foldArabic(value: string | null | undefined): string {
  let out = "";
  for (const char of String(value ?? "").toLowerCase()) {
    if (DROP_SET.has(char)) continue;
    out += FOLD_MAP.get(char) ?? char;
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * The national part of an Iraqi phone a user typed (0770…, 964770…, +964 770…) so it can be
 * matched inside stored numbers (always 9647…). Empty when fewer than 3 digits were typed.
 */
export function phoneSearchCore(digits: string): string {
  const core = digits.replace(/^(?:00964|964|0)/, "");
  return core.length >= 3 ? core : "";
}
