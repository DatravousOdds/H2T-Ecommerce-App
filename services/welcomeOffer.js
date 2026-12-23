"use strict";

const { createHash, randomBytes } = require("node:crypto");

const digest = value => createHash("sha256").update(value).digest("hex");
const normalize = value => typeof value === "string" ? value.trim().toLowerCase() : "";
const offerRef = (db, email) => db.collection("welcomeOffers").doc(digest(email));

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

function signupHandler(db, resend) {
  return async (req, res) => {
    const email = normalize(req.body?.email);
    if (email.length > 254 || !/^[a-z0-9_+.-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) {
      return res.status(400).json({ message: "Enter a valid email address." });
    }
    const ref = offerRef(db, email);
    const limit = db.collection("welcomeRateLimits").doc(digest(req.ip));
    const now = Date.now();
    try {
      const allowed = await db.runTransaction(async tx => {
        const prior = (await tx.get(ref)).data();
        const bucket = (await tx.get(limit)).data();
        const count = bucket?.until > now ? bucket.count : 0;
        if (count >= 10 || prior?.requestedAt > now - 60000) return false;
        tx.set(limit, { count: count + 1, until: count ? bucket.until : now + 3600000 });
        tx.set(ref, { requestedAt: now }, { merge: true });
        return true;
      });
      if (!allowed) return res.status(429).json({ message: "Please wait before requesting another code." });

      // Resend Broadcasts uses the same contact list and manages opt-outs.
      // An anonymous form must never override an existing unsubscribe.
      await newsletterContact(resend, email, "signup");

      const code = randomBytes(8).toString("hex").toUpperCase();
      const result = await resend.emails.send({
        from: "Hexxo <noreply@hexxo.store>",
        to: email,
        subject: "Your 5% off Hexxo welcome code",
        text: "Your welcome code is " + code + ".\n\nSign in at https://www.hexxo.store with this email and enter your code at checkout after adding your shipping address. Save 5% on your first listing purchase. One use per account and email. Cannot be combined with another buyer discount."
      });
      if (result.error) throw result.error;
      await ref.set({ codeHash: digest(code), sentAt: now }, { merge: true });
      return res.json({ success: true });
    } catch (error) {
      console.error("Welcome signup failed", error.name);
      return res.status(503).json({ message: "We couldn't send your code. Please try again in a minute." });
    }
  };
}

// Reserve before lowering the Stripe amount. A replacement can only become
// payable after Stripe has definitively canceled the previous checkout.
async function reserveWelcome(db, stripe, token, code, intentId) {
  const email = normalize(token.email);
  if (!email || typeof code !== "string" || !/^[a-f0-9]{16}$/i.test(code)) return false;
  const offer = offerRef(db, email);
  const buyer = db.collection("welcomeBuyers").doc(token.uid);
  const codeHash = digest(code.toUpperCase());
  const prior = (await offer.get()).data();
  if (prior?.codeHash !== codeHash || (prior.uid && prior.uid !== token.uid)) return false;
  const orders = db.collection("orders").where("buyerId", "==", token.uid).select("status", "fulfillmentStatus");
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
    if (current?.codeHash !== codeHash || current.intentId !== previous ||
        (owner && owner.offerId !== offer.id)) return false;
    const history = await tx.get(orders);
    if (history.docs.some(doc => {
      const order = doc.data();
      return ["succeeded", "requires_capture", "processing"].includes(order.status) ||
        ["processing", "pending_authentication", "shipped", "delivered", "refunded"].includes(order.fulfillmentStatus);
    })) return false;
    tx.set(offer, { uid: token.uid, intentId }, { merge: true });
    tx.set(buyer, { offerId: offer.id, intentId });
    return true;
  });
}

module.exports = { signupHandler, preferenceHandler, reserveWelcome };
