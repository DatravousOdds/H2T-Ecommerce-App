// Self-check for the public reviews: node scripts/checkPublicReviews.js
// Anyone can call this, so it must leak nothing private and not reread the database each time.
const assert = require("node:assert/strict");
const { getProfileReviews, getPublicReviews } = require("../services/profileReviews");

let reads = 0;
let offline = false;
const snap = (id, data) => ({ id, data: () => data });
const tables = {
  deliveryConfirmations: {
    o1: { status: "approved", buyerId: "b1", rating: 5, comment: " Great ", publicNoticeShown: true, photoUrls: ["private"], createdAt: { toMillis: () => 1000 } },
    old: { status: "approved", buyerId: "b1", rating: 4, comment: "Before the notice", createdAt: { toMillis: () => 500 } },
    o2: { status: "submitted", buyerId: "b1", rating: 1, comment: "not approved" },
  },
  userProfiles: { b1: { username: "maya", profileImage: "https://img.test/maya.jpg", email: "private", shipping: "private" } },
};
const db = {
  collection: (name) => ({
    doc: (id) => ({ name, id }),
    where() { return this; },
    select() { return this; },
    async get() {
      reads += 1;
      if (offline) throw new Error("offline");
      return { empty: false, docs: [snap("o1", { buyerId: "b1" }), snap("o2", { buyerId: "b1" }), snap("old", { buyerId: "b1" })] };
    },
  }),
  getAll: async (...refs) => refs.slice(0, -1).map(({ name, id }) => snap(id, tables[name][id])),
};

(async () => {
  const [first] = await Promise.all([getPublicReviews(db, "s1"), getPublicReviews(db, "s1")]);
  assert.equal(reads, 1, "visitors share one read");
  assert.deepEqual(first, {
    reviews: [{ username: "maya", profileImage: "https://img.test/maya.jpg", rating: 5, comment: "Great", createdAt: 1000 },
      { username: "Buyer", profileImage: "", rating: 4, comment: "Before the notice", createdAt: 500 }],
    ratingCount: { 4: 1, 5: 1 },
  });
  const own = await getProfileReviews(db, "s1");
  assert.deepEqual(own.reviews.map((review) => review.username), ["maya", "maya"], "the seller's own account page still shows names");
  reads -= 1;

  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60 * 1000;
  await getPublicReviews(db, "s1");
  assert.equal(reads, 2, "refreshed after five minutes");
  Date.now = realNow;

  offline = true;
  await assert.rejects(getPublicReviews(db, "s2"));
  offline = false;
  assert.equal((await getPublicReviews(db, "s2")).reviews.length, 2, "a failure isn't remembered");
  console.log("public reviews checks passed");
})().catch((error) => { console.error(error); process.exitCode = 1; });
