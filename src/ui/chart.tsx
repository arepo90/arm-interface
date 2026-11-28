// Canvas charts of the fast streams (no chart library): a value axis, series drawn from a Stream
// one packet behind (so they scroll smoothly), and thresholds dragged by a pill on the left edge.
import { useRef, useState } from "react";
import type { Ring, Stream } from "../buffers";
import { theme, useCanvas } from "./kit";

export interface Scale {
  lo: number;
  hi: number;
  top: number; // px of hi
  bottom: number; // px of lo
}

export const yOf = (s: Scale, v: number) => s.bottom - ((v - s.lo) / (s.hi - s.lo || 1)) * (s.bottom - s.top);
export const vOf = (s: Scale, y: number) => s.lo + ((s.bottom - y) / (s.bottom - s.top || 1)) * (s.hi - s.lo);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

// A "nice" step for about n grid lines over the range.
export function niceStep(range: number, n = 4): number {
  const raw = range / n;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

// Horizontal grid lines with their values at the left edge, recessive.
export function grid(g: CanvasRenderingContext2D, s: Scale, x0: number, x1: number, digits = 0) {
  const c = theme();
  const step = niceStep(s.hi - s.lo);
  g.font = "10.5px system-ui, sans-serif";
  g.textBaseline = "bottom";
  g.fillStyle = c.faint;
  g.strokeStyle = c.line;
  g.lineWidth = 1;
  for (let v = Math.ceil(s.lo / step) * step; v <= s.hi; v += step) {
    const y = Math.round(yOf(s, v)) + 0.5;
    if (y < 14) continue; // no room for its label
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x1, y);
    g.stroke();
    g.fillText(v.toFixed(step < 1 ? Math.max(digits, 1) : digits), x0 + 2, y - 2);
  }
}

// The newest rows of column col over the last `span` readings: [min, max], ignoring gaps.
export function rangeOf(s: Ring, col: number, span: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < Math.min(s.count, span); k++) {
    const v = s.data[s.at(k) + col];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return lo <= hi ? [lo, hi] : [0, 0];
}

// Column col of the stream: `span` readings across x0..x1, the newest at x1 less `lag` readings.
// Dense data is drawn as each pixel column's min..max, so nothing is skipped.
export function plot(g: CanvasRenderingContext2D, s: Stream, col: number, span: number, x0: number, x1: number, y: (v: number) => number, lag: number) {
  const px = (x1 - x0) / span;
  const at = (k: number) => s.data[s.at(k) + col];
  g.beginPath();
  let pen = false;
  if (px >= 1) {
    for (let k = Math.min(s.count, Math.ceil(span + lag) + 1) - 1; k >= 0; k--) {
      const v = at(k);
      if (Number.isNaN(v)) {
        pen = false;
        continue;
      }
      const x = x1 - (k - lag) * px;
      if (pen) g.lineTo(x, y(v));
      else g.moveTo(x, y(v));
      pen = true;
    }
  } else {
    for (let c = Math.floor(x0); c < x1; c++) {
      const ka = Math.max(0, Math.floor((x1 - c - 1) / px + lag));
      const kb = Math.min(s.count - 1, Math.ceil((x1 - c) / px + lag));
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = ka; k <= kb; k++) {
        const v = at(k);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (lo > hi) {
        pen = false;
        continue;
      }
      if (pen) g.lineTo(c, y(hi));
      else g.moveTo(c, y(hi));
      g.lineTo(c, y(lo));
      pen = true;
    }
  }
  g.stroke();
}

// A range that follows the data without jumping: grows at once, shrinks slowly.
export class Ease {
  lo: number | null = null;
  hi: number | null = null;

  to(lo: number, hi: number): [number, number] {
    this.lo = this.lo === null || lo < this.lo ? lo : this.lo + (lo - this.lo) * 0.03;
    this.hi = this.hi === null || hi > this.hi ? hi : this.hi + (hi - this.hi) * 0.03;
    return [this.lo, this.hi];
  }
}

export interface Line {
  key: string;
  label: string;
  value: number | undefined; // the setting now (undefined: not known yet)
  min: number;
  max: number;
  digits: number;
  commit: (v: number) => void;
}

