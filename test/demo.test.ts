// The demo hand through the real decoder: its frames at their rates, byte-exact round trips, and
// its answers to commands as the firmware (and the ESP32, for '@' lines) gives them.
import { describe, expect, it } from "vitest";
import { DemoHand } from "../src/demo";
import { Lines, Parser, decodeFrame, encodeT, type Frame } from "../src/link";

function run(hand: DemoHand, seconds: number, mtu = 23): Frame[] {
  const p = new Parser();
  const frames: Frame[] = [];
  for (let t = 0; t < seconds; t += 0.02) {
    for (const b of hand.step(0.02)) {
      for (let i = 0; i < b.length; i += mtu - 3) frames.push(...p.push(b.slice(i, i + mtu - 3)));
    }
  }
  expect(p.skipped).toBe(0);
  return frames;
}

function replies(hand: DemoHand, line: string): string[] {
  hand.command(line);
  const l = new Lines();
  return run(hand, 0.02).flatMap((f) => (f.type === "M" ? l.push(f.text) : []));
}

const count = (frames: Frame[], type: string) => frames.filter((f) => f.type === type).length;

describe("the demo hand", () => {
  it("sends every stream asked for, at the firmware's rates", () => {
    const hand = new DemoHand();
    hand.command("@streams 15");
    const frames = run(hand, 10);
    expect(count(frames, "T")).toBeGreaterThanOrEqual(98); // 10/s
    expect(count(frames, "V")).toBeGreaterThanOrEqual(61); // every 160 ms
    expect(count(frames, "F")).toBeGreaterThanOrEqual(248); // 2 frames every 40 ms
    expect(count(frames, "H")).toBeGreaterThanOrEqual(198); // 5 readings every 50 ms
    expect(count(frames, "G")).toBeGreaterThanOrEqual(248); // 20 readings every 40 ms
    expect(count(frames, "E")).toBeGreaterThanOrEqual(10); // every second
  });

  it("sends only what is asked for", () => {
    const hand = new DemoHand();
    hand.command("@streams 1");
    hand.command("@period 50");
    const frames = run(hand, 2);
    expect(count(frames, "F") + count(frames, "H") + count(frames, "G")).toBe(0);
    expect(count(frames, "T")).toBeGreaterThanOrEqual(39);
  });

  it("numbers its readings without gaps, and a fake EMG resting near 1800 counts", () => {
    const hand = new DemoHand();
    hand.command("@streams 12");
    const frames = run(hand, 4);
    const g = frames.flatMap((f) => (f.type === "G" ? [f.g] : []));
    g.slice(1).forEach((x, i) => expect(x.n).toBe((g[i].n + 20) & 255));
    const h = frames.flatMap((f) => (f.type === "H" ? [f.h] : []));
    h.slice(1).forEach((x, i) => expect(x.n).toBe((h[i].n + 5) & 255));
    const raw = g.flatMap((x) => x.raw);
    const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
    expect(mean).toBeGreaterThan(1750);
    expect(mean).toBeLessThan(2000);
    expect(g.at(-1)!.thr).toBe(2300); // the clench line
    expect(g.at(-1)!.env).toBeGreaterThan(1700); // the signal smoothed
  });

  it("round-trips its telemetry byte for byte", () => {
    const hand = new DemoHand();
    for (const f of run(hand, 3)) {
      if (f.type !== "T") continue;
      const bytes = encodeT(f.t);
      expect(encodeT((decodeFrame(bytes) as Extract<Frame, { type: "T" }>).t)).toEqual(bytes);
    }
  });

  it("reports MTU 247 in its 'E' status", () => {
    const e = run(new DemoHand(), 1.1).find((f) => f.type === "E");
    expect(e?.type === "E" && e.e.mtu).toBe(247);
  });

  it("answers '@' lines as the ESP32 does", () => {
    const hand = new DemoHand();
    expect(replies(hand, "@period 44")).toEqual(["OK @period 40"]);
    expect(replies(hand, "@streams 9")).toEqual(["OK @streams 9"]);
    expect(replies(hand, "@streams 16")).toEqual(["ERR @streams 16"]);
  });

  it("greets with the input settings as P lines", () => {
    const hand = new DemoHand();
    hand.hello();
    const l = new Lines();
    const lines = run(hand, 0.02).flatMap((f) => (f.type === "M" ? l.push(f.text) : []));
    const names = lines.filter((x) => x.startsWith("P ")).map((x) => x.split(" ")[1]);
    expect(names).toEqual(["in_voice", "voice_threshold", "in_hall", "hall_open", "hall_closed", "hall_gamma", "hall_dead",
      "hall_tau", "in_emg", "emg_clench", "emg_relax", "emg_hold", "emg_refractory", "emg_env_tau", "grip", "grip_max"]);
    expect(lines).toContain("P hall_open 1.5 mT");
  });

  it("takes set within the firmware's ranges", () => {
    const hand = new DemoHand();
    expect(replies(hand, "set voice_threshold 0.55")).toEqual(["P voice_threshold 0.55 ", "OK set"]);
    expect(replies(hand, "set hall_open 400")).toEqual(["ERR set hall_open: 400 mT is outside 0..300"]);
    expect(replies(hand, "set nothing 1")).toEqual(["ERR set: unknown name (get lists them)"]);
    expect(replies(hand, "get emg_hold")).toEqual(["P emg_hold 30 ms", "OK get"]);
  });

  it("detects clenches with its EMG lines, none while not calibrated", () => {
    const hand = new DemoHand();
    const clenches = (seconds: number) => {
      const l = new Lines();
      return run(hand, seconds).flatMap((f) => (f.type === "M" ? l.push(f.text) : [])).filter((x) => x.startsWith("# emg: clench")).length;
    };
    expect(replies(hand, "emg on")).toEqual(["OK emg on"]);
    expect(clenches(12)).toBeGreaterThan(0);
    expect(replies(hand, "emg")[0]).toMatch(/^# emg on: level \d+, relax 2000, clench 2300 counts \(pin 38\)$/);
    replies(hand, "set emg_clench 0");
    expect(replies(hand, "emg")[0]).toMatch(/^# emg on: level \d+, not calibrated \(pin 38\)$/);
    expect(clenches(12)).toBe(0);
    expect(replies(hand, "emg off")).toEqual(["OK emg off"]);
    expect(replies(hand, "emg on")).toEqual(["OK emg on (not calibrated: set emg_relax and emg_clench)"]);
    const t = run(hand, 1).flatMap((f) => (f.type === "T" ? [f.t] : []));
    expect(t.at(-1)!.emgThr).toBe(0); // as the firmware: 0 while not calibrated
  });

  it("refuses to save while a servo is under its control", () => {
    const hand = new DemoHand();
    expect(replies(hand, "save")).toEqual(["ERR save: free all servos first (writing flash pauses everything)"]);
    expect(replies(hand, "free")).toEqual(["OK free"]);
    expect(replies(hand, "save")).toEqual(["OK save"]);
  });
});
