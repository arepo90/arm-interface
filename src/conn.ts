// The connection: one transport at a time, its bytes through the parser into the store and the
// buffers, and the "@period" / "@streams" the visible view needs (sent again after every connect).
import { clearBuffers, currents, markClench, pushEmg, pushField, pushSpectro, track } from "./buffers";
import { demoTransport } from "./demo";
import { F_BANDS, Lines, Parser, ST_EMG, ST_FIELD, ST_SPECTRO, ST_VOICE, WORDS, type Frame } from "./link";
import { addLog, lineKind, useApp, type ViewName } from "./store";
import {
  bleSupported, bleTransport, bridgeTransport, bridgeUrl, type Handlers, type LinkKind, type LinkStatus, type Transport,
} from "./transport";

export const STALE_MS = 1500;

// The settings each input view tunes. The firmware's hello brings them as P lines; the ones still
// missing when the view opens are asked for with a read-only "get <name>".
export const VIEW_SETTINGS: Partial<Record<ViewName, string[]>> = {
  voice: ["voice_threshold"],
  elbow: ["hall_open", "hall_closed", "hall_gamma", "hall_dead"],
  emg: ["emg_ratio", "emg_min", "emg_hold", "emg_rise", "emg_refractory", "emg_env_tau"],
};
const HELLO_MS = 3000; // time the hello takes to arrive

let transport: Transport | null = null;
let gen = 0; // the current connection; callbacks of older ones are ignored
const parser = new Parser();
const lines = new Lines();
let tAt = 0;
let askedPeriod = ""; // the period and streams last asked for
let askedStreams = "";
let heardN = -1;
let connectedAt = 0;
const requested = new Set<string>(); // settings asked for with get on this connection

function onFrame(f: Frame) {
  switch (f.type) {
    case "T": {
      const t = f.t;
      tAt = performance.now();
      track.push(t);
      currents.push(tAt / 1000, ...t.servos.map((s) => s.mA));
      let heard = useApp.getState().heard;
      // A new word, or (the first telemetry) the last one heard before we connected.
      if (t.heard !== null && t.heardN !== heardN) heard = [{ word: WORDS[t.heard] ?? `#${t.heard}`, at: heardN < 0 ? 0 : Date.now() }, ...heard].slice(0, 30);
      heardN = t.heardN;
      useApp.setState({ t, heard, stale: false });
      break;
    }
    case "V":
      useApp.setState({ v: f.v });
      break;
    case "F":
      pushSpectro(f.f.n, f.f.frames, F_BANDS);
      break;
    case "H":
      pushField(f.h.n, f.h.xyz);
      break;
    case "G":
      pushEmg(f.g.n, f.g.env, f.g.thr, f.g.raw);
      break;
    case "E":
      useApp.setState({ esp: f.e });
      break;
    case "M":
      for (const line of lines.push(f.text)) onLine(line);
  }
}

const setSettings = (values: Record<string, number>) => useApp.setState((s) => ({ settings: { ...s.settings, ...values } }));

function onLine(line: string) {
  addLog(lineKind(line), line);
  const p = /^P (\S+) (\S+)/.exec(line);
  if (p && Number.isFinite(Number(p[2]))) return setSettings({ [p[1]]: Number(p[2]) });
  // "hall open" / "hall closed" set both fields without a P line.
  const h = /^# hall: (?:open|closed) is .*\(open (-?[\d.]+), closed (-?[\d.]+)\)/.exec(line);
  if (h) return setSettings({ hall_open: Number(h[1]), hall_closed: Number(h[2]) });
  if (line.startsWith("# emg: clench")) markClench();
}

// What the visible view needs: telemetry faster under the twin, the voice always (the heard words),
// the spectrogram, field and EMG only in their views, little while the page is hidden.
export function wanted(view: ViewName, hidden: boolean): [number, number] {
  if (hidden) return [1000, 0];
  const extra = view === "voice" ? ST_SPECTRO : view === "elbow" ? ST_FIELD : view === "emg" ? ST_EMG : 0;
  return [view === "hand" ? 50 : 100, ST_VOICE | extra];
}

export function syncStreams(force = false) {
  const s = useApp.getState();
  if (!transport || s.link.state !== "connected") return;
  const [period, streams] = wanted(s.view, document.hidden).map(String);
  if (force || period !== askedPeriod) {
    send(`@period ${period}`);
    askedPeriod = period;
  }
  if (force || streams !== askedStreams) {
    send(`@streams ${streams}`);
    askedStreams = streams;
  }
  fetchMissing();
}

