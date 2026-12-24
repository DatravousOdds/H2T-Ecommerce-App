"use strict";

import { showAccountOwner } from "./accountList.js";
import { bindUsernameCheck, saveIdentity, takenMessage, usernameErrorMessage } from "../../core/username.js";
import { validateForm } from "../../core/global.js";
import { auth, db, doc, updateDoc } from "../../api/firebase-client.js";
import { notification, populateStatesForCountry } from "./ui-helpers.js";
import { checkUserStatus, updateCachedUser } from "../../auth/auth.js";



// ---------------------------------------------------------------------------
// Database writes
// ---------------------------------------------------------------------------

export const updateShippingInfo = async (userId, shippingData) => {
  console.log("shipping data:",shippingData)
  try {
    const userDocRef = doc(db, "userProfiles", userId);
    await updateDoc(userDocRef, {
      // firstName/lastName live at the top level (shared with Personal Info),
      // not nested under shipping - the form collects them but was previously
      // dropping them on the floor before this write.
      firstName: shippingData.firstName,
      lastName: shippingData.lastName,
      shipping: {
        address: shippingData.address1,
        address2: shippingData.address2,
        city: shippingData.city,
        country: shippingData.country,
        phoneNumber: shippingData.phoneNumber,
        state: shippingData.state,
        zipCode: shippingData.postalCode,
        lastUpdated: new Date()
      }

    });
    notification.success("Shipping information updated", "update");
    return true;
  } catch (error) {
    console.error("Error updating shipping:", error);
    notification.error("Error updating shipping information");
    return false;
  }
};

// ---------------------------------------------------------------------------
// Loading data into the form fields
// ---------------------------------------------------------------------------

function renderUsername(username) {
  const handle = username?.trim().replace(/^@+/, "");
  document.querySelector("#username").textContent = handle ? `@${handle}` : "My profile";
}

// Both forms write the same names. Keep an open edit intact if the user
// changed it, but make Cancel restore the most recently saved value.
function syncNames({ firstName, lastName }) {
  for (const form of ["personal", "shipping"]) {
    for (const [field, value] of [["fname", firstName], ["lname", lastName]]) {
      const input = document.getElementById(`${form}-${field}`);
      if (input.disabled || input.value === input.dataset.originalValue) {
        input.value = value ?? "";
      }
      input.dataset.originalValue = value ?? "";
    }
  }
}

export function loadPersonalInfoData(userData) {
  renderUsername(userData.username);
  const shipping = userData.shipping || {};
  document.querySelector("#personal-fname").value = userData.firstName || "";
  document.querySelector("#personal-lname").value = userData.lastName || "";
  document.querySelector("#personal-email").value = userData.email || "";
  document.querySelector("#personal-phoneNumber").value = shipping.phoneNumber || "";
  document.querySelector("#profile-username").value = userData.username || "";
}

export function loadShippingInfoData(userData) {
  console.log("userData being loaded:", userData)
  const shipping = userData.shipping || {};
  document.querySelector("#shipping-fname").value = userData.firstName || "";
  document.querySelector("#shipping-lname").value = userData.lastName || "";
  document.querySelector("#shipping-address").value = shipping.address || "";
  document.querySelector("#shipping-address2").value = shipping.address2 || "";
  document.querySelector("#shipping-city").value = shipping.city || "";
  document.querySelector("#shipping-country").value = shipping.country || "";
  populateStatesForCountry(shipping.country || "");
  document.querySelector("#shipping-state").value = shipping.state || "";
  document.querySelector("#shipping-postal").value = shipping.zipCode || "";
  document.querySelector("#shipping-phoneNumber").value = shipping.phoneNumber || "";
}

// ---------------------------------------------------------------------------
// Wiring: forms, edit/save/cancel, tab navigation
// ---------------------------------------------------------------------------

/**
 * Sets up the personal info / shipping info forms and the edit-save-cancel
 * behavior for each ".profile-section". Call once, after the DOM is ready.
 */
