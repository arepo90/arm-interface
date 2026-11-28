import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { autoConnect, send } from "./conn";
import { useApp } from "./store";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
autoConnect();

// For the browser's console (and the e2e test): brazo.state().log, brazo.send("info").
Object.assign(window, { brazo: { state: useApp.getState, send } });

// The app shell offline (dist/sw.js is written by the build: vite.config.ts). A page left open (the
// installed app, resumed) looks for a new deploy each time it is shown, and offers a reload once
// the new service worker took over.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  const had = !!sw.controller; // none: the first visit, nothing to reload
  sw.addEventListener("controllerchange", () => had && useApp.setState({ update: true }));
  addEventListener("load", () =>
    sw.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => !document.hidden && reg.update().catch(() => {}));
    }).catch(() => {}));
}
