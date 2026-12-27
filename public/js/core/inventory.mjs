// One listing represents one seller's size, color and condition.
export function stockCount(item) {
  if (item.quantity === undefined) return item.totalSales > 0 ? 0 : 1;
  return Number.isSafeInteger(item.quantity) && item.quantity >= 0 ? item.quantity : 0;
}

export function availableUnits(item) {
  const held = item.reservedQuantity === undefined ? 0 : item.reservedQuantity;
  return Number.isSafeInteger(held) && held >= 0 ? Math.max(0, stockCount(item) - held) : 0;
}

export function released(item, now = Date.now()) {
  if (item.listingType !== 'release') return true;
  const date = item.releaseDate?.toDate?.() ?? item.releaseDate;
  return date instanceof Date && date.getTime() <= now;
}

export function canPurchase(item, now = Date.now()) {
  return item?.status === 'active' && released(item, now) && availableUnits(item) > 0;
}
