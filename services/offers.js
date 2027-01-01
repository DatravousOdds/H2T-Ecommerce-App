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

// Ties the offer to one payment at a time, so two open checkouts can't both
// use it. Returns false if the offer has been paid with or is no longer usable.
async function claimOffer(db, stripe, offerId, paymentId) {
  const ref = db.collection('offers').doc(offerId);
  const previous = (await ref.get()).data()?.checkoutPaymentId;
  if (previous) {
    let old = await stripe.paymentIntents.retrieve(previous);
    // The buyer reloaded or opened a second tab. Only the newest checkout stays payable.
    if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(old.status)) {
      old = await stripe.paymentIntents.cancel(previous);
    }
    if (old.status !== 'canceled') return false;
  }
  return db.runTransaction(async tx => {
    const offer = (await tx.get(ref)).data();
    // Another checkout may have claimed it while we were asking Stripe.
    if (offer?.status !== 'accepted' || offer.checkoutPaymentId !== previous) return false;
    tx.update(ref, { checkoutPaymentId: paymentId });
    return true;
  });
}

// The offer this payment used, or null. Reads only, so call it before the
// transaction's first write. A newer offer saved over the old one won't match.
async function paidOfferRef(db, tx, payment) {
  if (!payment.metadata.offer_id) return null;
  const ref = db.collection('offers').doc(payment.metadata.offer_id);
  const offer = (await tx.get(ref)).data();
  return offer?.checkoutPaymentId === payment.id ? ref : null;
}

module.exports = { OFFER_WINDOW_MS, agreedPrice, findAgreedPrice, claimOffer, paidOfferRef };
