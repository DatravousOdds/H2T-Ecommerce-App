"use strict";

import { db, doc, getDoc, updateDoc } from "../../../api/firebase-client.js";
import { say } from "../settings/settings.js";

/**
 * Order updates is the only alert the server sends (isNotificationEnabled in
 * server.js), so it is the only switch. The rest of the tab says "Coming soon".
 *
 * Choices people made before that are still on userProfiles, in
 * notificationPreferences and appSettings (priceDrops, newReleases,
 * salesPromotions). Check both when one of those alerts gets built.
 */
let wired = false;

export async function initNotifications(userData) {
  if (wired || !userData?.userId) return;
  wired = true;

  const profileRef = doc(db, "userProfiles", userData.userId);
  const toggle = document.getElementById("order-updates");
  const text = document.getElementById("order-updates-text");
  const saved = toggle.closest(".settings__control").querySelector(".settings__saved");
  const label = text.textContent;
  let savedTimer;

  toggle.addEventListener("change", async () => {
    const wanted = toggle.checked;
    clearTimeout(savedTimer);
    saved.textContent = "";
    toggle.disabled = true;
    try {
      await updateDoc(profileRef, { "notificationPreferences.orderUpdates": wanted });
      say(text, label);
      saved.textContent = "Saved";
      savedTimer = setTimeout(() => { saved.textContent = ""; }, 2000);
    } catch (error) {
      console.error("Error saving the order updates choice:", error);
      toggle.checked = !wanted;
      say(text, "Couldn't save. Try again.", true);
    }
    toggle.disabled = false;
  });

  try {
    const profile = (await getDoc(profileRef)).data();
    // The server sends these unless they were turned off, so never saved means on.
    toggle.checked = profile?.notificationPreferences?.orderUpdates !== false;
    toggle.disabled = false;
  } catch (error) {
    console.error("Error loading the order updates choice:", error);
    say(text, "Couldn't load this setting. Refresh to try again.", true);
  }
}
