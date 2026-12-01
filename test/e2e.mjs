// End to end, in headless Chromium (WebGL on SwiftShader), on the demo: every view and segment at a
// phone's 390 x 844, the user's Galaxy S24 FE (411 x 780 with Chrome's address bar) and a laptop's
// 1280 x 800, the "@period" / "@streams" each view asks for, the Hand view's layout (the twin and the
// controls on the first screen; the screen's width again after a turn to landscape), sheets pulled down by their handle (finger or mouse) with the page
// behind kept still, a threshold dragged on each input (EMG: both lines, and Set relaxed / Set
// clenched), reset and save, the light theme, the 2D fallback without WebGL, no console errors; the
// CAD model (public/hand.glb) in four poses, and the drawn hand when it fails to load; then the
// production build offline (service worker).
// Screenshots go to docs/screenshots/.
// node test/e2e.mjs [--no-build]
import { mkdirSync, readFileSync } from "node:fs";
import { build, createServer, preview } from "vite";
import { launch } from "../scripts/chromium.mjs";
import { handGlb } from "./glb.mjs";

const SHOTS = "docs/screenshots";
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const server = await createServer({ logLevel: "error", server: { port: 5199, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await launch();

// The lines the app sent (the log keeps them), and the newest "@<what>" value.
const sent = (page) => page.evaluate(() => brazo.state().log.filter((l) => l.kind === "sent" || l.text.startsWith("@")).map((l) => l.text));
async function asked(page, what) {
  const lines = (await sent(page)).filter((l) => l.startsWith(`@${what} `));
  return Number(lines.at(-1)?.split(" ")[1]);
}
const lastReply = (page, word) => page.evaluate((w) => brazo.state().log.filter((l) => /^(OK|ERR) /.test(l.text) && l.text.split(" ")[1].replace(/:$/, "") === w).at(-1)?.text ?? "", word);

async function tab(page, name) {
  await page.getByRole("button", { name, exact: true }).first().click();
  await sleep(400);
}
async function segment(page, name) {
  await page.getByRole("tab", { name }).click();
  await sleep(400);
}

// Drags a handle by (dx, dy) px with the mouse.
async function drag(page, locator, dx, dy) {
  await locator.evaluate((e) => e.scrollIntoView({ block: "center" })); // clear of the fixed bars
  await sleep(200);
  const b = await locator.boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await page.mouse.up();
}

// Pulls the open sheet down by its handle by dy px in `steps` moves 16 ms apart (a 60 Hz screen; the
// events carry those times, as CDP's round trips are slower): with a finger (touch, as on Android)
// or the mouse.
async function pull(page, dy, touch, steps = 10) {
  const b = await page.locator(".sheet-head").boundingBox();
  const x = b.x + b.width / 2;
  const y = b.y + 10;
  const cdp = await page.context().newCDPSession(page);
  const t0 = Date.now() / 1000;
  for (let i = 0; i <= steps + 1; i++) {
    const at = { x, y: y + (dy * Math.min(i, steps)) / steps, timestamp: t0 + i * 0.016 };
    const phase = i === 0 ? 0 : i <= steps ? 1 : 2;
    if (touch) {
      await cdp.send("Input.dispatchTouchEvent", { type: ["touchStart", "touchMove", "touchEnd"][phase], touchPoints: phase < 2 ? [{ x: at.x, y: at.y }] : [], timestamp: at.timestamp });
    } else {
      await cdp.send("Input.dispatchMouseEvent", { type: ["mousePressed", "mouseMoved", "mouseReleased"][phase], button: "left", buttons: phase < 2 ? 1 : 0, clickCount: 1, ...at });
    }
  }
  await cdp.detach();
  await sleep(450);
}
const dialogs = (page) => page.getByRole("dialog").count();
const locked = (page) => page.evaluate(() => document.documentElement.classList.contains("locked"));

// A finger on (x, y) moves by dy px in 15 moves; it lifts unless `hold`. Returns the CDP session
// (to lift it later with touchEnd).
async function swipe(page, x, y, dy, hold = false) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 15; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + (dy * i) / 15 }] });
    await sleep(16);
  }
  if (hold) return cdp;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
  await sleep(600);
}

