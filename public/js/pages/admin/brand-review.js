"use strict";

import { renderUpcomingBrandCard } from "../../core/brandCards.js";
import { escapeHtml } from "../../core/escapeHtml.js";
import { adminRequest, formatDate, startReviewQueue } from "./reviewQueue.js";

const ORDINAL = { one: "st", two: "nd", few: "rd", other: "th" };
const ordinal = (n) => `${n}${ORDINAL[new Intl.PluralRules("en-US", { type: "ordinal" }).select(n)]}`;

// One per brand status the page lists, in the order the list shows them. Each key is
// the server's status name, which is also a tile's data-stat and a filter option's value.
const KINDS = {
  pending_review: {
    badge: (item) => `<span class="status-badge status-submitted">${item.applicationCount > 1 ? `Reapplied (${ordinal(item.applicationCount)} time)` : "New"}</span>`,
    body: newBody,
  },
  assets_submitted: {
    // The amber pill; its class name comes from the authentication page.
    badge: () => `<span class="status-badge status-pending_review">Images to review</span>`,
    body: imagesBody,
  },
  published: {
    badge: () => `<span class="status-badge status-live">Live</span>`,
    body: liveBody,
  },
  unpublished: {
    badge: () => `<span class="status-badge">Not featured</span>`,
    body: notFeaturedBody,
  },
};
const KIND_ORDER = Object.keys(KINDS);

// Each decision the page can send. The server checks the brand's status allows it.
// sendsNote: the note box goes to the owner (the server shows it on their status page).
const ACTIONS = {
  approved: { done: "approved", sendsNote: true, question: (name) => `Approve ${name}? The owner is emailed right away.` },
  rejected: { done: "rejected", sendsNote: true, needsNote: true, question: (name) => `Reject ${name}? The owner is emailed your note right away.` },
  publish: { done: "published", question: (name) => `Publish ${name}? It goes on the homepage and the owner is emailed right away.` },
  request_changes: { done: "sent back for changes", sendsNote: true, needsNote: true, question: (name) => `Send ${name} back for changes? The owner is emailed your note right away.` },
  unpublish: { done: "unpublished", question: (name) => `Unpublish ${name}? It comes off the homepage. You can republish it later.` },
  republish: { done: "republished", question: (name) => `Republish ${name}? It goes back on the homepage.` },
};

async function fetchItems() {
  // All at once: if one list fails, the page says so instead of looking clear.
  const lists = await Promise.all(KIND_ORDER.map(async (kind) => {
    const { items } = await adminRequest(`/api/admin/brand-applications?status=${kind}`);
    // Kind in the id: a brand moves between these lists under the same uid.
    return items.map((item) => ({ ...item, id: `${kind}:${item.uid}`, kind }));
  }));

  // The server sends newest first. Whoever has waited longest goes first.
  return lists.flatMap((items) => items.reverse());
}

function renderStats(items) {
  for (const kind of KIND_ORDER) {
    document.querySelector(`[data-stat="${kind}"]`).textContent = items.filter((item) => item.kind === kind).length;
  }
}

// Brand names, handles, emails, links and descriptions are all typed by applicants,
// so every value goes through escapeHtml: this page runs in an admin's session.
function initialCell(item, title, meta) {
  const initial = [...(item.brandName || "").trim()][0]?.toUpperCase() || "?";
  return `
    <div class="review-cell">
      <span class="brand-initial" aria-hidden="true">${escapeHtml(initial)}</span>
      <span class="review-item-name">
        ${escapeHtml(title)}
        <span class="review-meta">${escapeHtml(meta)}</span>
      </span>
    </div>
  `;
}

const datedLine = (item) => (item.kind === "published" ? `Live since ${formatDate(item.publishedAt)}` : `Applied ${formatDate(item.submittedAt)}`);

