// The ways to reach the hand, one interface: Web Bluetooth to the display's ESP32 (the phone), a
// WebSocket bridge that does the Bluetooth for a browser without it (the laptop), and the demo.
// Each delivers the ESP32's notification bytes and takes text command lines.

export type LinkKind = "ble" | "bridge" | "demo";
export const KIND_LABEL: Record<LinkKind, string> = { ble: "Bluetooth", bridge: "Bridge", demo: "Demo" };
// waiting: the transport is up but the hand isn't (the bridge scanning for it)
export type LinkState = "connecting" | "waiting" | "connected" | "reconnecting" | "closed";

export interface LinkStatus {
  state: LinkState;
  name?: string;
  detail?: string;
}

export interface Handlers {
  bytes(b: Uint8Array): void;
  status(s: LinkStatus): void;
}

export interface Transport {
  kind: LinkKind;
  send(line: string): boolean; // false: not connected, not sent
  close(): void;
}

const NUS = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const RX = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"; // phone -> ESP32, write
const TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"; // ESP32 -> phone, notify
const CHUNK = 20; // bytes per write: fits the smallest MTU

const backoff = (tries: number) => Math.min(500 * 2 ** tries, 10000);

function remember(key: string, value?: string): string | null {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const bleSupported = () => typeof navigator !== "undefined" && !!navigator.bluetooth;

// pick: show the chooser (needs a tap). Otherwise reuse a device the page was allowed before
// (navigator.bluetooth.getDevices); none, the chooser if a tap started this (Reconnect), else fail.
export async function bleTransport(h: Handlers, pick: boolean): Promise<Transport> {
  const bt = navigator.bluetooth;
  let device: BluetoothDevice | undefined;
  if (!pick && typeof bt.getDevices === "function") {
    const known = await bt.getDevices();
    const id = remember("brazo.ble");
    device = known.find((d) => d.id === id) ?? known.find((d) => d.name?.startsWith("Brazo"));
  }
  if (!device && (pick || navigator.userActivation?.isActive)) {
    device = await bt.requestDevice({ filters: [{ services: [NUS] }, { namePrefix: "Brazo" }], optionalServices: [NUS] });
  }
  if (!device) throw new Error("no Bluetooth device allowed yet");
  const dev = device;
  remember("brazo.ble", dev.id);
  const name = dev.name ?? "Brazo";

  let closed = false;
  let busy = false; // connecting
  let rx: BluetoothRemoteGATTCharacteristic | null = null;
  let tries = 0;
  let timer = 0;
  let link = 0; // connections made: a line queued on one is never written on the next
  let writes = Promise.resolve();

  const onValue = (e: Event) => {
    const v = (e.target as BluetoothRemoteGATTCharacteristic).value;
    if (v) h.bytes(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
  };

  async function open() {
    if (closed || busy) return;
    busy = true;
    clearTimeout(timer);
    h.status({ state: tries ? "reconnecting" : "connecting", name });
    try {
      const server = await dev.gatt!.connect();
      const service = await server.getPrimaryService(NUS);
      const tx = await service.getCharacteristic(TX);
      const w = await service.getCharacteristic(RX);
      tx.addEventListener("characteristicvaluechanged", onValue);
      await tx.startNotifications();
      link++;
      rx = w;
      tries = 0;
      busy = false;
      if (closed) dev.gatt?.disconnect();
      else h.status({ state: "connected", name });
    } catch (e) {
      busy = false;
      lost((e as Error).message);
    }
  }

  function lost(why: string) {
    rx = null;
    if (closed || busy) return;
    clearTimeout(timer);
    const wait = backoff(tries++);
    h.status({ state: "reconnecting", name, detail: `${why}; again in ${(wait / 1000).toFixed(1)} s` });
    timer = window.setTimeout(open, wait);
    // A device out of range: connect as soon as it advertises again (Chrome with the flag).
    if (dev.watchAdvertisements && !dev.watchingAdvertisements) dev.watchAdvertisements().catch(() => {});
  }

  const onDisconnect = () => lost("disconnected");
  const onAdvert = () => {
    if (!rx) open();
  };
  dev.addEventListener("gattserverdisconnected", onDisconnect);
  dev.addEventListener("advertisementreceived", onAdvert);
  await open();

  return {
    kind: "ble",
    send(line) {
      if (!rx) return false;
      const bytes = new TextEncoder().encode(line + "\n");
      const on = link;
      // One write at a time (Chrome refuses a GATT operation while one is in progress). A write
      // stuck on a dying link must not run its line late on the next connection.
      writes = writes
        .then(async () => {
          for (let i = 0; i < bytes.length; i += CHUNK) {
            const c = rx;
            if (!c || link !== on) return;
            const chunk = bytes.slice(i, i + CHUNK);
            if (c.properties.writeWithoutResponse && c.writeValueWithoutResponse) await c.writeValueWithoutResponse(chunk);
            else await c.writeValue(chunk);
          }
        })
        .catch(() => {});
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      dev.removeEventListener("gattserverdisconnected", onDisconnect);
      dev.removeEventListener("advertisementreceived", onAdvert);
      rx = null;
      dev.gatt?.disconnect();
      h.status({ state: "closed" });
    },
  };
}

export const DEFAULT_BRIDGE = "ws://127.0.0.1:8766";

export function bridgeUrl(url?: string): string {
  return remember("brazo.bridge", url) ?? DEFAULT_BRIDGE;
}

// The laptop's bridge (companion/tools/ble_bridge.py): binary messages are the notification bytes,
// text messages its status as JSON; command lines go to it as text.
export function bridgeTransport(url: string, h: Handlers): Transport {
  let ws: WebSocket | null = null;
  let up = false; // the bridge reached the hand
  let closed = false;
  let tries = 0;
  let timer = 0;

  function open() {
    h.status({ state: tries ? "reconnecting" : "connecting", detail: url });
    let s: WebSocket;
    try {
      s = new WebSocket(url);
    } catch (e) {
      h.status({ state: "closed", detail: (e as Error).message });
      return;
    }
    ws = s;
    s.binaryType = "arraybuffer";
    s.onopen = () => {
      tries = 0;
      h.status({ state: "waiting", detail: "bridge up, waiting for the hand" });
    };
    s.onmessage = (e) => {
      if (typeof e.data !== "string") return h.bytes(new Uint8Array(e.data as ArrayBuffer));
      let m: { state?: string; name?: string; address?: string; mtu?: number };
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      up = m.state === "connected";
      if (up) h.status({ state: "connected", name: m.name ?? "Brazo", detail: [m.address, m.mtu && `MTU ${m.mtu}`].filter(Boolean).join(" · ") });
      else if (m.state) h.status({ state: "waiting", detail: `bridge: ${m.state}` });
    };
    s.onclose = () => {
      if (ws !== s) return;
      ws = null;
      up = false;
      if (closed) return;
      const wait = backoff(tries++);
      h.status({ state: "reconnecting", detail: `no bridge at ${url}; again in ${(wait / 1000).toFixed(1)} s` });
      timer = window.setTimeout(open, wait);
    };
  }
  open();

  return {
    kind: "bridge",
    send(line) {
      if (!ws || ws.readyState !== WebSocket.OPEN || !up) return false;
      ws.send(line + "\n");
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
      ws = null;
      h.status({ state: "closed" });
    },
  };
}
