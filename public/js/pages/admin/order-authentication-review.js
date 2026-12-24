"use strict";

import { escapeHtml } from "../../core/escapeHtml.js";
import { adminRequest, formatDate, photoGrid, shortId, startReviewQueue } from "./reviewQueue.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const STATUS_BADGE = `<span class="status-badge status-submitted">Submitted</span>`;

async function fetchItems() {
  const { items } = await adminRequest("/api/admin/order-authentications");

  // The server doesn't sort these. Put whoever has waited longest first.
  return items
    .map((item) => ({ ...item, id: item.orderId, photoUrls: item.photoUrls.filter(Boolean) }))
    .sort((a, b) => (a.submittedAt || 0) - (b.submittedAt || 0));
}

function longestWait(items) {
  const oldest = items.find((item) => item.submittedAt)?.submittedAt;
  if (!oldest) return "--";
  const days = Math.floor((Date.now() - oldest) / DAY_MS);
  if (days < 1) return "<1 day";
  return days === 1 ? "1 day" : `${days} days`;
}

function renderStats(items) {
  document.querySelector('[data-stat="total"]').textContent = items.length;
  document.querySelector('[data-stat="oldest"]').textContent = longestWait(items);
}

// Item names, brands and photo links come from sellers, so every value goes
// through escapeHtml: this page runs in an admin's session.
function itemCell(item, meta) {
  // lazy: sellers' photos are full size, so a long list only downloads the ones near the screen.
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

function renderRow(item) {
  // "#" included, so an order number copied from the table finds its row.
  const searchText = `${shortId(item.id)} ${item.id} ${item.itemName} ${item.itemBrand || ""}`.toLowerCase();

  return `
    <tr data-search="${escapeHtml(searchText)}">
      <td class="review-c-req">
        <span class="review-num">${escapeHtml(shortId(item.id))}</span>
        <span class="review-meta">Submitted ${formatDate(item.submittedAt)}</span>
      </td>
      <td class="review-c-item">${itemCell(item, item.itemBrand)}</td>
      <td class="review-c-match"><span class="review-num">$${escapeHtml(item.subtotal)}</span></td>
      <td class="review-c-status">${STATUS_BADGE}</td>
      <td class="review-c-act review-col-action">
        <button type="button" class="review-open-btn" data-open-item="${escapeHtml(item.id)}">Review</button>
      </td>
    </tr>
  `;
}

function renderCard(item) {
  return `
    <article class="review-card" data-item-id="${escapeHtml(item.id)}">
      <header class="review-panel-head">
        <h2>${escapeHtml(shortId(item.id))} ${STATUS_BADGE}</h2>
        ${itemCell(item, `Submitted ${formatDate(item.submittedAt)}`)}
      </header>

      <section class="review-panel-section">
        <h3>Submitted photos (${item.photoUrls.length})</h3>
        ${photoGrid(item.photoUrls)}
      </section>

      <section class="review-panel-section">
        <h3>Order details</h3>
        <dl class="review-panel-details">
          <div><dt>Brand</dt><dd>${escapeHtml(item.itemBrand || "--")}</dd></div>
          <div><dt>Order total</dt><dd>$${escapeHtml(item.subtotal)}</dd></div>
        </dl>
      </section>

      <section class="review-panel-section">
        <label for="review-notes-input">Notes</label>
        <textarea id="review-notes-input" class="review-notes"></textarea>
        <p class="review-meta">Required if you fail the item.</p>
      </section>

      <div class="review-actions review-actions--hint">
        <p class="review-meta">Passing charges the buyer's card. Failing cancels the order and releases the hold on the card, and can't be undone.</p>
        <button type="button" class="approve-btn" data-action="passed">Pass</button>
        <button type="button" class="reject-btn" data-action="failed">Fail</button>
      </div>
    </article>
  `;
}

function confirmAction(item, action, notes) {
  if (action === "passed") {
    return window.confirm(`Pass this item? The buyer's card will be charged $${item.subtotal} right away.`);
  }
  if (!notes) {
    alert("Please submit a reason for failing this item!");
    return false;
  }
  return window.confirm("Fail this item? The order will be cancelled immediately and the buyer's card authorization released -- this cannot be undone.");
}

function sendAction(item, action, notes) {
  return adminRequest(`/api/admin/order-authentications/${encodeURIComponent(item.id)}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision: action, reviewerNotes: notes || null }),
  });
}

startReviewQueue({
  emptyMessage: "No orders are waiting on an authenticity check.",
  fetchItems,
  renderStats,
  renderRow,
  renderCard,
  confirmAction,
  sendAction,
});
