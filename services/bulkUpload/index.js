"use strict";

// Bulk upload's desk: one private record per seller, bulkDesks/{uid}, holding
// their unsorted photos and unposted items. Browsers can't read or write it, and
// nothing on it is in `listings`, so an unreviewed item can't be switched on.

const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const express = require("express");
const sharp = require("sharp");
const { matchGroups } = require("./matcher");

// Sellers choose what a file holds, whatever type it claims to be. A tiny SVG can
// keep the server busy for half a minute, so only photos are opened.
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({ operation: ["VipsForeignLoadJpeg", "VipsForeignLoadPng", "VipsForeignLoadWebp"] });

// Remembered pictures would add up to hundreds of megabytes
sharp.cache(false);

const UPLOADS_AT_ONCE = 8; // per seller; the page sends 4
const MAX_SIDE = 1920; // as the listing form saves them
// A small file can unpack into a picture that fills the server's memory. Phones take up to 24.5 million by default.
const MAX_PIXELS = 25_000_000;

// One picture at a time: a file of a few hundred KB can take 300 MB while it is open,
// and running out of memory would take the whole site down.
let lastPhoto = Promise.resolve();
function toJpeg(body) {
  // Re-saving also drops hidden details, such as where the photo was taken
  const jpeg = lastPhoto.then(() => sharp(body, { limitInputPixels: MAX_PIXELS, failOn: "none" }).rotate()
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 85 }).toBuffer());
  lastPhoto = jpeg.catch(() => {});
  return jpeg;
}

// ShipStation allows about 10 quotes a minute for the whole site, and a batch often shares one box
const QUOTE_TTL_MS = 10 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const DRAFTS_KEPT_MS = 30 * DAY_MS; // since the seller last changed anything
// Sellers are told only the day, so all of it has to be over. The clocks can make a day 25 hours long.
const CLEARED_AFTER_MS = DRAFTS_KEPT_MS + 25 * 60 * 60 * 1000;
// A photo is stored before the desk mentions it, and a page that was offline or asleep saves late.
// shortcut: a save later than this points at a deleted photo, look for the files in save() if that happens
const FILE_KEPT_MS = 7 * DAY_MS;
const JUST_ACTIVE_MS = 60 * 60 * 1000; // longer than the page's UNDO_KEPT_MS

const REMOVED_KEPT = 20; // a full desk

const FREE_BATCHES = 3; // a month, counted only when sorting works
const STARTS_A_DAY = 10; // cancelled and failed sorts cost us too
const ITEMS_LEFT_OVER = 10; // a batch adds up to 10 more, and a desk holds 20
// Google gets two tries of 60 s and the catalogue 15 s, so photos that take longer than
// this to load would make the answer too late to use
const LOAD_MS = 40 * 1000;
const SORT_STUCK_MS = 3 * 60 * 1000;
// Each one holds up to 40 photos in memory, and running out takes the whole site down.
// A cancelled one counts until Google answers, so a seller gets two: that one and a new one.
const SORTS_AT_ONCE = 4;
const SORTS_PER_SELLER = 2;

// removed: what we knew about items the seller took off, in case they press Undo.
// free: sorts that worked, by month. starts: every sort started, by day.
const EMPTY = { rev: 0, ship: "prepaid", unsorted: [], items: [], removed: [], sort: null, sortFailed: false, free: { month: "", used: 0 }, starts: { day: "", count: 0 } };
const readDesk = (saved) => ({ ...EMPTY, ...saved.data() });
// "2026-12-27" in Pacific time, like the 2027 seller promo
const pacificDay = (time) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", dateStyle: "short" }).format(time);
// Firestore's own kind of id. It also ends up in file paths, so nothing else gets through.
const isId = (value) => typeof value === "string" && /^[A-Za-z0-9]{20}$/.test(value);

