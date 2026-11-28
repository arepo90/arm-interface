// The demo: a simulated hand behind the same frames as the real one (encoded with link.ts, so the
// app decodes them exactly as it decodes the ESP32's). Plausible rather than physical: the elbow
// bends and the fingers follow and grip a bottle, voice commands come now and then, an EMG signal
// with a clench every few seconds, and the app's commands act on it (and pause the script for a
// while). The tunable settings take "set" and print P lines as the firmware does.
import {
  DO_CHECK_HAND, DO_CLOSING, DO_GRIPPING, DO_HOLDING, DO_HOMING, DO_MOTORS_OFF, DO_OPEN, DO_OPENING, F_BANDS, F_FRAMES,
  G_SAMPLES, H_SAMPLES, IN_AWAKE, IN_EMG, IN_FOLLOWING, IN_HALL, IN_HALL_FOUND, IN_VOICE, SF_CHECK, SF_DIR, SF_HOMED,
  SF_HOMING, SF_LIMIT, SF_TABLE, ST_EMG, ST_FIELD, ST_SPECTRO, ST_VOICE, WORDS, encodeE, encodeF, encodeG, encodeH, encodeM,
  encodeT, encodeV, hallClosure, type Telemetry,
} from "./link";
import type { Handlers, Transport } from "./transport";

const HOLD = 1, OPEN = 2, APPROACH = 6, GRIP = 7, RELEASE = 8, TRACK = 9, FIND = 10;
const STOPS = [171.9, 178.3, 169.5]; // the closed stops; limits 3 deg before
const BOTTLE = [92, 104, 98]; // where the bottle meets each finger
const K = 0.94; // N*m/A
const R = 1.87;
const KE = 1.25;
const GRIP_K = 1.5; // N*m/rad
const LOOP = 44; // s, the script's length
const MTU = 247; // a phone's usual ATT MTU: notifications of up to MTU - 3 bytes

// The settings the demo knows (main.c's PARAMS): value, unit, range. The input ones come in the hello.
const PARAMS: Record<string, [number, string, number, number]> = {
  voice_threshold: [0.7, "", 0.3, 0.95],
  hall_open: [1.5, "mT", 0, 300],
  hall_closed: [20, "mT", 0, 300],
  hall_tau: [30, "ms", 0, 500],
  hall_gamma: [0.5, "", 0.2, 5],
  hall_dead: [5, "%", 0, 45],
  emg_clench: [2300, "counts", 0, 4095],
  emg_relax: [2000, "counts", 0, 4095],
  emg_env_tau: [50, "ms", 5, 500],
  emg_hold: [30, "ms", 0, 500],
  emg_refractory: [800, "ms", 100, 5000],
  in_voice: [1, "", 0, 1],
  in_emg: [0, "", 0, 1],
  in_hall: [1, "", 0, 1],
  grip: [0.25, "N*m", 0, 1.5],
  grip_max: [0.8, "N*m", 0, 1.5],
  i_max: [2, "A", 0.1, 2.4],
  autostart: [2, "", 0, 2],
};
const HELLO = ["in_voice", "voice_threshold", "in_hall", "hall_open", "hall_closed", "hall_gamma", "hall_dead", "hall_tau",
  "in_emg", "emg_clench", "emg_relax", "emg_hold", "emg_refractory", "emg_env_tau", "grip", "grip_max"];
const g6 = (v: number) => String(Number(v.toPrecision(6))); // printf's %g, near enough

interface Finger {
  link: number;
  mode: number;
  flags: number;
  limit: number;
  deg: number;
  ref: number;
  goal: number; // hold's goal
  vel: number; // deg/s
  contact: number | null; // where it met the object
  contactBend: number; // the elbow's closure then
  object: number; // torque on the object, N*m
  asked: number; // the grip asked for, N*m
  torque: number;
  mA: number;
  temp: number;
  homing: number; // 0 no, 1 closing to the stop, 2 back to open
}

// The firmware's clench detector on the demo's signal: s, the reading smoothed (emg_env_tau), which
// the 'G' frames and the telemetry carry; a clench when armed and s is above emg_clench for
// emg_hold, emg_refractory after the last one; armed again once s is below emg_relax. Never fires
// while not calibrated (clench not above relax).
class EmgDetector {
  s = 0;
  above = 0; // s has been above emg_clench this long, s
  sinceFire = 9;
  armed = false;
  init = false;

  // emg on, a new line: no clench until s has been below emg_relax (and no refractory time).
  reset() {
    this.armed = false;
    this.above = 0;
    this.sinceFire = 9;
  }

  // The clench line as 'T' and 'G' carry it: 0 while not calibrated.
  static line(p: Record<string, number>) {
    return p.emg_clench > p.emg_relax ? p.emg_clench : 0;
  }

