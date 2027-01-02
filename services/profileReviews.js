// Bound the number of document references and snapshots held per getAll RPC.
// Keep batches sequential so disconnected clients don't start more reads.
const BATCH_SIZE = 200;

async function* readBatches(db, collection, ids, fieldMask, disconnected) {
  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    if (disconnected()) return;
    const refs = ids.slice(start, start + BATCH_SIZE).map(id => collection.doc(id));
    yield* await db.getAll(...refs, { fieldMask });
  }
}

// Delivery confirmations share the order ID. Only read the fields used by the
// seller's review list, never the delivery photos or private profile details.
// With `isPublic`, buyers who were never told reviews are public stay unnamed.
async function getProfileReviews(db, sellerId, disconnected = () => false, isPublic = false) {
  const orders = await db.collection("orders")
    .where("sellerId", "==", sellerId)
    .where("deliveryConfirmationStatus", "==", "approved")
    .select("buyerId").get();
  if (disconnected()) return null;
  const ratingCount = {};
  if (orders.empty) return { reviews: [], ratingCount };

  const buyers = new Map(orders.docs.map(order => [order.id, order.data().buyerId]));
  const confirmations = readBatches(db, db.collection("deliveryConfirmations"), [...buyers.keys()],
    ["status", "buyerId", "comment", "rating", "createdAt", "publicNoticeShown"], disconnected);

  const written = [];
  for await (const snapshot of confirmations) {
    const review = snapshot.data();
    if (review?.status !== "approved" || review.buyerId !== buyers.get(snapshot.id)) continue;
    if (typeof review.buyerId !== "string" || !review.buyerId || review.buyerId.includes("/")) continue;
    if (!Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) continue;
    ratingCount[review.rating] = (ratingCount[review.rating] || 0) + 1;
    if (typeof review.comment !== "string" || !review.comment.trim()) continue;
    written.push(review);
  }
  if (disconnected()) return null;
  if (!written.length) return { reviews: [], ratingCount };

  const ids = new Set(written.map(review => review.buyerId));
  const profiles = readBatches(db, db.collection("userProfiles"), [...ids],
    ["username", "profileImage"], disconnected);
  const authors = new Map();
  for await (const profile of profiles) authors.set(profile.id, profile.data());
  if (disconnected()) return null;
  const reviews = written.map(review => {
    const author = isPublic && review.publicNoticeShown !== true ? null : authors.get(review.buyerId);
    return {
      username: typeof author?.username === "string" && author.username.trim() || "Buyer",
      profileImage: typeof author?.profileImage === "string" ? author.profileImage.trim() : "",
      rating: review.rating,
      comment: review.comment.trim(),
      createdAt: review.createdAt?.toMillis?.() ?? null
    };
  }).sort((a, b) => b.createdAt - a.createdAt);
  return { reviews, ratingCount };
}

// The public seller page needs no sign-in, so repeat visits reuse one result
// instead of reading every order again.
// shortcut: kept in this server's memory and sent in one piece; page through them if a seller ever has thousands.
const PUBLIC_CACHE_MS = 5 * 60 * 1000;
const PUBLIC_CACHE_SELLERS = 500;
const publicCache = new Map();

function getPublicReviews(db, sellerId) {
  const cached = publicCache.get(sellerId);
  if (cached && cached.expires > Date.now()) return cached.result;

  const entry = { result: getProfileReviews(db, sellerId, undefined, true), expires: Date.now() + PUBLIC_CACHE_MS };
  publicCache.delete(sellerId);
  publicCache.set(sellerId, entry);
  if (publicCache.size > PUBLIC_CACHE_SELLERS) publicCache.delete(publicCache.keys().next().value);
  // A failed read must not be remembered.
  entry.result.catch(() => {
    if (publicCache.get(sellerId) === entry) publicCache.delete(sellerId);
  });
  return entry.result;
}

module.exports = { getProfileReviews, getPublicReviews };
