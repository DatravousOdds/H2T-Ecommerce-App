"use strict";

// Sorts a folder of your own photos the way bulk upload would, and prints the
// groups, the time and the cost. Nothing is saved and no database is touched.
// It does use the shop's Google account: roughly 10 to 15 cents for 40 photos.
//
//   node scripts/tryBulkSorter.js <folder>
//
// JPEG, PNG or WebP, 40 at most, sorted by file name.

const fs = require("node:fs");
const path = require("node:path");

const MAX_PHOTOS = 40;
// Dollars per million tokens from January 1, 2027. Before that it is half.
const PRICE = { in: 1.65, out: 8.25 };

async function main(folder) {
  if (!folder || !fs.existsSync(folder)) throw new Error("Usage: node scripts/tryBulkSorter.js <folder>");
  const all = fs.readdirSync(folder).filter((name) => !name.startsWith(".")).sort(new Intl.Collator("en", { numeric: true }).compare);
  const files = all.filter((name) => /\.(jpe?g|png|webp)$/i.test(name));
  if (files.length < all.length) console.log(`Skipped ${all.length - files.length} files that aren't JPEG, PNG or WebP.`);
  if (!files.length || files.length > MAX_PHOTOS) throw new Error(`Found ${files.length} photos. Use 1 to ${MAX_PHOTOS}.`);

  require("dotenv").config({ path: path.join(__dirname, "../.env"), quiet: true });
  const { project_id: projectId, client_email, private_key } = JSON.parse(process.env.FIREBASE_CONFIG || "{}");
  if (!projectId) throw new Error("FIREBASE_CONFIG is missing from .env");
  const { createGemini } = require("../services/gemini");
  const { createSorter } = require("../services/bulkUpload/sorter");
  const sortPhotos = createSorter({ askGemini: createGemini({ projectId, credentials: { client_email, private_key } }) });

  console.log(`Sending ${files.length} photos to Google's AI. This can take two minutes.\n`);
  const started = Date.now();
  const { groups, unsorted, usage } = await sortPhotos(files.map((id) => ({ id, load: () => fs.promises.readFile(path.join(folder, id)) })));
  const seconds = (Date.now() - started) / 1000;

  groups.forEach((group, i) => {
    console.log(`${i + 1}. ${group.title || "(no title)"}`);
    console.log(`   Photos: ${group.photoIds.join(", ")}`);
    console.log(`   Brand: ${group.brand || "?"} | Product: ${group.productName || "?"} | ${group.category || "no category"} | ${group.color || "no color"} | size ${group.size || "?"}`);
    console.log(`   Style code: ${group.styleCode ? `${group.styleCode} (from ${group.proof})` : group.mixedCodes ? "two different codes, so none used" : "none read"}`);
    console.log(`   ${group.description}\n`);
  });
  console.log(`Unsorted: ${unsorted.join(", ") || "none"}`);
  const tokensIn = Number(usage?.promptTokenCount ?? 0);
  const tokensOut = Number(usage?.candidatesTokenCount ?? 0) + Number(usage?.thoughtsTokenCount ?? 0);
  console.log(`${seconds.toFixed(1)} seconds, ${tokensIn} tokens in, ${tokensOut} out, about $${((tokensIn * PRICE.in + tokensOut * PRICE.out) / 1e6).toFixed(3)}`);
}

main(process.argv[2]).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
