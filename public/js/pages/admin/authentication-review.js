"use strict";

import { checkUserStatus } from "../../auth/auth.js";
import {
  auth,
  collection,
  db,
  getDocs,
  query,
  where,
} from "../../api/firebase-client.js";
import { getUserProfile } from "../../core/global.js";
import { escapeHtml } from "../../core/escapeHtml.js";


const REVIEWABLE_STATUSES = ["submitted", "pending_review", "needs_manual_review"];


const listEl = document.getElementById("review-list");
const guardEl = document.getElementById("not-authorized");
const statsEl = document.getElementById("review-stats");
const queueEl = document.getElementById("review-queue");
const rowsEl = document.getElementById("review-rows");
const searchEl = document.getElementById("review-search");
const statusFilterEl = document.getElementById("review-status-filter");
const noMatchEl = document.getElementById("review-no-match");
const panelEl = document.getElementById("review-panel");
const panelBodyEl = document.getElementById("review-panel-body");

const STATUS_LABELS = {
  submitted: "Submitted",
  pending_review: "Pending review",
  needs_manual_review: "Needs manual review",
};


// requestId -> { data, sellerProfile }. The table only shows a summary, so the
// side panel and the photo carousel read the full request from here instead of
// refetching it or embedding it in the DOM.
let requestsById = new Map();
// Requests with an action still running. Their buttons stay off, so a second
// click can't notify the seller twice or race the AI match's status update.
const pendingIds = new Set();
// userId -> profile promise, so reloading after each decision doesn't refetch every seller.
const sellerProfiles = new Map();
// requestId -> unsent notes, so closing the panel doesn't lose them.
const draftNotes = new Map();
let latestLoad;
let openedRowIndex = 0;
const carouselState = { images: [], index: 0 };
let carouselModal;
let carouselImageEl;

// The server only checks how many photos were sent, so skip entries without a url.
function usableImages(request) {
  return (request.images || []).filter((img) => img?.url);
}

function primaryImage(images) {
  return images.find((img) => img.isPrimary) || images[0] || null;
}

// createdAt is a Firestore serverTimestamp() -- comes back as a Timestamp
// object with .toDate(), same shape/convention used for this same field in
// the seller-facing authentication.js list.
function toDate(timestamp) {
  return timestamp?.toDate ? timestamp.toDate() : null;
}