/**
 * @param {{db:Object, bucket:Object, quoteRates:(details:Object, options:Object)=>Promise<Object[]>, sortPhotos:Function, catalog:Object, now?:()=>number}} deps
 *   bucket is the one listing photos live in; quoteRates is the one in services/shipstation.js;
 *   sortPhotos is from sorter.js and catalog from verifiedCheck/catalog.js
 */
function createBulkUpload({ db, bucket, quoteRates, sortPhotos, catalog, now = Date.now }) {
  const deskRef = (uid) => db.collection("bulkDesks").doc(uid);

  // The photo's id is also its link's key: 20 random characters, so a link can't be guessed
  const photoPath = (uid, id) => `bulkUploads/${uid}/${id}.jpg`;
  const linkTo = (path, id) => `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${id}`;
  const photoView = (uid, id) => ({ id, url: linkTo(photoPath(uid, id), id) });
  // Without the generation, Google's library can turn off retries for the whole site after a delete.
  // It also means only this very file goes, never a newer one with its name.
  async function deletePhoto(uid, id, generation) {
    const file = bucket.file(photoPath(uid, id));
    try {
      await file.delete({ ifGenerationMatch: generation ?? (await file.getMetadata())[0].generation });
    } catch (error) {
      if (error.code !== 404) throw error; // 404: already gone
    }
  }
  const isStuck = (sort) => now() - sort.startedAt >= SORT_STUCK_MS;
  const isSorting = ({ sort }) => !!sort && !isStuck(sort);
  function freeBatches({ free }) {
    const [year, month] = pacificDay(now()).split("-");
    return {
      month: `${year}-${month}`,
      used: free.month === `${year}-${month}` ? free.used : 0,
      // Date.UTC counts months from 0, so this is the first of the next one
      moreOn: new Date(Date.UTC(year, month, 1)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }),
    };
  }
  // "January 26": the last day sweep() leaves this alone unless the seller changes something first
  const keptUntil = ({ unsorted, items, updatedAt }) => (unsorted.length || items.length
    ? new Date(updatedAt + DRAFTS_KEPT_MS).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/Los_Angeles" }) : null);
  const view = (uid, desk) => ({
    rev: desk.rev,
    ship: desk.ship,
    unsorted: desk.unsorted.map((id) => photoView(uid, id)),
    items: desk.items.map((item) => ({ ...item, photos: item.photoIds.map((id) => photoView(uid, id)) })),
    sorting: isSorting(desk),
    sortFailed: desk.sortFailed || (!!desk.sort && isStuck(desk.sort)),
    freeLeft: FREE_BATCHES - freeBatches(desk).used,
    moreOn: freeBatches(desk).moreOn,
    keptUntil: keptUntil(desk),
  });

  async function open(uid) {
    return view(uid, readDesk(await deskRef(uid).get()));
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
      const desk = readDesk(await tx.get(deskRef(uid)));
      const known = new Map([...desk.removed, ...desk.items].map((item) => [item.id, item]));
      const next = {
        ship: cleaned.ship,
        unsorted: cleaned.unsorted,
        items: cleaned.items.map((item) => ({ ...item, ...facts(known.get(item.id)) })),
      };
      // A save sent again because its answer got lost. The page must resend exactly the same
      // edits until they are answered, and only then send newer ones, or it reads as another tab.
      if (isDeepStrictEqual(next, { ship: desk.ship, unsorted: desk.unsorted, items: desk.items })) return { ok: true, desk: view(uid, desk) };
      if (isSorting(desk)) return { ok: false, status: 409, code: "sorting", message: "We're still sorting your photos.", desk: view(uid, desk) };
      if (cleaned.rev !== desk.rev) {
        // Only sweep() takes updatedAt off
        const message = desk.rev && !desk.updatedAt ? "You hadn't changed these for 30 days, so we cleared them." : "You changed this in another tab.";
        return { ok: false, status: 409, code: "stale", message, desk: view(uid, desk) };
      }
      next.items.forEach(({ id }) => known.delete(id));
      const removed = [...known.values()].map(({ id, ...item }) => ({ id, ...facts(item) })).slice(-REMOVED_KEPT);
      const updated = { ...desk, ...next, removed, sort: null, sortFailed: false, rev: desk.rev + 1, updatedAt: now() };
      tx.set(deskRef(uid), updated);
      return { ok: true, desk: view(uid, updated) };
    });
  }

  /**
   * Starts sorting the unsorted photos and answers at once. The work carries on in this
   * process, and the page asks open() until `sorting` is false. A second start while one
   * runs (a double click, another tab) joins it.
   * @returns {Promise<{ok:true, desk:Object} | {ok:false, status:number, code:string, message:string, desk:Object}>}
   */
  const running = new Map(); // run -> uid, in this process
  async function startSort(uid) {
    const run = randomUUID();
    const { photoIds, ...answer } = await db.runTransaction(async (tx) => {
      const desk = readDesk(await tx.get(deskRef(uid)));
      running.delete(run); // Firestore may run this more than once
      // The answer to its own save got lost
      if (desk.sort?.run === run) {
        running.set(run, uid);
        return { ok: true, desk: view(uid, desk), photoIds: desk.unsorted };
      }
      if (isSorting(desk)) return { ok: true, desk: view(uid, desk) };
      const refuse = (code, message) => ({ ok: false, status: 409, code, message, desk: view(uid, desk) });
      if (!desk.unsorted.length) return refuse("nothing_to_sort", "Add some photos first.");
      if (desk.items.length > ITEMS_LEFT_OVER) return refuse("too_many_items", `You have ${desk.items.length} items waiting. Post or delete some until there are ${ITEMS_LEFT_OVER} or fewer, then sort again.`);
      const { used, moreOn } = freeBatches(desk);
      if (used >= FREE_BATCHES) return refuse("no_free_batches", `You've used your ${FREE_BATCHES} free batches this month. You get ${FREE_BATCHES} more on ${moreOn}.`);
      const day = pacificDay(now());
      const count = desk.starts.day === day ? desk.starts.count : 0;
      if (count >= STARTS_A_DAY) return refuse("too_many_starts", "You've tried sorting too many times today. Group your photos yourself, or try again tomorrow.");
      const theirs = [...running.values()].filter((seller) => seller === uid).length;
      if (running.size >= SORTS_AT_ONCE || theirs >= SORTS_PER_SELLER) return refuse("busy", "Sorting is busy right now. Try again in a minute.");
      running.set(run, uid); // Before saving, or sellers starting together would all get in
      const updated = { ...desk, sort: { run, startedAt: now() }, sortFailed: false, starts: { day, count: count + 1 }, rev: desk.rev + 1, updatedAt: now() };
      tx.set(deskRef(uid), updated);
      return { ok: true, desk: view(uid, updated), photoIds: desk.unsorted };
    }).catch((error) => {
      running.delete(run);
      throw error;
    });
    // Nobody waits for this, and an error nobody catches stops the whole server
    if (photoIds) {
      runSort(uid, run, photoIds).catch((error) => console.error("Bulk upload couldn't save a sort:", error)).finally(() => running.delete(run));
    }
    return answer;
  }

  async function runSort(uid, run, photoIds) {
    const started = Date.now();
    // Asked before each step that costs money
    const checkWanted = async (withinMs) => {
      const { sort } = readDesk(await deskRef(uid).get());
      if (sort?.run !== run) throw new Error("it was cancelled");
      if (now() - sort.startedAt >= withinMs) throw new Error("it took too long");
    };
    const work = async () => {
      const { groups, unsorted, usage } = await sortPhotos(photoIds.map((id) => ({ id, load: async () => (await bucket.file(photoPath(uid, id)).download())[0] })), () => checkWanted(LOAD_MS));
      await checkWanted(SORT_STUCK_MS);
      const items = await matchGroups(groups, catalog);
      // The same kind of id as a listing's, because that is what it becomes
      const sorted = { unsorted, items: items.map((item) => ({ id: db.collection("listings").doc().id, ...item })) };
      console.log(`Bulk upload sorted ${photoIds.length} photos into ${items.length} items in ${Math.round((Date.now() - started) / 1000)} s, ${usage?.totalTokenCount ?? "?"} tokens`);
      return sorted;
    };
    // A download that stalls halfway never ends, and would keep one of the few places for good
    let alarm;
    const late = new Promise((_, reject) => { alarm = setTimeout(() => reject(new Error("it took too long")), SORT_STUCK_MS).unref(); });
    const sorted = await Promise.race([work(), late])
      .catch((error) => { console.error("Bulk upload couldn't sort a batch:", error); })
      .finally(() => clearTimeout(alarm));
    await db.runTransaction(async (tx) => {
      const desk = readDesk(await tx.get(deskRef(uid)));
      // Cancelled, or so late that the seller was told it failed: not used and not counted
      if (desk.sort?.run !== run || isStuck(desk.sort)) return;
      // Across midnight on the 1st, the month it finished in pays
      const { month, used } = freeBatches(desk);
      tx.set(deskRef(uid), {
        ...desk, sort: null, rev: desk.rev + 1, updatedAt: now(),
        // One write, so there are never items without the count, or a count without items
        ...(sorted ? { unsorted: sorted.unsorted, items: [...desk.items, ...sorted.items], free: { month, used: used + 1 } } : { sortFailed: true }),
      });
    });
  }

  /** The photos stay where they were. When the sort ended first, there is nothing left to cancel and `cancelled` is false. */
  async function cancelSort(uid) {
    return db.runTransaction(async (tx) => {
      const desk = readDesk(await tx.get(deskRef(uid)));
      if (!isSorting(desk)) return { ok: true, cancelled: false, desk: view(uid, desk) };
      const updated = { ...desk, sort: null, sortFailed: false, rev: desk.rev + 1, updatedAt: now() };
      tx.set(deskRef(uid), updated);
      return { ok: true, cancelled: true, desk: view(uid, updated) };
    });
  }

  /**
   * Stores one photo. The desk isn't touched, so 40 uploads don't fight over one
   * record: the page adds the id with save().
   * @returns {Promise<{ok:true, photo:{id:string, url:string}} | {ok:false, status:number, code:string, message:string}>}
   */
  async function savePhoto(uid, id, body) {
    if (!isId(id) || !Buffer.isBuffer(body)) return { ok: false, status: 400, code: "invalid", message: "We couldn't read that photo. Try adding it again." };
    let jpeg;
    try {
      jpeg = await toJpeg(body);
    } catch (error) {
      const message = /pixel limit/.test(error.message) ? "That photo is too large. Try a smaller one." : "We couldn't open that photo. Try a different one.";
      return { ok: false, status: 400, code: "invalid", message };
    }
    try {
      await bucket.file(photoPath(uid, id)).save(jpeg, {
        resumable: false,
        metadata: { contentType: "image/jpeg", metadata: { firebaseStorageDownloadTokens: id } },
        // Never replaced, so a tag photo can't be swapped after it was matched
        preconditionOpts: { ifGenerationMatch: 0 },
      });
    } catch (error) {
      // Already there: the page is trying again after a lost answer
      if (error.code !== 412) throw error;
    }
    return { ok: true, photo: photoView(uid, id) };
  }

  const quotes = new Map(); // question -> { rate, askedAt }
  function cheapestRate(details) {
    for (const [key, { askedAt }] of quotes) if (now() - askedAt >= QUOTE_TTL_MS) quotes.delete(key);
    const key = JSON.stringify(details);
    if (!quotes.has(key)) {
      const rate = quoteRates(details, { everyCarrier: true }).then((rates) => {
        const found = rates.find(({ shipmentCost, otherCost }) => shipmentCost + otherCost > 0);
        if (!found) throw new Error("no rates for this package");
        return found;
      });
      const quote = { rate, askedAt: now() };
      quotes.set(key, quote);
      // Only prices are remembered, so trying again asks again
      rate.catch(() => { if (quotes.get(key) === quote) quotes.delete(key); });
    }
    return quotes.get(key).rate;
  }

  // The cheapest label for the usual box of a kind of item, in the shape the one-item form saves
  async function prepaidShipping(kind, zipCode) {
    const { CATEGORY_DEFAULTS, rateRequest } = await import("../../public/js/core/listingShape.js");
    const { length, width, height, weight } = CATEGORY_DEFAULTS[kind];
    const parcel = { length: String(length), width: String(width), height: String(height), weight: String(weight), category: kind };
    // Always a box, even for "other": it's what the label is bought for, and nobody is there to spot an envelope's price
    const rate = await cheapestRate({ ...rateRequest(parcel, zipCode), packageCode: "package" });
    return {
      carrierCode: rate.carrierCode, serviceCode: rate.serviceCode, service_name: rate.serviceName,
      estimateRate: Number((rate.shipmentCost + rate.otherCost).toFixed(2)), parcel,
    };
  }

  /**
   * What a prepaid label would cost for each kind of item, so the seller sees it before
   * posting. Posting within 10 minutes uses the same price.
   * @param {string[]} kinds  as packageKind() names them
   * @returns {Promise<{ok:true, prices:Object<string, number|null>} | {ok:false, status:number, code:string, message:string}>} null: no price right now
   */
  async function labelPrices(uid, kinds) {
    const { CATEGORIES, isCompleteShipFrom, packageKind } = await import("../../public/js/core/listingShape.js");
    const known = new Set(CATEGORIES.map(packageKind));
    if (!kinds.length || !kinds.every((kind) => known.has(kind))) return { ok: false, status: 400, code: "invalid", message: "We couldn't read that. Refresh the page and try again." };
    const from = (await db.collection("userProfiles").doc(uid).get()).data()?.shipping;
    if (!isCompleteShipFrom(from)) return { ok: false, status: 409, code: "address", message: "Add the address you ship from first." };
    const prices = await Promise.all([...new Set(kinds)].map(async (kind) => {
      try {
        return [kind, (await prepaidShipping(kind, from.zipCode)).estimateRate];
      } catch (error) {
        console.error("Bulk upload couldn't get a shipping price:", error.message);
        return [kind, null];
      }
    }));
    return { ok: true, prices: Object.fromEntries(prices) };
  }

  // The item isn't on the desk. Either an earlier request posted it, or it never was this seller's.
  async function postedOrGone(uid, itemId) {
    const [listing, desk] = await Promise.all([db.collection("listings").doc(itemId).get(), open(uid)]);
    if (listing.exists && listing.data().userId === uid) {
      return { ok: true, desk, listing: { id: itemId, coverUrl: listing.data().images?.[0]?.url ?? "" } };
    }
    return { ok: false, status: 404, code: "gone", message: "That item isn't here anymore.", desk };
  }

  /**
   * The only way an item gets from the desk into the shop. One item a call, so a
   * failure is that item's alone. Safe to repeat after a lost answer.
   * labelCost: the label price the seller agreed to, in dollars. A dearer one isn't used.
   * @returns {Promise<{ok:true, desk:Object, listing:{id:string, coverUrl:string}} | {ok:false, status:number, code:string, message:string, desk?:Object}>}
   */
  async function postItem(uid, itemId, labelCost) {
    if (!isId(itemId)) return { ok: false, status: 404, code: "gone", message: "That item isn't here anymore." };
    const { kindOf, needs } = await import("../../public/js/core/bulkItem.js");
    const refuse = (code, message, desk) => ({ ok: false, status: 409, code, message, desk: view(uid, desk) });
    const find = (saved) => {
      const desk = readDesk(saved);
      const item = desk.items.find(({ id }) => id === itemId);
      return { desk, item, ship: item?.ship || desk.ship };
    };

    const [saved, profile] = await Promise.all([deskRef(uid).get(), db.collection("userProfiles").doc(uid).get()]);
    const { desk, item, ship } = find(saved);
    if (!item) return postedOrGone(uid, itemId);
    const missing = needs(item);
    if (missing.length) return refuse("not_ready", `This item still needs: ${missing.join(", ")}.`, desk);
    if (!hasContact(profile.data())) return refuse("contact", "Add your name and a 10-digit phone number first.", desk);
    let shipping = "";
    if (ship === "prepaid") {
      const { isCompleteShipFrom, packageKind } = await import("../../public/js/core/listingShape.js");
      const from = profile.data().shipping;
      if (!isCompleteShipFrom(from)) return refuse("address", "Add the address you ship from first.", desk);
      try {
        shipping = await prepaidShipping(packageKind(item.category), from.zipCode);
      } catch (error) {
        console.error("Bulk upload couldn't get a shipping price:", error.message);
        return refuse("rates", "We couldn't get a shipping price. Try again, or ship this item yourself.", desk);
      }
      if (!(shipping.estimateRate <= labelCost)) return refuse("label_price", `The label now costs $${shipping.estimateRate.toFixed(2)}. Check it and post again.`, desk);
    }

    // shortcut: a refusal below leaves the copies in listings/, clean up old ones without a listing if they add up.
    // Not here: "gone" can mean another request just posted the item with them.
    // A copy keeps the photo's link key. The names never change, so two requests at once write the same files.
    const images = item.photoIds.map((id, index) => {
      const path = `listings/${uid}/${itemId}/${id}.jpg`;
      return { url: linkTo(path, id), path, isPrimary: index === 0, index };
    });
    try {
      await Promise.all(item.photoIds.map((id, i) => bucket.file(photoPath(uid, id))
        // Never over a photo that is there: it is either this one, from an earlier try, or live
        .copy(bucket.file(images[i].path), { preconditionOpts: { ifGenerationMatch: 0 } })
        .catch((error) => { if (error.code !== 412) throw error; })));
    } catch (error) {
      if (error.code !== 404) throw error;
      const latest = find(await deskRef(uid).get());
      return latest.item ? refuse("photo_missing", "One of this item's photos is missing. Remove it and add it again.", latest.desk) : postedOrGone(uid, itemId);
    }

    const refusal = await db.runTransaction(async (tx) => {
      const latest = find(await tx.get(deskRef(uid)));
      if (!latest.item) return "gone";
      if (latest.ship !== ship || !isDeepStrictEqual(latest.item, item)) return "changed";
      // Fails rather than replace a listing that already has this id
      tx.create(db.collection("listings").doc(itemId), {
        ...listingFields(item),
        ...(kindOf(item) === "found" && { styleCode: item.match.sku }),
        listingId: itemId, userId: uid, quantity: item.quantity, images, shipping, listingType: "standard", status: "active", createdAt: new Date(now()),
      });
      tx.set(deskRef(uid), { ...latest.desk, items: latest.desk.items.filter(({ id }) => id !== itemId), rev: latest.desk.rev + 1, updatedAt: now() });
      return null;
    }).catch((error) => {
      if (error.code !== 6) throw error; // 6: create() found a listing there
      return "taken";
    });
    if (refusal === "taken" || refusal === "changed") {
      const { desk: current } = find(await deskRef(uid).get());
      // Taken: put back on the desk after it was posted. Saying "posted" would drop the seller's edits.
      return refusal === "taken" ? refuse("taken", "This item was already posted. To change it, edit it in your listings.", current)
        : refuse("changed", "This item was just changed. Check it and post it again.", current);
    }
    if (!refusal) {
      // It is posted either way, so a photo that won't delete is only logged
      await Promise.all(item.photoIds.map((id) => deletePhoto(uid, id)
        .catch((error) => console.error(`Bulk upload photo ${id} wasn't deleted:`, error.message))));
    }
    return postedOrGone(uid, itemId);
  }

  /**
   * Clears batches nobody has touched for 30 days, then deletes the stored photos no batch
   * mentions. Only looks in bulkUploads/, so it can't reach a posted listing's photos.
   * Safe to repeat, and for two servers to run at once.
   */
  async function sweep() {
    const started = now();
    // One seller's trouble doesn't stop the rest, and nothing of theirs is deleted
    const attempt = (uid, work) => work().catch((error) => console.error(`Bulk upload couldn't clean up for ${uid}:`, error.message));

    const isOld = ({ updatedAt }) => updatedAt <= started - CLEARED_AFTER_MS;
    const old = await db.collection("bulkDesks").where("updatedAt", "<=", started - CLEARED_AFTER_MS).select().get(); // Only their ids
    for (const { id: uid } of old.docs) {
      await attempt(uid, () => db.runTransaction(async (tx) => {
        const desk = readDesk(await tx.get(deskRef(uid)));
        if (!isOld(desk)) return; // They just came back
        // The free batches used stay. Without updatedAt it isn't found again tomorrow.
        const { updatedAt, ...rest } = desk;
        tx.set(deskRef(uid), { ...rest, unsorted: [], items: [], removed: [], sort: null, sortFailed: false, rev: desk.rev + 1 });
      }));
    }

    // The files first and the desks after, or a photo saved in between would look unused.
    // shortcut: goes through the whole folder, go seller by seller if that ever takes minutes
    const files = new Map(); // uid -> [photo id, generation]s
    for await (const { name, metadata } of bucket.getFilesStream({ prefix: "bulkUploads/", fields: "items(name,timeCreated,generation),nextPageToken" })) {
      const [, uid, id] = name.match(/^bulkUploads\/([^/]+)\/([A-Za-z0-9]{20})\.jpg$/) ?? [];
      if (!id || !(started - Date.parse(metadata.timeCreated) >= FILE_KEPT_MS)) continue; // No date: kept
      if (!files.has(uid)) files.set(uid, []);
      files.get(uid).push([id, metadata.generation]);
    }
    let deleted = 0;
    for (const [uid, photos] of files) {
      await attempt(uid, async () => {
        const desk = readDesk(await deskRef(uid).get());
        if (now() - (desk.updatedAt ?? 0) < JUST_ACTIVE_MS) return; // Undo could still bring one back
        const used = new Set([...desk.unsorted, ...desk.items.flatMap(({ photoIds }) => photoIds)]);
        for (const [id, generation] of photos.filter(([one]) => !used.has(one))) {
          await deletePhoto(uid, id, generation);
          deleted++;
        }
      });
    }
    console.log(`Bulk upload cleared ${old.docs.length} old batches and deleted ${deleted} unused photos`);
  }

  /** Now, then once a day for as long as the server runs. */
  async function sweepDaily() {
    await sweep().catch((error) => console.error("Bulk upload couldn't clean up, will retry tomorrow:", error.message));
    setTimeout(sweepDaily, DAY_MS).unref();
  }

  return { open, save, startSort, cancelSort, savePhoto, labelPrices, postItem, sweep, sweepDaily };
}

