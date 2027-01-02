'use strict';
const { stockCount, canPurchase } = require('../public/js/core/inventory.mjs');

// Keep authorized payments reserved until capture or cancellation. Expiry
// applies only to abandoned payment forms, never to an authorization.
const HOLD_MS = 15 * 60 * 1000;
const holds = db => db.collection('inventoryHolds');

async function reserve(db, intent, expectedPrice, now = Date.now()) {
  const { listing_id, seller_id, buyer_id = null } = intent.metadata;
  const ref = db.collection('listings').doc(listing_id);
  return db.runTransaction(async tx => {
    const item = (await tx.get(ref)).data();
    if (!canPurchase(item, now) || item.userId !== seller_id || item.listingPrice !== expectedPrice) return false;
    tx.create(holds(db).doc(intent.id), {
      listingId: listing_id, sellerId: seller_id, buyerId: buyer_id, live: intent.livemode,
      expiresAt: new Date(now + HOLD_MS)
    });
    tx.update(ref, { quantity: stockCount(item), reservedQuantity: (item.reservedQuantity || 0) + 1 });
    return true;
  });
}

// Called inside the same transaction as the paid order transition.
// A deleted hold cannot be used again by a retried webhook.
async function settle(db, tx, intent) {
  const hold = holds(db).doc(intent.id);
  const reservation = (await tx.get(hold)).data();
  if (!reservation) return false;
  const { listingId, sellerId } = reservation;
  if (listingId !== intent.metadata.listing_id || sellerId !== intent.metadata.seller_id ||
      reservation.live !== intent.livemode) throw Error('Inventory reservation mismatch');
  const ref = db.collection('listings').doc(listingId);
  const item = (await tx.get(ref)).data();
  if (!item || item.userId !== sellerId || !Number.isSafeInteger(item.reservedQuantity) ||
      item.reservedQuantity < 1 || !Number.isSafeInteger(item.quantity) || item.quantity < item.reservedQuantity) {
    throw Error('Invalid reserved inventory');
  }
  const change = { reservedQuantity: item.reservedQuantity - 1 };
  if (intent.status === 'succeeded') {
    change.quantity = item.quantity - 1;
    change.totalSales = (item.totalSales || 0) + 1;
  } else if (intent.status !== 'canceled') throw Error('Payment is not final');
  tx.update(ref, change);
  tx.delete(hold);
  return true;
}

async function release(db, intent) {
  if (intent.status !== 'canceled') throw Error('Payment can still complete');
  return db.runTransaction(tx => settle(db, tx, intent));
}

async function expire(db, stripe, id) {
  let intent = await stripe.paymentIntents.retrieve(id);
  if (['requires_payment_method', 'requires_confirmation', 'requires_action'].includes(intent.status)) {
    // Stripe may reject cancellation if payment raced us. Never free stock
    // on an ambiguous result. The next sweep will check again.
    intent = await stripe.paymentIntents.cancel(id, { cancellation_reason: 'abandoned' });
  }
  if (intent.status === 'canceled') return release(db, intent);
  // Don't keep polling a captured or authorized card every minute.
  await holds(db).doc(id).update({expiresAt: new Date(Date.now() + 3600000)});
}

// Frees the unit this buyer's own earlier checkout is holding, so refreshing
// the page doesn't tell them their item is gone. The old payment is cancelled
// first, so two open tabs can't both pay. A paid or approved one keeps its unit.
async function releaseOwn(db, stripe, listingId, buyerId, live) {
  const found = await holds(db).where('listingId', '==', listingId).get();
  for (const doc of found.docs) {
    if (doc.get('buyerId') !== buyerId || doc.get('live') !== live) continue;
    try { await expire(db, stripe, doc.id); }
    catch (error) { console.error('Own hold not released', doc.id, error.message); }
  }
}

// The buyer left checkout. Names one payment, so a late message can't cancel
// the newer checkout that a refresh has already opened.
async function releaseCheckout(db, stripe, paymentId, buyerId, live) {
  const hold = (await holds(db).doc(paymentId).get()).data();
  if (!hold || hold.buyerId !== buyerId || hold.live !== live) return;
  await expire(db, stripe, paymentId);
}

function schedule(db, stripe, live) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const expired = await holds(db).where('expiresAt', '<=', new Date()).get();
      for (const doc of expired.docs) {
        if (doc.get('live') !== live) continue;
        try { await expire(db, stripe, doc.id); }
        catch (error) { console.error('Inventory hold check failed', doc.id, error.message); }
      }
    } catch (error) { console.error('Inventory sweep failed', error.message); }
    finally { running = false; }
  }, 60000);
  timer.unref();
}
module.exports = { reserve, settle, release, releaseOwn, releaseCheckout, schedule, expire };
