type BookingProductName = {
  productId: number;
  variantId: number | null;
  productName: string;
  variantLabel: string | null;
};

export function bookingStockShortageMessage(payload: unknown, products: BookingProductName[]) {
  if (!payload || typeof payload !== "object" || !("shortages" in payload) || !Array.isArray(payload.shortages)) return;

  const messages: string[] = [];
  for (const shortage of payload.shortages) {
    if (!shortage || typeof shortage.productId !== "number" || !Number.isFinite(shortage.requested) || !Number.isFinite(shortage.available)) continue;

    const line = products.find((product) => product.productId === shortage.productId && product.variantId === (shortage.variantId ?? null));
    const sameProduct = line ?? products.find((product) => product.productId === shortage.productId);
    const reportedName = typeof shortage.name === "string" ? shortage.name.trim() : "";
    const name = sameProduct?.productName.trim() || (!shortage.variantId && reportedName) || `المنتج #${shortage.productId}`;
    const variant = line?.variantLabel || (shortage.variantId ? reportedName : "");
    messages.push(`«${name}»${variant ? ` (${variant})` : ""} — المطلوب ${shortage.requested}، المتاح ${shortage.available}`);
  }
  return messages.length ? messages.join("\n") : undefined;
}