export function initProfileInfo() {
  document.addEventListener("profile-name-updated", ({ detail }) => {
    renderUsername(detail.username);
    syncNames(detail);
  });

  const personalInformationForm = document.getElementById(
    "personalInformation"
  );
  const shippingInformationForm = document.getElementById(
    "shippingInformation"
  );

  if (personalInformationForm) {
    const handle = personalInformationForm.querySelector("#profile-username");
    const feedback = bindUsernameCheck(handle, personalInformationForm.querySelector("#usernameError"), () => auth.currentUser);
    personalInformationForm.querySelector(".cancel-btn").addEventListener("click", () => feedback());
    personalInformationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = personalInformationForm;
      const save = form.querySelector(".save-btn");
      if (save.disabled) return;
      handle.value = handle.value.trim().replace(/^@/, "");
      if (!validateForm(form)) {
        const error = usernameErrorMessage(handle.value);
        if (error) feedback(error, "error");
        return;
      }
      feedback();
      const firstName = form.querySelector("#personal-fname").value.trim();
      const lastName = form.querySelector("#personal-lname").value.trim();
      const phoneNumber = form.querySelector("#personal-phoneNumber").value;
      const username = handle.value;
      const fields = form.querySelectorAll("input:not(#personal-email), button");
      fields.forEach(field => field.disabled = true);
      let saved = false;
      try {
        await saveIdentity(auth.currentUser, { firstName, lastName, username, phoneNumber });
        saved = true;
        finishEditing(form);
        updateCachedUser({ firstName, lastName, username, shipping: { phoneNumber } });
        showAccountOwner(await checkUserStatus());
        notification.success("Profile updated successfully", "update");
      } catch (error) {
        if (error.code === "taken" || error.code === "invalid_username") {
          feedback(error.code === "taken" ? takenMessage : "Choose another username.", "error");
        } else {
          notification.error("Could not save your profile. Please try again.");
        }
      } finally {
        fields.forEach(field => field.disabled = saved && field.tagName === "INPUT");
        if (!saved) handle.focus();
      }
    });
  }

  if (shippingInformationForm) {
    shippingInformationForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (validateForm(shippingInformationForm)) {
        const user = await checkUserStatus();
        const shippingData = {
          firstName: document.querySelector("#shippingInformation #shipping-fname")
            .value.trim(),
          lastName: document.querySelector("#shippingInformation #shipping-lname")
            .value.trim(),
          address1: document.querySelector("#shippingInformation #shipping-address")
            .value,
          address2: document.querySelector(
            "#shippingInformation #shipping-address2"
          ).value,
          city: document.querySelector("#shippingInformation #shipping-city").value,
          state: document.querySelector("#shippingInformation #shipping-state")
            .value,
          postalCode: document.querySelector("#shippingInformation #shipping-postal")
            .value,
          country: document.querySelector("#shippingInformation #shipping-country")
            .value,
          phoneNumber: document.querySelector(
            "#shippingInformation #shipping-phoneNumber"
          ).value,
          lastUpdated: new Date()
        };

        const success = await updateShippingInfo(user.userId, shippingData);
        if (success) {
          finishEditing(shippingInformationForm);
          updateCachedUser({
            firstName: shippingData.firstName,
            lastName: shippingData.lastName,
            shipping: {
              address: shippingData.address1,
              address2: shippingData.address2,
              city: shippingData.city,
              country: shippingData.country,
              phoneNumber: shippingData.phoneNumber,
              state: shippingData.state,
              zipCode: shippingData.postalCode
            }
          });
          showAccountOwner(await checkUserStatus());
        }
      }
    });
  }

  initEditSaveCancel();
}

function finishEditing(form) {
  form.querySelectorAll("input, select").forEach(field => {
    field.disabled = true;
    field.classList.add("input-padding-none");
    field.classList.remove("input-bordered");
  });
  form.querySelector(".action-buttons").style.display = "none";
}

