// Same rule as isReleaseLive() in public/js/core/global.js. A drop with no
// usable date counts as not out yet.
const isReleaseLive = (listing, now = new Date()) =>
  listing.listingType !== "release" || listing.releaseDate?.toDate?.() <= now;

const NOT_RELEASED_MESSAGE = "This item hasn't dropped yet. See the release calendar for its date.";

module.exports = { isReleaseLive, NOT_RELEASED_MESSAGE };