// Same rule as readSellerContact() in seller.js. Shipping labels use this phone number.
function hasContact(profile) {
  const phone = String(profile?.shipping?.phoneNumber ?? "").replace(/[(). +\-]/g, "").replace(/^1(?=\d{10}$)/, "");
  return !!profile?.firstName?.trim() && !!profile.lastName?.trim() && /^\d{10}$/.test(phone);
}

// The names collectListingInfo() in seller.js saves them under
function listingFields({ title, price, description, brand, condition, size, color, category }) {
  const [categoryMeta, kind = "other"] = category.split("-");
  return {
    productName: title.trim(), listingPrice: Math.round(price * 100) / 100, description: description.trim(), brand: brand.trim(),
    condition, size, color: color || null, category: kind, categoryMeta,
  };
}

// What only the server may say about an item. An item it has never seen starts with nothing.
const facts = ({ match, filled, why } = { match: null, filled: {}, why: "" }) => ({ match, filled, why });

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
    const { id, photoIds, title, brand, category, color, size, condition, price, quantity, description, ship, answer, sizeOk, checked } = item;
    const valid = isText(title, LIMITS.title) && isText(brand, LIMITS.brand) && isText(description, LIMITS.description) &&
      isBlankOr(category, CATEGORIES) && isBlankOr(color, colors.map(({ value }) => value)) && isBlankOr(condition, CONDITIONS) &&
      typeof size === "string" && (price === null || (Number.isFinite(price) && price >= 0)) &&
      (quantity === null || (Number.isSafeInteger(quantity) && quantity >= 1)) &&
      isBlankOr(ship, ["prepaid", "own"]) && [null, "yes", "no"].includes(answer) && typeof sizeOk === "boolean" && typeof checked === "boolean";
    if (!valid) return refuse("One of your items has a detail we can't save. Check it and try again.");
    // A size left over from another category is dropped
    items.push({ id, photoIds, title, brand, category, color, size: sizeOptions(category).includes(size) ? size : "", condition, price, quantity, description, ship, answer, sizeOk, checked });
  }

  const photoIds = [...edits.unsorted, ...items.flatMap((item) => item.photoIds)];
  if (!photoIds.every(isId) || new Set(photoIds).size !== photoIds.length || new Set(items.map(({ id }) => id)).size !== items.length) {
    return refuse("A photo or item is listed twice or can't be read. Refresh the page and try again.");
  }
  return { cleaned: { rev: edits.rev, ship: edits.ship, unsorted: edits.unsorted, items } };
}

