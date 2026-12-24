const assert = require("node:assert/strict");

// Fresh copy of the module, so each check starts with an empty carrier cache.
function loadShipstation() {
  delete require.cache[require.resolve("../services/shipstation")];
  return require("../services/shipstation");
}

async function test() {
  const realFetch = global.fetch;
  const realNow = Date.now;
  const calls = [];
  let carriersStatus = 200;
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal, `${url} has no time limit`);
    if (url.endsWith("/carriers")) {
      if (carriersStatus !== 200) return { ok: false, status: carriersStatus, json: () => JSON.parse("401 Unauthorized") };
      return { ok: true, status: 200, json: async () => [
        { code: "stamps_com", requiresFundedAccount: true },
        { code: "ups", requiresFundedAccount: false },
        { code: "ups_walleted", requiresFundedAccount: true }
      ] };
    }
    return { ok: true, status: 200, json: async () => [{ serviceCode: "ups_ground", shipmentCost: 8, otherCost: 0.78 }] };
  };

  try {
    // A rejected key fails clearly and is not remembered.
    carriersStatus = 401;
    let shipstation = loadShipstation();
    await assert.rejects(shipstation.getWalletCarrierCodes(), /responded 401/);
    carriersStatus = 200;
    assert.deepEqual(await shipstation.getWalletCarrierCodes(), ["stamps_com", "ups_walleted"]);

    // Quotes within 10 minutes reuse the list; after that it is fetched again.
    shipstation = loadShipstation();
    calls.length = 0;
    await shipstation.getWalletCarrierCodes();
    await shipstation.getWalletCarrierCodes();
    assert.equal(calls.length, 1);
    const start = realNow();
    Date.now = () => start + 11 * 60 * 1000;
    await shipstation.getWalletCarrierCodes();
    assert.equal(calls.length, 2);

    // Rate calls are time-limited too, and still tag the carrier.
    const rates = await shipstation.getRatesForCarrier("ups_walleted", { fromPostalCode: "30303" });
    assert.equal(rates[0].carrierCode, "ups_walleted");
    assert.match(calls.at(-1).url, /getrates$/);
  } finally {
    global.fetch = realFetch;
    Date.now = realNow;
  }

  console.log("testShipstationRates: all checks passed");
}

test().catch((error) => {
  console.error(error);
  process.exit(1);
});
