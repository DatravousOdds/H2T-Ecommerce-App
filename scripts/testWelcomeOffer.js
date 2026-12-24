"use strict";

const assert = require("node:assert/strict");
const { signupHandler, preferenceHandler, reserveWelcome } = require("../services/welcomeOffer");

const records = new Map();
const history = [];
const db = {
  collection(name) {
    return {
      doc(id) {
        const key = name + "/" + id;
        return {
          id,
          get: async () => ({ data: () => records.get(key) }),
          set(value) { records.set(key, { ...records.get(key), ...value }); }
        };
      },
      where: () => ({ select: () => ({ get: () => ({ docs: history }) }) })
    };
  },
  runTransaction: fn => fn({ get: ref => ref.get(), set: (ref, value) => ref.set(value) })
};

const email = "test+buyer@example.com";
const token = { uid: "buyer", email, email_verified: true };
let sent, contact;
const resend = {
  contacts: {
    get: async () => contact ? { data: contact } : { error: { statusCode: 404 } },
    create: async data => (contact = { ...data, id: "contact" }),
    update: async data => Object.assign(contact, data)
  },
  emails: { send: async data => (sent = data) }
};
const signup = signupHandler(db, resend, true);
async function request(email, handler = signup) {
  const res = { statusCode: 200, status(n) { this.statusCode = n; return this; }, json() {} };
  await handler({ ip: "127.0.0.1", body: { email } }, res);
  return res.statusCode;
}

(async () => {
  assert.equal(await request("bad"), 400);
  assert.equal(await request("  TEST+buyer@example.com "), 200);
  assert.equal(sent.to, email);
  assert.equal(contact.email, email);
  assert.equal(await request(email), 429);
  let lookups = 0;
  const guarded = preferenceHandler({ contacts: { get() { lookups++; } } });
  for (const method of ["GET", "POST"]) {
    const res = { set() {}, status(n) { this.code = n; return this; }, json() {} };
    await guarded({ method, token: { ...token, email_verified: false }, body: { enabled: true } }, res);
    assert.equal(res.code, 403);
  }
  assert.equal(lookups, 0);
  const preferences = preferenceHandler(resend);
  const response = { set() {}, json: data => data };
  for (const enabled of [false, true]) {
    const result = await preferences({ method: "POST", token, body: { enabled } }, response);
    assert.equal(result.enabled, enabled);
    assert.equal(contact.unsubscribed, !enabled);
  }
  const code = sent.text.match(/[A-F0-9]{16}/)[0];
  const intent = { metadata: { buyer_id: token.uid }, status: "requires_payment_method" };
  const stripe = { paymentIntents: {
    retrieve: async () => intent,
    cancel: async () => ({ status: intent.status = "canceled" })
  } };
  const claim = (id, value = code, user = token) => reserveWelcome(db, stripe, user, value, id, true);
  assert.equal(await claim("a", "0000000000000000"), false);
  assert.equal(await claim("a", code, { ...token, email: "other@example.com" }), false);
  history.push({ data: () => ({ status: "succeeded" }) });
  assert.equal(await claim("a"), false);
  history.pop();
  assert.equal(await request(email, signupHandler(db, resend, false)), 200);
  const testCode = sent.text.match(/[A-F0-9]{16}/)[0];
  const testClaim = value => reserveWelcome(db, stripe, token, value, "test-intent", false);
  assert.equal(await testClaim(code), false);
  assert.equal(await claim("a", testCode), false);
  history.push({ data: () => ({ status: "succeeded", livemode: true }) });
  assert.equal(await testClaim(testCode), true);
  history.pop();
  history.push({ data: () => ({ status: "succeeded", livemode: false }) });
  assert.equal(await testClaim(testCode), false);
  assert.equal(await claim("a", code.toLowerCase()), true);
  assert.equal(intent.status, "requires_payment_method");
  history.pop();
  assert.equal(await claim("b", code, { ...token, uid: "other" }), false);
  assert.equal(await claim("b"), true);
  assert.equal(intent.status, "canceled");
  for (intent.status of ["requires_capture", "processing", "succeeded"]) {
    assert.equal(await claim("c"), false);
  }
  // Simulate losing the status write after Resend has accepted a real code.
  const run = db.runTransaction;
  const retry = { uid: "retry", email: "retry@example.com" };
  let delivered;
  resend.emails.send = async message => {
    delivered = message.text.match(/[A-F0-9]{16}/)[0];
    db.runTransaction = async () => { throw new Error("status unavailable"); };
    return {};
  };
  assert.equal(await request(retry.email), 200);
  db.runTransaction = run;
  assert.equal(await claim("retry", delivered, retry), true);

  const original = [...records.entries()].find(([key, doc]) => key.startsWith("welcomeOffers/live_") && doc.uid === token.uid)[1];
  original.requestedAt -= 61000;
  resend.emails.send = async () => ({ error: { name: "simulated_failure" } });
  assert.equal(await request(email), 503);
  assert.equal(await claim("b"), true);
  console.log("Welcome signup, delivery failure and redemption checks passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
