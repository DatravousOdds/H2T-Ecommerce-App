"use strict";

// Which product a style code or a name belongs to, from the KicksDB (StockX)
// catalogue. The free plan allows 1,000 requests a month for the whole site, so
// each code or name is asked about once and the answer kept in catalogSkus. One
// that wasn't found is asked about again after a month, in case it's a new release.

const { kicksFetch, kicksPaused } = require("../kicksdb");

const MISS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
// A check waits for this, so a slow catalogue can't hold it up for long. Real
// answers took 0.5 to 4 s, and one over 8 s.
const WAIT_MS = 15_000;
// Search isn't exact, so the right shoe can come a long way down. More results
// cost no more requests.
const RESULTS = 50;

const text = (value, length) => String(value ?? "").slice(0, length);

// Printed codes are read reliably, so only spacing, dashes and O for zero are
// forgiven. A "code" with no digit is a word like N/A, so it counts as unread.
function printed(value = "") {
  // Looked for before O becomes 0, or COTTON would have one
  return /\d/.test(value) ? value.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/O/g, "0") : "";
}
// One product can carry more than one code, written "BZ0057/B75806"
const skus = (item) => String(item?.sku ?? "").split("/").map(printed).filter(Boolean);
// Shown in the browser, so only a whole https address
const photo = (url) => (typeof url === "string" && url.length <= 500 && URL.canParse(url) && new URL(url).protocol === "https:" ? url : null);
const words = (value) => [...new Set(text(value, 300).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]+/gu))];
// One way of writing each name, whatever its capitals, marks or spacing
const nameKey = (name) => words(name).join(" ");
const titleOf = (item) => item.title || item.model;

/**
 * @param {{db:Object, apiKey:string, now?:()=>number, spend?:(what:"code"|"name")=>Promise<boolean>}} options
 *   spend is asked before every request, and answers false when it may not be made
 */
function createCatalog({ db, apiKey, now = Date.now, spend = async () => true }) {
  const records = db.collection("catalogSkus");
  const isFresh = (miss) => now() - miss.checkedAt < MISS_KEPT_MS;
  const found = (item) => ({
    status: "found", sku: text(item.sku, 40), brand: text(item.brand, 40), name: text(titleOf(item), 120), image: photo(item.image),
    ...(typeof item.gender === "string" && item.gender && { gender: text(item.gender, 20).toLowerCase() }),
    checkedAt: now(),
  });
  // An answer we can't keep is still the right answer for this check
  const keep = (id, record) => records.doc(id).set(record).catch((error) => console.error(`Couldn't keep the catalogue answer for ${id}:`, error.message));

  // One request. null when the catalogue can't tell us anything.
  async function search(query, what) {
    if (!apiKey) return null;
    try {
      // First, because it throws on half an emoji and nothing should be counted for that
      const url = `https://api.kicks.dev/v3/stockx/products?query=${encodeURIComponent(query)}&limit=${RESULTS}`;
      if (!await spend(what)) throw new Error("requests are paused, or used up for this month");
      const response = await kicksFetch(url, apiKey, { signal: AbortSignal.timeout(WAIT_MS) });
      if (!response.ok) throw new Error(`KicksDB answered ${response.status}`);
      const items = (await response.json()).data;
      if (!Array.isArray(items)) throw new Error("KicksDB answered without a list");
      return items;
    } catch (error) {
      console.error(`Catalogue lookup of ${query} failed:`, error.message);
      return null;
    }
  }

  // key: the code as printed() writes it, which is also the record's id.
  // code: the code as read, which is what the catalogue is searched for.
  // Answers { status: "found", sku, brand, name, image, gender? } or a status of
  // "missing", "unclear" (only part of a code matched) or "unavailable".
  async function findStyle(key, code) {
    const saved = (await records.doc(key).get()).data();
    // A found code is proven by its exact match, however the tag was read. A
    // miss only says something about the spelling that was searched for.
    if (saved && (saved.status === "found" || (saved.query === code && isFresh(saved)))) return saved;

    const items = await search(code, "code");
    // An answer that couldn't have shown a match proves nothing
    if (!items || (items.length && !items.some((item) => skus(item).length))) return { status: "unavailable" };
    const match = items.find((item) => skus(item).includes(key));
    const record = match
      ? found(match)
      : { status: items.some((item) => skus(item).some((one) => one.includes(key) || key.includes(one))) ? "unclear" : "missing", query: code, checkedAt: now() };
    await keep(key, record);
    return record;
  }

  // The product whose title is closest to a name. Only a suggestion: a person has
  // to say it's right. The product is kept under its own code, so its tag is free later.
  async function findByName(name) {
    const wanted = words(name);
    if (!wanted.length) return { status: "missing" };
    const id = `name_${nameKey(name)}`; // lower case, so it can't be a code's record
    const saved = (await records.doc(id).get()).data();
    if (saved && (saved.status === "found" || isFresh(saved))) return saved;

    const items = await search(name, "name");
    if (!items) return { status: "unavailable" };
    let best = null;
    // Search always answers with something, so half the words at least have to be there
    let most = wanted.length / 2;
    for (const item of items) {
      if (!skus(item).length || !titleOf(item)) continue;
      const title = words(titleOf(item));
      const shared = wanted.filter((word) => title.includes(word)).length;
      // The first of equals wins, because results come best first
      if (best ? shared > most : shared >= most) [best, most] = [item, shared];
    }
    const record = best ? found(best) : { status: "missing", checkedAt: now() };
    await keep(id, record);
    if (best) {
      const [key] = skus(best);
      // Never over a product already there: two products can carry one code
      if ((await records.doc(key).get()).data()?.status !== "found") await keep(key, record);
    }
    return record;
  }

  return { findStyle, findByName };
}

/**
 * The month's KicksDB requests, counted in one place for the whole site. Counts
 * first and asks second, so a crash wastes one request and never overspends.
 * shortcut: counts calendar months in UTC, change it if KicksDB's month starts on another day
 * @param {{db:Object, limits:Object<string,number>, now?:()=>number}} options
 *   limits: how high the shared count may go for each kind of request
 */
function createSpend({ db, limits, now = Date.now }) {
  const ref = db.collection("apiBudgets").doc("kicksdb");
  // One at a time: a batch asks up to 10 at once, and they would fight over the record
  let last = Promise.resolve();
  return function spend(what) {
    const answer = last.then(() => db.runTransaction(async (tx) => {
      // A paused request is never sent, so it isn't counted
      if (kicksPaused()) return false;
      const month = new Date(now()).toISOString().slice(0, 7);
      const saved = (await tx.get(ref)).data();
      const used = saved?.month === month ? saved.used : 0;
      if (!(used < limits[what])) return false;
      tx.set(ref, { month, used: used + 1 });
      return true;
    }));
    last = answer.catch(() => {});
    return answer;
  };
}

module.exports = { createCatalog, createSpend, nameKey, printed };