function formatSubmittedDate(request) {
  const submittedDate = toDate(request.createdAt);
  if (!submittedDate) return "--";

  return submittedDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Run AI Match lives here, next to the result it refreshes, so the footer
// holds only the three decisions.
function matchBlock(request) {
  const topMatch = request.matches?.[0];
  const runMatchButton = `<button type="button" class="run-match-btn" data-action="run-match">Run AI match</button>`;

  if (!topMatch) {
    return `
      <div class="review-match">
        <p class="review-match-text review-muted">No match found${request.status === "submitted" ? " (not yet analyzed)" : ""}</p>
        ${runMatchButton}
      </div>
    `;
  }

  // The seller supplies this url and escapeHtml doesn't stop "javascript:" links.
  const angleUrl = topMatch.matchedSubmittedImageUrl?.startsWith("https://")
    ? topMatch.matchedSubmittedImageUrl
    : null;

  return `
    <div class="review-match">
      ${topMatch.imageUrl ? `<img src="${escapeHtml(topMatch.imageUrl)}" alt="Matched listing" />` : ""}
      <div class="review-match-text">
        <p><span class="review-num">${(topMatch.score * 100).toFixed(1)}%</span> confidence</p>
        <p class="review-meta">Listing ${escapeHtml(topMatch.listingId)}</p>
        ${angleUrl ? `<p><a href="${escapeHtml(angleUrl)}" target="_blank" rel="noopener">View matching angle</a></p>` : ""}
      </div>
      ${runMatchButton}
    </div>
  `;
}

// Category and tier lead the list, then whatever detail fields the seller filled in.
function productDetailsBlock(request) {
  const entries = [
    ["Category", request.productDetails?.category || "--"],
    ["Tier", request.tierSelection?.type || "--"],
    ...Object.entries(request.productDetails?.details || {}),
  ];

  const rows = entries
    .map(([key, value]) => `<div><dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd></div>`)
    .join("");

  return `<dl class="review-panel-details">${rows}</dl>`;
}

function matchCell(request) {
  const topMatch = request.matches?.[0];
  if (topMatch) return `<span class="review-num">${(topMatch.score * 100).toFixed(1)}%</span>`;

  return `<span class="review-muted">${request.status === "submitted" ? "Not analyzed" : "No match"}</span>`;
}

// One scannable row per request. Every value that a seller typed goes through
// escapeHtml: this page runs in an admin's session, so unescaped seller input
// would be stored XSS against an admin.
function reviewRow(id, request, sellerProfile) {
  const thumbUrl = primaryImage(usableImages(request))?.url;
  const thumb = thumbUrl
    ? `<img class="review-thumb" src="${escapeHtml(thumbUrl)}" alt="" />`
    : `<span class="review-thumb"></span>`;

  // "#" and "@" included, so text copied from the table finds its row.
  const searchText = `#${id.slice(-8)} ${id} @${sellerProfile?.username || ""}`.toLowerCase();

  return `
    <tr data-status="${escapeHtml(request.status)}" data-search="${escapeHtml(searchText)}">
      <td class="review-c-req">
        <span class="review-num">#${escapeHtml(id.slice(-8))}</span>
        <span class="review-meta">${formatSubmittedDate(request)}</span>
      </td>
      <td class="review-c-seller">
        <span class="review-cell">
          <img class="review-seller-avatar" src="${escapeHtml(sellerProfile?.profileImage || "/images/default-avatar.svg")}" alt="" />
          @${escapeHtml(sellerProfile?.username || "unknown")}
        </span>
      </td>
      <td class="review-c-item">
        <span class="review-cell">
          ${thumb}
          <span>
            ${escapeHtml(request.productDetails?.category || "--")}
            <span class="review-meta">${escapeHtml(request.tierSelection?.type || "--")}</span>
          </span>
        </span>
      </td>
      <td class="review-c-match">${matchCell(request)}</td>
      <td class="review-c-status">
        <span class="status-badge status-${escapeHtml(request.status)}">${escapeHtml(STATUS_LABELS[request.status] || request.status)}</span>
      </td>
      <td class="review-c-act review-col-action">
        <button type="button" class="review-open-btn" data-open-request="${escapeHtml(id)}">Review</button>
      </td>
    </tr>
  `;
}

function reviewCard(id, request, sellerProfile) {
  const photos = usableImages(request);
  const images = photos
    .map((img, index) => `
      <button type="button" class="review-photo" data-image-index="${index}" aria-label="Open photo ${index + 1} of ${photos.length}">
        <img src="${escapeHtml(img.url)}" alt="" />
      </button>
    `)
    .join("");

  return `
    <article class="review-card" data-request-id="${escapeHtml(id)}">
      <header class="review-panel-head">
        <h2>
          #${escapeHtml(id.slice(-8))}
          <span class="status-badge status-${escapeHtml(request.status)}">${escapeHtml(STATUS_LABELS[request.status] || request.status)}</span>
        </h2>
        <div class="review-cell">
          <img class="review-seller-avatar" src="${escapeHtml(sellerProfile?.profileImage || "/images/default-avatar.svg")}" alt="" />
          <span>
            @${escapeHtml(sellerProfile?.username || "unknown")}
            <span class="review-meta">Submitted ${formatSubmittedDate(request)}</span>
          </span>
        </div>
      </header>

      <section class="review-panel-section">
        <h3>Submitted photos (${photos.length})</h3>
        ${images ? `<div class="review-images">${images}</div>` : `<p class="review-muted">No photos submitted.</p>`}
      </section>

      <section class="review-panel-section">
        <h3>Suggested match</h3>
        ${matchBlock(request)}
      </section>

      <section class="review-panel-section">
        <h3>Item details</h3>
        ${productDetailsBlock(request)}
      </section>

      <section class="review-panel-section">
        <label for="review-notes-input">Notes for the seller</label>
        <textarea id="review-notes-input" class="review-notes" placeholder="Why you approved, rejected, or what you still need"></textarea>
        <p class="review-meta">Required before any decision.</p>
      </section>

      <div class="review-actions">
        <button type="button" class="approve-btn" data-action="approved">Approve</button>
        <button type="button" class="needs-info-btn" data-action="needs_info">Needs info</button>
        <button type="button" class="reject-btn" data-action="rejected">Reject</button>
      </div>
    </article>
  `;
}

// Sellers control most of a request's fields. One that can't be drawn still gets
// a row and a panel, so it can be rejected instead of breaking the whole queue.
function drawRequest(draw, id, { data, sellerProfile }) {
  try {
    return draw(id, data, sellerProfile);
  } catch (error) {
    console.error(`Could not display request ${id}:`, error);
    return draw(id, { status: data.status, productDetails: { category: "Unreadable request" } });
  }
}

async function fetchReviewableRequests() {
  const requestsRef = collection(db, "authenticationRequests");
  const q = query(requestsRef, where("status", "in", REVIEWABLE_STATUSES));
  const snapshot = await getDocs(q);
  // Offline, Firestore answers from its empty cache, which would read as "Queue is clear".
  if (snapshot.metadata.fromCache) throw new Error("No response from the server");

  // Firestore returns these by random id. Put whoever has waited longest first.
  return snapshot.docs
    .map((docSnap) => ({ id: docSnap.id, data: docSnap.data() }))
    .sort((a, b) => toDate(a.data.createdAt) - toDate(b.data.createdAt));
}

// Counts come from the requests already fetched for the list, so the tiles
// cost no extra Firestore reads. Each <dd data-stat> names the status it shows.
function renderStats(requests) {
  const counts = { total: requests.length };
  for (const { data } of requests) {
    counts[data.status] = (counts[data.status] || 0) + 1;
  }

  statsEl.querySelectorAll("[data-stat]").forEach((el) => {
    el.textContent = counts[el.dataset.stat] || 0;
  });
}

// Hides rows that fail the search box or the status dropdown. It only toggles
// rows already in the table, so typing costs no Firestore reads.
function applyFilters() {
  const term = searchEl.value.trim().toLowerCase();
  const status = statusFilterEl.value;
  let visible = 0;

  for (const row of rowsEl.rows) {
    const matches =
      row.dataset.search.includes(term) && (!status || row.dataset.status === status);
    row.hidden = !matches;
    if (matches) visible += 1;
  }

  noMatchEl.hidden = visible > 0;
}

function getSellerProfile(userId) {
  if (!sellerProfiles.has(userId)) {
    const profile = getUserProfile(userId).then((result) => {
      // A failed lookup comes back as {}; forget it so the next load retries.
      if (!result.username) sellerProfiles.delete(userId);
      return result;
    });
    sellerProfiles.set(userId, profile);
  }
  return sellerProfiles.get(userId);
}

// requests: [{ id, data, sellerProfile }]
function renderRequests(requests) {
  requestsById = new Map(requests.map((request) => [request.id, request]));
  queueEl.hidden = requests.length === 0;

  if (requests.length === 0) {
    listEl.innerHTML = `
      <div class="review-empty">
        <i class="bi bi-check2-circle" aria-hidden="true"></i>
        <h2>Queue is clear</h2>
        <p>No authentication requests are waiting on a decision.</p>
      </div>
    `;
    return;
  }

  rowsEl.innerHTML = requests
    .map((request) => drawRequest(reviewRow, request.id, request))
    .join("");

  listEl.innerHTML = "";

  // Re-apply after every reload so an approve/reject keeps the current filter.
  applyFilters();
}

async function authorizedFetch(url, options = {}) {
  // Force refresh -- the server re-verifies whatever JWT is sent, and a
  // cached token issued before the admin claim was granted won't carry it.
  const idToken = await auth.currentUser.getIdToken(true);

  return fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${idToken}`,
      ...options.headers,
    },
  });
}

async function sendAction(requestId, action, notes) {
  const url = `/api/authentication-requests/${requestId}`;
  const response = action === "run-match"
    ? await authorizedFetch(`${url}/analyze`, { method: "POST" })
    : await authorizedFetch(url, {
        method: "PUT",
        body: JSON.stringify({ status: action, reviewerNotes: notes }),
      });

  // fetch only rejects on network errors, so a refusal (403, 500) must be checked for.
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.message || `The server returned an error (${response.status})`);
  }
}

// The card on screen, or null when the panel is closed (its old card stays in the DOM).
function openCard() {
  return panelEl.open ? panelBodyEl.querySelector(".review-card") : null;
}

function setPending(requestId, isPending) {
  if (isPending) pendingIds.add(requestId);
  else pendingIds.delete(requestId);
  updateActionButtons();
}

function updateActionButtons() {
  const card = openCard();
  card?.querySelectorAll("[data-action]").forEach((button) => {
    button.disabled = pendingIds.has(card.dataset.requestId);
  });
}

async function handleAction(card, action) {
  const requestId = card.dataset.requestId;
  const isDecision = action !== "run-match";
  const notes = card.querySelector(".review-notes").value.trim();

  if (pendingIds.has(requestId)) return;
  if (isDecision && !notes) {
    alert("Please submit a reason for the action!");
    return;
  }

  setPending(requestId, true);
  try {
    await sendAction(requestId, action, notes);
  } catch (error) {
    setPending(requestId, false);
    throw error;
  }

  try {
    await loadReviewScreen();
  } catch (error) {
    console.error("Failed to refresh the queue:", error);
    // A saved decision keeps its buttons off: sending it again would notify the seller twice.
    if (!isDecision) setPending(requestId, false);
    alert(`Request #${requestId.slice(-8)} was saved, but the list couldn't refresh. Reload the page to see the latest.`);
    return;
  }

  setPending(requestId, false);
  if (isDecision) draftNotes.delete(requestId);
  // The admin may have closed the panel or opened another request while this ran.
  if (openCard()?.dataset.requestId !== requestId) return;
  if (!requestsById.has(requestId)) {
    panelEl.close();
    return;
  }

  // Run AI match redraws the card. Carry the notes box over so typing isn't lost.
  const notesEl = openCard().querySelector(".review-notes");
  const wasTyping = document.activeElement === notesEl;
  openPanel(requestId);
  openCard().querySelector(".review-notes").replaceWith(notesEl);
  if (wasTyping) notesEl.focus();
}