async function run(name, viewport, opts = {}) {
  const phone = viewport.width < 600;
  const context = await browser.newContext({
    viewport, deviceScaleFactor: phone ? 3 : 1.5, isMobile: phone, hasTouch: phone, colorScheme: opts.light ? "light" : "dark",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (view, full = true) => {
    if (full) await page.evaluate(() => scrollTo(0, 0)); // else the fixed bars land mid-page
    await page.screenshot({ path: `${SHOTS}/${name}-${view}.png`, fullPage: full });
  };

  await page.goto(`${base}?demo`);
  await page.waitForFunction(() => brazo.state().link.state === "connected" && brazo.state().t !== null);
  await sleep(2500);
  check((await asked(page, "streams")) === 1 && (await asked(page, "period")) === 50, `${name}: hand asks @period 50, @streams 1`);
  check(await page.locator(".twin canvas").count() > 0, `${name}: the 3D twin renders`);
  check(/^[A-Z ]+$/.test((await page.locator(".hero").innerText()).trim()), `${name}: the twin card shows the state word only`);
  {
    const box = (sel) => page.locator(sel).first().boundingBox();
    const [top, tabs, hero, actions, legend, fingers] = await Promise.all([".topbar", ".tabs", ".hero", ".actions", ".hand-legend", ".finger-row"].map(box));
    const below = (a, b) => b.y >= a.y + a.height - 1;
    if (phone) {
      check(below(hero, actions) && below(actions, legend) && below(legend, fingers), `${name}: the twin, the controls, then the legend right above the fingers`);
      check(hero.y >= top.y + top.height - 1 && actions.y + actions.height <= tabs.y, `${name}: the twin card and the controls fit the first screen`);
    } else {
      check(actions.x > hero.x + hero.width && below(actions, legend) && below(legend, fingers), `${name}: the twin on the left, the controls, the legend and the fingers on the right`);
    }
  }
  if (phone) {
    // the twin's canvas must not keep the landscape width (the page would stay wide, zoomed out)
    await page.setViewportSize({ width: viewport.height, height: viewport.width });
    await sleep(800);
    await page.setViewportSize(viewport);
    await sleep(800);
    const fits = await page.evaluate((w) => innerWidth === w && document.documentElement.scrollWidth <= w && visualViewport.scale === 1, viewport.width);
    check(fits, `${name}: after a turn to landscape and back, the page is the screen's width (not zoomed out)`);
  }
  check(await page.getByRole("button", { name: "Close", exact: true }).count() === 1 && await page.getByRole("button", { name: "Open", exact: true }).count() === 1,
    `${name}: the main buttons read Close and Open`);
  await shot("hand", !phone);
  if (phone) {
    await shot("hand-full");
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await sleep(500);
    await shot("hand-bottom", false);
    await page.evaluate(() => scrollTo(0, 0));
  }

  if (opts.light) {
    await tab(page, "Inputs");
    await segment(page, "Elbow");
    await sleep(2500);
    await shot("elbow");
    await tab(page, "Motors");
    await sleep(1200);
    await shot("motors");
  } else {
    if (phone) {
      // without a sheet, a finger on the controls scrolls the page (so the checks below mean something)
      const a = await page.locator(".actions").boundingBox();
      await swipe(page, 20, a.y + a.height - 20, -250);
      check(await page.evaluate(() => scrollY) > 0, `${name}: a finger scrolls the Hand view`);
      await page.evaluate(() => scrollTo(0, 0));
      await sleep(300);
    }
    await page.getByRole("button", { name: /^Connection/ }).click();
    await sleep(1300);
    await shot("connection", false);
    check(await page.locator(".sheet .grabber").isVisible(), `${name}: the sheet has a grab handle`);
    await page.mouse.move(viewport.width / 2, 30);
    await page.mouse.wheel(0, 600);
    await sleep(300);
    check(await locked(page) && await page.evaluate(() => scrollY) === 0, `${name}: an open sheet locks the page behind`);
    if (phone) {
      const s = await page.locator(".sheet").boundingBox();
      await swipe(page, viewport.width / 2, s.y - 6, 16 - s.y); // the dark part above the sheet
      await swipe(page, viewport.width / 2, s.y + s.height - 120, -300); // the sheet's body
      check(await dialogs(page) === 1 && await page.evaluate(() => scrollY) === 0, `${name}: ... a finger on it or around it doesn't scroll the page`);
      const cdp = await swipe(page, viewport.width / 2, s.y + 20, 60, true);
      // Chromium hands over touch moves with the frames, and a frame is slow here (the CAD twin on
      // SwiftShader): the last move may land a frame later.
      const follows = () => document.querySelector(".sheet").style.transform === "translateY(60px)";
      check(await page.waitForFunction(follows, null, { timeout: 2000 }).then(() => true, () => false), `${name}: the sheet follows a finger on its handle`);
      await sleep(300); // held still: no flick
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await cdp.detach();
      await sleep(500);
      check(await dialogs(page) === 1 && await page.locator(".sheet").evaluate((e) => e.style.transform) === "", `${name}: ... let go at 60 px, it springs back`);
    }
    await pull(page, 40, phone);
    check(await dialogs(page) === 1, `${name}: a short pull on the handle springs back`);
    await pull(page, 160, phone);
    check(await dialogs(page) === 0 && !(await locked(page)), `${name}: pulled down by its handle, the sheet closes (${phone ? "finger" : "mouse"})`);

    await tab(page, "Motors");
    check((await asked(page, "streams")) === 1 && (await asked(page, "period")) === 100, `${name}: motors asks @period 100, @streams 1`);
    await sleep(1500);
    await shot("motors");
    await page.getByRole("button", { name: "Move" }).first().click();
    await sleep(400);
    await shot("move", false);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Free", exact: true }).first().click();
    await sleep(300);
    check(!(await sent(page)).some((l) => l.startsWith("free")), `${name}: a servo's Free asks first`);
    await page.getByRole("button", { name: "Free M1" }).click();
    await sleep(300);
    check((await sent(page)).includes("free 1"), `${name}: ... then sends free 1`);

    await tab(page, "Inputs");
    check((await asked(page, "streams")) === 3, `${name}: voice asks @streams 3 (voice + spectrogram)`);
    await sleep(3200);
    await shot("voice");
    await drag(page, page.locator(".thr-handle"), -40, 0);
    await sleep(600);
    check((await sent(page)).some((l) => /^set voice_threshold 0\.\d\d$/.test(l)), `${name}: dragging the voice threshold sends set voice_threshold`);
    check((await lastReply(page, "set")) === "OK set", `${name}: ... and the hand answers OK set`);

    await segment(page, "Elbow");
    check((await asked(page, "streams")) === 5, `${name}: elbow asks @streams 5 (voice + field)`);
    await sleep(3000);
    await shot("elbow");
    const closedPill = page.locator(".handle").filter({ hasText: "closed" });
    await drag(page, closedPill, 0, 30);
    await sleep(700);
    check((await sent(page)).some((l) => /^set hall_closed \d+(\.\d)?$/.test(l)), `${name}: dragging the closed threshold sends set hall_closed`);
    check((await lastReply(page, "set")) === "OK set", `${name}: ... and the hand answers OK set`);
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await sleep(400);
    const listed = await page.getByRole("dialog").innerText();
    check(/hall_closed/.test(listed) && /hall_gamma/.test(listed) && !/hall_open/.test(listed) && (await sent(page)).filter((l) => l.startsWith("set hall_gamma")).length === 0,
      `${name}: Reset asks first, listing what changes`);
    await shot("reset", false);
    await page.getByRole("dialog").getByRole("button", { name: "Reset" }).click();
    await sleep(800);
    const lines = await sent(page);
    check(lines.includes("set hall_closed 20") && lines.includes("set hall_gamma 1") && !lines.some((l) => /^set (in_|hall_open)/.test(l)) && (await lastReply(page, "set")) === "OK set",
      `${name}: ... then sets the elbow's built-in values (set hall_closed 20, set hall_gamma 1)`);
    check(await page.getByRole("button", { name: "Reset", exact: true }).isDisabled(), `${name}: ... and Reset is off at the defaults`);

    await segment(page, "EMG");
    check((await asked(page, "streams")) === 9, `${name}: EMG asks @streams 9 (voice + EMG)`);
    await page.getByRole("switch", { name: "EMG input" }).click();
    await sleep(600);
    check((await lastReply(page, "emg")).startsWith("OK emg on"), `${name}: the EMG switch sends emg on`);
    await page.waitForFunction(() => brazo.state().log.some((l) => l.text.startsWith("# emg: clench")), null, { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    check(await page.evaluate(() => brazo.state().log.some((l) => l.text.startsWith("# emg: clench"))), `${name}: a clench is reported`);
    const pill = (k) => page.locator(".handle").filter({ hasText: k });
    {
      // 300 counts apart: well apart on a range around the signal (~1800), not on one from 0
      const chart = await page.locator(".chart").boundingBox();
      const [c, r] = [await pill("clench").boundingBox(), await pill("relax").boundingBox()];
      const inside = (b) => b.y + b.height / 2 > chart.y && b.y + b.height / 2 < chart.y + chart.height;
      check(inside(c) && inside(r) && r.y - c.y > 40, `${name}: the clench and relax lines show on the chart, near the signal`);
    }
    await shot("emg");
    const sets = async (from) => (await sent(page)).slice(from).filter((l) => l.startsWith("set "));
    await drag(page, pill("relax"), 0, 20);
    await sleep(700);
    check((await sent(page)).some((l) => /^set emg_relax \d+$/.test(l)) && (await lastReply(page, "set")) === "OK set", `${name}: dragging the relax line sends set emg_relax`);
    const relax = await page.evaluate(() => brazo.state().settings.emg_relax);
    await drag(page, pill("clench"), 0, 300);
    await sleep(700);
    check((await sent(page)).includes(`set emg_clench ${relax + 20}`), `${name}: dragged far down, the clench line stops just above relax (set emg_clench ${relax + 20})`);
    let from = (await sent(page)).length;
    await page.getByRole("button", { name: "Set relaxed" }).click();
    await sleep(600);
    let got = await sets(from);
    check(got.length === 1 && /^set emg_relax \d+$/.test(got[0]), `${name}: Set relaxed sends set emg_relax`);
    await page.waitForFunction(() => brazo.state().t.emg > 2350, null, { timeout: 15000 }).catch(() => {});
    from = (await sent(page)).length;
    await page.getByRole("button", { name: "Set clenched" }).click();
    await sleep(600);
    got = await sets(from);
    const v = Object.fromEntries(got.map((l) => [l.split(" ")[1], Number(l.split(" ")[2])]));
    check(got.length === 2 && v.emg_relax > 1700 && v.emg_clench > v.emg_relax, `${name}: Set clenched (in a clench) sends both lines, clench above relax (${got.join(", ")})`);
    for (const p of ["Smoothing", "Hold", "Min. gap"]) await page.getByRole("button", { name: `${p} up` }).click();
    await sleep(900);
    got = await sent(page);
    check(["set emg_env_tau 55", "set emg_hold 35", "set emg_refractory 850"].every((l) => got.includes(l)), `${name}: the EMG sliders send set emg_env_tau, emg_hold, emg_refractory`);
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await sleep(400);
    const listedEmg = await page.getByRole("dialog").innerText();
    check(["emg_clench", "emg_relax", "emg_env_tau", "emg_hold", "emg_refractory"].every((n) => listedEmg.includes(n)) && !/emg_(ratio|min|rise)/.test(listedEmg),
      `${name}: the EMG's Reset lists its five settings`);
    await page.getByRole("dialog").getByRole("button", { name: "Reset" }).click();
    await sleep(800);
    got = await sent(page);
    check(["set emg_clench 0", "set emg_relax 0", "set emg_env_tau 50", "set emg_hold 30", "set emg_refractory 800"].every((l) => got.includes(l)),
      `${name}: ... then sets the built-in values`);
    check(await page.getByText("Not calibrated", { exact: true }).isVisible(), `${name}: ... and the EMG is not calibrated`);

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await sleep(400);
    await shot("save", false);
    await page.getByRole("dialog").getByRole("button", { name: /^(Free the hand and save|Save)$/ }).click();
    await sleep(800);
    check((await lastReply(page, "save")) === "OK save", `${name}: save (after freeing the hand) answers OK save`);
    await page.getByRole("switch", { name: "EMG input" }).click();

    await tab(page, "Console");
    check((await asked(page, "streams")) === 1, `${name}: console asks @streams 1`);
    await page.getByRole("textbox", { name: "Command" }).fill("get grip");
    await page.keyboard.press("Enter");
    await sleep(700);
    check((await lastReply(page, "get")) === "OK get", `${name}: the console's command gets its reply`);
    await page.getByRole("textbox", { name: "Command" }).fill("homeall");
    await page.keyboard.press("Enter");
    await sleep(300);
    check((await page.getByRole("dialog").count()) === 1 && !(await sent(page)).includes("homeall"), `${name}: a typed homeall asks first`);
    await page.keyboard.press("Escape");
    await shot("console", false);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await sleep(300);
    check((await asked(page, "period")) === 1000 && (await asked(page, "streams")) === 0, `${name}: a hidden page asks @period 1000, @streams 0`);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await tab(page, "Hand");
    check((await asked(page, "period")) === 50, `${name}: back on the hand, @period 50 again`);
    await page.getByRole("button", { name: /Homeall/ }).click();
    await sleep(400);
    await shot("homeall", false);
    await page.getByRole("button", { name: "Homeall", exact: true }).last().click();
    await page.evaluate(() => scrollTo(0, 0));
    await sleep(3000);
    await shot("homing", !phone);

    const frees = async () => (await sent(page)).filter((l) => l === "free").length;
    const before = await frees();
    await page.getByRole("button", { name: "Free", exact: true }).click();
    await sleep(400);
    check(await dialogs(page) === 1 && (await frees()) === before, `${name}: the hand's Free asks first`);
    await shot("free", false);
    await pull(page, 50, phone, 3);
    check(await dialogs(page) === 0, `${name}: ... a quick flick down closes the sheet`);
    await page.getByRole("button", { name: "Free", exact: true }).click();
    await sleep(400);
    await page.mouse.click(viewport.width / 2, 30);
    await sleep(300);
    check(await dialogs(page) === 0 && (await frees()) === before, `${name}: ... so does a tap outside it`);
    await page.getByRole("button", { name: "Free", exact: true }).click();
    await sleep(400);
    await page.getByRole("dialog").getByRole("button", { name: "Free" }).click();
    await sleep(600);
    check((await frees()) === before + 1 && (await lastReply(page, "free")) === "OK free", `${name}: ... then sends free`);
  }
  check(errors.length === 0, `${name}: no console errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await context.close();
}

await run("phone", { width: 390, height: 844 });
await run("s24", { width: 411, height: 780 });
await run("desktop", { width: 1280, height: 800 });
await run("phone-light", { width: 390, height: 844 }, { light: true });
await run("desktop-light", { width: 1280, height: 800 }, { light: true });

// Without WebGL: the 2D sketch, no crash.
{
  const nogl = await launch(["--disable-webgl", "--disable-3d-apis"]);
  const context = await nogl.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: "dark" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}?demo`);
  await page.waitForFunction(() => brazo.state().t !== null);
  await sleep(2000);
  check(await page.locator(".sketch svg").count() === 1 && errors.length === 0, "no WebGL: the 2D sketch instead, no errors");
  await page.screenshot({ path: `${SHOTS}/phone-nowebgl-hand.png` });
  await nogl.close();
}

// The CAD path: a GLB with a node per finger link, named in a config given by ?config=; no code changes.
{
  const { glb, links } = handGlb();
  const config = { ...JSON.parse(readFileSync("public/hand.config.json", "utf8")), model: { url: "cad-hand.glb", scale: 0.001, links } };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: "dark" });
  await context.route("**/cad-hand.json", (r) => r.fulfill({ json: config }));
  await context.route("**/cad-hand.glb", (r) => r.fulfill({ body: glb, contentType: "model/gltf-binary" }));
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => (m.type() === "error" || /not found|built-in config/.test(m.text())) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`${base}?demo&config=cad-hand.json`);
  await page.waitForFunction(() => brazo.state().t !== null);
  await sleep(6000);
  check(await page.locator(".twin canvas").count() === 1 && problems.length === 0, `a GLB model with named links drives the twin${problems.length ? `: ${problems.join(" | ")}` : ""}`);
  await page.screenshot({ path: `${SHOTS}/phone-cad-glb.png` });
  await context.close();
}

// The hand's CAD (public/hand.glb): it loads with every link found; each servo at closure 0, 0.5
// and 1, and M1 closed / M2 half / M3 open, from the front (the palm) and the side (the little
// finger's). The demo's bottle goes at "point" (29 s into its script); then its inputs are turned
// off and `move` sets the servos. Screenshots cad-*.png.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5, colorScheme: "dark" });
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => (m.type() === "error" || /not found|3D model|built-in config/.test(m.text())) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));
  const start = Date.now();
  const glb = page.waitForResponse(/hand\.glb$/);
  await page.goto(`${base}?demo`);
  const res = await glb;
  const bytes = (await res.body()).length;
  console.log(`     hand.glb: ${(bytes / 1e6).toFixed(2)} MB, fetched ${Date.now() - start} ms after the page was asked for (dev server)`);
  await page.waitForFunction(() => brazo.state().log.some((l) => / point/.test(l.text)), null, { timeout: 45000 }).catch(() => {});
  await page.evaluate(() => ["hall off", "voice off"].forEach((l) => brazo.send(l)));
  const twin = page.locator(".hero .twin");
  const view = async (yaw) => {
    const b = await twin.boundingBox();
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.dblclick(x, y); // back to the default turn, 0.55 rad
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(x + ((yaw - 0.55) / 0.012) * (i / 10), y);
    await page.mouse.up();
    await sleep(1500);
  };
  const poses = [["open", [0, 0, 0]], ["half", [0.5, 0.5, 0.5]], ["closed", [1, 1, 1]], ["mixed", [1, 0.5, 0]]];
  let reached = 0;
  for (const [name, c] of poses) {
    await page.evaluate((c) => brazo.state().t.servos.forEach((s, k) => brazo.send(`move ${s.id} ${(c[k] * s.limit).toFixed(1)}`)), c);
    const at = (c) => brazo.state().t.servos.every((s, k) => Math.abs(s.deg - c[k] * s.limit) < 2);
    if (await page.waitForFunction(at, c, { timeout: 20000 }).then(() => true, () => false)) reached++;
    await sleep(1000);
    for (const [side, yaw] of name === "mixed" ? [["front", 0]] : [["front", 0], ["side", -Math.PI / 2]]) {
      await view(yaw);
      await twin.screenshot({ path: `${SHOTS}/cad-${name}-${side}.png` });
    }
  }
  check(reached === poses.length, `the CAD twin: the servos reach each pose (${reached}/${poses.length})`);
  check(await page.locator(".twin canvas").count() === 1 && problems.length === 0, `the CAD twin (hand.glb) loads with every link${problems.length ? `: ${problems.join(" | ")}` : ""}`);
  await context.close();
}

