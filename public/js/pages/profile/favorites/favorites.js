"use strict";

import { db, collection, getDocs } from "../../../api/firebase-client.js";
import { escapeHtml } from "../../../core/escapeHtml.js";


/**
 * Schema assumption (favorites/{userId}/items/{itemId} is being designed
 * separately right now -- this is the shape being assumed until confirmed):
 *   - the item doc's Firestore ID IS the listingId itself, not a random
 *     auto-id -- so removing a favorite or checking "is this favorited"
 *     is a direct doc lookup, not a query
 *   - each doc denormalizes the listing's display fields, mirroring how
 *     order.item already does this elsewhere in the app, rather than
 *     storing just a bare reference and requiring a second lookup to render:
 *       { listingId, productName, listingPrice, brand, category,
 *         images: [{ url }], addedAt }
 *
 * If the real write-side schema ends up different, only the two small
 * read sites below (favoriteCardHTML, fetchFavorites) need to change --
 * everything else here is shape-agnostic.
 */

function favoriteCardHTML(favorite) {
  const imageUrl = favorite.images?.[0]?.url || "/images/HypebeastBG.jpeg";

  return `
    <div class="pro" role="listitem" data-listing-id="${escapeHtml(favorite.id)}">
      <div class="product-image">
        <div class="liked" data-remove-favorite="${escapeHtml(favorite.id)}">
          <i class="fa-solid fa-heart"></i>
        </div>
        <img src="${escapeHtml(imageUrl)}" class="image-custom" alt="${escapeHtml(favorite.productName || "")}" />
      </div>
      <div class="des">
        <div class="price-description">
          <p class="product-name">${escapeHtml(favorite.productName || "Untitled listing")}</p>
          <h5>$${Number(favorite.listingPrice || 0).toFixed(2)}</h5>
        </div>
      </div>
    </div>
  `;
}

// Mirrors favoriteCardHTML's structure (image + name/price lines) so the
// grid doesn't reflow when real cards swap in.
function favoriteSkeletonHTML() {
  return `
    <div class="pro skeleton-item">
      <div class="product-image">
        <div class="skeleton skeleton-image"></div>
      </div>
      <div class="des">
        <div class="price-description">
          <span class="skeleton skeleton-line medium"></span>
          <span class="skeleton skeleton-line short"></span>
        </div>
      </div>
    </div>
  `;
}

function renderSkeletons(count = 8) {
  const emptyState = document.querySelector("#favorites .empty-state");
  const grid = document.querySelector("#favorites .favorite-grid");

  if (emptyState) emptyState.hidden = true;
  if (grid) {
    grid.hidden = false;
    grid.innerHTML = Array.from({ length: count }, favoriteSkeletonHTML).join("");
  }
}

function showEmptyState() {
  const emptyState = document.querySelector("#favorites .empty-state");
  const grid = document.querySelector("#favorites .favorite-grid");

  if (emptyState) emptyState.hidden = false;
  if (grid) grid.hidden = true;
}

function showGrid(favorites) {
  const emptyState = document.querySelector("#favorites .empty-state");
  const grid = document.querySelector("#favorites .favorite-grid");

  if (emptyState) emptyState.hidden = true;
  if (grid) {
    grid.hidden = false;
    grid.innerHTML = favorites.map(favoriteCardHTML).join("");
  }
}

async function fetchFavorites(userId) {
  const itemsRef = collection(db, "favorites", userId, "items");
  const snapshot = await getDocs(itemsRef);
  return snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
}

// Routed through the server, not a direct client-side deleteDoc -- the
// favorites/{userId}/items delete alone is fine on its own (a user can
// always write their own favorites subcollection), but it needs to be
// paired with decrementing favoritesCount on the listing doc, which
// Firestore rules don't let a non-owner write directly. See
// app.delete("/favorites/:listingId") in server.js.
async function removeFavorite(listingId, idToken) {
  const response = await fetch(`/favorites/${listingId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || "Failed to remove favorite");
  }
}

function wireRemoveButtons(idToken) {
  const grid = document.querySelector("#favorites .favorite-grid");
  if (!grid) return;

  grid.addEventListener("click", async (e) => {
    const removeBtn = e.target.closest("[data-remove-favorite]");
    if (!removeBtn) return;

    // The whole card navigates to the product page on click -- removing
    // a favorite shouldn't also trigger that navigation.
    e.stopPropagation();

    const listingId = removeBtn.dataset.removeFavorite;

    try {
      await removeFavorite(listingId, idToken);
      const card = removeBtn.closest(".pro");
      if (card) card.remove();

      const remaining = grid.querySelectorAll(".pro").length;
      if (remaining === 0) showEmptyState();
    } catch (error) {
      console.error("Error removing favorite:", error);
    }
  });

  // The card itself navigates to the product page -- wired here since the
  // cards are rendered dynamically and didn't exist at page-load time for
  // any earlier listener to attach to.
  grid.addEventListener("click", (e) => {
    const card = e.target.closest(".pro");
    if (!card || e.target.closest("[data-remove-favorite]")) return;
    window.location.href = `/shop/product.html?id=${card.dataset.listingId}`;
  });
}

export async function initFavorites(userData) {
  if (!userData?.userId) return;

  renderSkeletons();

  try {
    const favorites = await fetchFavorites(userData.userId);

    if (favorites.length === 0) {
      showEmptyState();
    } else {
      showGrid(favorites);
    }

    wireRemoveButtons(userData.idToken);
  } catch (error) {
    console.error("Error loading favorites:", error);
    showEmptyState();
  }
}