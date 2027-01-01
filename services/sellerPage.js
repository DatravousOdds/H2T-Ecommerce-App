// Puts a seller's name, bio and photo into sellerProfile.html before it is
// sent. Apps that preview a shared link read the raw HTML and never run the
// page's script, so without this every shop's link looks the same.
const { SITE_URL, escapeHtml } = require("./productPage");

const webImage = (url) => (typeof url === "string" && /^https:\/\//.test(url) ? url : "");

// Only public fields are read: the profile also holds the seller's address.
function renderSellerPage(template, id, profile) {
  const username = String(profile.username || "").trim();
  const bio = typeof profile.bio === "string" ? profile.bio.replace(/\s+/g, " ").trim() : "";
  const title = username ? `${username}'s shop on Hexxo` : "Shop on Hexxo";
  const summary = (bio || `See what ${username || "this seller"} is selling on Hexxo.`).slice(0, 300);
  const url = `${SITE_URL}/sellerProfile?id=${encodeURIComponent(id)}`;
  const cover = webImage(profile.backgroundImage);
  const image = cover || webImage(profile.profileImage) || `${SITE_URL}/images/banner_1.jpg`;

  const head = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(summary)}">`,
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<meta property="og:type" content="profile">`,
    `<meta property="og:site_name" content="Hexxo">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(summary)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta property="og:image" content="${escapeHtml(image)}">`,
    `<meta name="twitter:card" content="${cover ? "summary_large_image" : "summary"}">`,
  ].join("\n    ");

  // A function, because "$1" in a replacement string is a match reference.
  return template.replace("<title>Hexxo : Seller Profile</title>", () => head);
}

module.exports = { renderSellerPage };
