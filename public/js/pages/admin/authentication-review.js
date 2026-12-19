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
const carouselState = { images: [], index: 0 };
let carouselModal;
let carouselImageEl;

function primaryImage(images) {
  return images?.find((img) => img.isPrimary) || images?.[0] || null;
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

  return `
    <div class="review-match">
      ${topMatch.imageUrl ? `<img src="${escapeHtml(topMatch.imageUrl)}" alt="Matched listing" />` : ""}
      <div class="review-match-text">
        <p><span class="review-num">${(topMatch.score * 100).toFixed(1)}%</span> confidence</p>
        <p class="review-meta">Listing ${escapeHtml(topMatch.listingId)}</p>
        ${topMatch.matchedSubmittedImageUrl ? `<p><a href="${escapeHtml(topMatch.matchedSubmittedImageUrl)}" target="_blank" rel="noopener">View matching angle</a></p>` : ""}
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
  const thumbUrl = primaryImage(request.images)?.url;
  const thumb = thumbUrl
    ? `<img class="review-thumb" src="${escapeHtml(thumbUrl)}" alt="" />`
    : `<span class="review-thumb"></span>`;

  const searchText = `${id} ${sellerProfile?.username || ""}`.toLowerCase();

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
  const photos = request.images || [];
  const images = photos
    .map((img, index) => `<img src="${escapeHtml(img.url)}" alt="Submitted item" data-image-index="${index}" />`)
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

async function fetchReviewableRequests() {
  const requestsRef = collection(db, "authenticationRequests");
  const q = query(requestsRef, where("status", "in", REVIEWABLE_STATUSES));
  const snapshot = await getDocs(q);

  return snapshot.docs.map((docSnap) => ({ id: docSnap.id, data: docSnap.data() }));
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

async function renderRequests(requests) {
  queueEl.hidden = requests.length === 0;

  if (requests.length === 0) {
    requestsById = new Map();
    listEl.innerHTML = `
      <div class="review-empty">
        <i class="bi bi-check2-circle" aria-hidden="true"></i>
        <h2>Queue is clear</h2>
        <p>No authentication requests are waiting on a decision.</p>
      </div>
    `;
    return;
  }

  const sellerProfiles = await Promise.all(
    requests.map(({ data }) => getUserProfile(data.userId))
  );

  requestsById = new Map(
    requests.map(({ id, data }, index) => [id, { data, sellerProfile: sellerProfiles[index] }])
  );

  rowsEl.innerHTML = requests
    .map(({ id, data }, index) => reviewRow(id, data, sellerProfiles[index]))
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

async function handleAction(card, action) {
  const requestId = card.dataset.requestId;

  if (action === "run-match") {
    await authorizedFetch(`/api/authentication-requests/${requestId}/analyze`, { method: "POST" });
  } else {
    const notes = card.querySelector(".review-notes").value.trim();
    if(notes !== "" && notes !== null) {
      await authorizedFetch(`/api/authentication-requests/${requestId}`, {
        method: "PUT",
        body: JSON.stringify({ status: action, reviewerNotes: notes || null }),
      }); 
    } else {
      alert("Please submit a reason for the action!");
      return;
    }
  }

  // Run AI Match keeps the request in the queue, so keep any typed notes.
  const draftNotes = card.querySelector(".review-notes").value;
  await loadReviewScreen();

  if (requestsById.has(requestId)) {
    openPanel(requestId);
    panelBodyEl.querySelector(".review-notes").value = draftNotes;
  } else {
    panelEl.close();
  }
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

function openCarousel(imageEl) {
  const card = imageEl.closest(".review-card");
  carouselState.images = requestsById.get(card.dataset.requestId)?.data.images || [];
  carouselState.index = Number(imageEl.dataset.imageIndex) || 0;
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

  panelBodyEl.innerHTML = reviewCard(requestId, entry.data, entry.sellerProfile);
  if (!panelEl.open) panelEl.showModal();
}

function wireActions() {
  searchEl.addEventListener("input", applyFilters);
  statusFilterEl.addEventListener("change", applyFilters);

  rowsEl.addEventListener("click", (event) => {
    const openButton = event.target.closest("[data-open-request]");
    if (openButton) openPanel(openButton.dataset.openRequest);
  });

  panelEl.addEventListener("click", (event) => {
    // A click on the dimmed backdrop lands on the <dialog> element itself.
    if (event.target === panelEl || event.target.closest(".review-panel-close")) {
      panelEl.close();
      return;
    }

    const image = event.target.closest(".review-images img");
    if (image) {
      openCarousel(image);
      return;
    }

    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const card = button.closest(".review-card");
    handleAction(card, button.dataset.action).catch((error) => {
      console.error("❌ Reviewer action failed:", error);
      alert("Action failed: " + error.message);
    });
  });

  // Escape fires "cancel" on the dialog. With a photo open it should close
  // the photo only, not the whole panel.
  panelEl.addEventListener("cancel", (event) => {
    if (carouselModal.hidden) return;
    event.preventDefault();
    closeCarousel();
  });
}

async function loadReviewScreen() {
  const requests = await fetchReviewableRequests();
  renderStats(requests);
  await renderRequests(requests);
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

init();
