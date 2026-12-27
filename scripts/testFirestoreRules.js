"use strict";

const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { doc, setDoc, updateDoc, getDoc, deleteDoc, deleteField, increment, setLogLevel } = require("firebase/firestore");

const protectedValues = {
  stripeCustomerId: "cus_test",
  stripeConnectAccountId: "acct_test",
  connectOnboardingStatus: "complete",
  connectPayoutsEnabled: true,
  promoCode: "TEST",
  promoCodeValid: true,
  buyerDiscountRemaining: 3,
  sellerFeeWaiversRemaining: 1,
  freeAuthCheckAvailable: true,
  freeAuthCheckUsed: false
};

let env;
const profile = (ctx, uid) => doc(ctx.firestore(), "userProfiles", uid);
const client = (uid, target = uid) => profile(env.authenticatedContext(uid), target);

before(async () => {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8181", "Run npm run test:firestore");
  setLogLevel("silent");
  env = await initializeTestEnvironment({
    projectId: "demo-hexxo",
    firestore: { host: "127.0.0.1", port: 8181 }
  });
  await env.clearFirestore();
});
after(async () => env?.cleanup());

for (const [field, value] of Object.entries(protectedValues)) {
  test(field + " is server-managed throughout the profile lifecycle", async () => {
    const userId = "test-" + field;
    const ref = client(userId);
    await assertFails(setDoc(ref, { userId, [field]: value }));
    await assertSucceeds(setDoc(ref, { userId, bio: "Hello" }));
    await assertFails(setDoc(ref, { [field]: value }, { merge: true }));
    await env.withSecurityRulesDisabled(ctx => updateDoc(profile(ctx, userId), { [field]: value }));
    await assertFails(updateDoc(ref, { bio: "Changed", [field]: null }));
    await assertFails(updateDoc(ref, { [field]: deleteField() }));
    await assertFails(setDoc(ref, { userId }));
    await assertSucceeds(updateDoc(ref, { bio: "Updated", "shipping.phoneNumber": "5550100" }));
    assert.equal((await getDoc(ref)).data()[field], value);
  });
}

test("profile ownership stays bound to the signed-in user", async () => {
  await assertFails(setDoc(client("alice", "bob"), { userId: "alice" }));
  await assertFails(setDoc(client("alice"), { userId: "bob" }));
  const ref = client("alice");
  await setDoc(ref, { userId: "alice" });
  await assertFails(updateDoc(ref, { userId: "bob" }));
  await assertFails(deleteDoc(ref));
  await assertFails(updateDoc(client("bob", "alice"), { bio: "Changed" }));
  await assertFails(updateDoc(profile(env.unauthenticatedContext(), "alice"), { promoCodeValid: true }));
});

test("follower updates cannot include benefit changes", async () => {
  await setDoc(client("seller"), { userId: "seller", stats: { followers: 0 } });
  const ref = client("follower", "seller");
  await assertSucceeds(updateDoc(ref, { "stats.followers": increment(1) }));
  await assertFails(updateDoc(ref, { "stats.followers": increment(1), promoCodeValid: true }));
  await assertSucceeds(updateDoc(ref, { "stats.followers": increment(-1) }));
});

test("clients cannot increase discount balances or write seller promotions", async () => {
  const ref = client("buyer");
  await setDoc(ref, { userId: "buyer" });
  await assertFails(updateDoc(ref, { buyerDiscountRemaining: increment(1) }));
  await assertFails(setDoc(doc(ref.firestore, "sellerPromos", "buyer"), { remainingCents: 100 }));
});

test("a client cannot redirect payouts, re-enable credits or clear a funded profile", async () => {
  const userId = "funded";
  await env.withSecurityRulesDisabled(ctx => setDoc(profile(ctx, userId), {
    userId, stripeConnectAccountId: "acct_original", freeAuthCheckUsed: true, buyerDiscountRemaining: 0
  }));
  const ref = client(userId);
  await assertFails(updateDoc(ref, { stripeConnectAccountId: "acct_other" }));
  await assertFails(updateDoc(ref, { freeAuthCheckUsed: false }));
  await assertFails(updateDoc(ref, { buyerDiscountRemaining: increment(1) }));
  await assertFails(deleteDoc(ref));
  await assertFails(getDoc(client("other", userId)));
  await assertSucceeds(updateDoc(ref, { notificationPreferences: { orders: true } }));
});