/** Every answer carries the whole desk, so the page has one way to redraw. Only photos, label prices, and requests we couldn't read, come back without it. */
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

  app.post("/api/bulk/sort", verifyAuth, route(async (req, res) => send(res, await bulk.startSort(req.token.uid))));
  app.delete("/api/bulk/sort", verifyAuth, route(async (req, res) => send(res, await bulk.cancelSort(req.token.uid))));

  // Each upload can hold 10 MB while it waits its turn
  const uploading = new Map();
  const limitUploads = (req, res, next) => {
    const { uid } = req.token;
    const count = uploading.get(uid) ?? 0;
    if (count >= UPLOADS_AT_ONCE) return res.status(429).json({ code: "busy", message: "Too many photos at once. Please try again." });
    uploading.set(uid, count + 1);
    res.once("close", () => (uploading.get(uid) > 1 ? uploading.set(uid, uploading.get(uid) - 1) : uploading.delete(uid)));
    next();
  };
  // Login first, so a stranger's 10 MB is never read. Any type: some phones send none, and what's inside decides.
  app.put("/api/bulk/photos/:id", verifyAuth, limitUploads, express.raw({ type: () => true, limit: "10mb" }), route(async (req, res) => {
    send(res, await bulk.savePhoto(req.token.uid, req.params.id, req.body));
  }));
  app.get("/api/bulk/labels", verifyAuth, route(async (req, res) => send(res, await bulk.labelPrices(req.token.uid, String(req.query.kinds ?? "").split(",")))));
  app.post("/api/bulk/items/:id/post", verifyAuth, route(async (req, res) => send(res, await bulk.postItem(req.token.uid, req.params.id, req.body?.labelCost))));
}

module.exports = { createBulkUpload, registerBulkRoutes };
