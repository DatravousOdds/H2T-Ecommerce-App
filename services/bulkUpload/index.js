"use strict";

// Bulk upload's desk: one private record per seller, bulkDesks/{uid}, holding
// their unsorted photos and unposted items. Browsers can't read or write it, and
// nothing on it is in `listings`, so an unreviewed item can't be switched on.

const { isDeepStrictEqual } = require("node:util");

const EMPTY = { rev: 0, ship: "prepaid", unsorted: [], items: [] };
// Firestore's own kind of id. It also ends up in file paths, so nothing else gets through.
const isId = (value) => typeof value === "string" && /^[A-Za-z0-9]{20}$/.test(value);

/**
 * @param {{db:Object, bucket:{name:string}, now?:()=>number}} deps  bucket is the one listing photos live in
 */
function createBulkUpload({ db, bucket, now = Date.now }) {
  const deskRef = (uid) => db.collection("bulkDesks").doc(uid);

  // The photo's id is also its link's key: 20 random characters, so a link can't be guessed
  const photoView = (uid, id) => ({
    id,
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(`bulkUploads/${uid}/${id}.jpg`)}?alt=media&token=${id}`,
  });
  const view = (uid, { rev, ship, unsorted, items }) => ({
    rev,
    ship,
    unsorted: unsorted.map((id) => photoView(uid, id)),
    items: items.map((item) => ({ ...item, photos: item.photoIds.map((id) => photoView(uid, id)) })),
  });

  async function open(uid) {
    const saved = await deskRef(uid).get();
    return view(uid, saved.exists ? saved.data() : EMPTY);
  }

  /**
   * Saves the whole arrangement at once, so moving, splitting, combining,
   * reordering and deleting are all this one call.
   * @param {{rev:number, ship:string, unsorted:string[], items:Object[]}} edits  rev is the one the page last got
   * @returns {Promise<{ok:true, desk:Object} | {ok:false, status:number, code:string, message:string, desk?:Object}>}
   */
  async function save(uid, edits) {
    const { cleaned, problem } = await clean(edits);
    if (problem) return { ok: false, status: 400, code: "invalid", message: problem };

    return db.runTransaction(async (tx) => {
      const saved = await tx.get(deskRef(uid));
      const desk = saved.exists ? saved.data() : EMPTY;
      const known = new Map(desk.items.map((item) => [item.id, item]));
      const next = {
        ship: cleaned.ship,
        unsorted: cleaned.unsorted,
        items: cleaned.items.map((item) => ({ ...item, ...facts(item, known.get(item.id)) })),
      };
      // A save sent again because its answer got lost. The page must resend exactly the same
      // edits until they are answered, and only then send newer ones, or it reads as another tab.
      if (isDeepStrictEqual(next, { ship: desk.ship, unsorted: desk.unsorted, items: desk.items })) return { ok: true, desk: view(uid, desk) };
      if (cleaned.rev !== desk.rev) {
        return { ok: false, status: 409, code: "stale", message: "You changed this in another tab.", desk: view(uid, desk) };
      }
      const updated = { ...desk, ...next, rev: desk.rev + 1, updatedAt: now() };
      tx.set(deskRef(uid), updated);
      return { ok: true, desk: view(uid, updated) };
    });
  }

  return { open, save };
}

// What only the server may say about an item. An item it has never seen starts with nothing.
function facts(item, before) {
  if (!before) return { match: null, filled: {}, why: "" };
  // "Filled in by the AI" stops being true once the seller changes the value
  const filled = Object.fromEntries(Object.entries(before.filled).filter(([field]) => item[field] === before[field]));
  return { match: before.match, filled, why: before.why };
}

// Keeps only what a seller may change. Half-filled items are normal here: needs()
// in core/bulkItem.js decides what is ready to post.
async function clean(edits) {
  const { LIMITS } = await import("../../public/js/core/bulkItem.js");
  const { CATEGORIES, CONDITIONS, colors, sizeOptions } = await import("../../public/js/core/listingShape.js");
  const isText = (value, length) => typeof value === "string" && value.length <= length;
  const isBlankOr = (value, choices) => value === "" || choices.includes(value);
  const refuse = (problem) => ({ problem });

  if (!Number.isInteger(edits?.rev) || !["prepaid", "own"].includes(edits.ship) || !Array.isArray(edits.unsorted) || !Array.isArray(edits.items)) {
    return refuse("We couldn't read that. Refresh the page and try again.");
  }
  if (edits.unsorted.length > LIMITS.unsorted) return refuse(`You can have up to ${LIMITS.unsorted} unsorted photos.`);
  if (edits.items.length > LIMITS.items) return refuse(`You can have up to ${LIMITS.items} items waiting. Post or delete some first.`);

  const items = [];
  for (const item of edits.items) {
    if (!isId(item?.id) || !Array.isArray(item.photoIds)) return refuse("We couldn't read one of your items. Refresh the page and try again.");
    if (item.photoIds.length > LIMITS.photosPerItem) return refuse(`An item can have up to ${LIMITS.photosPerItem} photos.`);
    const { id, photoIds, title, brand, category, color, size, condition, price, description, ship, answer, sizeOk, checked } = item;
    const valid = isText(title, LIMITS.title) && isText(brand, LIMITS.brand) && isText(description, LIMITS.description) &&
      isBlankOr(category, CATEGORIES) && isBlankOr(color, colors.map(({ value }) => value)) && isBlankOr(condition, CONDITIONS) &&
      typeof size === "string" && (price === null || (Number.isFinite(price) && price >= 0)) &&
      isBlankOr(ship, ["prepaid", "own"]) && [null, "yes", "no"].includes(answer) && typeof sizeOk === "boolean" && typeof checked === "boolean";
    if (!valid) return refuse("One of your items has a detail we can't save. Check it and try again.");
    // A size left over from another category is dropped
    items.push({ id, photoIds, title, brand, category, color, size: sizeOptions(category).includes(size) ? size : "", condition, price, description, ship, answer, sizeOk, checked });
  }

  const photoIds = [...edits.unsorted, ...items.flatMap((item) => item.photoIds)];
  if (!photoIds.every(isId) || new Set(photoIds).size !== photoIds.length || new Set(items.map(({ id }) => id)).size !== items.length) {
    return refuse("A photo or item is listed twice or can't be read. Refresh the page and try again.");
  }
  return { cleaned: { rev: edits.rev, ship: edits.ship, unsorted: edits.unsorted, items } };
}

/** Every answer carries the whole desk, so the page has one way to redraw. */
function registerBulkRoutes(app, bulk, verifyAuth) {
  // Express 4 doesn't catch these, and one that escapes stops the whole server
  const route = (handler) => async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      await handler(req, res);
    } catch (error) {
      console.error(`Bulk upload ${req.method} ${req.path} failed:`, error);
      if (!res.headersSent) res.status(500).json({ code: "error", message: "Something went wrong. Please try again." });
    }
  };
  const send = (res, { ok, status, ...answer }) => res.status(ok ? 200 : status).json(answer);

  app.get("/api/bulk", verifyAuth, route(async (req, res) => send(res, { ok: true, desk: await bulk.open(req.token.uid) })));
  app.put("/api/bulk", verifyAuth, route(async (req, res) => send(res, await bulk.save(req.token.uid, req.body))));
}

module.exports = { createBulkUpload, registerBulkRoutes };
