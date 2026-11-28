// The PWA's PNG icons from public/icon.svg, rendered by headless Chromium: 192 and 512 (rounded,
// as drawn), a maskable 512 (full bleed, the glyph inside the safe zone) and the Apple touch icon.
import { readFileSync, writeFileSync } from "node:fs";
import { launch } from "./chromium.mjs";

const svg = readFileSync("public/icon.svg", "utf8");
// Full bleed: no rounded corners, the glyph smaller (maskable icons keep the centre 80 %).
const bleed = (scale) => svg.replace('rx="112"', 'rx="0"').replace("translate(96 92) scale(13.4)", `translate(${256 - 12 * scale} ${252 - 12 * scale}) scale(${scale})`);
const icons = [
  ["icon-192.png", 192, svg],
  ["icon-512.png", 512, svg],
  ["icon-maskable-512.png", 512, bleed(10.5)],
  ["apple-touch-icon.png", 180, bleed(12.5)],
];

const browser = await launch();
const page = await browser.newPage();
for (const [name, size, src] of icons) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${src}`);
  writeFileSync(`public/${name}`, await page.screenshot({ omitBackground: true }));
  console.log(`public/${name}`);
}
await browser.close();
