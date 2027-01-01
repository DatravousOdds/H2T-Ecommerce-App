// The line above the drafts table for items a seller started in bulk upload.
// They live on the server until posted, so they are never in the table itself.
import { auth } from "../../../../api/firebase-client.js";
import { checkUserStatus } from "../../../../auth/auth.js";

const line = document.getElementById("bulk-drafts");
const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;

async function fetchDesk() {
  const token = await auth.currentUser.getIdToken();
  const response = await fetch("/api/bulk", { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null; // Bulk upload is switched off
  if (!response.ok) throw new Error(`status ${response.status}`);
  return (await response.json()).desk;
}

async function showBulkDrafts() {
  try {
    if (!(await checkUserStatus()) || !auth.currentUser) return;
    const desk = await fetchDesk();
    const items = desk?.items.length;
    const photos = desk?.unsorted.length;
    if (!items && !photos) return;

    const what = items ? count(items, "item") : count(photos, "photo");
    const them = (items || photos) === 1 ? "it" : "them";
    line.innerHTML = `
      <div>
        <p><strong>${what} waiting in bulk upload</strong></p>
        <p>Finish by ${desk.keptUntil}, or we'll delete ${them}.</p>
      </div>
      <a class="btn btn-primary" href="/seller${items ? "#bulk-review" : "#bulk"}">Finish ${them}</a>`;
  } catch (error) {
    // Say so, or a seller would think their items are gone
    console.error("Error loading bulk upload items:", error);
    line.innerHTML = "<p>We couldn't check for bulk upload items. Refresh the page to try again.</p>";
  }
  line.hidden = false;
}

showBulkDrafts();
