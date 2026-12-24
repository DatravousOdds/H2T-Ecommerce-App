const assert = require("node:assert/strict");
const { usernameStore, validUsername } = require("../services/usernames");

// Serialize test transactions, committing only when the callback succeeds.
function fakeDb() {
  const docs = new Map();
  const snapshot = (ref, data) => ({
    ref, exists: data.has(ref), id: ref.split("/")[1], get: key => data.get(ref)?.[key]
  });
  let queue = Promise.resolve();
  return {
    docs,
    collection(name) {
      return {
        doc: id => name + "/" + id,
        select: () => ({ get: async () => ({
          docs: [...docs.keys()].filter(k=>k.startsWith(name+"/")).map(k=>snapshot(k,docs))
        }) })
      };
    },
    runTransaction(callback) {
      const result = queue.then(async () => {
        const data = new Map(docs);
        const value = await callback({
          get: async ref => snapshot(ref,data),
          set: (ref,fields) => data.set(ref,fields),
          create(ref,fields) {
            if (data.has(ref)) throw Error("already exists");
            data.set(ref,fields);
          },
          update(ref,fields) {
            assert(data.has(ref));
            data.set(ref,{...data.get(ref),...fields});
          },
          delete: ref => data.delete(ref)
        });
        docs.clear();
        data.forEach((v,k)=>docs.set(k,v));
        return value;
      });
      queue = result.catch(()=>{});
      return result;
    }
  };
}

async function test() {
  const db = fakeDb();
  db.docs.set("userProfiles/legacy",{username:"@Maya"});
  const store = usernameStore(db);
  for (const name of ["", "@", "a b", "Ａ＠", "a\u200bb", null, "a".repeat(65)]) {
    assert(!validUsername(name));
  }
  const user = uid => ({uid,email:uid+"@example.com"});
  const signup = (uid,username) => store.save(user(uid),{username},true);
  const edit = (uid,username) => store.save(user(uid),{username,firstName:"Jo",lastName:"Li",phoneNumber:"4155550142"},false);
  assert.equal(await store.available("MAYA"),false);
  assert.equal(await store.available("MAYA","legacy"),true);
  assert.equal(await signup("a","maya"),"taken");
  assert(!db.docs.has("userProfiles/a"));
  const results = await Promise.all([signup("a","jo.demo"),signup("b","JO.DEMO")]);
  assert.deepEqual(results,["ok","taken"]);
  assert(!db.docs.has("users/b@example.com"));
  assert.equal(await store.available("JO.DEMO","a"),true);
  assert.equal(await store.available("JO.DEMO","b"),false);
  assert.equal(await edit("a","Jo.Demo"),"ok");
  assert.equal(await edit("legacy","jo.demo"),"taken");
  assert.equal(db.docs.get("userProfiles/legacy").username,"@Maya");
  assert.equal(await edit("legacy","river"),"ok");
  assert.equal(await signup("b","Maya"),"ok");
  assert.equal(await edit("a","other"),"ok");
  assert(await store.available("jo.demo"));
  assert.equal(await signup("a","other"),"ok");
  assert.equal(db.docs.get("userProfiles/a").firstName,"Jo");
  assert.equal(await signup("a","takeover"),"profile_exists");
  assert.equal(await store.available("ＯＴＨＥＲ"),false);
  console.log("Username claim tests passed");
}
module.exports = { fakeDb };
if (require.main === module) test().catch(error=>{console.error(error);process.exitCode=1;});
