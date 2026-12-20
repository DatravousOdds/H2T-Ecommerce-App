"use strict";

import { checkUserStatus } from "../../auth/auth.js";
import { auth } from "../../api/firebase-client.js";
import { escapeHtml } from "../../core/escapeHtml.js";
import { renderUpcomingBrandCard } from "../../components/brandCarousel.js";

const listEl = document.getElementById("review-list");
const guardEl = document.getElementById("not-authorized");
const messageEl = document.getElementById("review-message");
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
    empty: "No new applications right now.",
    notesLabel: "Note to the brand owner (required to reject, included in the email)",
    actions: [
      { action: "approved", label: "Approve", className: "approve-btn", done: "Approved", pending: "Approving…",
        confirm: "Confirm approve", confirmMessage: "approve {name} and email the owner" },
      { action: "rejected", label: "Reject", className: "reject-btn", done: "Rejected", pending: "Rejecting…", needsNote: true },
    ],
  },
  assets_submitted: {
    badge: "images to review",
    empty: "No images waiting on review.",
    notesLabel: "What should the owner change? (required to request changes, included in the email)",
    actions: [
      { action: "publish", label: "Publish", className: "approve-btn", done: "Published", pending: "Publishing…",
        confirm: "Confirm publish", confirmMessage: "put {name} on the homepage and email the owner" },
      { action: "request_changes", label: "Request changes", className: "reject-btn", done: "Sent back for changes:", pending: "Sending…", needsNote: true },
    ],
  },
  published: {
    badge: "live",
    empty: "No brands are live yet.",
    actions: [{ action: "unpublish", label: "Unpublish", className: "reject-btn", done: "Unpublished", pending: "Unpublishing…" }],
  },
  unpublished: {
    badge: "not featured",
    empty: "Nothing here. Brands you unpublish show up here, ready to republish.",
    actions: [{ action: "republish", label: "Republish", className: "approve-btn", done: "Republished", pending: "Republishing…" }],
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
  const dateLine = item.publishedAt ? `Live since ${formatDate(item.publishedAt)}` : `Submitted ${formatDate(item.submittedAt)}`;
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

// tone: "success" | "warning" | "error". reveal: scroll it into view, for
// results of an action taken lower down the page (not for the "click again
// to confirm" hint, which would pull the page away from the button).
function showMessage(text, tone, { reveal = false } = {}) {
  messageEl.textContent = text;
  messageEl.dataset.tone = tone;
  messageEl.hidden = false;
  if (reveal) messageEl.scrollIntoView({ block: "nearest" });
}

async function loadReviewScreen() {
  const status = currentStatus;
  tabsEl.querySelectorAll("button[data-status]").forEach((tab) => {
    tab.setAttribute("aria-pressed", String(tab.dataset.status === status));
  });
  // Clear the old tab's cards right away, so nobody acts on the wrong list
  listEl.setAttribute("aria-busy", "true");
  listEl.innerHTML = `<p class="default-paragraph">Loading…</p>`;

  try {
    const response = await authorizedFetch(`/api/admin/brand-applications?status=${status}`);
    const result = await response.json();
    // A slower response for a tab the admin already left must not replace the current one
    if (status !== currentStatus) return;
    if (!response.ok) throw new Error(result.message || "Failed to load applications");

    listEl.innerHTML = result.items.length
      ? result.items.map(reviewCard).join("")
      : `<p class="default-paragraph">${TABS[status].empty}</p>`;
  } finally {
    if (status === currentStatus) listEl.removeAttribute("aria-busy");
  }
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
  clicked.textContent = action.pending;

  try {
    const response = await authorizedFetch(`/api/admin/brand-applications/${encodeURIComponent(card.dataset.uid)}/decision`, {
      method: "POST",
      body: JSON.stringify({ decision, reviewerNotes: notes }),
    });
    const result = await response.json();

    // 409: someone else already changed it, so refresh to the real list
    if (response.status === 409) {
      showMessage(result.message, "warning", { reveal: true });
      await loadReviewScreen();
      return;
    }
    if (!response.ok) throw new Error(result.message || "Could not save the decision");

    // emailSent is null for actions that don't email anyone (unpublish/republish)
    if (result.emailSent === null) {
      showMessage(`${action.done} ${brandName}.`, "success", { reveal: true });
    } else if (result.emailSent) {
      showMessage(`${action.done} ${brandName}. The owner has been emailed.`, "success", { reveal: true });
    } else {
      showMessage(`${action.done} ${brandName}, but the email to the owner didn't send. Contact them directly.`, "warning", { reveal: true });
    }
    await loadReviewScreen();
  } catch (error) {
    showMessage(`${error.message}. Nothing was changed for ${brandName}.`, "error", { reveal: true });
    clicked.textContent = action.label;
    clicked.classList.remove("is-armed");
    delete clicked.dataset.armedUntil;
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
  showMessage(`Click "${action.confirm}" to ${action.confirmMessage.replace("{name}", card.dataset.brandName)}.`, "warning");

  setTimeout(() => {
    // Skip if it was re-armed since, or already sent (disabled / removed)
    if (!button.isConnected || button.disabled || isArmed(button)) return;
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

  tabsEl.addEventListener("click", (event) => {
    const tab = event.target.closest("button[data-status]");
    if (!tab || tab.dataset.status === currentStatus) return;

    currentStatus = tab.dataset.status;
    // Keep the tab on refresh, without adding a history entry per click
    history.replaceState(null, "", `#${currentStatus}`);
    messageEl.hidden = true;
    loadReviewScreen().catch((error) => {
      listEl.innerHTML = `<p class="default-paragraph">Couldn't load this tab. Pick it again to retry.</p>`;
      showMessage(error.message, "error");
    });
  });
}

async function init() {
  const currentUser = await checkUserStatus();

  if (!currentUser) {
    window.location.href = "/login?returnTo=/admin/brand-review";
    return;
  }

  // UX-only gate -- real enforcement is the admin check on every
  // /api/admin/brand-applications route.
  const tokenResult = await auth.currentUser.getIdTokenResult(true);

  if (tokenResult.claims.admin !== true) {
    guardEl.style.display = "block";
    listEl.style.display = "none";
    tabsEl.hidden = true;
    return;
  }

  document.getElementById("review-queues").hidden = false;

  wireActions();
  try {
    await loadReviewScreen();
  } catch (error) {
    console.error("Failed to load brand applications:", error);
    listEl.innerHTML = `<p class="default-paragraph">Couldn't load applications. Refresh to try again.</p>`;
  }
}

init();
