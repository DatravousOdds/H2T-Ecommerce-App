"use strict";

function keyFor(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/^@+/, "").trim().toLowerCase()
    : "";
}

function validUsername(value) {
  return typeof value === "string" && value.length <= 64 && keyFor(value) &&
    !/[\s@<>"'\p{Cc}\p{Cf}]/u.test(value.normalize("NFKC"));
}

function usernameStore(db) {
  const profiles = db.collection("userProfiles");
  const claims = db.collection("usernameClaims");
  const claimRef = key => claims.doc("u-" + Buffer.from(key).toString("base64url"));

  // Older profiles have no canonical key. Read only their handles once per
  // process and recheck matching profiles in the transaction after renames.
  let legacyIndex;
  function legacyOwners() {
    if (!legacyIndex) {
      legacyIndex = profiles.select("username").get().then(snapshot => {
        const owners = new Map();
        for (const doc of snapshot.docs) {
          const key = keyFor(doc.get("username"));
          if (!key) continue;
          if (!owners.has(key)) owners.set(key, []);
          owners.get(key).push(doc.id);
        }
        return owners;
      }).catch(error => {
        legacyIndex = undefined;
        throw error;
      });
    }
    return legacyIndex;
  }

  async function taken(tx, key, uid, owners) {
    const claim = await tx.get(claimRef(key));
    if (claim.exists && claim.get("uid") !== uid) return true;
    for (const id of owners.get(key) || []) {
      if (id === uid) continue;
      const profile = await tx.get(profiles.doc(id));
      if (keyFor(profile.get("username")) === key) return true;
    }
    return false;
  }

  async function available(username, uid = null) {
    const owners = await legacyOwners();
    return db.runTransaction(async tx => !await taken(tx, keyFor(username), uid, owners));
  }

  async function save({ uid, email }, data, signup) {
    const { username } = data;
    const key = keyFor(username);
    const owners = await legacyOwners();
    const profile = profiles.doc(uid);
    return db.runTransaction(async tx => {
      const current = await tx.get(profile);
      const oldKey = keyFor(current.get("username"));
      if (signup && current.exists) {
        // Retrying a lost response must never reset an existing profile.
        return oldKey === key ? "ok" : "profile_exists";
      }
      if (!signup && !current.exists) return "missing_profile";
      if (await taken(tx, key, uid, owners)) return "taken";
      if (oldKey && oldKey !== key) {
        const old = await tx.get(claimRef(oldKey));
        if (old.get("uid") === uid) tx.delete(old.ref);
      }
      tx.set(claimRef(key), { uid });
      const now = new Date();
      if (signup) {
        const notification = data.notification === true;
        const promoCode = typeof data.promoCode === "string" ? data.promoCode.trim() : "";
        tx.create(db.collection("users").doc(email), {
          createdAt: now, userId: uid, email, name: username, number: "",
          notification, seller: false, tac: true
        });
        tx.create(profile, {
          userId: uid, email, username, firstName: "", lastName: "", phoneNumber: "",
          backgroundImage: "", profileImage: "", notification, tac: true, promoCode,
          emailVerified: false, phoneVerified: false, accountInfo: { joinedDate: now },
          shipping: { address: "", address2: "", city: "", state: "", zipCode: "", country: "", phoneNumber: "" },
          stats: { followers: 0, following: 0, rating: 0 },
          ratings: { metrics: { averageRating: 0, totalRatings: 0 }, ratingCount: {} }
        });
      } else {
        tx.update(profile, {
          username, firstName: data.firstName.trim(), lastName: data.lastName.trim(),
          "shipping.phoneNumber": data.phoneNumber.trim(), lastUpdated: now
        });
      }
      return "ok";
    });
  }
  return { available, save };
}

function registerUsernameRoutes(app, db, verifyAuth) {
  const store = usernameStore(db);
  async function checkAvailability(req, res) {
    const username = req.body?.username;
    if (!validUsername(username)) return res.status(400).json({ error: "invalid_username" });
    try {
      res.json({ available: await store.available(username, req.token?.uid) });
    } catch (error) {
      console.error("Username lookup failed", error.message);
      res.status(503).json({ error: "unavailable" });
    }
  }
  app.post("/api/username/available", checkAvailability);
  app.post("/api/profile/username/available", verifyAuth, checkAvailability);

  app.post("/api/profile/identity", verifyAuth, async (req, res) => {
    const data = req.body;
    if (!validUsername(data?.username)) return res.status(400).json({ error: "invalid_username" });
    const signup = data.signup === true;
    if (signup && (!req.token.email || req.token.email.includes("/") || data.tac !== true)) {
      return res.status(400).json({ error: "invalid_signup" });
    }
    if (!signup && ![data.firstName, data.lastName, data.phoneNumber].every(v => typeof v === "string" && v.trim())) {
      return res.status(400).json({ error: "missing_details" });
    }
    try {
      const result = await store.save(req.token, data, signup);
      if (result !== "ok") return res.status(409).json({ error: result });
      res.json({ success: true });
    } catch (error) {
      console.error("Profile identity save failed", error.message);
      res.status(503).json({ error: "unavailable" });
    }
  });
}

module.exports = { registerUsernameRoutes, usernameStore, validUsername };
