"use strict";

import { checkUserStatus } from "../../auth/auth.js";
import { auth } from "../../api/firebase-client.js";
import { escapeHtml } from "../../core/escapeHtml.js";
import { renderUpcomingBrandCard } from "../../components/brandCarousel.js";

const listEl = document.getElementById("review-list");
const guardEl = document.getElementById("not-authorized");
const messageEl = document.getElementById("review-message");
const undoEl = document.getElementById("undo-visibility");
const layoutEl = document.querySelector(".brand-layout");
const tabsEl = document.getElementById("review-tabs");

// Every field on these cards was typed by an applicant, so it's escaped
// before going into innerHTML. It must escape quotes too: several values go
// inside attributes (data-brand-name, href), where an unescaped " in a
// brand name would let it add its own attributes, e.g. an onmouseover.

// One tab per status an admin acts on. Each offers only the actions the
// server allows from that status (services/brandReview.js). `confirm` makes
// an action take two clicks: used where it emails the owner right away.
const TABS = {
  pending_review: {
    empty: "No new applications",
    notesLabel: "Note to the brand owner (required to reject, included in the email)",
    actions: [
      { action: "approved", label: "Approve", className: "approve-btn btn btn-primary", done: "Approved", pending: "Approving…",
        confirm: "Confirm approve", confirmMessage: "approve {name} and email the owner" },
      { action: "rejected", label: "Reject", className: "reject-btn", done: "Rejected", pending: "Rejecting…", needsNote: true },
    ],
  },
  assets_submitted: {
    badge: "images to review",
    empty: "No images waiting for review",
    notesLabel: "What should the owner change? (required to request changes, included in the email)",
    actions: [
      { action: "publish", label: "Publish", className: "approve-btn btn btn-primary", done: "Published", pending: "Publishing…",
        confirm: "Confirm publish", confirmMessage: "put {name} on the homepage and email the owner" },
      { action: "request_changes", label: "Request changes", className: "reject-btn", done: "Sent back for changes:", pending: "Sending…", needsNote: true },
    ],
  },
  published: {
    badge: "live",
    empty: "No brands are live",
    hint: "Republish a brand from Not featured or publish one after reviewing its images.",
    actions: [{ action: "unpublish", inverse: "republish", label: "Unpublish", className: "reject-btn", done: "Unpublished", pending: "Unpublishing…" }],
  },
  unpublished: {
    badge: "not featured",
    empty: "No hidden brands",
    hint: "Brands you unpublish will appear here, ready to republish.",
    actions: [{ action: "republish", inverse: "unpublish", label: "Republish", className: "approve-btn btn btn-primary", done: "Republished", pending: "Republishing…" }],
  },
};

const ACTIONS = Object.fromEntries(Object.values(TABS).flatMap((tab) => tab.actions.map((a) => [a.action, a])));

// Opens the tab named in the URL (#assets_submitted, from the "images ready"
// email), otherwise new applications.
let currentStatus = Object.hasOwn(TABS, location.hash.slice(1)) ? location.hash.slice(1) : "pending_review";

