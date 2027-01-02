"use strict";

import { auth, sendEmailVerification, sendPasswordResetEmail, db, doc, updateDoc } from "../../../api/firebase-client.js";

/**
 * Only the password link and the newsletter do anything yet. Two-factor login,
 * dark mode and Spanish have nothing behind them, so the page says "Coming
 * soon" instead of showing a control that does nothing.
 */

export function say(text, message, isError = false) {
  text.textContent = message;
  text.classList.toggle("is-error", isError);
}

// "Change password" and "Verify email" work the same way: email a link, then offer to send it again.
function wireEmailButton(button, text, send, sentMessage) {
  button.disabled = false;
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "Sending…";
    try {
      await send();
      say(text, sentMessage);
      button.textContent = "Send again";
      // No longer the main thing to do on the page, so it drops from red to black.
      button.classList.replace("btn-primary", "btn-dark");
    } catch (error) {
      console.error("Couldn't send the email:", error);
      say(text, "Couldn't send the email. Try again.", true);
      button.textContent = "Try again";
    }
    button.disabled = false;
  });
}

function wirePassword(user) {
  const button = document.getElementById("change-password-btn");
  const text = document.querySelector("#password-row .settings__text");
  say(text, `We'll email a reset link to ${user.email}.`);
  wireEmailButton(button, text, () => sendPasswordResetEmail(auth, user.email),
    `Link sent to ${user.email}. Open it to set a new password.`);
}

async function newsletterRequest(user, enabled) {
  const saving = enabled !== undefined;
  const response = await fetch("/api/newsletter", {
    method: saving ? "POST" : "GET",
    headers: {
      // A fresh token when loading, so an email verified a moment ago counts.
      Authorization: `Bearer ${await user.getIdToken(!saving)}`,
      "Content-Type": "application/json",
    },
    body: saving ? JSON.stringify({ enabled }) : undefined,
  });
  if (!response.ok) throw new Error(`Newsletter request failed: ${response.status}`);
  return (await response.json()).enabled;
}

async function wireNewsletter(user) {
  const row = document.getElementById("newsletter-row");
  const toggle = document.getElementById("notif-newsletter");
  const text = document.getElementById("newsletter-text");
  const saved = document.getElementById("newsletter-saved");

  if (!user.emailVerified) {
    const button = document.getElementById("verify-email-btn");
    row.classList.add("settings__row--action");
    row.querySelector(".settings__control").hidden = true;
    button.hidden = false;
    say(text, `Verify ${user.email} to get new listings and offers.`);
    wireEmailButton(button, text, () => sendEmailVerification(user),
      `Link sent to ${user.email}. Open it, then refresh this page.`);
    return;
  }

  const label = `New listings and offers, sent to ${user.email}.`;
  let savedTimer;
  say(text, label);

  toggle.addEventListener("change", async () => {
    const wanted = toggle.checked;
    clearTimeout(savedTimer);
    saved.textContent = "";
    toggle.disabled = true;
    try {
      toggle.checked = await newsletterRequest(user, wanted);
      say(text, label);
      saved.textContent = "Saved";
      savedTimer = setTimeout(() => { saved.textContent = ""; }, 2000);
      // The outreach script reads this copy. The newsletter itself is already saved, so a failure here isn't the customer's problem.
      updateDoc(doc(db, "userProfiles", user.uid), { "appSettings.newsletter": toggle.checked })
        .catch((error) => console.error("Error saving the newsletter choice to the profile:", error));
    } catch (error) {
      console.error("Error saving the newsletter choice:", error);
      toggle.checked = !wanted;
      say(text, "Couldn't save. Try again.", true);
    }
    toggle.disabled = false;
  });

  try {
    toggle.checked = await newsletterRequest(user);
    toggle.disabled = false;
  } catch (error) {
    console.error("Error loading the newsletter choice:", error);
    say(text, "Couldn't load this setting. Refresh to try again.", true);
  }
}

let wired = false;

export async function initSettings(userData) {
  const user = auth.currentUser;
  if (wired || !user?.email || user.uid !== userData?.userId) return;
  wired = true;
  wirePassword(user);
  await wireNewsletter(user);
}