interface Drag {
  key: string;
  v: number;
  from: number; // the value and the pointer's y when the drag started: the line moves with the
  y: number; //    finger from where it was, it doesn't jump to it
  scale: Scale;
}

// A chart: draw() paints it and returns its scale; each line is a dashed threshold at its value
// with a pill to drag it (or arrow keys); release commits. A committed value shows until the
// setting changes (its P line), or for 4 s.
export function LiveChart({ height, draw, lines = [], label }: {
  height: number;
  draw: (g: CanvasRenderingContext2D, w: number, h: number, frozen: Scale | null) => Scale;
  lines?: Line[];
  label: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const handles = useRef<Record<string, HTMLButtonElement | null>>({});
  const scale = useRef<Scale | null>(null);
  const drag = useRef<Drag | null>(null);
  const pending = useRef<Record<string, { v: number; base: number | undefined; at: number }>>({});
  const keyTimer = useRef(0);
  const [dragging, setDragging] = useState<string | null>(null);
  const linesRef = useRef(lines);
  linesRef.current = lines;

  const shown = (l: Line): number | undefined => {
    if (drag.current?.key === l.key) return drag.current.v;
    const p = pending.current[l.key];
    if (p && p.base === l.value && performance.now() - p.at < 4000) return p.v;
    return l.value;
  };

  useCanvas(canvas, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const s = draw(g, w, h, drag.current?.scale ?? null);
    scale.current = s;
    const c = theme();
    for (const l of linesRef.current) {
      const v = shown(l);
      const el = handles.current[l.key];
      if (v === undefined) {
        if (el) el.style.visibility = "hidden";
        continue;
      }
      const y = clamp(yOf(s, v), 0, h);
      g.strokeStyle = c.accent;
      g.lineWidth = 1.5;
      g.setLineDash([5, 4]);
      g.beginPath();
      g.moveTo(0, Math.round(y) + 0.5);
      g.lineTo(w, Math.round(y) + 0.5);
      g.stroke();
      g.setLineDash([]);
      if (el) {
        el.style.visibility = "visible";
        el.style.transform = `translateY(${y.toFixed(1)}px)`;
        const text = `${l.label} ${v.toFixed(l.digits)}`;
        const span = el.firstElementChild as HTMLElement;
        if (span.textContent !== text) span.textContent = text;
        el.classList.toggle("pending", !!pending.current[l.key] && shown(l) !== l.value);
      }
    }
  });

  const valueAt = (l: Line, clientY: number, d: Drag) => clamp(vOf(d.scale, yOf(d.scale, d.from) + clientY - d.y), l.min, l.max);

  const finish = (l: Line, v: number) => {
    pending.current[l.key] = { v, base: l.value, at: performance.now() };
    l.commit(Number(v.toFixed(l.digits)));
  };

  return (
    <div className="chart" style={{ height }}>
      <canvas ref={canvas} style={{ height }} role="img" aria-label={label} />
      {lines.map((l) => (
        <button
          key={l.key}
          ref={(e) => { handles.current[l.key] = e; }}
          className={`handle${dragging === l.key ? " dragging" : ""}`}
          aria-label={`${l.label} threshold: drag, or arrow keys`}
          onPointerDown={(e) => {
            if (!scale.current || shown(l) === undefined) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const v = shown(l)!;
            drag.current = { key: l.key, v, from: v, y: e.clientY, scale: { ...scale.current } };
            setDragging(l.key);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (d?.key === l.key) d.v = valueAt(l, e.clientY, d);
          }}
          onPointerUp={() => {
            const d = drag.current;
            if (d?.key !== l.key) return;
            drag.current = null;
            setDragging(null);
            if (d.v !== d.from) finish(l, d.v); // a tap sends nothing
          }}
          onPointerCancel={() => {
            drag.current = null;
            setDragging(null);
          }}
          onKeyDown={(e) => {
            const v = shown(l);
            if (v === undefined || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            const step = 10 ** -l.digits * (e.shiftKey ? 10 : 1);
            const next = clamp(v + (e.key === "ArrowUp" ? step : -step), l.min, l.max);
            pending.current[l.key] = { v: next, base: l.value, at: performance.now() };
            clearTimeout(keyTimer.current);
            keyTimer.current = window.setTimeout(() => finish(l, next), 600);
          }}
        >
          <span />
        </button>
      ))}
    </div>
  );
}