// The visible view's settings that no P line brought yet: "get <name>" once per connection.
function fetchMissing() {
  const s = useApp.getState();
  if (!transport || s.link.state !== "connected" || performance.now() - connectedAt < HELLO_MS) return;
  for (const name of VIEW_SETTINGS[s.view] ?? []) {
    if (name in s.settings || requested.has(name)) continue;
    requested.add(name);
    send(`get ${name}`);
  }
}

function onStatus(st: LinkStatus) {
  const prev = useApp.getState().link.state;
  useApp.setState({ link: st });
  if (st.state === "connected" && prev !== "connected") {
    parser.reset();
    lines.reset();
    heardN = -1;
    connectedAt = performance.now();
    requested.clear();
    addLog("sys", `connected: ${st.name ?? ""} ${st.detail ? `(${st.detail})` : ""}`.trim());
    syncStreams(true);
    const id = gen;
    setTimeout(() => id === gen && fetchMissing(), HELLO_MS + 50);
  } else if (prev === "connected" && st.state !== "connected" && st.state !== "closed") {
    addLog("sys", `link lost: ${st.detail ?? st.state}`);
  }
}

function remember(kind: LinkKind | null) {
  try {
    if (kind) localStorage.setItem("brazo.kind", kind);
    else localStorage.removeItem("brazo.kind");
  } catch {
    /* private mode: nothing remembered */
  }
}

// pick: Bluetooth shows the chooser (from a tap); otherwise a device allowed before, silently.
export async function connect(kind: LinkKind, opts: { pick?: boolean; url?: string } = {}) {
  disconnect();
  const id = ++gen;
  clearBuffers();
  useApp.setState({ kind, link: { state: "connecting" }, t: null, v: null, esp: null, stale: true, heard: [], skipped: 0, sheet: null });
  const h: Handlers = {
    bytes(b) {
      if (id !== gen) return;
      for (const f of parser.push(b)) onFrame(f);
      if (parser.skipped !== useApp.getState().skipped) useApp.setState({ skipped: parser.skipped });
    },
    status(st) {
      if (id === gen) onStatus(st);
    },
  };
  parser.skipped = 0;
  try {
    const t =
      kind === "ble" ? await bleTransport(h, opts.pick ?? true)
      : kind === "bridge" ? bridgeTransport(bridgeUrl(opts.url), h)
      : demoTransport(h);
    if (id !== gen) return t.close();
    transport = t;
    if (kind !== "demo") remember(kind); // the demo only on purpose: never mistaken for the hand
    syncStreams(true);
  } catch (e) {
    if (id !== gen) return;
    useApp.setState({ kind: null, link: { state: "closed", detail: (e as Error).message } });
    if (opts.pick !== false) addLog("sys", `couldn't connect: ${(e as Error).message}`);
  }
}

export function disconnect(forget = false) {
  gen++;
  const t = transport;
  transport = null;
  t?.close();
  askedPeriod = askedStreams = "";
  if (forget) remember(null);
  useApp.setState({ kind: null, link: { state: "closed" }, t: null, v: null, esp: null, stale: true });
}

// A command line to the hand (or "@..." to the ESP32), logged. Returns the log id it got.
export function send(line: string): number {
  const ok = !!transport && transport.send(line);
  return addLog(ok ? (line.startsWith("@") ? "sys" : "sent") : "sys", ok ? line : `not sent (not connected): ${line}`);
}

// At start: ?demo, or the transport used last time (Bluetooth only to a device allowed before).
export function autoConnect() {
  const q = new URLSearchParams(location.search);
  if (q.has("demo")) return connect("demo");
  let last: string | null = null;
  try {
    last = localStorage.getItem("brazo.kind");
  } catch {
    /* nothing remembered */
  }
  if (last === "bridge") connect("bridge");
  else if (last === "ble" && bleSupported() && typeof navigator.bluetooth.getDevices === "function") connect("ble", { pick: false });
}

setInterval(() => {
  const s = useApp.getState();
  const stale = s.link.state !== "connected" || performance.now() - tAt > STALE_MS;
  if (stale !== s.stale) useApp.setState({ stale });
}, 250);

useApp.subscribe((s, prev) => {
  if (s.view !== prev.view) syncStreams();
});
document.addEventListener("visibilitychange", () => syncStreams());
