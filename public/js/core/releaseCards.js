import { escapeHtml } from "./escapeHtml.js";

// Pick the calendar view from the loaded page(s) before applying shopper filters.
export function calendarReleases(docs, types = [], now = Date.now()) {
  const time = doc => doc.data().releaseDate?.toDate?.()?.getTime();
  const dated = docs.filter(doc => Number.isFinite(time(doc)));
  const upcoming = dated.filter(doc => time(doc) > now).sort((a, b) => time(a) - time(b));
  const past = dated.filter(doc => time(doc) <= now).sort((a, b) => time(b) - time(a));
  if (!types.length) return upcoming.length ? upcoming : past;
  return [
    ...(types.includes("upcoming-releases") ? upcoming : []),
    ...(types.includes("past-releases") ? past : []),
  ];
}

export const releasesProductTemplate = (data) => {
  const date = data.releaseDate.toDate();
  const released = date <= new Date();
  const releaseDateMarkup = (data.releaseMonth && data.releaseDay)
    ? `<div class="release-month">${escapeHtml(data.releaseMonth)}</div>
       <div class="release-day">${escapeHtml(data.releaseDay)}</div>`
    : `<div>${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>`;

  const image = data.images?.[0]?.url;
  return `
  <!--- Image container-->
    <div class="product-image">
      <div class="release-date-wrapper">
        <i class="fa-regular fa-calendar"></i>
        ${released ? "<div>Released</div>" : ""}
        ${releaseDateMarkup}
      </div>

      ${/^https:\/\//i.test(image) ? `<img
        src="${escapeHtml(image)}"
        class="image-custom"
        alt=""
        loading="lazy"
      />` : ""}
    </div>
    <!--- Image container-->

    <!-- product details -->
    <div class="des">
      <p class="product-name">
        ${escapeHtml(data.productName)}
      </p>
    </div>
    <!-- product details -->
`;
};

// Days are counted in Pacific time for everyone, so the server's cards, the
// browser's cards and the day buttons always agree.
const pacific = (date, options, locale = "en-US") =>
  date.toLocaleDateString(locale, { timeZone: "America/Los_Angeles", ...options });

// The day a listing went up, as "2026-12-22". Empty when it has no usable date.
export const listedDay = (data) => {
  const date = data.createdAt?.toDate?.();
  return date ? pacific(date, {}, "en-CA") : "";
};

const monthDay = (date) => pacific(date, { month: "short", day: "numeric" });

export const listedTag = (data) => listedDay(data) && `
  <div class="release-date-wrapper">
    <i class="fa-regular fa-calendar" aria-hidden="true"></i>
    <div><span class="visually-hidden">Listed </span>${monthDay(data.createdAt.toDate())}</div>
  </div>`;

// Same photo addresses as the product cards, so the browser reuses its copy.
const dayPhotos = (listings) => {
  const photos = listings.map(data => data.images?.[0]?.url).filter(url => /^https:\/\//i.test(url));
  return `<span class="day-photo${photos.length > 1 ? " day-photo-grid" : ""}">${photos.map(url =>
    `<img src="${escapeHtml(url)}" alt="" loading="lazy">`).join("")}</span>`;
};

// One button per day that has listings, in the order the listings come in.
// `hasMore` means older listings aren't loaded, so the last day's count may be short.
export const dayButtons = (listings, selected = "", hasMore = false) => {
  const days = new Map();
  for (const data of listings) {
    const day = listedDay(data);
    if (day) days.set(day, [...(days.get(day) || []), data]);
  }
  const button = (day, title, note, photos) => `
    <button type="button" data-day="${day}" aria-pressed="${day === selected}">
      ${dayPhotos(photos)}
      <span><b>${title}</b>${note}</span>
    </button>`;
  const lastDay = [...days.keys()].at(-1);
  return button("", "All", "Every day", listings.slice(0, 4)) + [...days].map(([day, items]) => {
    const count = items.length + (hasMore && day === lastDay ? "+" : "");
    const photo = items.find(data => data.images?.[0]?.url);
    return button(day, monthDay(items[0].createdAt.toDate()), `${count} ${count === "1" ? "item" : "items"}`, photo ? [photo] : []);
  }).join("");
};

export const newestNote = "No upcoming drops yet. Here’s what just landed.";

// Only shown when there are no releases and no listings either.
export const emptyReleases = `
  <div class="chart-empty-state no-results-invite">
    <h3>Between drops</h3>
    <p>Check back for the next release date.</p>
    <a href="/shop/?sort=newest" class="no-results-cta">Shop new arrivals</a>
  </div>`;

// Filters only look through what has loaded, so say so when there is more.
export const noMatchingReleases = (hasMore) => `
  <div class="chart-empty-state no-results-invite">
    <h3>Nothing matches your filters</h3>
    ${hasMore ? "<p>Load More checks older listings too.</p>" : ""}
    <a href="/releases" class="no-results-cta">Reset filters</a>
  </div>
`;
