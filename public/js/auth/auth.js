
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updateProfile,
  getDoc,
  doc,
  getFirestore,
  persistenceReady,
} from "../api/firebase-client.js";

import { showLoader, hideLoader } from "../components/pageLoader.js";
import { bindUsernameCheck, usernameErrorMessage, usernameAvailable, saveIdentity, takenMessage } from "../core/username.js";
import { safeReturnTo } from "../core/returnTo.js";

// Initialize Firebase Auth
const auth = getAuth();
const db = getFirestore();

// ================================
// CACHING - The key to speed!
// ================================
// var, not let: auth.js is imported by nearly every page/component, and
// checkUserStatus() can get called from one of them before this line has
// synchronously run (same class of race documented in global.js). var has
// no temporal dead zone, so an early read is `undefined`, not a crash.
var cachedUser = null;
var authCheckPromise = null;

// Fetch user profile with caching
const fetchUserProfile = async (user) => {
  try {
    // Which saved profile is the current one, for accountList.js. In localStorage
    // because logging out in one tab has to count in every tab.
    localStorage.setItem("userId", user.uid);

    // Check sessionStorage first
    const cachedProfile = sessionStorage.getItem(`profile_${user.uid}`);
    if (cachedProfile) {
      // console.log("✅ Using cached profile from sessionStorage");
      // console.log(cachedProfile);
      const idToken = await user.getIdToken()
      const parsed = JSON.parse(cachedProfile);
      return {...parsed, idToken}
    }

    // console.log("Fetching user profile for email:", user.email);
    const docRef = doc(db, "userProfiles", user.uid);
    const docSnap = await getDoc(docRef);
    const idToken = await user.getIdToken();

    // Fetching user profile
    if (docSnap.exists()) {
      const userData = {
        userId: user.uid,
        email: user.email,
        idToken: idToken,
        ...docSnap.data()
      };

      // Cache profile
      sessionStorage.setItem(`profile_${user.uid}`, JSON.stringify(userData));
      // console.log('✅ Profile cached in sessionStorage');
      // console.log(userData)
      
      return userData;
    } else {
      console.log("No profile document exists for user:", user.email);
      return null;
    }
  } catch (error) {
    console.error("Error fetching user profile:", error);
    throw error; // Throw error to be caught by caller
  }
};



// ============================
//      AUTH CHECK
// ============================
export function checkUserStatus() {
  
  // != (loose) so an early, pre-initialization `undefined` read falls through
  // to the real auth check below instead of being treated as "already cached".
  if (cachedUser != null) {
    // console.log('⚡️ Returning cached user (instant)');
    return Promise.resolve(cachedUser);
  }

  if (authCheckPromise) {
    // console.log('Auth check in progress, waiting...')
    return authCheckPromise;
  }

  console.time("Auth check duration");

   authCheckPromise = persistenceReady.then(() => new Promise((resolve, reject) => {
    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        unsubscribe(); // Stop listening for changes

        if (user) {
          try {
            const userData = await fetchUserProfile(user);

            // Cache user data
            cachedUser = userData;

            console.timeEnd("Auth Check Duration");

            resolve(userData);
          } catch (error) {
            reject(error);
          }
        } else {
          // console.log("No user authenticated");
          cachedUser = false;
          localStorage.removeItem("userId");
          resolve(null);
        }

        authCheckPromise = null;

      },
      (error) => {
        console.error("Auth state change error:", error);
        authCheckPromise = null;
        reject(error);
      }
    );
  }));

  return authCheckPromise;
}

// Keep the in-memory + sessionStorage profile cache in sync after a write,
// so a page refresh right after saving doesn't show stale pre-save data.
// `patch.shipping` (if present) is merged one level deep so a partial
// shipping update (e.g. just phoneNumber) doesn't wipe out the rest.
export function updateCachedUser(patch) {
  if (!cachedUser) return;

  cachedUser = {
    ...cachedUser,
    ...patch,
    shipping: { ...cachedUser.shipping, ...patch.shipping }
  };

  if ("firstName" in patch || "lastName" in patch || "username" in patch) {
    const { username, firstName, lastName, displayName } = cachedUser;
    document.dispatchEvent(new CustomEvent("profile-name-updated", {
      detail: { username, firstName, lastName, displayName }
    }));
  }

  const cacheKey = `profile_${cachedUser.userId}`;
  if (sessionStorage.getItem(cacheKey)) {
    sessionStorage.setItem(cacheKey, JSON.stringify(cachedUser));
  }
}

