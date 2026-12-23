// Delivery confirmations share the order ID. Only read the fields used by the
// seller's review list, never the delivery photos or private profile details.
async function getProfileReviews(db, sellerId) {
  const orders = await db.collection("orders")
    .where("sellerId", "==", sellerId)
    .where("deliveryConfirmationStatus", "==", "approved")
    .select("buyerId").get();
  if (orders.empty) return [];

  const buyers = new Map(orders.docs.map(order => [order.id, order.data().buyerId]));
  const confirmations = await db.getAll(
    ...orders.docs.map(order => db.collection("deliveryConfirmations").doc(order.id)),
    { fieldMask: ["status", "buyerId", "comment", "rating", "createdAt"] }
  );

  const written = confirmations.map(snapshot => {
    const review = snapshot.data();
    if (review?.status !== "approved" || !review.buyerId || review.buyerId !== buyers.get(snapshot.id)) return null;
    if (!Number.isInteger(review.rating) || review.rating < 1 || review.rating > 5) return null;
    if (typeof review.comment !== "string" || !review.comment.trim()) return null;
    return review;
  }).filter(Boolean);
  if (!written.length) return [];

  const ids = new Set(written.map(review => review.buyerId));
  const profiles = await db.getAll(
    ...Array.from(ids, id => db.collection("userProfiles").doc(id)),
    { fieldMask: ["username", "profileImage"] }
  );
  const authors = new Map(profiles.map(profile => [profile.id, profile.data()]));
  return written.map(review => {
    const author = authors.get(review.buyerId);
    return {
      username: typeof author?.username === "string" && author.username.trim() || "Buyer",
      profileImage: typeof author?.profileImage === "string" ? author.profileImage.trim() : "",
      rating: review.rating,
      comment: review.comment.trim(),
      createdAt: review.createdAt?.toMillis?.() ?? null
    };
  }).sort((a, b) => b.createdAt - a.createdAt);
}

module.exports = { getProfileReviews };
