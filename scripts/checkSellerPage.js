// Self-check for services/sellerPage.js: node scripts/checkSellerPage.js
// Seller-typed text goes into raw HTML there, so the escaping gets a check.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { renderSellerPage } = require("../services/sellerPage");

const template = fs.readFileSync(path.join(__dirname, "../public/sellerProfile/sellerProfile.html"), "utf8");
const profile = { username: "tester", bio: "Rare\n Supreme", backgroundImage: "https://img.test/c.jpg?x=1&y=2", profileImage: "https://img.test/a.jpg",
  email: "private@test.invalid", shipping: { address: "1 Private St" }, stripeCustomerId: "cus_private" };

const html = renderSellerPage(template, "s1", profile);
assert(html.includes("<title>tester&#39;s shop on Hexxo</title>"));
assert(html.includes('property="og:description" content="Rare Supreme"'));
assert(html.includes('property="og:url" content="https://www.hexxo.store/sellerProfile?id=s1"'));
assert(html.includes('property="og:image" content="https://img.test/c.jpg?x=1&amp;y=2"'));
assert(html.includes("summary_large_image"));
assert(!html.includes("Hexxo : Seller Profile"));
assert(!/private/i.test(html.slice(0, html.indexOf("</head>"))), "nothing private in the page");

// No cover: the profile picture, then the site's banner
assert(renderSellerPage(template, "s1", { ...profile, backgroundImage: "" }).includes('og:image" content="https://img.test/a.jpg"'));
const empty = renderSellerPage(template, "s1", { username: "", bio: { a: 1 }, backgroundImage: 5, profileImage: "javascript:x" });
assert(empty.includes("<title>Shop on Hexxo</title>"));
assert(empty.includes("banner_1.jpg"));
assert(!/undefined|\[object|javascript:x/.test(empty));

// Seller text can't break out of the title, an attribute or the replacement
const nasty = `"><script>alert(1)</script></title> $1 $& $'`;
const hostile = renderSellerPage(template, "s1", { ...profile, username: nasty, bio: nasty, backgroundImage: `https://x/"><script>alert(1)</script>` });
assert(!hostile.includes("<script>alert(1)"));
assert.strictEqual(hostile.match(/<script/g).length, template.match(/<script/g).length);

console.log("seller page checks passed");