// hand.glb failing to load: the drawn hand in its place (still 3D, not the sketch).
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: "dark" });
  await context.route("**/hand.glb", (r) => r.fulfill({ status: 404, body: "" }));
  const page = await context.newPage();
  const warned = [];
  page.on("console", (m) => /3D model/.test(m.text()) && warned.push(m.text()));
  await page.goto(`${base}?demo`);
  await page.waitForFunction(() => brazo.state().t !== null);
  await sleep(3000);
  check(await page.locator(".twin canvas").count() === 1 && await page.locator(".sketch").count() === 0 && warned.length === 1,
    "without hand.glb: the drawn hand instead, said in the console");
  await page.locator(".hero .twin").screenshot({ path: `${SHOTS}/cad-fallback.png` });
  await context.close();
}

await server.close();

// The production build, offline after the first visit.
if (!process.argv.includes("--no-build")) {
  process.env.NODE_ENV = "production"; // the dev server above set it to development
  await build({ logLevel: "error" });
  const pv = await preview({ logLevel: "error", preview: { port: 5198, strictPort: false } });
  const url = pv.resolvedUrls.local[0];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await sleep(1000);
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector(".tabs", { timeout: 10000 }).catch(() => {});
  check(await page.locator(".tabs").count() === 1, "production build: the app opens offline (service worker)");
  await page.getByRole("button", { name: /Demo/ }).click();
  await sleep(2500);
  check(await page.evaluate(() => brazo.state().link.state === "connected"), "production build, offline: the demo runs");
  check(await page.evaluate(() => scrollY) === 0, "production build: connected from the Hand view's buttons, it is back at the top");
  await page.screenshot({ path: `${SHOTS}/phone-offline-demo.png` });
  await context.close();
  pv.httpServer.close();
}

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
