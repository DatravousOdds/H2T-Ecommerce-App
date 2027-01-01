"use strict";

// The live address, without any filters or tracking the viewer's own URL has.
const SHOP_URL = "https://www.hexxo.store/sellerProfile?id=";

/** Turns on the Share button and its menu once the seller has loaded. */
export function initSellerShare(sellerId, username) {
  const buttonEl = document.getElementById("seller-share-btn");
  const dialogEl = document.getElementById("seller-share");
  const messageEl = document.getElementById("seller-share-message");
  const imageEl = document.getElementById("seller-share-image");

  const url = SHOP_URL + encodeURIComponent(sellerId);
  // No "@": on X that would tag whoever owns the same name there.
  const text = username ? `${username}'s shop on Hexxo` : "Shop on Hexxo";

  document.getElementById("seller-share-name").textContent = username ? `@${username}` : "Hexxo seller";
  document.getElementById("share-facebook").href =
    `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`;
  document.getElementById("share-x").href =
    `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;

  async function copyLink(doneMessage) {
    try {
      await navigator.clipboard.writeText(url);
      messageEl.textContent = doneMessage;
    } catch {
      // Show the link so it can still be copied by hand.
      messageEl.textContent = `Couldn't copy. Here's the link: ${url}`;
    }
  }

  buttonEl.addEventListener("click", () => {
    messageEl.textContent = "";
    const count = document.getElementById("seller-listings-count").textContent;
    document.getElementById("seller-share-count").textContent =
      /^\d+$/.test(count) ? `${count} ${count === "1" ? "listing" : "listings"} on Hexxo` : "On Hexxo";
    // Same picture as the header: the cover, else a listing, else the avatar.
    imageEl.src = (document.querySelector("#seller-hero-photos img") ?? document.getElementById("seller-picture")).src;
    dialogEl.showModal();
  });

  // Instagram gives websites no way to hand it a link, so copy it on the way.
  document.getElementById("share-instagram").addEventListener("click", () =>
    copyLink("Link copied. Paste it in your Instagram story or message."));
  document.getElementById("share-copy").addEventListener("click", () => copyLink("Link copied"));

  document.getElementById("seller-share-close").addEventListener("click", () => dialogEl.close());
  // The content fills the dialog, so a click on the dialog itself is outside it.
  dialogEl.addEventListener("click", (event) => {
    if (event.target === dialogEl) dialogEl.close();
  });

  buttonEl.disabled = false;
}
