const assert = require("node:assert/strict");
const { getProfileReviews } = require("../services/profileReviews");

async function test() {
  const approved = { status: "approved", buyerId: "a", rating: 5, comment: " Great ", photoUrls: ["private"], createdAt: {toMillis: () => 10} };
  const data = {
    deliveryConfirmations: {
      first: approved,
      blank: { ...approved, comment: " " },
      pending: { ...approved, status: "submitted" },
      wrong: { ...approved, buyerId: "different" },
      invalid: { ...approved, rating: 0 },
      malformed: { ...approved, buyerId: "bad/path" },
      deleted: { ...approved, buyerId: "b", createdAt: {toMillis: () => 20} }
    },
    userProfiles: { a: {username: "maya", profileImage: "https://example.com/a.jpg", email: "private"} }
  };
  const filters = [];
  const batches = [];
  const db = {
    collection(name) {
      return {
        where(...filter) { filters.push(filter); return this; },
        select() { return this; },
        async get() {
          assert.equal(name, "orders");
          return {docs: [...Object.keys(data.deliveryConfirmations), "missing"].map(id => ({
            id, data: () => ({buyerId: id === "wrong" ? "a" : data.deliveryConfirmations[id]?.buyerId})
          }))};
        },
        doc(id) { return { id, data: () => data[name][id] }; }
      };
    },
    async getAll(...refs) {
      assert.ok(refs.pop().fieldMask);
      batches.push(refs.length);
      return refs.reverse();
    }
  };
  const { reviews, ratingCount } = await getProfileReviews(db, "seller");
  assert.deepEqual(ratingCount, {5: 3});
  assert.deepEqual(filters, [["sellerId","==","seller"], ["deliveryConfirmationStatus","==","approved"]]);
  assert.deepEqual(reviews, [
    {username:"Buyer", profileImage:"", comment:"Great", rating:5, createdAt:20},
    {username:"maya", profileImage:"https://example.com/a.jpg", comment:"Great", rating:5, createdAt:10}
  ]);
  const original = data.deliveryConfirmations;
  data.deliveryConfirmations = {blank: {...approved, comment: null, rating: 4}};
  assert.deepEqual(await getProfileReviews(db, "seller"), {reviews: [], ratingCount: {4: 1}});
  data.deliveryConfirmations = original;
  // Include repeated buyers and a partial final batch. Results must still
  // be globally ordered even when getAll returns documents out of order.
  for (let i = 0; i < 1000; i++) {
    data.deliveryConfirmations["order" + i] = {
      ...approved, buyerId: "buyer" + (i % 450), createdAt: {toMillis: () => 100 + i}
    };
  }
  batches.length = 0;
  const large = await getProfileReviews(db, "seller");
  assert.equal(large.reviews.length, 1002);
  assert.equal(large.reviews[0].createdAt, 1099);
  assert.ok(batches.every(size => size > 0 && size <= 200), JSON.stringify(batches));
  assert.equal(batches.reduce((a, b) => a + b, 0), 1008 + 452);

  batches.length = 0;
  assert.equal(await getProfileReviews(db, "seller", () => batches.length > 0), null);
  assert.deepEqual(batches, [200], "A disconnected client should not start another batch");
  // A failed batch must not look like a complete, shorter history.
  batches.length = 0;
  const getAll = db.getAll;
  db.getAll = async (...refs) => {
    if (batches.length === 1) throw new Error("Batch unavailable");
    return getAll(...refs);
  };
  await assert.rejects(getProfileReviews(db, "seller"), /Batch unavailable/);
  db.getAll = getAll;
  assert.deepEqual(await getProfileReviews(db, "seller"), large);
  console.log("Buyer review service checks passed");
}
test();
