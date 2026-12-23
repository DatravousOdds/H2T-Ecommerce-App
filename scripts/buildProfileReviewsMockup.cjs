// Run from the repository root with node scripts/buildProfileReviewsMockup.cjs.
const fs = require("node:fs");
const sharp = require("sharp");

const read = path => fs.readFileSync(path, "utf8");
function between(source, start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  if (first < 0 || last < 0) throw new Error(`Missing preview boundary: ${start} ... ${end}`);
  return source.slice(first, last);
}

async function build() {
  const css = read("public/css/profile.css");
  const styles = [
    between(css, "#review-content [hidden]", ".review-details {"),
    between(css, ".rating-container {", ".see-all-reviews a {"),
    read("public/css/components/buttons.css"),
    read("public/css/components/skeleton.css")
  ].join("\n").replaceAll("@media (max-width:", "@container (max-width:")
    .replace("@media (pointer: coarse), (max-width:", "@container (max-width:");

  const panel = between(read("public/account/profile.html"),
    '<div id="review-content"', '<!-- End profile reviews -->');
  const avatar = fs.readFileSync("public/images/default-avatar.svg").toString("base64");
  const photo = await sharp("public/images/profilePic_test.jpg").resize(120, 120).jpeg().toBuffer();

  // The offline template supplies Firebase and HTTP fixtures and embedded images.
  const code = read("public/js/pages/profile/reviews.js")
    .replace(/^import .*firebase-client\.js";$/m, "")
    .replace("export function initReviews", "function initReviews")
    .replace('"/images/default-avatar.svg"', `"data:image/svg+xml;base64,${avatar}"`)
    .replace(/^  avatar.src = .*;$/m, "  avatar.src = review.profileImage || defaultAvatar;");

  const output = read("mockups/profile-reviews.template.html")
    .replace("/*STYLES*/", () => styles)
    .replace("<!--PANEL-->", () => panel)
    .replace("/*CODE*/", () => code)
    .replace("PHOTO", photo.toString("base64"));
  fs.writeFileSync("mockups/profile-reviews.html", output);
}

build().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
