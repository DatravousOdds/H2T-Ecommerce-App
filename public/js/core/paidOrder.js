// Money taken and kept. Same rule as CAPTURED in services/adminStats.js:
// unpaid, awaiting-authentication, cancelled, refunded and Stripe test orders
// are not sales. Orders saved before livemode existed count as live.
const PAID_STATUSES = new Set(["processing", "shipped", "delivered"]);

export function isPaidOrder(order) {
  return PAID_STATUSES.has(order.fulfillmentStatus) && order.livemode !== false;
}

const toCents = (value) => Math.round((parseFloat(value) || 0) * 100);

// What the item sold for, in dollars. order.subtotal is the buyer's whole
// charge, so shipping, tax and the marketplace fee come back out. Hexxo funds
// the welcome credit, so it goes back in. Same steps as
// calculateSellerPayoutCents in server.js, before the seller's fee.
export function salePrice(order) {
  const item = order.item || {};
  const cents = toCents(order.subtotal) - toCents(order.shippingCost)
    - toCents(item.salesTax) - toCents(item.marketplaceFee) + (item.welcomeCents || 0);
  return Math.max(0, cents) / 100;
}

// When the money came in. An authenticated order is only charged once it
// passes review, so it counts from that day, same as services/adminStats.js.
// createdAt is Stripe's seconds; the oldest orders used a Firestore Timestamp.
export function saleDate(order) {
  const charged = order.authenticationDecidedAt?.toDate?.();
  if (charged) return charged;
  return typeof order.createdAt === "number"
    ? new Date(order.createdAt * 1000)
    : order.createdAt?.toDate?.() ?? new Date(NaN);
}