  step(p: Record<string, number>, x: number, dt: number): boolean {
    this.s = this.init ? this.s + (x - this.s) * (1 - Math.exp(-dt / (p.emg_env_tau / 1000))) : x;
    this.init = true;
    this.sinceFire += dt;
    if (!(p.emg_clench > p.emg_relax)) return (this.armed = false);
    if (this.s < p.emg_relax) this.armed = true;
    this.above = this.s > p.emg_clench ? this.above + dt : 0;
    if (this.armed && this.above >= p.emg_hold / 1000 && this.sinceFire >= p.emg_refractory / 1000) {
      this.armed = false;
      this.sinceFire = 0;
      return true;
    }
    return false;
  }
}

interface Speech {
  word: string;
  start: number;
  dur: number;
  seed: number;
}

const rnd = (a = 1) => (Math.random() * 2 - 1) * a;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const gauss = (x: number, mu: number, s: number) => Math.exp(-((x - mu) ** 2) / (2 * s * s));

// The script: [time in the loop, what happens].
const SCRIPT: [number, (h: DemoHand) => void][] = [
  [0, (h) => (h.bottle = true)],
  [0.8, (h) => h.bendTo(1, 4)], // the arm bends: the fingers follow and grip the bottle
  [9, (h) => h.bendTo(0, 3)], // straightens: they let go and open
  [13.5, (h) => h.say("computer")],
  [15, (h) => h.say("close")], // grab
  [21.5, (h) => h.say("computer")],
  [23, (h) => h.say("open")], // release
  [26.5, (h) => (h.bottle = false)],
  [27.5, (h) => h.say("computer")],
  [29, (h) => h.say("point")], // M1 and M3 close, M2 stays
  [33.5, (h) => h.say("stop")], // acts without the wake word (so does "hold")
  [36.5, (h) => h.say("computer")],
  [38, (h) => h.say("open")],
  [41.5, (h) => h.say("unknown")], // a word it doesn't know
];

export class DemoHand {
  t = 0; // simulated time, s
  period = 0.1; // telemetry period, s (0: none)
  streams = ST_VOICE;
  fingers: Finger[] = STOPS.map((s, i) => ({
    link: 2, mode: OPEN, flags: SF_DIR | SF_HOMED | SF_TABLE | SF_LIMIT, limit: s - 3, deg: 0, ref: 0, goal: 0, vel: 0,
    contact: null, contactBend: 0, object: 0, asked: 0, torque: 0, mA: 0, temp: 31 + i, homing: 0,
  }));
  p: Record<string, number> = Object.fromEntries(Object.entries(PARAMS).map(([k, v]) => [k, v[0]]));
  get grip() { return this.p.grip; }
  get gripMax() { return this.p.grip_max; }
  get voice() { return this.p.in_voice === 1; }
  get hall() { return this.p.in_hall === 1; }
  bottle = true;
  handClosed = false; // the last grab or release, for the EMG toggle
  private emgDet = new EmgDetector();
  private emgBurst = { start: 3, dur: 0.7, amp: 800 }; // the next clench
  private nextEmg = 0;
  private emgN = 0;
  private emgBuf: number[] = [];
  bend = 0; // the elbow, 0 straight .. 1 fully bent
  private bendFrom = 0;
  private bendGoal = 0;
  private bendStart = 0;
  private bendDur = 1;
  private fieldB = 1.3; // filtered |B|
  owner = true; // the elbow drives the fingers
  waitFor: "bent" | "straight" | "held" | null = null; // held: until another command
  heldBend: number | null = null; // a voice hold while the elbow drives: the bend the hand keeps
  private manualUntil = 0;
  private scriptAt = 0; // the loop's start
  private scriptNext = 0;
  private speech: Speech | null = null;
  private heardAt = -1; // when the current word gets detected
  private awake = 0; // network runs left
  heard: number | null = 13;
  heardN = 7;
  private homingQueue: number[] = [];
  private parking = false;
  // emitters
  private nextT = 0;
  private nextV = 0;
  private nextE = 0;
  private nextField = 0;
  private nextFrame = 0;
  private run = 0;
  private fieldN = 0;
  private frameN = 0;
  private fieldBuf: number[] = [];
  private frameBuf: number[] = [];
  private levels: number[] = []; // the last second's frame levels, dBFS
  private espFrames = 120;
  private out: Uint8Array[] = [];

  // ---- the script and the inputs ----

  bendTo(goal: number, dur: number) {
    this.bendFrom = this.bend;
    this.bendGoal = goal;
    this.bendStart = this.t;
    this.bendDur = dur;
  }

