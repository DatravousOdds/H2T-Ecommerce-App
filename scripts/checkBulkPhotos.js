// Self-check for savePhoto in services/bulkUpload/index.js: node scripts/checkBulkPhotos.js
// Real pictures, a stand-in for Storage. Nothing real is read or written.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const sharp = require("sharp");
const { createBulkUpload, registerBulkRoutes } = require("../services/bulkUpload");

const files = new Map();
let broken = false;
let held = null, waiting = 0; // set to keep uploads waiting
const bucket = {
  name: "photos-bucket",
  file: (path) => ({
    async save(data, options) {
      waiting += 1;
      await held;
      if (broken) throw new Error("secret storage detail");
      // As Storage does when asked for "only if there is nothing there yet"
      if (files.has(path) && options.preconditionOpts?.ifGenerationMatch === 0) throw Object.assign(new Error("Precondition Failed"), { code: 412 });
      files.set(path, { data, ...options });
    },
  }),
};
const id = (name) => name.padEnd(20, "0");
const plain = (width, height, background = "#c33") => sharp({ create: { width, height, channels: 3, background } });

(async () => {
  const bulk = createBulkUpload({ db: {}, bucket });
  const at = (uid, photo) => files.get(`bulkUploads/${uid}/${photo}.jpg`);

  // A phone photo: sideways, 12 million pixels, with a location in it
  const phone = await plain(4000, 3000).jpeg().withExif({ IFD0: { Make: "SecretPhone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "37/1 46/1 0/1" } }).withMetadata({ orientation: 6 }).toBuffer();
  assert.ok((await sharp(phone).metadata()).exif && phone.includes("SecretPhone"), "the test photo really has hidden details");
  let result = await bulk.savePhoto("ann", id("phone"), phone);
  assert.deepEqual(result, { ok: true, photo: { id: id("phone"), url: `https://firebasestorage.googleapis.com/v0/b/photos-bucket/o/bulkUploads%2Fann%2F${id("phone")}.jpg?alt=media&token=${id("phone")}` } });
  const saved = at("ann", id("phone"));
  const about = await sharp(saved.data).metadata();
  assert.deepEqual([about.format, about.width, about.height], ["jpeg", 1440, 1920], "upright, and no side over 1920");
  assert.deepEqual([about.exif, about.xmp, about.iptc, about.orientation], [undefined, undefined, undefined, undefined]);
  assert.ok(!saved.data.includes("SecretPhone"));
  assert.equal(saved.metadata.contentType, "image/jpeg");
  assert.equal(saved.metadata.metadata.firebaseStorageDownloadTokens, id("phone"), "the key its link uses");

  // Sent again after a lost answer: fine. A different picture under the same id never replaces the first.
  const other = await plain(300, 200, "#33c").jpeg().toBuffer();
  result = await bulk.savePhoto("ann", id("phone"), other);
  assert.equal(result.ok, true);
  assert.equal(at("ann", id("phone")).data, saved.data);
  await bulk.savePhoto("bob", id("phone"), other);
  assert.equal(at("ann", id("phone")).data, saved.data, "another seller has their own folder");

  // Small photos aren't blown up, PNG and WebP work, and see-through turns white, not black
  await bulk.savePhoto("ann", id("small"), other);
  assert.equal((await sharp(at("ann", id("small")).data).metadata()).width, 300);
  await bulk.savePhoto("ann", id("webp"), await plain(50, 50).webp().toBuffer());
  assert.ok(at("ann", id("webp")));
  await bulk.savePhoto("ann", id("clear"), await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
  assert.ok((await sharp(at("ann", id("clear")).data).raw().toBuffer())[0] > 250);

  // The biggest photo a phone normally takes, 24 million pixels
  assert.equal((await bulk.savePhoto("ann", id("big"), await plain(5712, 4284).jpeg().toBuffer())).ok, true);

  // Refused, and nothing stored
  const count = files.size;
  const onDisk = path.join(__dirname, "../public/images", fs.readdirSync(path.join(__dirname, "../public/images")).find((name) => /\.(jpe?g|png|webp)$/.test(name)));
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><rect width="50" height="50"/></svg>');
  for (const [why, photo, body] of [
    ["SVG", id("x"), svg], ["GIF", id("x"), await plain(50, 50).gif().toBuffer()], ["TIFF", id("x"), await plain(50, 50).tiff().toBuffer()],
    ["not a picture", id("x"), Buffer.from("hello")], ["empty", id("x"), Buffer.alloc(0)], ["no body", id("x"), {}],
    ["a list of the server's own files", id("x"), [onDisk, onDisk]],
    ["small file, huge picture", id("x"), await plain(9000, 9000).png().toBuffer()],
    ["a path as the id", "../../listings/bob/x", other], ["short id", "x", other],
  ]) {
    result = await bulk.savePhoto("ann", photo, body);
    assert.deepEqual([result.ok, result.status, result.code], [false, 400, "invalid"], why);
  }
  assert.equal(files.size, count);
  assert.match((await bulk.savePhoto("ann", id("x"), await plain(9000, 9000).png().toBuffer())).message, /too large/);

  // Opened one at a time, even after one that fails: a few big ones together could fill the server's memory
  assert.equal(sharp.cache().memory.max, 0);
  let opening = 0, most = 0;
  const { toBuffer } = sharp.prototype;
  sharp.prototype.toBuffer = async function (...args) {
    most = Math.max(most, opening += 1);
    try { return await toBuffer.apply(this, args); } finally { opening -= 1; }
  };
  const together = await Promise.all([other, Buffer.from("hello"), other, other].map((body, i) => bulk.savePhoto("ann", id(`t${i}`), body)));
  sharp.prototype.toBuffer = toBuffer;
  assert.deepEqual([together.map((one) => one.ok), most], [[true, false, true, true], 1]);

  // Over the web
  const app = express();
  app.use(express.json());
  registerBulkRoutes(app, bulk, (req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ message: "Missing headers" });
    req.token = { uid: req.headers.authorization.split(" ")[1] };
    next();
  });
  const server = app.listen(0);
  const send = (photo, body, { uid = "web", type = "image/jpeg" } = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/bulk/photos/${photo}`, {
    method: "PUT", body, headers: { ...(type && { "Content-Type": type }), ...(uid && { Authorization: `Bearer ${uid}` }) },
  });
  const log = console.error;
  try {
    assert.equal((await send(id("w"), other, { uid: null })).status, 401);
    let answer = await send(id("w"), other);
    assert.deepEqual([answer.status, (await answer.json()).photo.id, !!at("web", id("w"))], [200, id("w"), true]);
    // Some Android phones don't say what a file is. What's inside decides.
    assert.equal((await send(id("typeless"), other, { type: "" })).status, 200);
    assert.equal((await send(id("v"), "hello", { type: "image/jpeg" })).status, 400);
    assert.equal((await send(id("v"), JSON.stringify([onDisk, onDisk]), { type: "application/json" })).status, 400);
    assert.equal((await send("..%2F..%2Flistings%2Fbob%2Fx", other)).status, 400);
    console.error = () => {};
    assert.equal((await send(id("v"), Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
    broken = true;
    answer = await send(id("v"), other);
    assert.equal(answer.status, 500);
    assert.ok(!(await answer.text()).includes("secret"));
    broken = false;
    assert.equal((await send(id("v"), other)).status, 200, "still running, and a retry works");

    // A seller can have 8 uploads going at once. Others aren't held up, and finished ones free their place.
    let release;
    waiting = 0;
    held = new Promise((resolve) => { release = resolve; });
    const eight = Array.from({ length: 8 }, (_, i) => send(id(`h${i}`), other));
    while (waiting < 8) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await send(id("ninth"), other)).status, 429);
    let refused = false;
    const neighbour = send(id("n"), other, { uid: "next" }).then((answer) => { refused = answer.status === 429; return answer; });
    while (waiting < 9 && !refused) await new Promise((resolve) => setTimeout(resolve, 5));
    release();
    assert.deepEqual((await Promise.all([...eight, neighbour])).map((one) => one.status), Array(9).fill(200));
    assert.equal((await send(id("ninth"), other)).status, 200);
  } finally {
    console.error = log;
    server.close();
  }

  console.log("bulk photos self-check passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