// Wires up the login/signup form. Not just a DOMContentLoaded listener --
// this module now has a real async dependency (firebase-client.js awaits
// setPersistence() before finishing evaluation), so by the time this module
// script finishes running, DOMContentLoaded has often already fired. A
// listener added after the fact never gets called. Running immediately
// when the DOM is already parsed (the common case here) sidesteps that race
// entirely; the listener path only matters if this ever loads before the
// DOM is ready.
function initAuthForm() {
  const loader = document.querySelector(".loader");
  // select inputs
  const submitBtn = document.getElementById("submitBtn");
  const usernameInput = document.querySelector("#signup-username");
  const email = document.querySelector("#email");
  const password = document.querySelector("#password");
  const promoCode = document.querySelector("#promo-code") || null;
  // Pre-fill from /qrInit's redirect (?code=...) after a QR referral scan.
  if (promoCode) {
    const codeParam = new URLSearchParams(window.location.search).get("code");
    if (codeParam) {
      promoCode.value = codeParam;
      promoCode.closest("details").open = true;
    }
  }
  const noti = document.querySelector("#notification") || null;
  const signupForm = document.querySelector(".signup-form");
  const loginForm = document.querySelector(".login-form");

  const hint = document.getElementById("username-hint");
  const usernameFeedback = usernameInput && bindUsernameCheck(usernameInput, hint);
  let pendingUser;
  let signupComplete = false;

  // Firebase signs the user in before the profile transaction. After a
  // reload resume only the matching signed-in account, never a stored token.
  if (signupForm && sessionStorage.getItem("unfinishedSignup")) {
    submitBtn.disabled = true;
    persistenceReady.then(() => auth.authStateReady()).then(async () => {
      const user = auth.currentUser;
      if (!user || user.uid !== sessionStorage.getItem("unfinishedSignup")) return;
      const existing = await fetchUserProfile(user);
      if (existing) {
        sessionStorage.removeItem("unfinishedSignup");
        location.replace(returnTo);
        return;
      }
      pendingUser = user;
      email.value = user.email;
      email.readOnly = true;
      password.closest(".password-wrap").hidden = true;
      signupForm.querySelector('label[for="password"]').hidden = true;
      submitBtn.textContent = "Finish signup";
      usernameFeedback("Choose a username to finish your account.", "");
    }).catch(() => showAlert("Could not restore signup. Please log in to continue."))
      .finally(() => { submitBtn.disabled = false; });
  }

  // Where to land after login/signup (e.g. back on /brand-onboarding).
  const returnTo = safeReturnTo(new URLSearchParams(window.location.search).get("returnTo"));

  // Carry it across the "Sign up here" / "Log in here" links, so someone who
  // switches between the two pages still ends up back where they started.
  if (returnTo !== "/") {
    document.querySelectorAll('a.link[href="/signup"], a.link[href="/login"]').forEach((link) => {
      link.href = `${link.getAttribute("href")}?returnTo=${encodeURIComponent(returnTo)}`;
    });
  }

  // Force email to lowercase as the user types (preserve cursor position)
  if (email) {
    email.addEventListener("input", () => {
      email.value = email.value.toLowerCase();
    });
  }

  // Show/Hide on the login password field. type="button" on the toggle keeps
  // it from ever acting as a submit.
  const togglePassword = document.querySelector("#togglePassword");
  if (togglePassword && password) {
    togglePassword.addEventListener("click", () => {
      const show = password.type === "password";
      password.type = show ? "text" : "password";
      togglePassword.textContent = show ? "Hide" : "Show";
      togglePassword.setAttribute("aria-pressed", String(show));
    });
  }

  // Let Enter submit the form from any text input, since these are plain
  // divs (not <form> elements) and get none of the native Enter-to-submit
  // behavior for free.
  if (submitBtn) {
    [usernameInput, email, password, promoCode].forEach((input) => {
      if (!input) return;
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          submitBtn.click();
        }
      });
    });
  }

  if (submitBtn) {
    submitBtn.addEventListener("click", async () => {
      // console.log("Submit button clicked");
      if (signupForm) {
        const username = usernameInput.value.trim().replace(/^@/, "");
        const usernameError = usernameErrorMessage(username);
        if (usernameError) {
          usernameFeedback(usernameError, "error");
          usernameInput.focus();
          return;
        }
        if (!email.value.length) {
          showAlert("enter your email");
          return;
        }
        if (!pendingUser && password.value.length < 8) {
          showAlert("password should be 8 letters long");
          return;
        }
        usernameFeedback("Checking availability…", "checking");
        submitBtn.disabled = true;
        showLoader(signupForm);
        try {
          // Check before creating a Firebase account. The transaction below
          // still decides ownership if someone else claims it in the meantime.
          if (!pendingUser && !await usernameAvailable(username)) {
            usernameFeedback(takenMessage, "error");
            usernameInput.focus();
            return;
          }
          if (!pendingUser) {
            const credential = await createUserWithEmailAndPassword(auth, email.value, password.value);
            pendingUser = credential.user;
            sessionStorage.setItem("unfinishedSignup", pendingUser.uid);
            // A retry must finish this same account, even after a network error.
            email.readOnly = password.readOnly = true;
          }
          const user = pendingUser;
          const code = promoCode?.value.trim() || "";
          await saveIdentity(user, {
            signup: true, username, promoCode: code, notification: noti.checked, tac: true
          });
          sessionStorage.removeItem("unfinishedSignup");
          await updateProfile(user, { displayName: username }).catch(error => {
            console.error("Could not sync the display name", error);
          });

          // Best-effort welcome email -- isolated from the signup try/catch
          // below so a Resend failure never surfaces as a signup error to a
          // user whose account was actually created fine.
          try {
            const idToken = await user.getIdToken();
            await fetch("/send/update", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${idToken}`
              },
              body: JSON.stringify({ notificationType: "ACCOUNT_CREATED" })
            });
          } catch (error) {
            console.error("Error sending welcome email:", error);
          }

          if (code) {
            try {
              const idToken = await user.getIdToken();
              await fetch("/promo-code/redeem", {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${idToken}`
                },
                body: JSON.stringify({ code })
              });
            } catch (error) {
              console.error("Error redeeming promo code:", error);
            }
          }

          signupComplete = true;
          usernameFeedback("Username saved", "available");
          showAlert("Account created successfully!", "success");

          sessionStorage.setItem("user", JSON.stringify({ 
            userId:user.uid,
            email: email.value,
            name: username,
            seller: false
        }));
          // Redirect to where they came from (home page by default)
          setTimeout(() => {
            location.replace(returnTo);

          }, 2000);
        } catch(error) {
          if (error.code === "taken") {
            usernameFeedback(takenMessage, "error");
            usernameInput.focus();
            return;
          }
          if (hint.dataset.state === "checking") usernameFeedback();
          console.error('Signup error:', error);

          let errorMessage = pendingUser
            ? "Could not finish signup. Please retry with this account."
            : "Could not complete signup. Please try again.";

          switch (error.code) { 
            case 'auth/email-already-in-use':
              errorMessage = "The email address is already in use by another account.";
              break;
            case 'auth/invalid-email':
              errorMessage = "The email address is not valid.";
              break;
            case 'auth/operation-not-allowed':
              errorMessage = "Email/password accounts are not enabled.";
              break;
            case 'auth/weak-password':
              errorMessage = "The password is too weak.";
              break;
          }

          showAlert(errorMessage);
        } finally {
          hideLoader(signupForm);
          submitBtn.disabled = signupComplete;
        }

      } else {
        // ====== LOGIN PAGE ======

        // Ensure email is in lowercase while typing (already handled above), but also enforce it here before submission
        email.value = email.value.toLowerCase();

        // login page validation
        if (!email.value.length || !password.value.length) {
          showAlert("Fill all the inputs");
          return;
        } 


          showLoader(loginForm);
          try {
            const userCredential = await signInWithEmailAndPassword(auth, email.value, password.value);
            // Signed in
            const user = userCredential.user;
            // console.log("User signed in:", user.email);

            const userData = await fetchUserProfile(user);
            if (!userData) {
              sessionStorage.setItem("unfinishedSignup", user.uid);
              location.replace("/signup?returnTo=" + encodeURIComponent(returnTo));
              return;
            }

            sessionStorage.setItem("user", JSON.stringify({
              userId: user.uid,
              email: user.email,
              name: userData.name,
              seller: userData.seller
            }));

            localStorage.setItem(
              "user",
              JSON.stringify({
                name: userData.name,
                email: userData.email,
                seller: userData.seller
              }));

            // console.log("Login successful, redirecting to home page");
            location.replace(returnTo);

          } catch (error) {
            hideLoader(loginForm);
            console.error("Login error:", error);
            let errorMessage = "Something went wrong during login.";

            switch (error.code) {
              case 'auth/invalid-email':
                errorMessage = "The email address is not valid.";
                break;
              case 'auth/user-disabled':
                errorMessage = "The user corresponding to the given email has been disabled.";
                break;
              case 'auth/user-not-found':
              case 'auth/wrong-password':
              case 'auth/invalid-credential':
                errorMessage = "Incorrect email or password.";
                break;
            }

            showAlert(errorMessage);
          } finally {
            hideLoader(loginForm);
          }
        }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAuthForm);
} else {
  initAuthForm();
}

// Add logout functionality
export const logout = () => {
  signOut(auth)
    .then(() => {
      // console.log("User was signout successfully");
      // Clear storage and redirect only after successful signout

      // Clear All caches
      cachedUser = null;
      authCheckPromise = null;

      sessionStorage.clear();
      localStorage.clear();

      location.replace("/"); // redirect to home page
    })
    .catch((error) => {
      // Display error message
      console.log("Error occurred during signout: ", error);
      showAlert("Error signing out. Please try again.");
    });
};