function renderCarouselImage() {
  const { images, index } = carouselState;
  carouselImageEl.src = images[index]?.url || "";
}

function showNextImage() {
  const { images } = carouselState;
  if (images.length === 0) return;
  carouselState.index = (carouselState.index + 1) % images.length;
  renderCarouselImage();
}

function showPrevImage() {
  const { images } = carouselState;
  if (images.length === 0) return;
  carouselState.index = (carouselState.index - 1 + images.length) % images.length;
  renderCarouselImage();
}

function closeCarousel() {
  carouselModal.hidden = true;
}

function openCarousel(photoButton) {
  const card = photoButton.closest(".review-card");
  carouselState.images = usableImages(requestsById.get(card.dataset.requestId)?.data || {});
  carouselState.index = Number(photoButton.dataset.imageIndex) || 0;
  renderCarouselImage();
  carouselModal.hidden = false;
}

// Built once and reused for every card, rather than one modal per request.
function initImageCarousel() {
  carouselModal = document.createElement("div");
  carouselModal.className = "carousel-modal";
  carouselModal.hidden = true;
  carouselModal.innerHTML = `
    <button type="button" class="carousel-close" aria-label="Close">&times;</button>
    <button type="button" class="carousel-prev" aria-label="Previous image">&#8249;</button>
    <img class="carousel-image" alt="Submitted item" />
    <button type="button" class="carousel-next" aria-label="Next image">&#8250;</button>
  `;
  // Inside the dialog, not <body>: a modal dialog sits in the browser's top
  // layer, so anything outside it would render underneath.
  panelEl.appendChild(carouselModal);

  carouselImageEl = carouselModal.querySelector(".carousel-image");
  carouselModal.querySelector(".carousel-close").addEventListener("click", closeCarousel);
  carouselModal.querySelector(".carousel-prev").addEventListener("click", showPrevImage);
  carouselModal.querySelector(".carousel-next").addEventListener("click", showNextImage);

  // Click on the dark backdrop (not the image or nav buttons) closes the modal.
  carouselModal.addEventListener("click", (event) => {
    if (event.target === carouselModal) closeCarousel();
  });

  document.addEventListener("keydown", (event) => {
    if (carouselModal.hidden) return;
    if (event.key === "ArrowRight") showNextImage();
    if (event.key === "ArrowLeft") showPrevImage();
  });
}

