// The streamed charts keep no old readings across a pause: after more than a second without a
// packet (the view was closed, the link dropped) they start afresh.
import { afterEach, expect, test, vi } from "vitest";
import { clenches, emg, emgRecent, field, markClench, pushEmg, pushField } from "../src/buffers";

afterEach(() => vi.restoreAllMocks());

function at(ms: number) {
  vi.spyOn(performance, "now").mockReturnValue(ms);
}

test("a pause clears the field chart; packets close together don't", () => {
  field.clear();
  at(1000);
  pushField(0, new Array(15).fill(1));
  at(1050);
  pushField(5, new Array(15).fill(2));
  expect(field.total).toBe(10);
  at(1050 + 1500); // the view was closed for 1.5 s
  pushField(80, new Array(15).fill(3));
  expect(field.total).toBe(5);
});

test("a pause clears the EMG chart and its clench marks", () => {
  emg.clear();
  clenches.length = 0;
  at(0);
  pushEmg(0, 10, 30, new Array(20).fill(400));
  markClench();
  expect(clenches.length).toBe(1);
  at(40);
  pushEmg(20, 10, 30, new Array(20).fill(400));
  expect(emg.total).toBe(40);
  at(5000);
  pushEmg(140, 10, 30, new Array(20).fill(400));
  expect(emg.total).toBe(20);
  expect(clenches.length).toBe(0);
});

test("the EMG's last second, for Set relaxed (mean) and Set clenched (max)", () => {
  emg.clear();
  at(0);
  expect(emgRecent()).toBeNull();
  for (let n = 0; n < 50; n++) pushEmg((n * 20) & 255, n < 25 ? 1800 : 2600, 2300, new Array(20).fill(1800)); // 2 s
  const [mean, max] = emgRecent()!;
  expect(max).toBe(2600);
  expect(mean).toBeGreaterThan(2500); // the last second is the second half, 2600 (its first packet ramps up)
  expect(mean).toBeLessThanOrEqual(2600);
});
