// What the canvases and the twin draw, kept outside React state: they read it every frame.
import type { Telemetry } from "./link";

// Rows of `width` numbers, the oldest overwritten.
export class Ring {
  data: Float64Array;
  head = 0; // the next row to write
  count = 0;

  constructor(readonly size: number, readonly width: number) {
    this.data = new Float64Array(size * width);
  }

  push(...values: number[]) {
    this.data.set(values, this.head * this.width);
    this.head = (this.head + 1) % this.size;
    this.count = Math.min(this.count + 1, this.size);
  }

  // Offset of the k-th newest row (0: the newest).
  at(k: number): number {
    return ((this.head - 1 - k + 2 * this.size) % this.size) * this.width;
  }

  clear() {
    this.head = 0;
    this.count = 0;
  }
}

// Telemetry samples in the Teensy's time, drawn DELAY behind the newest and interpolated, so 10 Hz
// telemetry still moves at 60 fps (as ../app/src/twin/samples.ts).
export interface Sample {
  t: number; // Teensy time, s
  deg: number[];
  ref: number[];
  mode: number[];
}

const DELAY = 0.15; // s: one period plus jitter
const KEEP = 400;

class Track {
  buf: Sample[] = [];
  offset: number | null = null; // local clock minus Teensy clock, s (the least seen: least latency)

  push(t: Telemetry) {
    const s: Sample = {
      t: t.ms / 1000,
      deg: t.servos.map((v) => v.deg),
      ref: t.servos.map((v) => v.ref),
      mode: t.servos.map((v) => (v.link === 2 ? v.mode : -1)),
    };
    const local = performance.now() / 1000;
    const last = this.buf[this.buf.length - 1];
    if (last && (s.t < last.t - 0.5 || s.t > last.t + 10)) this.clear(); // a reboot
    const prev = this.buf[this.buf.length - 1];
    if (prev && s.t <= prev.t) return;
    this.buf.push(s);
    if (this.buf.length > KEEP) this.buf.splice(0, KEEP / 2);
    const off = local - s.t;
    // Follow less latency at once; more latency slowly (jitter), or at once after a pause.
    if (this.offset === null || off < this.offset || off > this.offset + 0.5) this.offset = off;
    else this.offset += (off - this.offset) * 0.01;
  }

  clear() {
    this.buf = [];
    this.offset = null;
  }

