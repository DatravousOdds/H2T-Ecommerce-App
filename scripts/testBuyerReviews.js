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
      deleted: { ...approved, buyerId: "b", createdAt: {toMillis: () => 20} }
    },
    userProfiles: { a: {username: "maya", profileImage: "https://example.com/a.jpg", email: "private"} }
  };
  const filters = [];
  const db = {
    collection(name) {
      return {
        where(...filter) { filters.push(filter); return this; },
        select() { return this; },
        async get() {
          assert.equal(name, "orders");
          return {docs: [...Object.keys(data.deliveryConfirmations), "missing"].map(id => ({
            id, data: () => ({buyerId: id === "deleted" ? "b" : "a"})
          }))};
        },
        doc(id) { return { id, data: () => data[name][id] }; }
      };
    },
    async getAll(...refs) {
      assert.ok(refs.pop().fieldMask);
      return refs.reverse();
    }
  };
  const reviews = await getProfileReviews(db, "seller");
  assert.deepEqual(filters, [["sellerId","==","seller"], ["deliveryConfirmationStatus","==","approved"]]);
  assert.deepEqual(reviews, [
    {username:"Buyer", profileImage:"", comment:"Great", rating:5, createdAt:20},
    {username:"maya", profileImage:"https://example.com/a.jpg", comment:"Great", rating:5, createdAt:10}
  ]);
  console.log("Buyer review service checks passed");
}
test();
