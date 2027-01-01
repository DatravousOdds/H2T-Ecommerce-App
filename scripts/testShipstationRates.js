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
  const extraCarriers = [];
  let ratesFor = () => [{ serviceCode: "ups_ground", shipmentCost: 8, otherCost: 0.78 }];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    assert.ok(options.signal instanceof AbortSignal, `${url} has no time limit`);
    if (url.endsWith("/carriers")) {
      if (carriersStatus !== 200) return { ok: false, status: carriersStatus, json: () => JSON.parse("401 Unauthorized") };
      return { ok: true, status: 200, json: async () => [
        { code: "stamps_com", requiresFundedAccount: true },
        { code: "ups", requiresFundedAccount: false },
        { code: "ups_walleted", requiresFundedAccount: true },
        ...extraCarriers
      ] };
    }
    return { ok: true, status: 200, json: async () => ratesFor(JSON.parse(options.body)) };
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

    // A quote: every wallet carrier asked, cheapest total first, and never a class Hexxo can't use.
    calls.length = 0;
    ratesFor = ({ carrierCode }) => carrierCode === "stamps_com"
      ? [{ serviceName: "USPS Media Mail", serviceCode: "usps_media_mail", shipmentCost: 4, otherCost: 0 },
        { serviceName: "USPS Library Mail", serviceCode: "x", shipmentCost: 3, otherCost: 0 },
        { serviceName: "USPS Priority Mail", serviceCode: "usps_priority_mail", shipmentCost: 9, otherCost: 0 }]
      : [{ serviceName: "UPS 2nd Day", serviceCode: "ups_2nd", shipmentCost: 8, otherCost: 5 }, { serviceName: "UPS Ground", serviceCode: "ups_ground", shipmentCost: 8, otherCost: 0.78 }];
    const quote = await shipstation.quoteRates({ fromPostalCode: "30303" });
    assert.deepEqual(quote.map(rate => [rate.carrierCode, rate.serviceCode]), [["ups_walleted", "ups_ground"], ["stamps_com", "usps_priority_mail"], ["ups_walleted", "ups_2nd"]]);
    assert.deepEqual(calls.filter(({ url }) => url.endsWith("/getrates")).map(({ options }) => JSON.parse(options.body)), [{ carrierCode: "stamps_com", fromPostalCode: "30303" }, { carrierCode: "ups_walleted", fromPostalCode: "30303" }]);

    // One carrier down: the rest still count. All down: an error, not "no rates".
    const realError = console.error;
    console.error = () => {};
    try {
      ratesFor = ({ carrierCode }) => { if (carrierCode === "stamps_com") throw new Error("down"); return [{ serviceCode: "ups_ground", shipmentCost: 8, otherCost: 0 }]; };
      assert.equal((await shipstation.quoteRates({})).length, 1);
      // With nobody there to choose, the cheapest of what's left could be the dearer label
      await assert.rejects(shipstation.quoteRates({}, { everyCarrier: true }), /no answer from stamps_com/);
      // GlobalPost never prices a US package, so it isn't waited for
      extraCarriers.push({ code: "globalpost", requiresFundedAccount: true });
      shipstation = loadShipstation();
      ratesFor = ({ carrierCode }) => { if (carrierCode === "globalpost") throw new Error("international only"); return [{ serviceCode: "ups_ground", shipmentCost: 8, otherCost: 0 }]; };
      assert.equal((await shipstation.quoteRates({}, { everyCarrier: true })).length, 2);
      ratesFor = () => { throw new Error("down"); };
      await assert.rejects(shipstation.quoteRates({}), /every carrier failed/);
    } finally {
      console.error = realError;
    }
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
