"use strict";

// What the admin review pages share: the table, the side panel, the photo
// viewer and the rules for sending a decision. Each page passes in its own
// data, markup and decisions. The HTML must use the element ids below.
// authentication-review.js predates this file and still has its own copy.

import { checkUserStatus } from "../../auth/auth.js";
import { auth } from "../../api/firebase-client.js";
import { escapeHtml } from "../../core/escapeHtml.js";

const listEl = document.getElementById("review-list");
const guardEl = document.getElementById("not-authorized");
const statsEl = document.getElementById("review-stats");
const queueEl = document.getElementById("review-queue");
const rowsEl = document.getElementById("review-rows");
const searchEl = document.getElementById("review-search");
// Optional: only pages that list more than one kind of item have it.
const statusEl = document.getElementById("review-status-filter");
const noMatchEl = document.getElementById("review-no-match");
const panelEl = document.getElementById("review-panel");
const panelBodyEl = document.getElementById("review-panel-body");

export const shortId = (id) => `#${id.slice(-8)}`;

export function formatDate(ms) {
  if (!ms) return "--";
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function photoGrid(urls) {
  if (urls.length === 0) return `<p class="review-muted">No photos submitted.</p>`;

  const photos = urls.map((url, index) => `
    <button type="button" class="review-photo" data-image-index="${index}" aria-label="Open photo ${index + 1} of ${urls.length}">
      <img src="${escapeHtml(url)}" alt="" />
    </button>
  `);
  return `<div class="review-images">${photos.join("")}</div>`;
}

// Item names and photo links come from sellers and buyers, so every value goes
// through escapeHtml: these pages run in an admin's session.
export function itemCell(item, meta) {
  // lazy: the photos are full size, so a long list only downloads the ones near the screen.
  const thumb = item.photoUrls[0]
    ? `<img class="review-thumb" loading="lazy" src="${escapeHtml(item.photoUrls[0])}" alt="" />`
    : `<span class="review-thumb"></span>`;

  return `
    <div class="review-cell">
      ${thumb}
      <span class="review-item-name">
        ${escapeHtml(item.itemName)}
        <span class="review-meta">${escapeHtml(meta)}</span>
      </span>
    </div>
  `;
}

export async function adminRequest(url, options = {}) {
  // Force refresh -- the server re-verifies whatever JWT is sent, and a
  // cached token issued before the admin claim was granted won't carry it.
  const idToken = await auth.currentUser.getIdToken(true);
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
  });

  const result = await response.json().catch(() => ({}));
  // fetch only rejects on network errors, so a refusal (403, 500) must be checked for.
  if (!response.ok) throw new Error(result.message || `The server returned an error (${response.status})`);
  return result;
}

/**
 * fetchItems()                      -> [{ id, photoUrls, ... }] in display order
 * renderStats(items)                fills the number tiles
 * renderRow(item)                   -> <tr data-search="..." data-status="..."> with a [data-open-item] button
 * renderCard(item)                  -> <article class="review-card" data-item-id="...">, with at most
 *                                      one [data-draft] field (notes, an amount): kept when the
 *                                      panel closes, and passed below as `notes`
 * confirmAction(item, action, notes) -> false to stop before anything is sent
 * sendAction(item, action, notes)   saves the decision, throws if it was refused
 * labelOf(item)                     optional: what messages call an item (default: its short order number)
 */