  // The interpolated sample now, or null when there is none.
  at(): Sample | null {
    const b = this.buf;
    const n = b.length;
    if (!n || this.offset === null) return null;
    const t = performance.now() / 1000 - this.offset - DELAY;
    if (t <= b[0].t) return b[0];
    if (t >= b[n - 1].t) return b[n - 1];
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (b[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = b[lo];
    const c = b[hi];
    const f = (t - a.t) / (c.t - a.t || 1);
    const lerp = (x: number[], y: number[]) => x.map((v, i) => v + ((y[i] ?? v) - v) * f);
    return { t, deg: lerp(a.deg, c.deg), ref: lerp(a.ref, c.ref), mode: f < 0.5 ? a.mode : c.mode };
  }
}

export const track = new Track();

// Motor current per servo, 20 s: local time (s), mA x 3.
export const currents = new Ring(512, 4);

const PAUSE_MS = 1000; // streams send a packet every 40-50 ms: a second without one is a pause

// A stream of readings that arrive in packets: when the newest came, so a chart can scroll
// smoothly one packet behind instead of jumping a packet at a time.
export class Stream extends Ring {
  next = -1; // the reading number expected next (wraps at 256)
  lastAt = 0; // performance.now() of the newest packet
  total = 0; // readings pushed so far (gaps included)

  constructor(size: number, width: number, readonly hz: number, readonly perPacket: number) {
    super(size, width);
  }

  // A packet's first reading number: the readings lost before it become NaN rows. After a pause
  // (the view was closed, the link was down) the chart starts afresh: no old readings beside new ones.
  gap(n: number) {
    if (this.lastAt && performance.now() - this.lastAt > PAUSE_MS) this.clear();
    const missed = this.next < 0 ? 0 : (n - this.next + 256) & 255;
    if (missed > 0 && missed < 50) for (let i = 0; i < missed; i++) this.row(new Array(this.width).fill(NaN));
  }

  row(values: number[]) {
    this.push(...values);
    this.total++;
  }

  done(n: number, count: number) {
    this.next = (n + count) & 255;
    this.lastAt = performance.now();
  }

  // Readings to hold back from the right edge now (0..perPacket): one packet behind, scrolling.
  lag(now = performance.now()): number {
    const ahead = ((now - this.lastAt) / 1000) * this.hz;
    return Math.max(0, this.perPacket - Math.min(ahead, this.perPacket));
  }

  clear() {
    super.clear();
    this.next = -1;
    this.total = 0;
    this.lastAt = 0;
  }
}

// Hall readings at 100 Hz, ~20 s: x, y, z, |B| in mT (NaN: a gap).
export const field = new Stream(2048, 4, 100, 5);

export function pushField(n: number, xyz: number[]) {
  field.gap(n);
  for (let i = 0; i < xyz.length; i += 3) {
    const [x, y, z] = [xyz[i], xyz[i + 1], xyz[i + 2]];
    field.row([x, y, z, Math.hypot(x, y, z)]);
  }
  field.done(n, xyz.length / 3);
}

// EMG at 500 Hz, ~16 s: raw, smoothed, the clench line (ADC counts). The smoothed signal and the
// line come once a packet: interpolated across its readings.
export const emg = new Stream(8192, 3, 500, 20);
let emgEnv = NaN;
let emgThr = NaN;
// Clenches the firmware reported ('# emg: clench'), as emg.total when they came.
export const clenches: number[] = [];

export function pushEmg(n: number, env: number, thr: number, raw: number[]) {
  const before = emg.total;
  emg.gap(n);
  if (emg.total < before) {  // cleared after a pause: the old clench marks go too
    clenches.length = 0;
    emgEnv = emgThr = NaN;
  }
  const e0 = Number.isNaN(emgEnv) ? env : emgEnv;
  const t0 = Number.isNaN(emgThr) ? thr : emgThr;
  raw.forEach((x, i) => {
    const f = (i + 1) / raw.length;
    emg.row([x, e0 + (env - e0) * f, t0 + (thr - t0) * f]);
  });
  emgEnv = env;
  emgThr = thr;
  emg.done(n, raw.length);
}

// The smoothed EMG signal over its newest `span` readings (500: 1 s): [mean, max], null if none.
export function emgRecent(span = 500): [number, number] | null {
  let sum = 0;
  let n = 0;
  let max = -Infinity;
  for (let k = 0; k < Math.min(emg.count, span); k++) {
    const v = emg.data[emg.at(k) + 1];
    if (Number.isNaN(v)) continue;
    sum += v;
    n++;
    max = Math.max(max, v);
  }
  return n ? [sum / n, max] : null;
}

export function markClench() {
  clenches.push(emg.total);
  if (clenches.length > 64) clenches.splice(0, 32);
}

// Spectrogram frames (20 ms each), 40 bands in dB; a missed frame is NaN.
export const spectro = new Stream(512, 40, 50, 2);

export function pushSpectro(n: number, frames: Uint8Array, bands: number) {
  spectro.gap(n);
  const count = frames.length / bands;
  for (let f = 0; f < count; f++) spectro.row(Array.from(frames.subarray(f * bands, (f + 1) * bands), (u) => u / 2 - 100));
  spectro.done(n, count);
}

export function clearBuffers() {
  track.clear();
  currents.clear();
  field.clear();
  spectro.clear();
  emg.clear();
  emgEnv = emgThr = NaN;
  clenches.length = 0;
}