function formatDate(ms) {
  if (!ms) return "--";
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function detailRow(label, valueHtml) {
  return `
    <div class="detail-row">
      <span class="detail-label">${label}</span>
      <span class="detail-value">${valueHtml}</span>
    </div>
  `;
}

// The card exactly as the homepage will show it, plus the logo and cover.
// inert: the preview card is a real shop link, and clicking it here would
// leave the review page.
function assetsPreview(item) {
  if (!item.assets) return "";
  const image = (url, alt) => (url ? `<img src="${escapeHtml(url)}" alt="${alt}" loading="lazy" />` : "<span>Missing</span>");

  return `
    <div class="brand-review-assets">
      <figure class="brand-review-asset brand-review-asset--card">
        <div inert>${renderUpcomingBrandCard({ name: item.brandName, founderHandle: item.founderHandle, category: item.category, image: item.assets.card })}</div>
        <figcaption>Card, as shown on the homepage</figcaption>
      </figure>
      <figure class="brand-review-asset brand-review-asset--logo">${image(item.assets.logo, "Logo")}<figcaption>Logo</figcaption></figure>
      <figure class="brand-review-asset brand-review-asset--cover">${image(item.assets.cover, "Cover photo")}<figcaption>Cover photo</figcaption></figure>
    </div>
  `;
}

function reviewCard(item) {
  const tab = TABS[currentStatus];
  const instagram = escapeHtml(item.instagram);
  // The server only stores http(s) URLs, so this can't be a javascript: link
  const website = item.website
    ? `<a href="${escapeHtml(item.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.website)}</a>`
    : "None";
  const ein = item.einLast4
    ? `<span class="brand-review-ein">••-•••${escapeHtml(item.einLast4)}</span>
       <button type="button" class="brand-review-link-btn" data-action="show-ein">Show</button>`
    : "Not provided";
  const badge = currentStatus === "pending_review"
    ? (item.applicationCount > 1 ? `reapply #${item.applicationCount}` : "new")
    : tab.badge;
  const dateLine = item.publishedAt ? `${currentStatus === "published" ? "Live since" : "First published"} ${formatDate(item.publishedAt)}` : `Submitted ${formatDate(item.submittedAt)}`;
  const notes = tab.notesLabel
    ? `<label class="brand-review-notes-label" for="notes-${escapeHtml(item.uid)}">${tab.notesLabel}</label>
       <textarea class="review-notes" id="notes-${escapeHtml(item.uid)}" maxlength="1000"></textarea>`
    : "";

  return `
    <article class="review-card" data-uid="${escapeHtml(item.uid)}" data-brand-name="${escapeHtml(item.brandName)}">
      <div class="review-card-header">
        <div class="review-card-heading">
          <h3>${escapeHtml(item.brandName)}</h3>
          <span class="review-submitted-date">${dateLine}</span>
        </div>
        <span class="status-badge status-${currentStatus}">${badge}</span>
      </div>

      ${assetsPreview(item)}

      <div class="review-product-details">
        ${detailRow("Founder", `@${escapeHtml(item.founderHandle)} · ${escapeHtml(item.contactEmail)}`)}
        ${detailRow("Category", escapeHtml(item.category))}
        ${detailRow("Instagram", `<a href="https://instagram.com/${instagram}" target="_blank" rel="noopener noreferrer">@${instagram}</a>`)}
        ${detailRow("Website", website)}
        ${detailRow("EIN", ein)}
      </div>

      <p class="brand-review-description">${escapeHtml(item.description)}</p>

      <div class="brand-review-decision">
        ${notes}
        <div class="review-actions">
          ${tab.actions.map((a) => `<button type="button" class="${a.className}" data-action="${a.action}">${a.label}</button>`).join("")}
        </div>
        <div class="brand-review-confirm" role="status" hidden></div>
      </div>
    </article>
  `;
}

async function authorizedFetch(url, options = {}) {
  // Force refresh -- same reasoning as the other admin pages: a cached
  // token issued before the admin claim was granted won't carry it.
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

function showMessage(text, tone, undo = null) {
  messageEl.querySelector("span").textContent = text;
  messageEl.dataset.tone = tone;
  undoEl.hidden = !undo;
  undoEl.onclick = undo;
  messageEl.hidden = false;
}

function emptyQueue(status) {
  const empty = document.getElementById("brand-empty").content.cloneNode(true);
  const { empty: title, hint } = TABS[status];
  empty.querySelector("h2").textContent = title;
  if (hint) empty.querySelector("p").textContent = hint;
  else empty.querySelector("p").remove();
  if (status !== "published") empty.querySelector("button").remove();
  return empty;
}

let countsRequest = 0;
async function refreshCounts() {
  const request = ++countsRequest;
  let counts = {};
  try {
    const response = await authorizedFetch("/api/admin/brand-applications/counts");
    if (!response.ok) throw new Error("Counts unavailable");
    counts = (await response.json()).counts;
  } catch (error) {
    console.warn("Could not refresh brand counts", error);
  }
  if (request !== countsRequest) return;
  for (const button of tabsEl.querySelectorAll("[data-status]")) {
    // The displayed list is authoritative for the active queue.
    if (button.dataset.status !== currentStatus) {
      button.querySelector("span").textContent = counts[button.dataset.status] ?? "–";
    }
  }
}

let listRequest = 0;
async function loadReviewScreen() {
  const request = ++listRequest;
  const status = currentStatus;
  for (const tab of tabsEl.querySelectorAll("[data-status]")) {
    tab.setAttribute("aria-pressed", String(tab.dataset.status === status));
  }
  listEl.setAttribute("aria-busy", "true");
  listEl.innerHTML = '<div class="brand-empty">Loading…</div>';
  const count = tabsEl.querySelector(`[data-status="${status}"] span`);
  try {
    const response = await authorizedFetch(`/api/admin/brand-applications?status=${status}`);
    const result = await response.json();
    if (request !== listRequest) return;
    if (!response.ok) throw new Error(result.message || "Failed to load applications");
    count.textContent = result.items.length;
    if (result.items.length) listEl.innerHTML = result.items.map(reviewCard).join("");
    else listEl.replaceChildren(emptyQueue(status));
  } catch (error) {
    if (request !== listRequest) return;
    console.error("Could not load brand queue", error);
    count.textContent = "–";
    listEl.innerHTML = '<div class="brand-empty">Could not load this queue.<button class="btn btn-secondary" data-retry>Try again</button></div>';
  } finally {
    if (request === listRequest) listEl.removeAttribute("aria-busy");
  }
}

async function saveDecision(uid, brandName, decision, notes, isUndo = false) {
  const action = ACTIONS[decision];
  const response = await authorizedFetch(`/api/admin/brand-applications/${encodeURIComponent(uid)}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision, reviewerNotes: notes }),
  });
  const result = await response.json();
  if (response.status === 409) {
    showMessage(result.message, "warning");
  } else if (!response.ok) {
    throw new Error(result.message || "Could not save the decision");
  } else if (action.inverse) {
    const undo = async () => {
      undoEl.disabled = true;
      try {
        await saveDecision(uid, brandName, action.inverse, "", true);
      } catch (error) {
        showMessage(error.message, "error");
      } finally {
        undoEl.disabled = false;
      }
    };
    showMessage(`${action.done} ${brandName}.`, "success", isUndo ? null : undo);
  } else if (result.emailSent) {
    showMessage(`${action.done} ${brandName}. The owner has been emailed.`, "success");
  } else {
    showMessage(`${action.done} ${brandName}, but the email to the owner didn't send. Contact them directly.`, "warning");
  }
  refreshCounts();
  await loadReviewScreen();
}

async function handleDecision(card, decision) {
  const action = ACTIONS[decision];
  const notesEl = card.querySelector(".review-notes");
  const notes = notesEl ? notesEl.value.trim() : "";
  const brandName = card.dataset.brandName;

  if (action.needsNote && !notes) {
    // Shown on the box itself, which may be far below the page's message bar
    notesEl.setCustomValidity("Add a note first. The owner sees it in their email.");
    notesEl.reportValidity();
    notesEl.addEventListener("input", () => notesEl.setCustomValidity(""), { once: true });
    return;
  }

  const buttons = card.querySelectorAll(".review-actions button");
  const clicked = card.querySelector(`.review-actions button[data-action="${decision}"]`);
  buttons.forEach((button) => { button.disabled = true; });
  card.querySelector(".brand-review-confirm").hidden = true;
  const armed = card.querySelector(".is-armed");
  if (armed) {
    armed.classList.remove("is-armed");
    delete armed.dataset.armedUntil;
    armed.textContent = ACTIONS[armed.dataset.action].label;
  }
  clicked.textContent = action.pending;

  try {
    await saveDecision(card.dataset.uid, brandName, decision, notes);
  } catch (error) {
    showMessage(error.message, "error");
    clicked.textContent = action.label;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

// Fetches the full EIN only when asked; the list never includes it.
async function toggleEin(card, button) {
  const einEl = card.querySelector(".brand-review-ein");

  if (button.dataset.revealed === "true") {
    einEl.textContent = einEl.dataset.masked;
    button.textContent = "Show";
    button.dataset.revealed = "false";
    return;
  }

  button.disabled = true;
  try {
    const response = await authorizedFetch(`/api/admin/brand-applications/${encodeURIComponent(card.dataset.uid)}/ein`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "Could not load the EIN");

    einEl.dataset.masked = einEl.textContent;
    einEl.textContent = result.ein;
    button.textContent = "Hide";
    button.dataset.revealed = "true";
  } catch (error) {
    showMessage(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

// Approve and Publish email the owner immediately and can't be taken back,
// so they take two clicks: the first arms the button, a second within 5s
// sends. Reject and Request changes are guarded by their required note.
const CONFIRM_MS = 5000;

function isArmed(button) {
  return Number(button.dataset.armedUntil || 0) > Date.now();
}

function armButton(card, button, action) {
  button.dataset.armedUntil = String(Date.now() + CONFIRM_MS);
  button.textContent = action.confirm;
  button.classList.add("is-armed");
  const hint = card.querySelector(".brand-review-confirm");
  hint.textContent = `Click "${action.confirm}" to ${action.confirmMessage.replace("{name}", () => card.dataset.brandName)}.`;
  hint.hidden = false;

  setTimeout(() => {
    // Skip if it was re-armed since, or already sent (disabled / removed)
    if (!button.isConnected || button.disabled || isArmed(button)) return;
    hint.hidden = true;
    delete button.dataset.armedUntil;
    button.textContent = action.label;
    button.classList.remove("is-armed");
  }, CONFIRM_MS);
}

function wireActions() {
  listEl.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const card = button.closest(".review-card");
    const action = ACTIONS[button.dataset.action];
    if (button.dataset.action === "show-ein") {
      toggleEin(card, button);
    } else if (action.confirm && !isArmed(button)) {
      armButton(card, button, action);
    } else {
      handleDecision(card, button.dataset.action);
    }
  });

  document.getElementById("dismiss-message").onclick = () => { messageEl.hidden = true; };
  layoutEl.addEventListener("click", (event) => {
    const tab = event.target.closest("button[data-status]");
    if (event.target.closest("[data-retry]")) {
      refreshCounts();
      loadReviewScreen();
    } else if (tab && tab.dataset.status !== currentStatus) {
      currentStatus = tab.dataset.status;
      history.replaceState(null, "", `#${currentStatus}`);
      messageEl.hidden = true;
      loadReviewScreen();
    }
  });
}

async function init() {
  const currentUser = await checkUserStatus();

  if (!currentUser) {
    window.location.href = `/login?returnTo=${encodeURIComponent("/admin/brand-review" + location.hash)}`;
    return;
  }

  // UX-only gate -- real enforcement is the admin check on every
  // /api/admin/brand-applications route.
  const tokenResult = await auth.currentUser.getIdTokenResult(true);

  if (tokenResult.claims.admin !== true) {
    guardEl.hidden = false;
    return;
  }

  document.getElementById("review-queues").hidden = false;
  layoutEl.hidden = false;
  wireActions();
  refreshCounts();
  await loadReviewScreen();
}

init().catch((error) => {
  console.error("Failed to load brand review", error);
  showMessage("Could not verify access. Refresh to try again.", "error");
});
