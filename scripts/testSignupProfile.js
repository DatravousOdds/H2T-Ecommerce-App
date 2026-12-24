// Run with node scripts/testSignupProfile.js. All browser traffic is intercepted.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

const { fakeDb } = require("./testUsernames");
const { usernameStore } = require("../services/usernames");

const firebase = `
  const user = {uid:"demo", email:"jo@example.com", getIdToken:async()=>"demo"};
  export const auth={currentUser:user}, db={}, app={}, persistenceReady=Promise.resolve(),
    getAuth=()=>({currentUser:user,authStateReady:async()=>{}}), getFirestore=()=>db, doc=(_,name)=>name || {id:"listing"},
    createUserWithEmailAndPassword=async()=>{window.created=(window.created||0)+1;return {user}},
    onAuthStateChanged=(_,cb)=>{queueMicrotask(()=>cb(user));return ()=>{}},
    updateProfile=async(_,data)=>sessionStorage.setItem("authName", data.displayName),
    setDoc=async(key,data)=>sessionStorage.setItem(key, JSON.stringify(data)),
    getDoc=async(key)=>({exists:()=>sessionStorage.getItem(key)!==null,data:()=>JSON.parse(sessionStorage.getItem(key))}),
    updateDoc=async(key,data)=>setDoc(key,{...JSON.parse(sessionStorage.getItem(key)),...data}),
    getDocs=async()=>({docs:[],forEach(){}}), collection=()=>{}, query=()=>{}, where=()=>{},
    sendEmailVerification=async()=>{window.verificationSent=true}, sendPasswordResetEmail=null, signInWithEmailAndPassword=null, signOut=null, addDoc=null, limit=null, startAfter=null,
    Timestamp={}, serverTimestamp=()=>1, getStorage=()=>({}), ref=()=>({}), uploadString=async()=>({}), getDownloadURL=async()=>"/images/default-avatar.svg", deleteDoc=null;
`;

