// Headless Chromium for the e2e test and the icon renderer: $CHROMIUM, or the newest Playwright
// download in ~/.cache/ms-playwright (playwright-core brings no browser), with WebGL on SwiftShader.
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

export function chromiumPath() {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  const root = join(homedir(), ".cache/ms-playwright");
  const builds = existsSync(root) ? readdirSync(root).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)) : [];
  builds.sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()) || (a.includes("headless") ? -1 : 1));
  for (const d of builds) {
    for (const exe of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-linux/chrome"]) {
      if (existsSync(join(root, d, exe))) return join(root, d, exe);
    }
  }
  throw new Error("no Chromium: set CHROMIUM, or `npx playwright-core install chromium-headless-shell`");
}

export function launch(args = []) {
  return chromium.launch({
    executablePath: chromiumPath(),
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", ...args],
  });
}
