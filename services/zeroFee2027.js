"use strict";

// Midnight Pacific, exclusive of sales/listings at the end of each window.
const START_MS = Date.parse("2027-01-01T08:00:00Z");
const END_MS = Date.parse("2028-01-01T08:00:00Z");
const RETRY_MS = 30_000;
const LEASE_MS = 5 * 60_000;
const ALREADY_EXISTS = 6;

function createZeroFeeSnapshot({ db, admin }) {
  const job = db.collection("promotionJobs").doc("zeroFee2027");
  const promos = db.collection("sellerPromos");
  const timestamp = () => admin.firestore.FieldValue.serverTimestamp();
  let completed = false;
  let scheduledFor = null;

  async function candidates(sellerId) {
    let query = db.collection("listings");
    if (sellerId) query = query.where("userId", "==", sellerId);
    query = query.select("userId", "status", "createdAt");

    // Freeze draft status as of the cutoff when within the SDK's historical
    // read window. On a late restart use surviving listings and their creation times.
    const age = Date.now() - START_MS;
    const snap = age >= 0 && age < 50_000
      ? await db.runTransaction(tx => tx.get(query), {
          readOnly: true,
          readTime: new admin.firestore.Timestamp(START_MS / 1000 - 1, 999999000)
        })
      : await query.get();

    const sellers = new Map();
    for (const doc of snap.docs) {
      const { userId, status, createdAt } = doc.data();
      if (typeof userId !== "string" || !userId || userId.includes("/") ||
          status === "draft" || sellers.has(userId)) continue;
      // Firestore's createTime also excludes backdated new documents. Legacy
      // listings can lack the client-provided createdAt field.
      if (doc.createTime.toMillis() >= START_MS) continue;
      if (createdAt != null && !(createdAt instanceof admin.firestore.Timestamp &&
          createdAt.toMillis() < START_MS)) continue;
      sellers.set(userId, doc.id);
    }
    return sellers;
  }

  async function grant(uid, listingId) {
    try {
      await promos.doc(uid).create({
        program: "zeroFee2027", qualifyingListingId: listingId,
        qualifiedAt: timestamp(), capCents: 1000000, waivedSalesCents: 0
      });
    } catch (error) {
      // Retried runs and concurrent checkouts must never reset spent allowance.
      if (error.code !== ALREADY_EXISTS) throw error;
    }
  }

  async function run() {
    if (completed || Date.now() >= END_MS) return true;
    if (Date.now() < START_MS) return false;

    // A crashed worker's lease expires. Only mark complete after every grant.
    const state = await db.runTransaction(async tx => {
      const record = (await tx.get(job)).data();
      if (record?.completedAt) return "done";
      if (record?.leaseUntil > Date.now()) return "busy";
      tx.set(job, { leaseUntil: Date.now() + LEASE_MS });
      return "claimed";
    });
    if (state === "busy") return false;
    if (state === "claimed") {
      const sellers = await candidates();
      const entries = [...sellers];
      for (let i = 0; i < entries.length; i += 20) {
        await Promise.all(entries.slice(i, i + 20).map(([uid, id]) => grant(uid, id)));
      }
      await job.set({ completedAt: timestamp(), sellerCount: sellers.size });
      console.log("2027 seller eligibility snapshot complete:", sellers.size, "sellers");
    }
    completed = true;
    return true;
  }

  async function schedule() {
    scheduledFor = null;
    const untilStart = START_MS - Date.now();
    if (untilStart <= 0) {
      try {
        if (await run()) return;
      } catch (error) {
        console.error("2027 seller snapshot failed, will retry:", error.message);
      }
    }
    // Bound long waits to avoid Node's timer overflow and recheck the clock.
    const delay = untilStart > 0 ? Math.min(untilStart, 86400000) : RETRY_MS;
    setTimeout(schedule, delay).unref();
    if (untilStart > 0) scheduledFor = new Date(START_MS).toISOString();
  }

  async function getPromo(uid) {
    const ref = promos.doc(uid);
    if (completed) return ref.get();
    // While the bulk job is pending, don't quote a standard fee just because
    // this seller hasn't been processed yet. Read the marker before the promo.
    if ((await job.get()).data()?.completedAt) completed = true;
    const existing = await ref.get();
    if (completed || existing.exists || Date.now() < START_MS || Date.now() >= END_MS) return existing;
    const listingId = (await candidates(uid)).get(uid);
    if (listingId) await grant(uid, listingId);
    return ref.get();
  }

  return { schedule, run, candidates, getPromo, get scheduledFor() { return scheduledFor; } };
}

module.exports = { START_MS, END_MS, createZeroFeeSnapshot };
