/**
 * Cairo ships with the app (public/fonts/Cairo-Variable.ttf, also registered by next/font/local as
 * `--font-cairo`). Screens and print documents use this file, so the shop's local server never needs
 * the internet to show its own font.
 */
export const LOCAL_CAIRO_FONT_PATH = "/fonts/Cairo-Variable.ttf";

/**
 * An @font-face rule for the bundled Cairo file. Print documents are written into pop-ups, iframes
 * and blob pages, where a root-relative URL may not resolve, so the page origin is used when known.
 */
export function localCairoFontFace(family = "Cairo"): string {
  const origin = typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
    ? window.location.origin
    : "";
  return `@font-face{font-family:'${family}';src:url('${origin}${LOCAL_CAIRO_FONT_PATH}') format('truetype');font-weight:200 1000;font-style:normal;font-display:block}`;
}
