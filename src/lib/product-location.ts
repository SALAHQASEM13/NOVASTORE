export type LocationAwareProduct = {
  stockCountryCode: string | null;
  stockLocationVerified: boolean;
  shippingCountryCodes: string[];
  shippingVerified: boolean;
};

export function productLocationRank(product: LocationAwareProduct, buyerCountryCode: string | null) {
  if (!buyerCountryCode) return product.stockLocationVerified ? 1 : 2;
  if (product.stockLocationVerified && product.stockCountryCode === buyerCountryCode) return 0;
  if (product.shippingVerified && product.shippingCountryCodes.includes(buyerCountryCode)) return 1;
  return product.stockLocationVerified ? 2 : 3;
}

export function productShippingLabel(product: LocationAwareProduct, buyerCountryCode: string | null) {
  if (!product.stockLocationVerified || !product.stockCountryCode) return "موقع المخزون غير موثق";
  if (!buyerCountryCode) return "حدد بلدك لمعرفة نوع الشحن";
  if (product.stockCountryCode === buyerCountryCode) return "مخزون محلي";
  if (product.shippingVerified && product.shippingCountryCodes.includes(buyerCountryCode)) {
    return "يشحن إلى بلدك";
  }
  return "شحن دولي";
}

export function prioritizeProducts<T extends LocationAwareProduct>(
  products: T[],
  buyerCountryCode: string | null,
  prioritizeLocal: boolean,
) {
  if (!prioritizeLocal || !buyerCountryCode) return products;
  return products
    .map((product, index) => ({ product, index, rank: productLocationRank(product, buyerCountryCode) }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ product }) => product);
}