async function test(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const taxes = [];
  let releaseLookup;
  const db = fakeDb();
  db.docs.set("userProfiles/other",{username:"AlreadyUsed"});
  const store = usernameStore(db);
  const token = {uid:"demo",email:"jo@example.com"};
  await page.route("**/*", async route => {
    const {origin, pathname} = new URL(route.request().url());
    if (origin !== "https://local.test") return route.abort();
    const js = body => route.fulfill({contentType:"text/javascript", body});
    if (pathname === "/js/api/firebase-client.js") return js(firebase);
    if (pathname === "/js/core/analytics.js") return js("");
    if (pathname.endsWith("/ui-helpers.js")) {
      return js("export const notification={success(){}}, populateStatesForCountry=()=>{};");
    }
    if (pathname === "/profile") {
      const html = fs.readFileSync("public/account/profile.html", "utf8");
      return route.fulfill({contentType:"text/html", body:html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,"")});
    }
    if (pathname === "/sell") return route.fulfill({path:"public/seller/seller.html"});
    if (pathname === "/seller/promotion" || pathname === "/orders/update-shipping") return route.fulfill({json:{}});
    if (pathname === "/checkout") return route.fulfill({path:"public/checkout.html"});
    if (pathname === "/order-summary") return route.fulfill({json:{price:10,originalPrice:10,total:10}});
    if (pathname === "/create-checkout-session") return route.fulfill({json:{clientSecret:"demo_secret_test",livemode:false,publishableKey:"pk_test_fixture"}});
    if (pathname === "/tax/calculate") {
      taxes.push(route.request().postDataJSON());
      if (taxes.at(-1).welcomeCode === "invalid") {
        return route.fulfill({status:400,json:{message:"Invalid code"}});
      }
      if (taxes.at(-1).welcomeCode) {
        if (taxes.filter(t => t.welcomeCode === "1234567890ABCDEF").length === 1) {
          return route.fulfill({status:502,json:{message:"Temporary failure"}});
        }
        return route.fulfill({json:{tax:"1.00",total:"10.50",originalPrice:10,welcomeCents:50,marketplaceFee:"0.00"}});
      }
      return route.fulfill({json:{tax:1,total:11}});
    }
    if (pathname === "/api/profile/username/available") {
      assert.equal(route.request().headers().authorization,"Bearer demo");
      const {username} = route.request().postDataJSON();
      if (username === "delayed") await new Promise(resolve => { releaseLookup = resolve; });
      return route.fulfill({json:{available:await store.available(username, token.uid)}});
    }
    if (pathname === "/api/username/available") {
      const {username} = route.request().postDataJSON();
      return route.fulfill({json:{available:await store.available(username)}});
    }
    if (pathname === "/api/profile/identity") {
      const body = route.request().postDataJSON();
      assert.equal(route.request().headers().authorization,"Bearer demo");
      if (body.username === "raced") return route.fulfill({status:409,json:{error:"taken"}});
      const result = await store.save(token,body,body.signup);
      if (result !== "ok") return route.fulfill({status:409,json:{error:result}});
      await page.evaluate(records=>{
        for (const [key,value] of Object.entries(records)) sessionStorage.setItem(key,JSON.stringify(value));
      },{users:db.docs.get("users/jo@example.com"),userProfiles:db.docs.get("userProfiles/demo")});
      return route.fulfill({json:{success:true}});
    }
    if (pathname === "/signup") return route.fulfill({path:"public/auth/signup.html"});
    if (pathname === "/forgot-password") return route.fulfill({path:"public/auth/forgot.html"});
    if (pathname === "/login") return route.fulfill({path:"public/auth/login.html"});
    if (pathname === "/promo-code/redeem" || pathname === "/send/update" || pathname === "/api/cart") return route.fulfill({json:[]});
    if (/^\/(js|css|images)\//.test(pathname) && fs.existsSync("public"+pathname)) {
      return route.fulfill({path:"public"+pathname});
    }
    return route.abort();
  });
  const widths = [1280, 481, 480, 375, 320];
  const headerLayout = () => page.evaluate(() => {
    const logo = document.querySelector(".login-header .logo").getBoundingClientRect();
    const card = document.querySelector(".login-card").getBoundingClientRect();
    const heading = document.querySelector(".login-header h1").getBoundingClientRect();
    return [logo.top - card.top, logo.width, logo.height, heading.top - logo.bottom];
  });
  const layouts = new Map();
  for (const route of ["login", "forgot-password"]) {
    await page.goto(`https://local.test/${route}`);
    for (const width of widths) {
      await page.setViewportSize({width,height:800});
      const layout = await headerLayout();
      assert.equal(layout[1], width <= 480 ? 64 : 72);
      if (layouts.has(width)) assert.deepEqual(layout, layouts.get(width));
      layouts.set(width, layout);
      if (process.env.SIGNUP_PREVIEW) await page.screenshot({path:`/private/tmp/${route}-${width}.png`,fullPage:true});
    }
  }
  await page.goto("https://local.test/signup");
  assert.equal(await page.locator('input[type="checkbox"]').count(), 1);
  assert.equal(await page.isChecked("#notification"), false);
  assert.equal(await page.locator("#signup-terms a").count(), 2);
  for (const width of widths) {
    await page.setViewportSize({width,height:800});
    assert.deepEqual(await headerLayout(), layouts.get(width));
    const button = await page.locator("#submitBtn").boundingBox();
    const notice = await page.locator("#signup-terms").boundingBox();
    assert(notice.y > button.y + button.height);
    assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    if (process.env.SIGNUP_PREVIEW) await page.screenshot({path:`/private/tmp/signup-${width}.png`,fullPage:true});
  }
  await page.locator(".auth-check span").click();
  assert(await page.isChecked("#notification"));
  await page.locator("#notification").press("Space");
  assert.equal(await page.isChecked("#notification"), false);
  assert.equal(await page.locator("#first-name, #last-name, #number").count(), 0);
  assert.equal(await page.isVisible("#promo-code"), false);
  await page.click(".signup-promo summary");
  assert(await page.isVisible("#promo-code"));
  await page.click("#submitBtn");
  assert.equal(await page.textContent("#username-hint"), "Username is required");
  await page.goto("https://local.test/signup?code=DEMO");
  assert(await page.isVisible("#promo-code"));
  assert.equal(await page.inputValue("#promo-code"), "DEMO");
  await page.setViewportSize({width:375,height:800});
  await page.click(".signup-promo summary");
  for (const [handle,state,color] of [["jo.demo","available","rgb(21, 128, 61)"],["alreadyused","error","rgb(185, 28, 28)"]]) {
    await page.fill("#signup-username",handle);
    assert.equal(await page.getAttribute("#username-hint","data-state"),"checking");
    await page.waitForSelector(`#username-hint[data-state="${state}"]`);
    assert(await page.isVisible(`.username-status .${state}`));
    assert.equal(await page.locator("#signup-username").evaluate(el=>getComputedStyle(el).borderColor), color);
    if (process.env.SIGNUP_PREVIEW) await page.screenshot({path:`/private/tmp/username-${state}.png`});
  }
  await page.fill("#email", "jo@example.com");
  await page.fill("#password", "example123");
  await page.press("#signup-username", "Enter");
  await page.waitForSelector('#username-hint[data-state="error"]');
  assert.equal(await page.evaluate(()=>window.created),undefined);
  await page.fill("#signup-username","raced");
  await page.waitForSelector('#username-hint[data-state="available"]');
  await page.click("#submitBtn");
  await page.waitForSelector('#username-hint[data-state="error"]');
  assert.equal(await page.evaluate(()=>window.created),1);
  await page.reload();
  await page.getByRole("button",{name:"Finish signup"}).waitFor();
  assert.equal(await page.inputValue("#email"),"jo@example.com");
  await page.fill("#signup-username"," @jo.demo ");
  await page.click("#submitBtn");
  await page.waitForFunction(()=>sessionStorage.authName);
  assert.equal(await page.evaluate(()=>window.created),undefined);
  for (const key of ["users", "userProfiles"]) {
    const record = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), key);
    assert.equal(record.tac, true);
    assert.equal(record.notification, false);
  }
  assert.equal(await page.evaluate(()=>sessionStorage.authName), "jo.demo");
  await page.evaluate(()=>sessionStorage.item=JSON.stringify({listingPrice:10}));
  await page.addInitScript(()=>{
    window.Stripe = () => ({elements:()=>({
      fetchUpdates:async()=>{},
      create:(_,options)=>({
        mount(){},
        on(event,callback){
          if (options?.mode === "shipping") {
            window.shippingOptions=options;
            window.changeShipping=callback;
          }
        }
      })
    })});
  });
  await page.goto("https://local.test/checkout?listingId=listing");
  await page.waitForFunction(()=>!!window.changeShipping);
  assert.equal(await page.evaluate(()=>shippingOptions.display.name), "split");
  assert.equal(await page.evaluate(()=>shippingOptions.validation.phone.required), "always");
  await page.evaluate(()=>{
    window.recipient={address:{line1:"Example"},firstName:"Jo",lastName:"De Leon",phone:"4155550142"};
    for (const key of ["firstName","lastName","phone"]) {
      changeShipping({complete:true,value:{...recipient,[key]:""}});
    }
  });
  assert(await page.isDisabled("#submit"));
  await page.evaluate(()=>changeShipping({complete:true,value:recipient}));
  await page.waitForFunction(()=>!document.querySelector("#submit").disabled);
  assert.equal(taxes.length,1);
  assert.equal(taxes[0].lastName,"De Leon");
  await page.fill("#welcome-code","invalid");
  assert(await page.isDisabled("#submit"));
  await page.click("#welcome-form button");
  await page.waitForSelector("#welcome-error:not(:empty)");
  await page.waitForSelector("#welcome-form button:enabled");
  assert(await page.isDisabled("#submit"));
  await page.fill("#welcome-code","");
  assert(await page.isEnabled("#submit"));
  await page.fill("#welcome-code","1234567890ABCDEF");
  await page.click("#welcome-form button");
  await page.getByRole("button",{name:"Retry price update"}).click();
  await page.waitForSelector("#welcome-saving");
  assert.equal(taxes.at(-2).welcomeCode,"1234567890ABCDEF");
  assert.equal(taxes.at(-1).firstName,"Jo");
  assert.equal(taxes.at(-1).lastName,"De Leon");
  assert.equal(taxes.at(-1).phone,"4155550142");
  assert.equal(taxes.at(-1).welcomeCode,"1234567890ABCDEF");
  assert.equal(await page.innerText("#welcome-saving strong"),"−$0.50");
  assert.equal(await page.innerText("#summary-total"),"$10.50 USD");
  await page.evaluate(()=>changeShipping({complete:false,value:{}}));
  assert(await page.isDisabled("#submit"));

  await page.goto("https://local.test/profile?tab=profile");
  await page.evaluate(async () => {
    const settings = await import("/js/pages/profile/settings/settings.js");
    await settings.initSettings({userId:"demo"});
  });
  assert(await page.isDisabled("#notif-newsletter"));
  await page.evaluate(()=>document.querySelector("#notif-newsletter").closest(".settings__item").querySelector(".settings__item-description button").click());
  await page.waitForFunction(()=>window.verificationSent);
  await page.evaluate(async()=>{
    const info = await import("/js/pages/profile/profile-info.js");
    const auth = await import("/js/auth/auth.js");
    const user = await auth.checkUserStatus();
    info.initProfileInfo();
    info.loadPersonalInfoData(user);
    info.loadShippingInfoData(user);
  });
  assert.equal(await page.inputValue("#personal-fname"), "");
  assert.equal(await page.inputValue("#personal-lname"), "");
  assert.equal(await page.inputValue("#profile-username"), "jo.demo");
  assert.equal(await page.textContent("#username"), "@jo.demo");
  await page.setViewportSize({width:375,height:800});
  await page.locator("#profile-data .edit-info-header").click();
  for (const [handle,state,color] of [["JO.DEMO","available","rgb(21, 128, 61)"],["AlreadyUsed","error","rgb(185, 28, 28)"]]) {
    await page.fill("#profile-username",handle);
    assert.equal(await page.getAttribute("#usernameError","data-state"),"checking");
    await page.waitForSelector(`#usernameError[data-state="${state}"]`);
    assert(await page.isVisible(`#personalInformation .username-status .${state}`));
    assert.equal(await page.locator("#profile-username").evaluate(el=>getComputedStyle(el).borderColor),color);
    if (process.env.SIGNUP_PREVIEW) await page.locator("#profile-data").screenshot({path:`/private/tmp/profile-${state}.png`});
  }
  await page.fill("#profile-username","invalid name");
  assert.equal(await page.getAttribute("#usernameError","data-state"),"error");
  const lookup = page.waitForRequest("**/api/profile/username/available");
  const response = page.waitForResponse("**/api/profile/username/available");
  await page.fill("#profile-username","delayed");
  await lookup;
  await page.click("#cancel-personal-info");
  releaseLookup();
  await response;
  assert.equal(await page.inputValue("#profile-username"),"jo.demo");
  assert.equal(await page.textContent("#usernameError"),"");
  assert(!await page.isVisible("#personalInformation .username-status"));
  await page.setViewportSize({width:1280,height:800});
  await page.evaluate(()=>{
    document.querySelector("#profile-data .edit-info-header").click();
    document.querySelector("#personal-fname").value="Jo";
    document.querySelector("#personal-phoneNumber").value="4155550142";
    document.querySelector("#personal-lname").value="Lee";
    document.querySelector("#profile-username").value="ALREADYUSED";
    document.querySelector("#save-personal-info").click();
  });
  await page.waitForFunction(()=>document.querySelector("#usernameError").textContent.includes("taken"));
  assert(await page.isEnabled("#profile-username"));
  assert.equal(await page.textContent("#username"), "@jo.demo");
  await page.evaluate(()=>{
    document.querySelector("#profile-username").value="jo.lee";
    document.querySelector("#save-personal-info").click();
  });
  await page.waitForFunction(()=>document.querySelector("#username").textContent==="@jo.lee");
  assert.equal(await page.textContent("#usernameError"), "");
  assert.equal(await page.inputValue("#shipping-lname"), "Lee");
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.profile_demo).lastName),"Lee");
  await page.evaluate(async()=>{
    const info = await import("/js/pages/profile/profile-info.js");
    info.loadPersonalInfoData({firstName:"Jo"});
  });
  assert.equal(await page.inputValue("#personal-lname"), "");
  assert.equal(await page.textContent("#username"), "My profile");
  await page.evaluate(()=>{
    sessionStorage.removeItem("profile_demo");
    sessionStorage.userProfiles=JSON.stringify({userId:"demo",username:"jo.demo"});
  });
  await page.goto("https://local.test/sell");
  await page.waitForSelector("#seller-contact");
  await page.selectOption("#category","men-sneakers");
  await page.evaluate(()=>document.querySelector(".image-preview").src="/images/default-avatar.svg");
  await page.fill("#title","Example");
  await page.fill("#brand","Example");
  await page.selectOption("#condition","new");
  await page.fill("#description","Example shoes");
  await page.fill("#price","100");
  await page.check("#yourShip",{force:true});
  await page.click("#postBtn");
  assert.match(await page.innerText("#seller-contact-error"),/first name/);
  await page.fill("#seller-first","Jo");
  await page.fill("#seller-last","De Leon");
  await page.fill("#seller-phone","123");
  await page.click("#postBtn");
  assert.match(await page.innerText("#seller-contact-error"),/phone/);
  assert.equal(await page.evaluate(()=>sessionStorage.listings),undefined);
  await page.fill("#seller-phone","(415) 555-0142");
  await page.click("#postBtn");
  await page.waitForFunction(()=>sessionStorage.listings);
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.userProfiles).lastName),"De Leon");
  assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.profile_demo).shipping.phoneNumber),"4155550142");
  assert.deepEqual(errors, []);
  console.log("Signup and profile checks passed");
}

chromium.launch().then(async browser => {
  try { await test(browser); } finally { await browser.close(); }
}).catch(error => {console.error(error); process.exitCode=1;});
