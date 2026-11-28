// Small shared pieces: sheets, a confirmation, a switch, frame loops, canvases, theme colours.
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { send } from "../conn";
import { type LogLine, useApp } from "../store";
import { Icon } from "./icons";

// While a sheet is open the page behind it does not scroll (html.locked).
let sheetsOpen = 0;

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // where the pull started, how far down it is, and [time, dy] of its last 100 ms (for a flick)
  const drag = useRef<{ y: number; dy: number; trail: [number, number][] } | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [onClose]);
  useEffect(() => {
    if (sheetsOpen++ === 0) document.documentElement.classList.add("locked");
    return () => {
      if (--sheetsOpen === 0) document.documentElement.classList.remove("locked");
    };
  }, []);

  // Pulled down by its head (the grab handle and the title), the sheet follows the finger and the
  // scrim lightens; let go past 80 px or flicked down, it slides away and closes, else it springs back.
  const follow = (dy: number, ease: boolean) => {
    const s = box.current;
    const scrim = s?.parentElement;
    if (!s || !scrim) return;
    const t = ease ? "0.22s cubic-bezier(0.2, 0.8, 0.2, 1)" : "0s";
    s.style.transition = `transform ${t}`;
    s.style.transform = dy > 0 ? `translateY(${dy}px)` : "";
    scrim.style.transition = `background-color ${t}`;
    scrim.style.setProperty("--pull", Math.min(dy / s.offsetHeight, 1).toFixed(3));
  };
  const letGo = (close: boolean) => {
    drag.current = null;
    if (!close) return follow(0, true);
    follow((box.current?.offsetHeight ?? 400) + 24, true);
    setTimeout(onClose, 200);
  };
  return (
    <div className="scrim" onClick={onClose}>
      <div ref={box} className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div
          className="sheet-head"
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { y: e.clientY, dy: 0, trail: [[e.timeStamp, 0]] };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            d.dy = Math.max(0, e.clientY - d.y);
            d.trail.push([e.timeStamp, d.dy]);
            while (d.trail.length > 2 && e.timeStamp - d.trail[0][0] > 100) d.trail.shift();
            follow(d.dy, false);
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            if (!d) return;
            const [t0, dy0] = d.trail[0];
            const speed = (d.dy - dy0) / Math.max(e.timeStamp - t0, 1); // px/ms over the last 100 ms
            letGo(d.dy > 80 || (d.dy > 12 && speed > 0.4));
          }}
          onPointerCancel={() => drag.current && letGo(false)}
        >
          <div className="grabber" />
          <h2>{title}</h2>
        </div>
        {children}
      </div>
    </div>
  );
}

// A command behind a question: the sheet says what it does, the button sends it (or the lines
// of `command`, in order; run instead of send when the caller tracks the reply).
export interface Ask {
  title: string;
  text: ReactNode;
  command: string | string[];
  confirm: string;
  danger?: boolean;
  run?: (line: string) => void;
}

export function Confirm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const go = () => {
    for (const line of typeof ask.command === "string" ? [ask.command] : ask.command) (ask.run ?? send)(line);
    onClose();
  };
  return (
    <Sheet title={ask.title} onClose={onClose}>
      <div className="sheet-text">{ask.text}</div>
      <div className="row2">
        {/* Focus on Cancel: a held or repeated Enter must not confirm. */}
        <button className="btn" onClick={onClose} autoFocus>Cancel</button>
        <button className={`btn ${ask.danger ? "danger" : "primary"}`} onClick={go}>
          {ask.confirm}
        </button>
      </div>
    </Sheet>
  );
}

export function useAsk() {
  const [ask, setAsk] = useState<Ask | null>(null);
  return [ask ? <Confirm ask={ask} onClose={() => setAsk(null)} /> : null, setAsk] as const;
}

export function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button className="switch" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <i />
    </button>
  );
}

// True while the hand can take commands.
export function useLive() {
  return useApp((s) => s.link.state === "connected");
}

// Commands whose reply is shown in place: run(line) sends it; reply is the first OK or ERR line
// after it that names the same command ("OK set", "ERR set hall_open: ..."), null until then.
export function useCommand() {
  const [sent, setSent] = useState<{ id: number; word: string; at: number } | null>(null);
  const reply = useApp((s) => {
    if (!sent) return null;
    let i = s.log.length;
    while (i > 0 && s.log[i - 1].id > sent.id) i--;
    for (; i < s.log.length; i++) if (matches(s.log[i], sent.word)) return s.log[i];
    return null;
  });
  const run = (line: string) => setSent({ id: send(line), word: line.trim().split(/\s+/)[0], at: Date.now() });
  return { run, reply, sent };
}

const matches = (l: LogLine, word: string) => (l.kind === "ok" || l.kind === "err") && l.text.split(" ")[1]?.replace(/:$/, "") === word;

// The reply of a useCommand(), in place: waiting, OK (fading after a while) or ERR.
export function Reply({ cmd, idle }: { cmd: ReturnType<typeof useCommand>; idle?: ReactNode }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const { reply, sent } = cmd;
  const now = Date.now();
  if (reply && (reply.kind === "err" || now - reply.at < 8000)) {
    return (
      <div className={`reply ${reply.kind}`} role="status">
        <Icon name={reply.kind === "ok" ? "check" : "alert"} size={16} />
        {reply.text}
      </div>
    );
  }
  if (sent && !reply && now - sent.at < 6000) return <div className="reply wait" role="status">sent, waiting for the hand…</div>;
  if (sent && !reply) return <div className="reply" role="status">no reply yet (see Console)</div>;
  return idle ? <div className="reply">{idle}</div> : null;
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: string; icon?: string }[]; onChange: (v: T) => void; label: string;
}) {
  return (
    <div className="seg" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={18} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// fn every animation frame while mounted (the browser pauses it in a hidden tab).
export function useRaf(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      ref.current();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
}

// A canvas sized to its box (device pixels), drawn every frame in CSS pixels.
export function useCanvas(ref: RefObject<HTMLCanvasElement | null>, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  const size = useRef({ w: 0, h: 0 });
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ro = new ResizeObserver(() => {
      const r = c.getBoundingClientRect();
      const dpr = Math.min(devicePixelRatio || 1, 2);
      c.width = Math.round(r.width * dpr);
      c.height = Math.round(r.height * dpr);
      c.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
      size.current = { w: r.width, h: r.height };
    });
    ro.observe(c);
    return () => ro.disconnect();
  }, [ref]);
  useRaf(() => {
    const g = ref.current?.getContext("2d");
    const { w, h } = size.current;
    if (g && w && h) draw(g, w, h);
  });
}

// An element's width in CSS pixels, kept up to date.
export function useWidth(ref: RefObject<Element | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const e = ref.current;
    if (!e) return;
    const ro = new ResizeObserver(() => setW(e.getBoundingClientRect().width));
    ro.observe(e);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

// The theme's colours for canvases (CSS custom properties), read again when the scheme changes.
let colors: Record<string, string> | null = null;
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => (colors = null));
export function theme(): Record<string, string> {
  if (!colors) {
    const s = getComputedStyle(document.documentElement);
    colors = {};
    for (const k of ["fg", "muted", "faint", "line", "surface", "surface-3", "accent", "ok", "warn", "danger", "x", "y", "z", "raw", "env"]) colors[k] = s.getPropertyValue(`--${k}`).trim();
  }
  return colors;
}

export function ago(at: number, now = Date.now()): string {
  if (!at) return "earlier";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const fmt = (v: number | undefined | null, digits = 0) => (v === undefined || v === null || !Number.isFinite(v) ? "--" : v.toFixed(digits));
