"use strict";

// Self-check for POST /send/update (server.js) and templateBuilder:
//   node scripts/checkWelcomeRoute.js
// Runs the route's own code against stand-ins. Nothing here sends email or
// touches Firebase.

const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { templateBuilder } = require("../services/emailTemplates");
const { validUsername } = require("../services/usernames");

// Only the table's own templates count
for (const name of ["constructor", "toString", "__proto__"]) assert.equal(templateBuilder(name), null, name);
assert.match(templateBuilder("ACCOUNT_CREATED", { firstName: "sam" }).subject, /sam/);

const source = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
const start = source.indexOf("app.post('/send/update'");
const end = source.indexOf("\n// Admin-only notification types", start);
assert.ok(start >= 0 && end > start, "server.js no longer has the /send/update route where this check expects it");

(async () => {
  const records = new Map();
  let queue = Promise.resolve();
  const db = {
    collection: (name) => ({ doc: (id) => ({ key: `${name}/${id}` }) }),
    // One at a time, as Firestore makes two transactions on the same document behave
    runTransaction(work) {
      const run = queue.then(() => work({
        get: async (ref) => ({ exists: records.has(ref.key) }),
        set: (ref, value) => records.set(ref.key, value),
      }));
      queue = run.catch(() => {});
      return run;
    },
  };
  const users = { u1: { displayName: "sam" }, u2: { displayName: "sam" }, spaced: { displayName: "Sam Smith" }, bounced: { displayName: "sam" } };
  const sent = [];
  const told = [];
  const granted = [];
  const logged = [];
  let handler;
  const app = { post: (route, gate, fn) => { assert.equal(gate, "verifyAuth", "signed-in users only"); handler = fn; } };
  new Function("app", "verifyAuth", "db", "admin", "templateBuilder", "validUsername", "resendClient", "sendAdminNotification", "grantFreeAuthCheckIfEligible", "process", "console", source.slice(start, end))(
    app, "verifyAuth", db,
    {
      auth: () => ({ getUser: async (uid) => {
        if (!users[uid]) throw new Error("no such account");
        return { email: `${uid}@example.test`, ...users[uid] };
      } }),
      firestore: { FieldValue: { serverTimestamp: () => "now" } },
    },
    templateBuilder,
    validUsername,
    { emails: { send: async (message) => {
      sent.push(message);
      return message.to === "bounced@example.test" ? { data: null, error: { name: "validation_error" } } : { data: { id: "e1" }, error: null };
    } } },
    (type, data) => told.push([type, data.email]),
    async (uid) => { granted.push(uid); },
    { env: { ADMIN_EMAIL: "owner@example.test" } },
    { error: (...args) => logged.push(args.map(String).join(" ")) },
  );
  const call = async (body, uid = "u1") => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    await handler({ body, token: { uid } }, res);
    return res;
  };

  // Only the welcome email
  for (const notificationType of ["constructor", "toString", "PASSWORD_RESET", "SHIPPING_UPDATE", undefined]) {
    assert.equal((await call({ notificationType })).code, 400, String(notificationType));
  }
  assert.deepEqual([sent.length, granted.length], [0, 0], "nothing happens for another type");

  // The account's own address and username, whatever the request says
  let res = await call({ notificationType: "ACCOUNT_CREATED", metadata: { firstName: "someone-else" } });
  assert.deepEqual([res.code, sent.length, sent[0].to, sent[0].replyTo, sent[0].subject], [200, 1, "u1@example.test", "owner@example.test", "Welcome to Hexxo, sam"]);
  await call({ notificationType: "ACCOUNT_CREATED" }, "spaced");
  assert.equal(sent.at(-1).subject, "Welcome to Hexxo, glad you made it", "a name that isn't a valid username gets the plain greeting");

  // Once per account, even when asked twice at the same moment; the free check is still offered each time (it grants once)
  assert.deepEqual((await call({ notificationType: "ACCOUNT_CREATED" })).body, { success: true }, "a repeat is answered as done");
  await Promise.all([call({ notificationType: "ACCOUNT_CREATED" }, "u2"), call({ notificationType: "ACCOUNT_CREATED" }, "u2")]);
  assert.deepEqual(sent.map((message) => message.to), ["u1@example.test", "spaced@example.test", "u2@example.test"]);
  assert.deepEqual(told.map(([, email]) => email), ["u1@example.test", "spaced@example.test", "u2@example.test"], "the owner hears of each signup once");
  assert.equal(granted.filter((uid) => uid === "u1").length, 2);

  // The account can't be read: nothing is recorded, so a later try still sends
  assert.equal((await call({ notificationType: "ACCOUNT_CREATED" }, "late")).code, 500);
  users.late = { displayName: "late" };
  await call({ notificationType: "ACCOUNT_CREATED" }, "late");
  assert.equal(sent.at(-1).to, "late@example.test");

  // Resend turns the email down: logged, and the signup still counts
  res = await call({ notificationType: "ACCOUNT_CREATED" }, "bounced");
  assert.deepEqual([res.code, told.at(-1)[1], granted.at(-1)], [200, "bounced@example.test", "bounced"]);
  assert.ok(logged.some((line) => line.includes("Welcome email to bounced was not sent")));

  console.log("welcome route self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
