"use strict";
require("dotenv").config();
const { initializeFirebase } = require("../firebase");
const { createZeroFeeSnapshot, START_MS, END_MS } = require("../services/zeroFee2027");

// Optional operator check. The server schedules the same job automatically.
async function main() {
  const snapshot = createZeroFeeSnapshot(initializeFirebase());
  if (!process.argv.includes("--write")) {
    const sellers = await snapshot.candidates();
    console.log("Dry run:", sellers.size, "qualifying sellers. Sample:", [...sellers.keys()].slice(0, 5));
    return;
  }
  if (Date.now() < START_MS || Date.now() >= END_MS) {
    throw new Error("Writes are only enabled during 2027 Pacific time.");
  }
  console.log(await snapshot.run() ? "Snapshot complete." : "Snapshot already running.");
}

main().catch(error => {
  console.error("Failed to snapshot zero-fee 2027 promo:", error.message);
  process.exitCode = 1;
});