function renderRow(item) {
  const kind = KINDS[item.kind];
  const searchText = `${item.brandName} @${item.founderHandle} ${item.contactEmail} ${item.category} ${item.instagram || ""}`.toLowerCase();

  return `
    <tr data-search="${escapeHtml(searchText)}" data-status="${item.kind}">
      <td class="review-c-item">${initialCell(item, item.brandName, datedLine(item))}</td>
      <td class="review-c-req">
        <span class="review-item-name">
          @${escapeHtml(item.founderHandle)}
          <span class="review-meta">${escapeHtml(item.contactEmail)}</span>
        </span>
      </td>
      <td class="review-c-match">${escapeHtml(item.category)}</td>
      <td class="review-c-status">${kind.badge(item)}</td>
      <td class="review-c-act review-col-action">
        <button type="button" class="review-open-btn" data-open-item="${escapeHtml(item.id)}">Review</button>
      </td>
    </tr>
  `;
}

function aboutSection(item) {
  return `
    <section class="review-panel-section">
      <h3>About the brand</h3>
      <p class="brand-about">${escapeHtml(item.description)}</p>
    </section>
  `;
}

// The card exactly as the homepage will show it, plus the logo and cover.
// inert: the preview card is a real shop link, and clicking it here would leave the page.
function imagesSection(item) {
  const assets = item.assets || {};
  const missing = "<span>Missing</span>";
  const image = (url, alt) => (url ? `<img src="${escapeHtml(url)}" alt="${alt}" loading="lazy" />` : missing);
  const card = assets.card
    ? `<div inert>${renderUpcomingBrandCard({ name: item.brandName, founderHandle: item.founderHandle, category: item.category, image: assets.card })}</div>`
    : missing;

  return `
    <section class="review-panel-section">
      <h3>Images</h3>
      <div class="brand-review-assets">
        <figure class="brand-review-asset brand-review-asset--card">${card}<figcaption>Homepage card</figcaption></figure>
        <div class="brand-review-asset-stack">
          <figure class="brand-review-asset brand-review-asset--logo">${image(assets.logo, "Logo")}<figcaption>Logo</figcaption></figure>
          <figure class="brand-review-asset brand-review-asset--cover">${image(assets.cover, "Cover photo")}<figcaption>Cover photo</figcaption></figure>
        </div>
      </div>
    </section>
  `;
}

function brandDetails(item) {
  const handle = String(item.instagram || "").replace(/^@/, "");
  const instagram = handle
    ? `<a href="${escapeHtml(`https://instagram.com/${encodeURIComponent(handle)}`)}" target="_blank" rel="noopener noreferrer">@${escapeHtml(handle)}</a>`
    : "None";
  // The server only stores http(s) addresses; checked again so a bad value is text, not a link.
  const website = /^https?:\/\//i.test(item.website || "")
    ? `<a href="${escapeHtml(item.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.website)}</a>`
    : escapeHtml(item.website || "None");
  const ein = item.einLast4
    ? `<span class="brand-ein" aria-live="polite">••-•••${escapeHtml(item.einLast4)}</span>
       <button type="button" class="brand-ein-btn" data-show-ein="${escapeHtml(item.uid)}" aria-label="Show full EIN">Show</button>`
    : "Not provided";
  const rows = [["Email", escapeHtml(item.contactEmail)], ["Category", escapeHtml(item.category)], ["Instagram", instagram], ["Website", website], ["EIN", ein]];

  return `
    <section class="review-panel-section">
      <h3>Brand details</h3>
      <dl class="review-panel-details">
        ${rows.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}
      </dl>
    </section>
  `;
}

function notesField(label, hint) {
  return `
    <section class="review-panel-section">
      <label for="review-notes-input">${label}</label>
      <textarea id="review-notes-input" class="review-notes" maxlength="1000" aria-describedby="review-notes-hint" data-draft></textarea>
      <p id="review-notes-hint" class="review-meta">${hint}</p>
    </section>
  `;
}

function newBody(item) {
  return `
    ${aboutSection(item)}
    ${brandDetails(item)}
    ${notesField("Note to the brand owner", "Required to reject. It goes in the email they get.")}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Both ask you to confirm, then email the owner.</p>
      <button type="button" class="approve-btn" data-action="approved">Approve</button>
      <button type="button" class="reject-btn" data-action="rejected">Reject</button>
    </div>
  `;
}

