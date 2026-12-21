"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const { Timestamp } = admin.firestore;
const { createZeroFeeSnapshot, START_MS, END_MS } = require("../services/zeroFee2027");

function setup(t, initialTime) {
  let now = initialTime;
  t.mock.method(Date, "now", () => now);
  const timers = [];
  t.mock.method(global, "setTimeout", (callback, delay) => {
    timers.push({ callback, delay });
    return { unref() {} };
  });
  const records = new Map();
  const reads = [];
  let failOnce;
  const before = Timestamp.fromMillis(START_MS - 1);
  const at = Timestamp.fromMillis(START_MS);
  function listing(userId, status = "active", createdAt = before, createTime = before) {
    return { id: userId + "-" + status, createTime, data: () => ({ userId, status, createdAt }) };
  }
  const docs = [
    listing("early"), listing("early", "sold"), listing("legacy", "sold", null),
    listing("draft", "draft"), listing("late", "active", at),
    listing("backdated", "active", before, at), listing("invalid", "active", "not a timestamp")
  ];
  function collection(name, uid) {
    return {
      where: (field, op, id) => {
        assert.deepEqual([field, op], ["userId", "=="]);
        return collection(name, id);
      },
      select() { return this; },
      async get() {
        reads.push(uid || "all");
        return { docs: docs.filter(d => !uid || d.data().userId === uid) };
      },
      doc(id) {
        const key = name + "/" + id;
        return {
          get: async () => ({ exists: records.has(key), data: () => records.get(key) }),
          set: data => records.set(key, data),
          async create(data) {
            if (failOnce === id) { failOnce = null; throw new Error("interrupted"); }
            if (records.has(key)) throw Object.assign(new Error("exists"), { code: 6 });
            records.set(key, data);
          }
        };
      }
    };
  }
  const db = {
    collection,
    async runTransaction(fn, options) {
      if (options) {
        assert.equal(options.readOnly, true);
        assert.equal(options.readTime.toMillis(), START_MS - 1);
      }
      return fn({ get: ref => ref.get(), set: (ref, data) => ref.set(data) });
    }
  };
  return {
    worker: () => createZeroFeeSnapshot({ admin, db }),
    timers, records, reads, fail: id => { failOnce = id; },
    async tick() {
      const timer = timers.shift();
      now += timer.delay;
      await timer.callback();
    }
  };
}

test("waits for midnight Pacific, grants once per seller, stops after completion", async t => {
  assert.equal(new Date(START_MS).toISOString(), "2027-01-01T08:00:00.000Z");
  const h = setup(t, START_MS - 86400001);
  const worker = h.worker();
  await worker.schedule();
  assert.equal(worker.scheduledFor, "2027-01-01T08:00:00.000Z");
  await h.tick();
  assert.equal(h.timers[0].delay, 1);
  assert.equal(h.records.size, 0);
  await h.tick();
  assert.equal(h.timers.length, 0);
  assert.equal(worker.scheduledFor, null);
  assert.deepEqual([...h.records.keys()].sort(), [
    "promotionJobs/zeroFee2027", "sellerPromos/early", "sellerPromos/legacy"
  ]);
  assert.equal(h.records.get("sellerPromos/early").capCents, 1000000);
  await h.worker().schedule();
  assert.deepEqual(h.reads, ["all"]);
});

test("catches up on late startup and preserves allowance used during checkout", async t => {
  const h = setup(t, START_MS + 86400000);
  const worker = h.worker();
  const promo = await worker.getPromo("early");
  assert.equal(promo.exists, true);
  promo.data().waivedSalesCents = 1234;
  await worker.schedule();
  assert.equal((await worker.getPromo("early")).data().waivedSalesCents, 1234);
  assert.equal((await worker.getPromo("draft")).exists, false);
  assert.deepEqual(h.reads, ["early", "all"]);
});

test("another worker waits for the lease and recovers a partial write", async t => {
  const h = setup(t, START_MS);
  h.fail("legacy");
  await assert.rejects(h.worker().run(), /interrupted/);
  assert.equal(h.records.get("promotionJobs/zeroFee2027").completedAt, undefined);
  h.records.get("sellerPromos/early").waivedSalesCents = 500;
  await h.worker().schedule();
  assert.deepEqual(h.reads, ["all"]);
  for (let i = 0; h.timers.length && i < 20; i++) await h.tick();
  assert.equal(h.timers.length, 0);
  assert.ok(h.records.get("promotionJobs/zeroFee2027").completedAt);
  assert.equal(h.records.get("sellerPromos/early").waivedSalesCents, 500);
  assert.ok(h.records.has("sellerPromos/legacy"));
});

test("does not run after the promotion ends", async t => {
  const h = setup(t, END_MS);
  await h.worker().schedule();
  assert.equal(h.records.size, 0);
  assert.equal(h.timers.length, 0);
});
