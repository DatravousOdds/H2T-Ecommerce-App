import { escapeHtml } from "./escapeHtml.js";

export const isUpcoming = doc => doc.data().releaseDate?.toDate?.() > new Date();
export const bySoonestFirst = (a, b) => a.data().releaseDate.toDate() - b.data().releaseDate.toDate();

export const releasesProductTemplate = (data) => {
  const releaseDateMarkup = (data.releaseMonth && data.releaseDay)
    ? `<div class="release-month">${escapeHtml(data.releaseMonth)}</div>
       <div class="release-day">${escapeHtml(data.releaseDay)}</div>`
    : `<div class="release-coming-soon">Coming Soon</div>`;

  const image = data.images?.[0]?.url;
  return `
  <!--- Image container-->
    <div class="product-image">
      <div class="release-date-wrapper">
        <i class="fa-regular fa-calendar"></i>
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

export const emptyReleases = `
      <div class="chart-empty-state no-results-invite">
        <i class="fa-solid fa-box-open"></i>
        <h3>No upcoming releases found</h3>
        <p>Browse sneakers and apparel available now.</p>
        <a href="/shop/" class="no-results-cta">Shop now</a>
      </div>
    `;