function imagesBody(item) {
  return `
    ${imagesSection(item)}
    ${aboutSection(item)}
    ${brandDetails(item)}
    ${notesField("What should the owner change?", "Required to ask for changes. It goes in the email they get.")}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Both ask you to confirm, then email the owner. Publishing puts the brand on the homepage within a few minutes.</p>
      <button type="button" class="approve-btn" data-action="publish">Publish</button>
      <button type="button" class="reject-btn" data-action="request_changes">Request changes</button>
    </div>
  `;
}

// Unpublish and republish don't email the owner (the server sends nothing for them).
function liveBody(item) {
  return `
    ${aboutSection(item)}
    ${brandDetails(item)}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Asks you to confirm, then takes the brand off the homepage within a few minutes. You can bring it back later. No email is sent.</p>
      <button type="button" class="reject-btn" data-action="unpublish">Unpublish</button>
    </div>
  `;
}

function notFeaturedBody(item) {
  return `
    ${aboutSection(item)}
    ${brandDetails(item)}

    <div class="review-actions review-actions--hint">
      <p class="review-meta">Asks you to confirm, then puts the brand back on the homepage within a few minutes. No email is sent.</p>
      <button type="button" class="approve-btn" data-action="republish">Republish</button>
    </div>
  `;
}

function renderCard(item) {
  const kind = KINDS[item.kind];
  return `
    <article class="review-card" data-item-id="${escapeHtml(item.id)}">
      <header class="review-panel-head">
        <h2>${escapeHtml(item.brandName)} ${kind.badge(item)}</h2>
        ${initialCell(item, `@${item.founderHandle}`, datedLine(item))}
      </header>
      ${kind.body(item)}
    </article>
  `;
}

function confirmAction(item, action, notes) {
  const step = ACTIONS[action];
  if (step?.needsNote && !notes) {
    alert("Add a note first. The owner sees it in their email.");
    return false;
  }
  // An optional note (Approve) is easy to forget once typed, so say it goes out.
  const noteLine = notes && step.sendsNote && !step.needsNote ? " Your note goes in the email." : "";
  return window.confirm(step.question(item.brandName) + noteLine);
}

async function sendAction(item, action, notes) {
  // A new button must never send a decision this page doesn't know about.
  if (!Object.hasOwn(ACTIONS, action)) throw new Error(`Unknown action "${action}"`);
  const { emailSent } = await adminRequest(`/api/admin/brand-applications/${encodeURIComponent(item.uid)}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision: action, reviewerNotes: ACTIONS[action].sendsNote ? notes : "" }),
  });
  // The decision is saved before the email goes out, so only the email can have failed.
  if (emailSent === false) alert(`${item.brandName} was ${ACTIONS[action].done}, but the email to the owner didn't send. Contact them directly.`);
}

// The full EIN is fetched only when asked (the list never includes it) and hidden
// again when the panel closes, so it isn't left in the page off screen.
const panelEl = document.getElementById("review-panel");

function showEin(button, text, revealed) {
  button.parentElement.querySelector(".brand-ein").textContent = text;
  button.textContent = revealed ? "Hide" : "Show";
  button.setAttribute("aria-label", revealed ? "Hide full EIN" : "Show full EIN");
  button.dataset.revealed = revealed;
}

panelEl.addEventListener("close", () => {
  const button = panelEl.querySelector('[data-show-ein][data-revealed="true"]');
  if (button) showEin(button, button.dataset.masked, false);
});

panelEl.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-show-ein]");
  if (!button) return;
  if (button.dataset.revealed === "true") return showEin(button, button.dataset.masked, false);

  button.disabled = true;
  try {
    const { ein } = await adminRequest(`/api/admin/brand-applications/${encodeURIComponent(button.dataset.showEin)}/ein`);
    if (!panelEl.open) return; // closed while it loaded
    button.dataset.masked = button.parentElement.querySelector(".brand-ein").textContent;
    showEin(button, ein, true);
  } catch (error) {
    alert(`Couldn't load the EIN: ${error.message}`);
  } finally {
    button.disabled = false;
  }
});

startReviewQueue({
  emptyMessage: "No brands to review or manage.",
  fetchItems,
  renderStats,
  renderRow,
  renderCard,
  confirmAction,
  sendAction,
  labelOf: (item) => item.brandName,
});
