"use strict";

// The listings part of a seller's profile: brand circles, search, size, sort
// and Show more. Every listing is already loaded, so filtering happens here
// with no extra database reads.

import { escapeHtml } from "../core/escapeHtml.js";
import { setButtonLoading } from "../components/pageLoader.js";

const PAGE_SIZE = 20;
const MAX_BRANDS = 12;
// A handful of items is quicker to look at than to filter.
const MIN_LISTINGS_FOR_FILTERS = 8;
const LETTER_SIZES = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL"];

// Sellers type these by hand: "Pokémon" has to match "pokemon".
const fold = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const brandKey = (brand) => fold(brand).replace(/[^\p{L}\p{N}]/gu, "");
const photoOf = (listing) => listing.images?.[0]?.url;
const priceOf = (listing) => Number(listing.listingPrice) || 0;
// A collectible's "size" is really its type (e.g. "Trading Cards").
const sizeOf = (listing) => (listing.category === "collectibles" ? "" : String(listing.size ?? "").trim());

export function groupBrands(listings) {
  const groups = new Map();
  for (const listing of listings) {
    const key = brandKey(listing.brand);
    if (!key || key === "other") continue;
    const group = groups.get(key) ?? { key, name: String(listing.brand).trim(), photo: "", count: 0 };
    group.count += 1;
    group.photo ||= photoOf(listing) || "";
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count).slice(0, MAX_BRANDS);
}

// XS before S before M, then shoe sizes by number, then anything else.
export function sortSizes(listings) {
  const rank = (size) => {
    const letter = LETTER_SIZES.indexOf(size.toUpperCase());
    if (letter >= 0) return letter;
    return Number.isNaN(Number(size)) ? 10000 : 100 + Number(size);
  };
  return [...new Set(listings.map(sizeOf).filter(Boolean))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function filterListings(listings, { brand = "", search = "", size = "", sort = "" }) {
  const words = fold(search).split(/\s+/).filter(Boolean);
  const matches = listings.filter((listing) => {
    const text = fold(`${listing.brand ?? ""} ${listing.productName ?? ""}`);
    return (!brand || brandKey(listing.brand) === brand)
      && (!size || sizeOf(listing) === size)
      && words.every((word) => text.includes(word));
  });
  if (sort === "low") matches.sort((a, b) => priceOf(a) - priceOf(b));
  if (sort === "high") matches.sort((a, b) => priceOf(b) - priceOf(a));
  return matches;
}

// Resolves once the photos are downloaded. Capped, so one slow or broken
// photo can't hold back the items.
function photosReady(listings) {
  const loads = listings.map(photoOf).filter(Boolean).map((url) => new Promise((resolve) => {
    const image = new Image();
    image.onload = image.onerror = resolve;
    image.src = url;
  }));
  return Promise.race([Promise.all(loads), new Promise((resolve) => setTimeout(resolve, 4000))]);
}

export function initSellerShop(listings, renderTile) {
  const filtersEl = document.getElementById("seller-filters");
  const brandsEl = document.getElementById("seller-brands");
  const searchEl = document.getElementById("seller-search");
  const sizeEl = document.getElementById("seller-size");
  const sortEl = document.getElementById("seller-sort");
  const countEl = document.getElementById("seller-results-count");
  const gridEl = document.getElementById("seller-listings-grid");
  const moreEl = document.getElementById("seller-show-more");

  // Left behind by the last visit to this page, so Back from an item returns
  // to the same filters, items and spot.
  const saved = history.state?.sellerShop;
  const brands = groupBrands(listings);
  const sizes = sortSizes(listings);
  let brand = brands.some(({ key }) => key === saved?.brand) ? saved.brand : "";
  let shown = Math.max(PAGE_SIZE, Number(saved?.shown) || 0);
  let results = [];
  // Changes with every filter, so a Show more that finishes late is ignored.
  let version = 0;

  const circle = (key, name, photo, count) => `
    <button type="button" class="seller-brand" data-brand="${escapeHtml(key)}" aria-pressed="${key === brand}">
      <span class="seller-brand-photo">${photo ? `<img src="${escapeHtml(photo)}" alt="" loading="lazy" />` : ""}</span>
      <span class="seller-brand-name">${escapeHtml(name)}</span>
      <span class="seller-brand-count">${count}<span class="visually-hidden"> items</span></span>
    </button>`;
  brandsEl.innerHTML = circle("", "All", photoOf(listings.find(photoOf) ?? {}), listings.length)
    + brands.map(({ key, name, photo, count }) => circle(key, name, photo, count)).join("");
  brandsEl.hidden = brands.length < 2;
  sizeEl.insertAdjacentHTML("beforeend", sizes.map((size) =>
    `<option value="${escapeHtml(size)}">${size.toUpperCase() === "OS" ? "One size" : `Size ${escapeHtml(size)}`}</option>`).join(""));
  sizeEl.hidden = sizes.length < 2;
  filtersEl.hidden = listings.length < MIN_LISTINGS_FOR_FILTERS;

  if (saved) {
    searchEl.value = saved.search ?? "";
    sizeEl.value = sizes.includes(saved.size) ? saved.size : "";
    sortEl.value = saved.sort ?? "";
  }

  function draw() {
    version += 1;
    setButtonLoading(moreEl, false);
    results = filterListings(listings, { brand, search: searchEl.value, size: sizeEl.value, sort: sortEl.value });
    countEl.textContent = `${results.length} ${results.length === 1 ? "item" : "items"}`;
    gridEl.innerHTML = results.length ? results.slice(0, shown).map(renderTile).join("") : `
      <div class="seller-listings-state">
        <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <h3>No items match</h3>
        <p>Try another word, brand or size.</p>
        <button type="button" class="btn btn-secondary" id="seller-clear-filters">Clear filters</button>
      </div>`;
    moreEl.hidden = results.length <= shown;
  }

  function pickBrand(key) {
    brand = key;
    brandsEl.querySelectorAll(".seller-brand").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.brand === key));
    });
    startOver();
  }

  function startOver() {
    shown = PAGE_SIZE;
    draw();
  }

  brandsEl.addEventListener("click", (event) => {
    const button = event.target.closest(".seller-brand");
    if (button) pickBrand(button.dataset.brand);
  });
  searchEl.addEventListener("input", startOver);
  sizeEl.addEventListener("change", startOver);
  sortEl.addEventListener("change", startOver);

  moreEl.addEventListener("click", async () => {
    const started = version;
    const next = results.slice(shown, shown + PAGE_SIZE);
    setButtonLoading(moreEl, true);
    // Only the first photos shoppers will see; the rest load as they scroll.
    await photosReady(next.slice(0, 5));
    if (started !== version) return;

    setButtonLoading(moreEl, false);
    shown += next.length;
    moreEl.hidden = results.length <= shown;
    gridEl.insertAdjacentHTML("beforeend", next.map(renderTile).join(""));
    // The button moved down or went away, so keyboards continue at the first new item.
    gridEl.children[shown - next.length]?.focus({ preventScroll: true });
  });

  gridEl.addEventListener("click", (event) => {
    if (event.target.closest("#seller-clear-filters")) {
      searchEl.value = "";
      sizeEl.value = "";
      pickBrand("");
      searchEl.focus();
    } else if (event.target.closest("a")) {
      history.replaceState({ ...history.state, sellerShop: {
        brand, shown, search: searchEl.value, size: sizeEl.value, sort: sortEl.value, scroll: scrollY
      } }, "");
    }
  });

  draw();
  if (saved) scrollTo(0, saved.scroll || 0);
}
