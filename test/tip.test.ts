// The twin's fingertip colour: grey; on a contact three red flashes (200 ms on, 200 ms off), then red
// while the finger grips.
import { describe, expect, it } from "vitest";
import { tipRed, tipRgb } from "../src/twin/servos";

describe("fingertip colour", () => {
  it("is grey while not gripping", () => {
    expect(tipRed(-1)).toBe(false);
  });
  it("flashes red three times after a contact", () => {
    const red = [0, 100, 250, 450, 650, 850, 1050].map(tipRed);
    expect(red).toEqual([true, true, false, true, false, true, false]);
  });
  it("then stays red while gripping", () => {
    for (const ms of [1200, 2000, 60000]) expect(tipRed(ms)).toBe(true);
  });
  it("is one of two colours", () => {
    expect(tipRgb(-1)).not.toEqual(tipRgb(0));
    expect(tipRgb(0)).toEqual(tipRgb(5000));
  });
});
