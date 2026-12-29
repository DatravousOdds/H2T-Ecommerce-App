'use strict';

// How long a buyer has to pay after an offer is accepted.
const OFFER_WINDOW_MS = 24 * 60 * 60 * 1000;

// The agreed price if this buyer can pay it right now, otherwise null.
// Any doubt means null, so checkout falls back to the listing price.
function agreedPrice(offer, listing, { listingId, buyerId }, now = Date.now()) {
  if (offer?.status !== 'accepted') return null;
  if (offer.productId !== listingId || offer.buyerId !== buyerId || offer.sellerId !== listing.userId) return null;

  const acceptedAt = offer.respondedAt?.toMillis();
  if (!acceptedAt || now >= acceptedAt + OFFER_WINDOW_MS) return null;

  // Older offers could be saved with fractions of a cent.
  const price = Math.round(Number(offer.offerAmount) * 100) / 100;
  return Number.isFinite(price) && price > 0 ? price : null;
}

// Each buyer has one offer per listing, saved under this id by the offer route.
async function findAgreedPrice(db, listing, { listingId, buyerId }) {
  const offer = (await db.collection('offers').doc(`${listingId}_${buyerId}`).get()).data();
  return agreedPrice(offer, listing, { listingId, buyerId });
}

module.exports = { OFFER_WINDOW_MS, agreedPrice, findAgreedPrice };