// Fills the one shared dialog with the chosen request's detail card.
function openPanel(requestId) {
  const entry = requestsById.get(requestId);
  if (!entry) return;

  panelBodyEl.innerHTML = drawRequest(reviewCard, requestId, entry);
  panelBodyEl.querySelector(".review-notes").value = draftNotes.get(requestId) || "";
  if (!panelEl.open) panelEl.showModal();
  updateActionButtons();
}

function visibleReviewButtons() {
  return [...rowsEl.querySelectorAll("tr:not([hidden]) .review-open-btn")];
}

// The browser returns focus to the Review button that opened the panel, unless a
// refresh redrew the table. Then use the same spot: that row, or the next if it's gone.
function restoreFocus() {
  if (rowsEl.contains(document.activeElement)) return;
  const buttons = visibleReviewButtons();
  (buttons[openedRowIndex] || buttons.at(-1) || searchEl).focus();
}

function wireActions() {
  searchEl.addEventListener("input", applyFilters);
  statusFilterEl.addEventListener("change", applyFilters);

  rowsEl.addEventListener("click", (event) => {
    const openButton = event.target.closest("[data-open-request]");
    if (!openButton) return;
    openedRowIndex = visibleReviewButtons().indexOf(openButton);
    openPanel(openButton.dataset.openRequest);
  });

  panelEl.addEventListener("input", (event) => {
    if (event.target.matches(".review-notes")) {
      draftNotes.set(openCard().dataset.requestId, event.target.value);
    }
  });

  // Selecting note text and letting go outside the panel also counts as a backdrop
  // click, so remember where the press started or the typed notes are lost.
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

    const photoButton = event.target.closest(".review-photo");
    if (photoButton) {
      openCarousel(photoButton);
      return;
    }

    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const card = button.closest(".review-card");
    handleAction(card, button.dataset.action).catch((error) => {
      console.error("❌ Reviewer action failed:", error);
      alert(`Action failed for request #${card.dataset.requestId.slice(-8)}: ${error.message}`);
    });
  });

  // Escape fires "cancel" on the dialog. With a photo open it should close
  // the photo only, not the whole panel.
  panelEl.addEventListener("cancel", (event) => {
    if (carouselModal.hidden) return;
    event.preventDefault();
    closeCarousel();
  });

  panelEl.addEventListener("close", () => {
    // Otherwise a photo left open would cover the next request.
    closeCarousel();
    restoreFocus();
  });
}

