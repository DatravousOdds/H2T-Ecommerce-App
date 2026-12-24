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

export const newestNote = "No upcoming drops yet. Here’s what just landed.";

// Only shown when there are no releases and no listings either.
export const emptyReleases = `
  <div class="chart-empty-state no-results-invite">
    <h3>Between drops</h3>
    <p>Check back for the next release date.</p>
    <a href="/shop/?sort=newest" class="no-results-cta">Shop new arrivals</a>
  </div>`;

export const noMatchingReleases = `
  <div class="chart-empty-state no-results-invite">
    <h3>Nothing matches your filters</h3>
    <a href="/releases" class="no-results-cta">Reset filters</a>
  </div>
`;
