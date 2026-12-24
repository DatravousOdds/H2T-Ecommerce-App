"use strict";

const { createHash, randomBytes } = require("node:crypto");

const digest = value => createHash("sha256").update(value).digest("hex");
const normalize = value => typeof value === "string" ? value.trim().toLowerCase() : "";
// Test and live Stripe environments share Firestore.
const scopedId = (live, id) => (live ? "live_" : "test_") + id;
const offerRef = (db, email, live) => db.collection("welcomeOffers").doc(scopedId(live, digest(email)));

async function newsletterContact(resend, email, preference) {
  const { data, error } = await resend.contacts.get({ email: encodeURIComponent(email) });
  if (error?.statusCode === 404 || error?.name === "not_found") {
    if (!preference) return false;
    const created = await resend.contacts.create({ email });
    if (created.error) throw created.error;
    return true;
  }
  if (error) throw error;
  if (typeof preference !== "boolean" || preference === !data.unsubscribed) return !data.unsubscribed;
  const updated = await resend.contacts.update({ id: data.id, unsubscribed: !preference });
  if (updated.error) throw updated.error;
  return preference;
}

function preferenceHandler(resend) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (req.token.email_verified !== true) {
      return res.status(403).json({ message: "Verify your email to manage your newsletter subscription." });
    }
    const email = normalize(req.token.email);
    const enabled = req.method === "POST" ? req.body?.enabled : undefined;
    if (!email || (req.method === "POST" && typeof enabled !== "boolean")) {
      return res.status(400).json({ message: "Check your account email and preference." });
    }
    try {
      return res.json({ enabled: await newsletterContact(resend, email, enabled) });
    } catch {
      return res.status(503).json({ message: "Newsletter settings unavailable. Please retry." });
    }
  };
}

function signupHandler(db, resend, live) {
  return async (req, res) => {
    const email = normalize(req.body?.email);
    if (email.length > 254 || !/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }
    const ref = offerRef(db, email, live);
    const limit = db.collection("welcomeRateLimits").doc(scopedId(live, digest(req.ip)));
    const now = Date.now();
    const code = randomBytes(8).toString("hex").toUpperCase();
    const codeHash = digest(code);
    try {
      const allowed = await db.runTransaction(async tx => {
        const prior = (await tx.get(ref)).data();
        const bucket = (await tx.get(limit)).data();
        const count = bucket?.until > now ? bucket.count : 0;
        if (count >= 10 || prior?.requestedAt > now - 60000) return false;
        tx.set(limit, { count: count + 1, until: count ? bucket.until : now + 3600000 });
        // Persist before delivery. Keep the last delivered code valid if a resend fails.
        tx.set(ref, { requestedAt: now, pendingCodeHash: codeHash }, { merge: true });
        return true;
      });
      if (!allowed) return res.status(429).json({ message: "Please wait before requesting another code." });

      // Resend Broadcasts uses the same contact list and manages opt-outs.
      // An anonymous form must never override an existing unsubscribe.
      await newsletterContact(resend, email, "signup");

      const result = await resend.emails.send({
        from: "Hexxo <noreply@hexxo.store>",
        to: email,
        subject: "Your 5% off Hexxo welcome code",
        text: "Your welcome code is " + code + ".\n\nSign in at https://www.hexxo.store with this email and enter your code at checkout after adding your shipping address. Save 5% on your first listing purchase. One use per account and email. Cannot be combined with another buyer discount."
      });
      if (result.error) throw result.error;
      // A late response must not overwrite a newer request. If this bookkeeping
      // fails, the already persisted pending hash still authorizes redemption.
      try {
        await db.runTransaction(async tx => {
          if ((await tx.get(ref)).data()?.pendingCodeHash === codeHash) {
            tx.set(ref, { codeHash, sentAt: now, pendingCodeHash: null }, { merge: true });
          }
        });
      } catch (error) {
        console.error("Welcome delivery status update failed", error.name);
      }
      return res.json({ success: true });
    } catch (error) {
      console.error("Welcome signup failed", error.name);
      return res.status(503).json({ message: "We couldn't send your code. Please try again in a minute." });
    }
  };
}

// Reserve before lowering the Stripe amount. A replacement can only become
// payable after Stripe has definitively canceled the previous checkout.
async function reserveWelcome(db, stripe, token, code, intentId, live) {
  const email = normalize(token.email);
  if (!email || typeof code !== "string" || !/^[a-f0-9]{16}$/i.test(code)) return false;
  const offer = offerRef(db, email, live);
  const buyer = db.collection("welcomeBuyers").doc(scopedId(live, token.uid));
  const codeHash = digest(code.toUpperCase());
  const matches = record => record?.codeHash === codeHash || record?.pendingCodeHash === codeHash;
  const prior = (await offer.get()).data();
  if (!matches(prior) || (prior.uid && prior.uid !== token.uid)) return false;
  const orders = db.collection("orders").where("buyerId", "==", token.uid).select("status", "fulfillmentStatus", "livemode");
  const previous = prior.intentId;
  if (previous && previous !== intentId) {
    const old = await stripe.paymentIntents.retrieve(previous);
    if (old.metadata.buyer_id !== token.uid) return false;
    if (["requires_payment_method", "requires_confirmation"].includes(old.status)) {
      const canceled = await stripe.paymentIntents.cancel(previous);
      if (canceled.status !== "canceled") return false;
    } else if (old.status !== "canceled") return false;
  }
  return db.runTransaction(async tx => {
    const current = (await tx.get(offer)).data();
    const owner = (await tx.get(buyer)).data();
    if (!matches(current) || current.intentId !== previous ||
        (owner && owner.offerId !== offer.id)) return false;
    const history = await tx.get(orders);
    if (history.docs.some(doc => {
      const order = doc.data();
      if ((order.livemode !== false) !== live) return false;
      return ["succeeded", "requires_capture", "processing"].includes(order.status) ||
        ["processing", "pending_authentication", "shipped", "delivered", "refunded"].includes(order.fulfillmentStatus);
    })) return false;
    tx.set(offer, { uid: token.uid, intentId }, { merge: true });
    tx.set(buyer, { offerId: offer.id, intentId });
    return true;
  });
}

module.exports = { signupHandler, preferenceHandler, reserveWelcome };
