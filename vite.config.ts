// Vite: the app (React), its tests (vitest), and the service worker written at build time with the
// list of built files, so the app shell opens offline after the first visit. A relative base: the
// build works at a domain root (Cloudflare Pages) or in a folder.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

// Every file of the build, as published paths (sw.js, Cloudflare's _headers and maps left out).
function files(dir: string, root = dir): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, root) : [relative(root, p).replaceAll("\\", "/")];
  }).filter((f) => f !== "sw.js" && !f.startsWith("_") && !f.endsWith(".map"));
}

function serviceWorker(): Plugin {
  let out = "dist";
  return {
    name: "brazo-sw",
    apply: "build",
    configResolved(c) {
      out = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const list = files(out).sort();
      const hash = createHash("sha256");
      for (const f of list) hash.update(f).update(readFileSync(join(out, f)));
      const sw = readFileSync("src/sw.js", "utf8")
        .replace("__VERSION__", hash.digest("hex").slice(0, 12))
        .replace("__FILES__", JSON.stringify(["./", ...list]));
      writeFileSync(join(out, "sw.js"), sw);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), serviceWorker()],
  server: { port: 5174, strictPort: true },
  preview: { port: 4174, strictPort: true },
  build: { target: "es2022", chunkSizeWarningLimit: 1200 },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
