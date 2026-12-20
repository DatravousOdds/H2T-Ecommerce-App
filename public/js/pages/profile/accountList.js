// Account page on phones: a list of every section, or one section with a link
// back to the list. The address decides which, so the phone's Back button,
// refresh and links like /profile?tab=purchases all work. Larger screens keep
// the list beside the section (styles in css/pages/accountList.css), but the
// address still follows, because turning a phone sideways makes it a larger screen.
//
// No imports, and loaded with blocking="render" like tabBar.js, so the right
// section is in the first paint instead of waiting for the login check.

const page = document.querySelector(".nav-wrapper");
const backLink = page.querySelector(".account-back");
const phone = matchMedia("(max-width: 768px)");

const isList = () => page.classList.contains("is-list");
const newTab = (e) => e.metaKey || e.ctrlKey || e.shiftKey;

const sectionInAddress = () => {
  const id = new URLSearchParams(location.search).get("tab");
  return id && page.querySelector(`.tab-btn[data-tab="${CSS.escape(id)}"]`);
};

// Shows one section, or the list when there is no section.
const show = (section) => {
  page.classList.toggle("is-list", !section);
  if (!section) return;
  page.querySelectorAll(".tab-btn, :scope > .tab").forEach((el) => el.classList.remove("active"));
  section.classList.add("active");
  document.getElementById(section.dataset.tab).classList.add("active");
};

const showList = () => {
  show(null);
  scrollTo(0, 0);
  page.querySelector(".tab-btn.active a")?.focus({ preventScroll: true });
};

const goToList = () => {
  // Opened from the list: step back to it, so Back doesn't reopen the section.
  if (history.state?.fromList) return history.back();
  history.replaceState(null, "", "/profile");
  showList();
};

page.querySelector("#left-nav-wrapper").addEventListener("click", (e) => {
  const section = e.target.closest(".tab-btn[data-tab]");
  if (!section || newTab(e)) return;
  e.preventDefault();

  if (section !== sectionInAddress()) {
    const url = `/profile?tab=${section.dataset.tab}`;
    if (phone.matches && isList()) history.pushState({ fromList: true }, "", url);
    else history.replaceState(history.state, "", url);
  }

  page.classList.add("has-moved");
  show(section);
  if (!phone.matches) return;
  scrollTo(0, 0);
  backLink.focus({ preventScroll: true });
});

backLink.addEventListener("click", (e) => {
  if (newTab(e)) return;
  e.preventDefault();
  goToList();
});

// Tapping Account in the tab bar goes back to the list without a reload.
document.addEventListener("click", (e) => {
  if (!phone.matches || newTab(e) || !e.target.closest('.tab-bar a[href="/profile"]')) return;
  e.preventDefault();
  if (isList()) scrollTo(0, 0);
  else goToList();
});

addEventListener("popstate", () => {
  const section = sectionInAddress();
  // A plain "#" link inside a section also lands here, with nothing to change.
  if (section && !isList() && section.classList.contains("active")) return;
  // A click, not show(), so admin.js still loads its numbers on first open.
  if (section) section.click();
  else if (phone.matches) showList();
  else show(null);
});

// The photo and name at the top of the list.
export const showAccountOwner = ({ firstName, lastName, username, profileImage }) => {
  const name = [firstName, lastName].filter(Boolean).join(" ") || (username && `@${username}`);
  page.querySelector(".account-name").textContent = name || "My profile";
  page.querySelector(".account-photo").src = profileImage || "/images/default-avatar.svg";
};

show(sectionInAddress());

// auth.js saves both. A tab can hold profiles from more than one person.
const savedProfile = sessionStorage.getItem(`profile_${localStorage.getItem("userId")}`);
if (savedProfile) showAccountOwner(JSON.parse(savedProfile));