function loadReviewScreen() {
  const load = (async () => {
    const requests = await fetchReviewableRequests();
    const profiles = await Promise.all(requests.map(({ data }) => getSellerProfile(data.userId)));
    // If a newer load has started, wait for it: drawing this older answer could
    // bring back a request that was just decided.
    if (load !== latestLoad) return latestLoad;

    renderStats(requests);
    renderRequests(requests.map((request, index) => ({ ...request, sellerProfile: profiles[index] })));
  })();
  latestLoad = load;
  return load;
}

async function init() {
  const currentUser = await checkUserStatus();

  if (!currentUser) {
    window.location.href = "/login";
    return;
  }

  // UX-only gate -- real enforcement is the PUT route's server-side isAdmin
  // check plus Firestore rules. Forces a refresh (true) since a custom claim
  // set after this session's token was issued won't show up in the cached
  // token otherwise -- without this, a freshly-granted reviewer would have
  // to log out/in before the claim was visible here.
  const tokenResult = await auth.currentUser.getIdTokenResult(true);

  if (tokenResult.claims.admin !== true) {
    guardEl.style.display = "block";
    listEl.style.display = "none";
    return;
  }

  document.getElementById("review-queues").hidden = false;
  statsEl.hidden = false;
  initImageCarousel();
  wireActions();
  await loadReviewScreen();
}

init().catch((error) => {
  console.error("Failed to load the review queue:", error);
  listEl.innerHTML = `<p class="default-paragraph">Couldn't load requests. Refresh to try again.</p>`;
});