  say(word: string) {
    if (!this.voice) return;
    this.speech = { word, start: this.t, dur: 0.38 + 0.08 * word.length, seed: [...word].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) };
    this.heardAt = word === "unknown" ? -1 : this.t + 0.65;
  }

  // How sure the network gets of a word (0.78..0.97): the threshold decides whether it counts.
  private peakOf(sp: Speech) {
    return 0.78 + ((sp.seed >>> 0) % 20) / 100;
  }

  private heardWord(word: string) {
    const k = WORDS.indexOf(word);
    this.heard = k;
    this.heardN = (this.heardN + 1) & 255;
    if (word === "computer") {
      this.awake = 19;
      this.msg(`# voice: computer`);
    } else if (this.awake > 0 || word === "stop" || word === "hold") {
      this.awake = 0;
      this.msg(`# voice: ${word}`);
      this.act(word);
    } else this.msg(`# voice: ${word} (not awake)`);
  }

  // A voice word or `word <w>`.
  act(word: string): string | null {
    if (word === "close") return this.each([0, 1, 2], (f) => this.grab(f));
    if (word === "open") return this.each([0, 1, 2], (f) => this.release(f));
    if (word === "point") {
      const m1 = this.move(0, this.fingers[0].limit, "bent"), m3 = this.move(2, this.fingers[2].limit, "bent");
      return m1 ?? m3;
    }
    if (word === "hold") return this.hold();
    if (word === "stop") return this.each([0, 1, 2], (f) => this.stop(f));
    return `${word} has no action`;
  }

  // Hold: following the elbow, the hand keeps acting on the bend it has now, whatever the arm does,
  // until another command; otherwise as stop.
  private hold(): string | null {
    if (!this.owner || !this.hall) return this.each([0, 1, 2], (f) => this.stop(f));
    this.abortHoming();
    if (this.heldBend === null) this.heldBend = this.closure();
    this.waitFor = "held";
    return null;
  }

  // The bend the fingers follow: the elbow's, or the held one.
  private drive() {
    return this.owner && this.heldBend !== null ? this.heldBend : this.closure();
  }

  private each(sel: number[], fn: (f: Finger) => string | null): string | null {
    let why: string | null = null;
    sel.forEach((k) => {
      const r = fn(this.fingers[k]);
      if (r) {
        this.msg(`# M${k + 1}: ${r}`);
        why = r;
      }
    });
    return why;
  }

  private takeOver(wait: "bent" | "straight" | "held") {
    this.owner = false;
    this.waitFor = wait;
    this.heldBend = null;
    this.abortHoming();
  }

  private grab(f: Finger) {
    if (f.link !== 2 || !(f.flags & SF_HOMED)) return "not homed";
    this.takeOver("bent");
    this.handClosed = true;
    if (f.mode === GRIP) return null;
    f.mode = APPROACH;
    f.contact = null;
    return null;
  }

  private release(f: Finger) {
    if (f.link !== 2) return "not active";
    this.takeOver("straight");
    this.handClosed = false;
    f.mode = RELEASE;
    f.contact = null;
    return null;
  }

  private stop(f: Finger) {
    if (f.link !== 2) return "not active";
    this.takeOver("held");
    if (f.mode !== GRIP) {
      f.mode = HOLD;
      f.goal = f.deg;
    }
    return null;
  }

  private move(k: number, deg: number, wait: "bent" | "straight") {
    const f = this.fingers[k];
    if (f.link !== 2) return "not active";
    this.takeOver(wait);
    f.mode = HOLD;
    f.goal = clamp(deg, 0, f.limit);
    f.contact = null;
    return null;
  }

  private abortHoming() {
    if (!this.homingQueue.length && !this.fingers.some((f) => f.homing)) return;
    this.homingQueue = [];
    for (const f of this.fingers) {
      f.homing = 0;
      f.flags &= ~SF_HOMING;
    }
    this.msg("# homeall: aborted");
  }

  private startHoming() {
    this.owner = false;
    this.waitFor = null;
    this.homingQueue = [0, 1, 2];
    for (const f of this.fingers) {
      f.link = 2;
      f.mode = HOLD;
      f.goal = 0;
      f.flags &= ~SF_CHECK;
    }
    this.msg("# homeall: one finger at a time");
  }

  // ---- commands (the USB console's lines) ----

  command(line: string) {
    const w = line.trim().toLowerCase().split(/\s+/);
    const c = w[0];
    if (!c) return;
    // The ESP32's own lines (pantalla/src/phone_link.h), answered by it.
    if (c === "@period" && w.length === 2 && /^-?\d+$/.test(w[1])) {
      const ms = Math.round(clamp(Number(w[1]), 20, 2550) / 10) * 10;
      this.period = ms / 1000;
      return this.msg(`OK @period ${ms}`);
    }
    if (c === "@streams" && w.length === 2 && /^\d+$/.test(w[1]) && Number(w[1]) <= 15) {
      this.streams = Number(w[1]);
      return this.msg(`OK @streams ${this.streams}`);
    }
    if (c.startsWith("@")) return this.msg(`ERR ${line.trim()}`);
    const sel = (s?: string) => (!s || s === "all" ? [0, 1, 2] : /^[123]$/.test(s) ? [Number(s) - 1] : null);
    const moves = ["enable", "free", "stop", "hold", "open", "grab", "release", "move", "homeall", "park", "word", "zero"];
    if (moves.includes(c)) this.manualUntil = this.t + 25;
    const ok = (text = line.trim()) => this.msg(`OK ${text}`);
    const err = (why: string) => this.msg(`ERR ${c}: ${why}`);
    const s = sel(w[1]);
    switch (c) {
      case "grab":
        if (!s) return err("which servo?");
        this.bottle = true;
        this.each(s, (f) => this.grab(f));
        return ok();
      case "release":
      case "open":
        if (!s) return err("which servo?");
        this.each(s, (f) => this.release(f));
        return ok();
      case "stop":
      case "hold":
        if (!s) return err("which servo?");
        this.each(s, (f) => this.stop(f));
        return ok();
      case "enable":
        if (!s) return err("which servo?");
        for (const k of s) {
          const f = this.fingers[k];
          if (f.link !== 2) Object.assign(f, { link: 2, mode: HOLD, goal: f.deg, ref: f.deg });
        }
        this.takeOver("bent");
        return ok();
      case "free":
        if (!s) return err("which servo?");
        for (const k of s) Object.assign(this.fingers[k], { link: 1, mode: -1, object: 0, contact: null });
        this.takeOver("bent");
        return ok();
      case "move": {
        const deg = Number(w[2]);
        if (!s || s.length !== 1 || !Number.isFinite(deg)) return err("move <servo> <deg>");
        const why = this.move(s[0], deg, "bent");
        return why ? err(why) : ok(`move ${s[0] + 1} ${clamp(deg, 0, this.fingers[s[0]].limit).toFixed(1)}`);
      }
      case "grip": {
        const v = Number(w[1]);
        if (!w[1] || !Number.isFinite(v) || v < 0 || v > this.gripMax) break;
        this.p.grip = v;
        return ok(`grip ${v.toFixed(3)}`);
      }
      case "homeall":
        this.startHoming();
        return ok();
      case "park":
        this.parking = true;
        this.each([0, 1, 2], (f) => this.release(f));
        return ok();
      case "word": {
        const why = this.act(w[1] ?? "");
        return why ? err(why) : ok();
      }
      case "voice":
      case "emg":
      case "hall": {
        if (c === "hall" && (w[1] === "open" || w[1] === "closed")) {
          if (!this.hall) return this.msg(`ERR hall ${w[1]}: no reading (hall on, sensor connected?)`);
          this.p[w[1] === "open" ? "hall_open" : "hall_closed"] = Math.round(this.fieldB * 100) / 100;
          this.owner = false;
          this.waitFor = "straight";
          this.msg(`# hall: ${w[1]} is |B| = ${this.fieldB.toFixed(2)} mT (open ${this.p.hall_open.toFixed(2)}, closed ${this.p.hall_closed.toFixed(2)}); save to keep it`);
          return ok(`hall ${w[1]}`);
        }
        if (c === "emg" && !w[1]) {
          const { emg_clench: clench, emg_relax: relax } = this.p;
          const lines = clench > relax ? `relax ${relax.toFixed(0)}, clench ${clench.toFixed(0)} counts` : "not calibrated";
          this.msg(`# emg ${this.p.in_emg ? "on" : "off"}: level ${this.emgDet.s.toFixed(0)}, ${lines} (pin 38)`);
          return ok("emg");
        }
        if (w[1] !== "on" && w[1] !== "off") break;
        const on = w[1] === "on" ? 1 : 0;
        if (c === "voice") {
          this.p.in_voice = on;
          return ok(`voice ${on ? "on" : "off (still listening and reporting, not acting)"}`);
        }
        if (c === "emg") {
          if (on && !this.p.in_emg) this.emgDet.reset();
          this.p.in_emg = on;
          return ok(`emg ${!on ? "off" : EmgDetector.line(this.p) ? "on" : "on (not calibrated: set emg_relax and emg_clench)"}`);
        }
        this.p.in_hall = on;
        this.owner = false;
        this.waitFor = on ? "straight" : null;
        return ok(`hall ${w[1]}`);
      }
      case "set": {
        const d = PARAMS[w[1] ?? ""];
        const v = Number(w[2]);
        if (!w[2] || !Number.isFinite(v)) break;
        if (!d) return this.msg("ERR set: unknown name (get lists them)");
        if (v < d[2] || v > d[3]) return this.msg(`ERR set ${w[1]}: ${g6(v)} ${d[1]} is outside ${g6(d[2])}..${g6(d[3])}`);
        if ((w[1] === "in_emg" && v && !this.p.in_emg) || w[1] === "emg_clench" || w[1] === "emg_relax") this.emgDet.reset();
        this.p[w[1]] = v;
        this.param(w[1]);
        return this.msg("OK set");
      }
      case "save":
      case "load":
      case "defaults":
        if (this.fingers.some((f) => f.link === 2)) {
          return this.msg(c === "save" ? "ERR save: free all servos first (writing flash pauses everything)" : `ERR ${c}: free all servos first`);
        }
        if (c === "defaults") this.p = Object.fromEntries(Object.entries(PARAMS).map(([k, v]) => [k, v[0]]));
        return this.msg(c === "defaults" ? "OK defaults (built-in settings; save to make them stick)" : `OK ${c}`);
      case "info":
        this.msg("# del2 v1 (demo: a simulated hand), phone link v1");
        this.fingers.forEach((f, k) =>
          this.msg(`# M${k + 1} ${f.link === 2 ? "active" : "idle"}, dir 1, homed, max ${f.limit.toFixed(1)} deg, ${f.temp.toFixed(0)} C`));
        return ok();
      case "status":
        this.msg(`# uptime ${(61 + this.t).toFixed(0)} s, hall ${this.hall ? "on" : "off"}, voice ${this.voice ? "on" : "off"}`);
        return ok();
      case "get":
        if (w[1] && !PARAMS[w[1]]) return this.msg("ERR get: unknown name");
        for (const k of w[1] ? [w[1]] : Object.keys(PARAMS)) this.param(k);
        return this.msg("OK get");
      case "help":
        this.msg("# enable free stop hold move grab release open grip homeall park word voice emg hall set get save info status");
        return ok();
    }
    err("unknown command");
  }

  // What the firmware tells a phone that connects: the banner, the last homeall, info, the input settings.
  hello() {
    this.msg("# del2 v1; settings from EEPROM");
    this.fingers.forEach((f, k) => this.msg(`# last homeall: M${k + 1}: closed stop at ${(f.limit + 3).toFixed(1)} deg; closed limit ${f.limit.toFixed(1)} deg`));
    this.command("info");
    for (const k of HELLO) this.param(k);
  }

  private param(name: string) {
    this.msg(`P ${name} ${g6(this.p[name])} ${PARAMS[name][1]}`);
  }

  private msg(line: string) {
    this.out.push(...encodeM(line + "\n"));
  }

  // ---- the simulation ----

  // Advance dt seconds; returns the frames sent meanwhile.
  step(dt: number): Uint8Array[] {
    this.t += dt;
    this.runScript();
    this.stepElbow();
    this.stepVoice();
    this.fingers.forEach((f, k) => this.stepFinger(f, k, dt));
    this.stepHoming();
    this.emit();
    const out = this.out;
    this.out = [];
    return out;
  }

  private runScript() {
    if (this.t < this.manualUntil || this.homingQueue.length) {
      this.scriptAt = this.t;
      this.scriptNext = 0;
      return;
    }
    const at = this.t - this.scriptAt;
    while (this.scriptNext < SCRIPT.length && SCRIPT[this.scriptNext][0] <= at) SCRIPT[this.scriptNext++][1](this);
    if (at >= LOOP) {
      this.scriptAt = this.t;
      this.scriptNext = 0;
    }
  }

  private closure(): number {
    const p = this.p;
    return hallClosure(this.fieldB, p.hall_open, p.hall_closed, p.hall_dead / 100, p.hall_gamma);
  }

  private stepElbow() {
    this.bend = this.bendFrom + (this.bendGoal - this.bendFrom) * smooth((this.t - this.bendStart) / this.bendDur);
    if (!this.hall) return;
    const c = this.drive();
    const busy = this.fingers.some((f) => [APPROACH, RELEASE].includes(f.mode) || (f.mode === HOLD && Math.abs(f.goal - f.deg) > 2));
    if (!this.owner && this.waitFor && !busy && !this.homingQueue.length &&
      ((this.waitFor === "bent" && c >= 0.95) || (this.waitFor === "straight" && c <= 0.05))) {
      this.owner = true;
      this.waitFor = null;
      this.heldBend = null;
      this.msg("# hall: following");
    }
    if (!this.owner) return;
    this.fingers.forEach((f, k) => {
      if (f.link !== 2 || f.homing) return;
      if (f.mode === GRIP && f.contact !== null) {
        const span = Math.max(1 - f.contactBend, 0.25);
        f.asked = this.grip + (this.gripMax - this.grip) * clamp((c - f.contactBend) / span, 0, 1);
        if (c < f.contactBend - 0.05) {
          f.mode = TRACK;
          f.contact = null;
          this.msg(`# M${k + 1} let go`);
        }
      } else f.mode = TRACK;
    });
  }

  private stepVoice() {
    const sp = this.speech;
    if (sp && this.heardAt > 0 && this.t >= this.heardAt) {
      this.heardAt = -1;
      if (this.peakOf(sp) >= this.p.voice_threshold) this.heardWord(sp.word);
    }
    if (sp && this.t > sp.start + 1.4) this.speech = null;
  }

  private stepFinger(f: Finger, k: number, dt: number) {
    if (f.link !== 2) {
      f.vel = 0;
      f.mA = 0;
      f.torque = 0;
      f.object = 0;
      f.temp += (30 - f.temp) * dt / 120;
      return;
    }
    switch (f.mode) {
      case FIND: f.ref = Math.min(f.ref + 70 * dt, STOPS[k] + 10); break;
      case APPROACH: f.ref = Math.min(f.ref + 35 * dt, f.limit); break;
      case RELEASE:
        f.ref = Math.max(f.ref - (f.homing ? 90 : 60) * dt, 0);
        if (f.ref === 0 && f.deg < 1) f.mode = OPEN;
        break;
      case HOLD: f.ref += clamp(f.goal - f.ref, -60 * dt, 60 * dt); break;
      case TRACK: {
        const goal = this.drive() * f.limit;
        f.ref += clamp(goal - f.ref, -90 * dt, 35 * dt);
        break;
      }
      case GRIP:
        if (!this.owner) f.asked = this.grip; // `grip` acts live on a voice or app grip
        f.ref = (f.contact ?? f.deg) + (f.asked / GRIP_K) * 57.3;
        break;
      case OPEN: f.ref = 0; break;
    }
    const prev = f.deg;
    f.deg += (f.ref - f.deg) * (1 - Math.exp(-dt / 0.09));
    // The bottle (it gives a little under the grip) or the closed stop.
    const wall = this.bottle && !f.homing ? BOTTLE[k] + f.object * 2.5 : STOPS[k];
    if (f.deg > wall) f.deg = wall;
    if (f.deg < 0) f.deg = 0;
    f.vel = (f.deg - prev) / dt;
    const touching = this.bottle && !f.homing && f.deg >= BOTTLE[k] - 0.3 && f.ref > f.deg + 2;
    if (touching && (f.mode === APPROACH || (f.mode === TRACK && f.vel >= 0))) {
      f.mode = GRIP;
      f.contact = f.deg;
      f.contactBend = this.drive();
      f.asked = this.grip;
      this.msg(`# M${k + 1}: contact at ${f.deg.toFixed(1)} deg, gripping ${f.asked.toFixed(2)} N*m`);
    }
    if (f.mode === GRIP) f.object += clamp(f.asked - f.object, -1.2 * dt, 1.2 * dt);
    else f.object = touching ? Math.min(f.object + dt, 0.15) : Math.max(f.object - 2 * dt, 0);
    const spring = 0.15 + 0.95 * (f.deg / f.limit) ** 2.2;
    f.torque = f.mode === OPEN ? -0.15 + 0.1 * Math.exp(-f.deg / 3) : spring + f.object + 0.15 * (f.vel / 60);
    const amps = Math.abs(f.torque) / K;
    f.mA = amps * 1000 + rnd(12);
    f.temp += (30 + k + 11 * amps * amps - f.temp) * dt / 90;
  }

  private stepHoming() {
    const k = this.homingQueue[0];
    if (k === undefined) {
      if (this.parking && this.fingers.every((f) => f.mode === OPEN)) {
        this.parking = false;
        for (const f of this.fingers) Object.assign(f, { link: 1, mode: -1 });
        this.msg("# park: torque off");
      }
      return;
    }
    const f = this.fingers[k];
    if (!f.homing) {
      f.homing = 1;
      f.flags |= SF_HOMING;
      f.mode = FIND;
      f.ref = f.deg;
    } else if (f.homing === 1 && f.deg >= STOPS[k] - 0.2) {
      f.limit = STOPS[k] - 3 + rnd(0.4);
      this.msg(`# M${k + 1}: closed stop at ${(f.limit + 3).toFixed(1)} deg; closed limit ${f.limit.toFixed(1)} deg`);
      f.homing = 2;
      f.mode = RELEASE;
    } else if (f.homing === 2 && f.mode === OPEN) {
      f.homing = 0;
      f.flags = (f.flags & ~SF_HOMING) | SF_HOMED | SF_LIMIT | SF_TABLE;
      this.homingQueue.shift();
      if (!this.homingQueue.length) {
        this.msg("# homeall: done");
        this.owner = this.hall;
        this.waitFor = null;
        this.heldBend = null;
      }
    }
  }

  telemetry(): Telemetry {
    const fs = this.fingers;
    const c = this.closure();
    const amps = fs.reduce((a, f) => a + Math.abs(f.mA) / 1000, 0);
    const volts = 8.12 - 0.09 * amps;
    let action = DO_OPEN;
    if (fs.some((f) => f.homing)) action = DO_HOMING;
    else if (fs.some((f) => f.flags & SF_CHECK)) action = DO_CHECK_HAND;
    else if (fs.every((f) => f.link !== 2)) action = DO_MOTORS_OFF;
    else if (fs.some((f) => f.mode === GRIP)) action = DO_GRIPPING;
    else if (fs.some((f) => f.mode === APPROACH || f.vel > 4)) action = DO_CLOSING;
    else if (fs.some((f) => f.mode === RELEASE || f.vel < -4)) action = DO_OPENING;
    else if (fs.some((f) => f.deg > 4)) action = DO_HOLDING;
    const elbow = !this.hall ? 0 : this.homingQueue.length ? 4 : this.waitFor === "held" ? 7 : this.owner ? 3 : this.waitFor === "bent" ? 5 : this.waitFor === "straight" ? 6 : 4;
    return {
      ms: 61000 + this.t * 1000,
      action,
      elbow,
      inputs: (this.voice ? IN_VOICE : 0) | (this.awake > 0 ? IN_AWAKE : 0) | (this.p.in_emg ? IN_EMG : 0) | (this.hall ? IN_HALL | IN_HALL_FOUND : 0) |
        (this.hall && this.owner ? IN_FOLLOWING : 0),
      closure: this.hall ? Math.round(c * 100) : null,
      field: this.fieldB,
      battery: clamp(Math.round((8.12 - 7.0) / 1.4 * 100 - this.t / 120), 5, 100),
      load: 38 + rnd(3),
      emg: this.emgDet.s,
      emgThr: EmgDetector.line(this.p),
      grip: this.grip,
      gripMax: this.gripMax,
      heard: this.heard,
      heardN: this.heardN,
      servos: fs.map((f, k) => {
        const amps = f.mA / 1000;
        const duty = f.link === 2 ? ((R * amps * Math.sign(f.torque) + (KE * f.vel) / 57.3) / volts) * 100 : 0;
        return {
          id: k + 1, link: f.link, mode: f.link === 2 ? f.mode : -1, flags: f.flags, deg: f.deg, ref: f.link === 2 ? f.ref : f.deg,
          limit: f.limit, mA: f.mA, refMA: f.mA + rnd(20), duty: clamp(duty, -95, 95), torque: f.torque, object: f.object,
          grip: f.mode === GRIP ? f.asked : 0, volts: volts + rnd(0.04), temp: f.temp, alarm: 0,
        };
      }),
    };
  }

  // ---- frames ----

  // One EMG reading (ADC counts): ~1800 at rest with a little noise and mains hum, rising to
  // ~2600 during a clench.
  private emgSample(t: number): number {
    const b = this.emgBurst;
    if (t > b.start + b.dur) this.emgBurst = { start: t + 3.5 + Math.random() * 3, dur: 0.45 + Math.random() * 0.5, amp: 650 + Math.random() * 300 };
    const x = (t - b.start) / b.dur;
    const burst = x > 0 && x < 1 ? b.amp * Math.sin(Math.PI * x) ** 0.5 : 0;
    const gauss = (Math.random() + Math.random() + Math.random() - 1.5) * 2;
    return 1800 + burst + 5 * Math.sin(2 * Math.PI * 50 * t) + (12 + 0.06 * burst) * gauss;
  }

  private emit() {
    const t = this.t;
    // The EMG input at 500 Hz through the clench detector; a clench toggles the hand while EMG is on.
    while (this.nextEmg <= t) {
      const x = Math.round(clamp(this.emgSample(this.nextEmg), 0, 4095));
      if (this.emgDet.step(this.p, x, 0.002) && this.p.in_emg) {
        this.msg(`# emg: clench (level ${this.emgDet.s.toFixed(0)}, threshold ${this.p.emg_clench.toFixed(0)})`);
        this.manualUntil = this.t + 12;
        this.each([0, 1, 2], (f) => (this.handClosed ? this.release(f) : this.grab(f)));
      }
      this.emgBuf.push(x);
      if (this.emgBuf.length === G_SAMPLES) {
        if (this.streams & ST_EMG) this.out.push(encodeG(this.emgN, this.emgDet.s, EmgDetector.line(this.p), this.emgBuf));
        this.emgN = (this.emgN + G_SAMPLES) & 255;
        this.emgBuf = [];
      }
      this.nextEmg += 0.002;
    }
    // The field at 100 Hz: Earth's field and offsets, and the magnet growing steeply with the bend.
    while (this.nextField <= t) {
      const m = 21.7 * this.bend ** 2;
      const x = 0.35 + 0.2 * m + rnd(0.03), y = 0.95 + 0.97 * m + rnd(0.03), z = -0.75 - 0.12 * m + rnd(0.03);
      this.fieldB += (Math.hypot(x, y, z) - this.fieldB) * (0.01 / 0.03);
      this.fieldBuf.push(x, y, z);
      if (this.fieldBuf.length === H_SAMPLES * 3) {
        if (this.streams & ST_FIELD) this.out.push(encodeH(this.fieldN, this.fieldBuf));
        this.fieldN = (this.fieldN + H_SAMPLES) & 255;
        this.fieldBuf = [];
      }
      this.nextField += 0.01;
    }
    // The voice front end: a log-mel frame every 20 ms.
    while (this.nextFrame <= t) {
      const [frame, level] = this.melFrame(this.nextFrame);
      this.levels.push(level);
      if (this.levels.length > 50) this.levels.shift();
      this.frameBuf.push(...frame);
      if (this.frameBuf.length === F_FRAMES * F_BANDS) {
        if (this.streams & ST_SPECTRO) this.out.push(encodeF(this.frameN, this.frameBuf));
        this.frameN = (this.frameN + F_FRAMES) & 255;
        this.frameBuf = [];
      }
      this.nextFrame += 0.02;
    }
    // A network run every 160 ms.
    if (t >= this.nextV) {
      this.nextV = Math.max(this.nextV + 0.16, t - 0.16);
      this.run = (this.run + 1) & 255;
      if (this.awake > 0) this.awake--;
      if (this.streams & ST_VOICE) {
        this.out.push(encodeV({
          run: this.run, awake: this.awake, level: this.levels[this.levels.length - 1] ?? -41, peak: Math.max(...this.levels, -41),
          noise: -43, threshold: this.p.voice_threshold, probs: this.probs(),
        }));
      }
    }
    if (this.period > 0 && t >= this.nextT) {
      this.nextT = Math.max(this.nextT + this.period, t);
      this.out.push(encodeT(this.telemetry()));
    }
    if (t >= this.nextE) {
      this.nextE = Math.max(this.nextE + 1, t - 1);
      if (Math.round(t) % 2 === 0) this.espFrames++;
      this.out.push(encodeE({ teensy: true, queued: 0, bad: 0, frames: this.espFrames, ms: 64000 + t * 1000, mtu: MTU }));
    }
  }

  // How loud the word is at time t (0..1): its syllables.
  private envelope(t: number): number {
    const sp = this.speech;
    if (!sp) return 0;
    const x = (t - sp.start) / sp.dur;
    if (x < 0 || x > 1) return 0;
    const syllables = Math.max(1, (sp.word.match(/[aeiouy]+/g) ?? []).length);
    return Math.sin(Math.PI * x) ** 0.6 * (0.65 + 0.35 * Math.abs(Math.sin(Math.PI * x * syllables)));
  }

  // One log-mel frame (dB per band) and its level (dBFS): room noise, and speech-like formants.
  private melFrame(t: number): [number[], number] {
    const env = this.envelope(t);
    const sp = this.speech;
    const x = sp ? (t - sp.start) / sp.dur : 0;
    const seed = sp?.seed ?? 0;
    const f1 = 6 + 3 * Math.sin(seed % 7 + x * 5);
    const f2 = 18 + 6 * Math.sin((seed % 11) + x * 4);
    const hiss = sp && /[sczt]/.test(sp.word) ? smooth(1 - Math.abs(x - ((seed % 5) / 5)) * 6) : 0;
    const frame: number[] = [];
    for (let b = 0; b < F_BANDS; b++) {
      const noise = -74 + 16 * (1 - b / F_BANDS) ** 1.6 + rnd(2.5);
      const voiced = 40 * gauss(b, f1, 2.2) + 32 * gauss(b, f2, 2.8) + 20 * gauss(b, 29, 2.2) + 14 * Math.max(0, 1 - b / 12);
      const speech = -70 + voiced * env + 32 * hiss * smooth((b - 24) / 10) + rnd(2);
      frame.push(10 * Math.log10(10 ** (noise / 10) + (env > 0.02 || hiss > 0 ? 10 ** (speech / 10) : 0)));
    }
    return [frame, -41 + rnd(0.8) + 15 * env];
  }

  // The network's 20 probabilities: silence, or the word in its 1 s window.
  private probs(): number[] {
    const p = new Array(WORDS.length).fill(0);
    const sp = this.speech;
    const since = sp ? this.t - sp.start : 9;
    let w = 0;
    if (sp && since > 0.15 && since < 1.15) w = this.peakOf(sp) * smooth((since - 0.15) / 0.35) * smooth((1.15 - since) / 0.25);
    const k = sp ? Math.max(WORDS.indexOf(sp.word), 1) : 0;
    const rival = sp?.word === "hold" ? 6 : sp?.word === "point" ? 3 : 1; // "four", "one", "unknown"
    p[k] += w;
    p[rival] += (1 - w) * 0.25 * Math.min(1, w * 3);
    p[1] += 0.03 + Math.random() * 0.02;
    for (let i = 2; i < p.length; i++) p[i] += Math.random() * 0.004;
    p[0] = Math.max(0, 1 - p.reduce((a, b) => a + b, 0) + p[0]);
    const sum = p.reduce((a, b) => a + b, 0);
    return p.map((v) => v / sum);
  }
}

