// The streamed charts keep no old readings across a pause: after more than a second without a
// packet (the view was closed, the link dropped) they start afresh.
import { afterEach, expect, test, vi } from "vitest";
import { clenches, emg, field, markClench, pushEmg, pushField } from "../src/buffers";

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