function initEditSaveCancel() {
  const profileSection = document.querySelectorAll(".profile-section");

  profileSection.forEach((section) => {
    const edit = section.querySelectorAll(".edit-info-header");
    const allActionButtons = section.querySelectorAll(".action-buttons");
    const cancelBtn = section.querySelectorAll(".cancel-btn");
    // Email is excluded: changing it requires a Firebase Auth email update
    // (re-authentication), not just a Firestore write, so it isn't wired up yet
    // -- stays disabled and out of the save/value-restore logic below.
    const inputs = section.querySelectorAll("input:not(#personal-email)");
    // Same set plus email, used for the input-padding-none/input-bordered
    // visual toggles so the (still-disabled) email field matches the rest
    // of the form's look instead of staying visually stuck in its
    // "read-only" state.
    const allInputs = section.querySelectorAll("input");
    const select = section.querySelectorAll("select");

    select.forEach((ele) => {
      ele.disabled = true;
    });

    // Handle edit button click | Profile
    edit.forEach((btn) => {
      btn.addEventListener("click", () => {
        // Snapshot values before unlocking the form so Cancel can restore
        // them exactly -- including reverting back to blank/placeholder if
        // the field was empty before editing started.
        inputs.forEach((input) => {
          input.dataset.originalValue = input.value;
        });
        select.forEach((element) => {
          element.dataset.originalValue = element.value;
        });

        select.forEach((element) => {
          element.disabled = false;
        });

        inputs.forEach((input) => {
          input.disabled = false;
        });

        allInputs.forEach((input) => {
          input.classList.remove("input-padding-none");
          input.classList.add("input-bordered");
        });

        allActionButtons.forEach((action) => {
          action.style.display = "flex";
        });
      });
    });

    // Handle cancel button click | Profile
    cancelBtn.forEach((btn) => {
      btn.addEventListener("click", (e) => {
        // Both cancel buttons are type="reset" inside their <form> --
        // without this, the browser's native form reset fires right after
        // this handler and clobbers the manual restore below back to each
        // input's HTML `value=""` default, instead of dataset.originalValue.
        e.preventDefault();

        if (btn.id === "cancel-personal-info") {
          const personalFormIds = [
            "personal-fname",
            "personal-lname",
            "personal-email",
            "personal-phoneNumber",
            "profile-username"
          ];

          personalFormIds.forEach((id) => {
            const input = document.getElementById(id);
            if (input) {
              input.classList.remove("input-error");
            }
          });

          const personalErrorIds = [
            "fnameError",
            "lnameError",
            "emailError",
            "phoneError",
            "usernameError"
          ];

          personalErrorIds.forEach((id) => {
            const errorElem = document.getElementById(id);
            if (errorElem) {
              errorElem.textContent = "";
            }
          });
        } else if (btn.id === "cancel-shipping-info") {
          const shippingForm = document.getElementById("shippingInformation");

          const shippingInputs = shippingForm.querySelectorAll("input");
          const spans = shippingForm.querySelectorAll("span");
          const selects = shippingForm.querySelectorAll("select");

          selects.forEach((sel) => sel.classList.remove("input-error"));
          shippingInputs.forEach((input) =>
            input.classList.remove("input-error")
          );
          spans.forEach((span) => {
            if (span.id === "fnameError") span.textContent = "";
            if (span.id === "lnameError") span.textContent = "";
            if (span.id === "addressError") span.textContent = "";
            if (span.id === "cityError") span.textContent = "";
            if (span.id === "postalError") span.textContent = "";
            if (span.id === "phoneError") span.textContent = "";
            if (span.id === "stateError") span.textContent = "";
          });

          const shippingErrorIds = [
            "fnameError",
            "lnameError",
            "countryError",
            "addressError"
          ];

          shippingErrorIds.forEach((id) => {
            const errorElem = document.getElementById(id);
            if (errorElem) {
              errorElem.innerText = "";
            }
          });
        }

        // Restore the value each field had before Edit was clicked, then
        // disable. Discards unsaved typing instead of leaving it visible --
        // an empty original value restores to "" so the placeholder shows.
        select.forEach((ele) => {
          if (ele.dataset.originalValue !== undefined) {
            ele.value = ele.dataset.originalValue;
          }
          ele.disabled = true;
        });

        inputs.forEach((input) => {
          if (input.dataset.originalValue !== undefined) {
            input.value = input.dataset.originalValue;

          }
          input.disabled = true;
        });

        allInputs.forEach((input) => {
          input.classList.add("input-padding-none");
          input.classList.remove("input-bordered");
        });

        // Hide cta buttons
        allActionButtons.forEach((action) => {
          action.style.display = "none";
        });
      });
    });

    // Hide the cta buttons by default | Profile
    allActionButtons.forEach((action) => {
      action.style.display = "none";
    });
  });
}