// The demo as a transport: steps the hand every 20 ms and delivers its frames as notifications of
// at most MTU - 3 bytes (frames split across them, as over Bluetooth).
export function demoTransport(h: Handlers): Transport {
  const hand = new DemoHand();
  let last = performance.now();
  let timer = 0;
  let ready = 0; // when the last command line runs
  const tick = () => {
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;
    const frames = hand.step(dt);
    const total = frames.reduce((a, f) => a + f.length, 0);
    if (!total) return;
    const bytes = new Uint8Array(total);
    let o = 0;
    for (const f of frames) {
      bytes.set(f, o);
      o += f.length;
    }
    for (let i = 0; i < bytes.length; i += MTU - 3) h.bytes(bytes.slice(i, i + MTU - 3));
  };
  h.status({ state: "connecting", name: "Demo hand" });
  timer = window.setInterval(tick, 20);
  queueMicrotask(() => {
    h.status({ state: "connected", name: "Demo hand", detail: "simulated" });
    hand.hello();
  });
  return {
    kind: "demo",
    send(line) {
      // In order, as the ESP32's queue and the Teensy's mailbox take them, 30-60 ms each.
      const now = performance.now();
      ready = Math.max(now, ready) + 30 + Math.random() * 30;
      setTimeout(() => hand.command(line), ready - now);
      return true;
    },
    close() {
      clearInterval(timer);
      h.status({ state: "closed" });
    },
  };
}