export async function startReviewQueue({
  emptyMessage, fetchItems, renderStats, renderRow, renderCard, confirmAction, sendAction,
  labelOf = (item) => shortId(item.id),
}) {
  let itemsById = new Map();
  // Kept after an item leaves the list, so "already decided" can still name it.
  const labels = new Map();
  const label = (id) => labels.get(id) || shortId(id);
  // Items with a decision still sending. Their buttons stay off, so a second
  // click can't send it twice.
  const pendingIds = new Set();
  // id -> unsent notes, so closing the panel doesn't lose them.
  const draftNotes = new Map();
  let latestLoad;
  let openedRowIndex = 0;

  let photos = [];
  let photoIndex = 0;
  let photoOpener;

  // Inside the dialog, not <body>: a modal dialog sits in the browser's top
  // layer, so anything outside it would render underneath.
  const viewerEl = document.createElement("div");
  viewerEl.className = "carousel-modal";
  viewerEl.hidden = true;
  viewerEl.innerHTML = `
    <button type="button" class="carousel-close" aria-label="Close photo">&times;</button>
    <button type="button" class="carousel-prev" aria-label="Previous photo">&#8249;</button>
    <img class="carousel-image" alt="Submitted item" />
    <button type="button" class="carousel-next" aria-label="Next photo">&#8250;</button>
  `;
  panelEl.appendChild(viewerEl);

  function showPhoto(index) {
    photoIndex = (index + photos.length) % photos.length;
    viewerEl.querySelector(".carousel-image").src = photos[photoIndex];
    if (!viewerEl.hidden) return;

    viewerEl.hidden = false;
    // The photo covers the panel, so the keyboard mustn't reach the buttons behind it.
    for (const el of panelEl.children) el.inert = el !== viewerEl;
    viewerEl.querySelector(".carousel-close").focus();
  }

  function closePhoto() {
    if (viewerEl.hidden) return;
    viewerEl.hidden = true;
    for (const el of panelEl.children) el.inert = false;
    photoOpener.focus();
  }

  // The card on screen, or null when the panel is closed (its old card stays in the DOM).
  function openCard() {
    return panelEl.open ? panelBodyEl.querySelector(".review-card") : null;
  }

  function updateActionButtons() {
    const card = openCard();
    card?.querySelectorAll("[data-action]").forEach((button) => {
      button.disabled = pendingIds.has(card.dataset.itemId);
    });
  }

  function openPanel(id) {
    panelBodyEl.innerHTML = renderCard(itemsById.get(id));
    const notesEl = panelBodyEl.querySelector("[data-draft]");
    if (notesEl) notesEl.value = draftNotes.get(id) || "";
    if (!panelEl.open) panelEl.showModal();
    updateActionButtons();
  }

  function visibleOpenButtons() {
    return [...rowsEl.querySelectorAll("tr:not([hidden]) .review-open-btn")];
  }

  // The browser returns focus to the button that opened the panel, unless a
  // refresh redrew the table. Then use the same spot: that row, or the next if it's gone.
  function restoreFocus() {
    if (rowsEl.contains(document.activeElement)) return;
    const buttons = visibleOpenButtons();
    (buttons[openedRowIndex] || buttons.at(-1) || searchEl).focus();
  }

  // Only toggles rows already in the table, so typing costs no requests.
  function applySearch() {
    const term = searchEl.value.trim().toLowerCase();
    const status = statusEl?.value || "";
    let visible = 0;
    for (const row of rowsEl.rows) {
      row.hidden = !row.dataset.search.includes(term) || (status !== "" && row.dataset.status !== status);
      if (!row.hidden) visible += 1;
    }
    noMatchEl.hidden = visible > 0;
  }

  function render(items) {
    itemsById = new Map(items.map((item) => [item.id, item]));
    // An id that left the lists was decided, so it can't be sent twice; if it comes back later, it's a new decision.
    for (const id of pendingIds) if (!itemsById.has(id)) pendingIds.delete(id);
    for (const item of items) labels.set(item.id, labelOf(item));
    renderStats(items);
    queueEl.hidden = items.length === 0;
    rowsEl.innerHTML = items.map(renderRow).join("");
    listEl.innerHTML = items.length > 0 ? "" : `
      <div class="review-empty">
        <i class="bi bi-check2-circle" aria-hidden="true"></i>
        <h2>Queue is clear</h2>
        <p>${emptyMessage}</p>
      </div>
    `;
    // Re-apply after every reload so a decision keeps the current search.
    applySearch();
  }

  function load() {
    const current = (async () => {
      const items = await fetchItems();
      // If a newer load has started, wait for it: drawing this older answer
      // could bring back an item that was just decided.
      if (current !== latestLoad) return latestLoad;
      render(items);
    })();
    latestLoad = current;
    return current;
  }

  function showAlreadyDecided(id) {
    if (openCard()?.dataset.itemId === id) panelEl.close();
    alert(`${label(id)} isn't waiting on a decision any more. You or another admin may have already decided it.`);
  }

  async function handleAction(card, action) {
    const id = card.dataset.itemId;
    const item = itemsById.get(id);
    const notes = card.querySelector("[data-draft]")?.value.trim() || "";

    // A refresh can drop an item while its panel is open.
    if (!item) {
      showAlreadyDecided(id);
      return;
    }

    if (pendingIds.has(id) || !confirmAction(item, action, notes)) return;

    pendingIds.add(id);
    updateActionButtons();
    try {
      await sendAction(item, action, notes);
    } catch (error) {
      // It may be decided anyway: the server's reply can get lost, or another
      // admin got there first. Refresh to find out before saying it failed.
      await load().catch((loadError) => console.error("Failed to refresh the queue:", loadError));
      pendingIds.delete(id);
      updateActionButtons();
      if (itemsById.has(id)) throw error;
      console.error("Reviewer action failed:", error);
      showAlreadyDecided(id);
      return;
    }
    draftNotes.delete(id);

    try {
      await load();
    } catch (error) {
      console.error("Failed to refresh the queue:", error);
      // The decision is saved, so its buttons stay off: sending it again would repeat it.
      alert(`Your decision on ${label(id)} was saved, but the list couldn't refresh. Reload the page to see the latest.`);
      return;
    }

    pendingIds.delete(id);
    // The admin may have closed the panel or opened another item while this ran.
    if (openCard()?.dataset.itemId !== id) return;
    if (itemsById.has(id)) openPanel(id);
    else panelEl.close();
  }

  function wireEvents() {
    searchEl.addEventListener("input", applySearch);
    statusEl?.addEventListener("change", applySearch);
    // A link ending in a filter value, like #failed from the admin dashboard, opens with that filter on.
    const linked = location.hash.slice(1);
    if (statusEl && [...statusEl.options].some((option) => option.value === linked)) statusEl.value = linked;

    rowsEl.addEventListener("click", (event) => {
      const button = event.target.closest("[data-open-item]");
      if (!button) return;
      openedRowIndex = visibleOpenButtons().indexOf(button);
      openPanel(button.dataset.openItem);
    });

    panelEl.addEventListener("input", (event) => {
      if (event.target.matches("[data-draft]")) {
        draftNotes.set(openCard().dataset.itemId, event.target.value);
      }
    });

    // Selecting note text and letting go outside the panel also counts as a backdrop
    // click, so remember where the press started or the panel closes mid-selection.
    let pressedBackdrop = false;
    panelEl.addEventListener("pointerdown", (event) => {
      pressedBackdrop = event.target === panelEl;
    });

    panelEl.addEventListener("click", (event) => {
      // A click on the dimmed backdrop lands on the <dialog> element itself.
      const clickedBackdrop = event.target === panelEl && pressedBackdrop;
      if (clickedBackdrop || event.target.closest(".review-panel-close")) {
        panelEl.close();
        return;
      }

      if (event.target === viewerEl || event.target.closest(".carousel-close")) return closePhoto();
      if (event.target.closest(".carousel-prev")) return showPhoto(photoIndex - 1);
      if (event.target.closest(".carousel-next")) return showPhoto(photoIndex + 1);

      const photoButton = event.target.closest(".review-photo");
      if (photoButton) {
        photoOpener = photoButton;
        photos = itemsById.get(openCard().dataset.itemId)?.photoUrls || [];
        if (photos.length > 0) showPhoto(Number(photoButton.dataset.imageIndex));
        return;
      }

      const button = event.target.closest("button[data-action]");
      if (!button) return;

      const card = button.closest(".review-card");
      handleAction(card, button.dataset.action).catch((error) => {
        console.error("Reviewer action failed:", error);
        alert(`Action failed for ${label(card.dataset.itemId)}: ${error.message}`);
      });
    });

    panelEl.addEventListener("keydown", (event) => {
      if (viewerEl.hidden) return;
      if (event.key === "ArrowRight") showPhoto(photoIndex + 1);
      if (event.key === "ArrowLeft") showPhoto(photoIndex - 1);
    });

    // Escape fires "cancel" on the dialog. With a photo open it should close
    // the photo only, not the whole panel.
    panelEl.addEventListener("cancel", (event) => {
      if (viewerEl.hidden) return;
      event.preventDefault();
      closePhoto();
    });

    panelEl.addEventListener("close", () => {
      // Otherwise a photo left open would cover the next item.
      closePhoto();
      restoreFocus();
    });
  }

  try {
    if (!(await checkUserStatus())) {
      // Back to the same list after signing in, e.g. an email's link to one filter.
      window.location.href = `/login?returnTo=${encodeURIComponent(location.pathname + location.hash)}`;
      return;
    }

    // UX-only gate -- the real check is on the server, on every /api/admin route.
    const { claims } = await auth.currentUser.getIdTokenResult(true);
    if (claims.admin !== true) {
      guardEl.style.display = "block";
      listEl.style.display = "none";
      return;
    }

    document.getElementById("review-queues").hidden = false;
    statsEl.hidden = false;
    wireEvents();
    await load();
  } catch (error) {
    console.error("Failed to load the review queue:", error);
    listEl.innerHTML = `<p class="default-paragraph">Couldn't load this list. Refresh to try again.</p>`;
  }
}
