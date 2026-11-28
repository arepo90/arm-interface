// End to end, in headless Chromium (WebGL on SwiftShader), on the demo: every view and segment at a
// phone's 390 x 844 and a laptop's 1280 x 800, the "@period" / "@streams" each view asks for, a
// threshold dragged on each input, the save flow, the light theme, the 2D fallback without WebGL,
// no console errors; then the production build offline (service worker). Screenshots go to
// docs/screenshots/.  node test/e2e.mjs [--no-build]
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
  await shot("hand", !phone);
  if (phone) await shot("hand-full");

  if (opts.light) {
    await tab(page, "Inputs");
    await segment(page, "Elbow");
    await sleep(2500);
    await shot("elbow");
    await tab(page, "Motors");
    await sleep(1200);
    await shot("motors");
  } else {
    await page.getByRole("button", { name: /^Connection/ }).click();
    await sleep(1300);
    await shot("connection", false);
    await page.keyboard.press("Escape");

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

    await segment(page, "EMG");
    check((await asked(page, "streams")) === 9, `${name}: EMG asks @streams 9 (voice + EMG)`);
    await page.getByRole("switch", { name: "EMG input" }).click();
    await sleep(600);
    check((await lastReply(page, "emg")).startsWith("OK emg on"), `${name}: the EMG switch sends emg on`);
    await page.waitForFunction(() => brazo.state().log.some((l) => l.text.startsWith("# emg: clench")), null, { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    check(await page.evaluate(() => brazo.state().log.some((l) => l.text.startsWith("# emg: clench"))), `${name}: a clench is reported`);
    await shot("emg");

    await page.getByRole("button", { name: "Save settings" }).click();
    await sleep(400);
    await shot("save", false);
    await page.getByRole("button", { name: /^(Free the hand and save|Save)$/ }).click();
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
  }
  check(errors.length === 0, `${name}: no console errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await context.close();
}

await run("phone", { width: 390, height: 844 });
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
  await page.screenshot({ path: `${SHOTS}/phone-offline-demo.png` });
  await context.close();
  pv.httpServer.close();
}

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
