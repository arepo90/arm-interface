// The hand: its state as one word and the twin, the actions, a bar per finger, the grip. On a phone
// the twin and the actions fill the first screen together.
import { Component, type CSSProperties, type ReactNode, Suspense, lazy, useEffect, useRef, useState } from "react";
import { ACTIONS, DO_CHECK_HAND, DO_CLOSING, DO_GRIPPING, DO_HOMING, DO_MOTORS_OFF, DO_NO_POWER, DO_OPENING } from "../link";
import { useApp } from "../store";
import { type HandConfig, fingersOf, useConfig } from "../twin/config";
import { servoFrame, tipRgb } from "../twin/servos";
import { Sketch } from "../twin/Sketch";
import { Icon } from "../ui/icons";
import { Reply, cap, fmt, useAsk, useCommand, useLive, useRaf } from "../ui/kit";
import { ConnectOptions } from "./Connect";
import { send } from "../conn";

const Twin = lazy(() => import("../twin/Twin"));

// WebGL here? Checked once; the 2D sketch otherwise.
let webgl: boolean | null = null;
function hasWebGL(): boolean {
  if (webgl === null) {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl2") ?? c.getContext("webgl");
      webgl = !!gl;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webgl = false;
    }
  }
  return webgl;
}

// The twin failing (a lost context, a bad model file) falls back to the sketch, never a blank page.
class TwinBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: Error) {
    console.warn(`3D view: ${e.message}; showing the sketch`);
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const ACTIVE = [DO_HOMING, DO_CLOSING, DO_OPENING, DO_GRIPPING];
const WARN = [DO_CHECK_HAND, DO_NO_POWER];

function Hero({ config }: { config: HandConfig }) {
  const live = useLive();
  const t = useApp((s) => s.t);
  const stale = useApp((s) => s.stale);
  const word = !live ? "OFFLINE" : t ? ACTIONS[t.action] : "WAITING";
  const cls = !live || !t ? "off" : ACTIVE.includes(t.action) ? "active" : WARN.includes(t.action) ? "warn" : t.action === DO_MOTORS_OFF ? "off" : "";
  const sketch = <Sketch config={config} />;
  return (
    <section className={`card hero${stale ? " stale" : ""}`} aria-label="The hand">
      <div className="hero-top">
        <div className={`state-word live ${cls}`} key={word} role="status">{word}</div>
        {live && stale && <span className="nodata">no data</span>}
      </div>
      {hasWebGL() ? (
        <TwinBoundary fallback={sketch}>
          <Suspense fallback={<div className="twin" />}>
            <Twin config={config} />
          </Suspense>
        </TwinBoundary>
      ) : sketch}
    </section>
  );
}

// For the twin (solid, ghost, red tips) and the bars below (fill, target tick, tip dot).
function Legend() {
  return (
    <div className="hand-legend" aria-label="Legend">
      <span><i />measured</span>
      <span><i className="ghost" />target</span>
      <span><i className="contact" />contact</span>
    </div>
  );
}

function FingerBars({ config }: { config: HandConfig }) {
  const ids = [1, 2, 3];
  const fill = useRef<(HTMLElement | null)[]>([]);
  const target = useRef<(HTMLElement | null)[]>([]);
  const tip = useRef<(HTMLElement | null)[]>([]);
  const pct = useRef<(HTMLElement | null)[]>([]);
  const stale = useApp((s) => s.stale);
  useRaf(() => {
    ids.forEach((id, n) => {
      const s = servoFrame(config, id);
      const c = Math.min(Math.max(s.closure, 0), 1) * 100;
      const g = Math.min(Math.max(s.target, 0), 1) * 100;
      if (fill.current[n]) fill.current[n]!.style.width = `${c}%`;
      if (tip.current[n]) {
        tip.current[n]!.style.left = `${c}%`;
        const [r, gr, b] = tipRgb(s.contactMs);
        tip.current[n]!.style.background = `rgb(${r * 255 | 0},${gr * 255 | 0},${b * 255 | 0})`;
      }
      if (target.current[n]) {
        target.current[n]!.style.left = `${g}%`;
        target.current[n]!.style.opacity = Math.abs(s.gap) > 1.5 ? "0.9" : "0";
      }
      const text = s.homed ? `${Math.round(c)} %` : "--";
      if (pct.current[n] && pct.current[n]!.textContent !== text) pct.current[n]!.textContent = text;
    });
  });
  return (
    <section className={`card${stale ? " stale" : ""}`}>
      <div className="card-head"><h2>Fingers</h2><span className="grow" /><span className="label">of each closed limit</span></div>
      <div className="fingers live">
        {ids.map((id, n) => (
          <div className="finger-row" key={id}>
            <span className="name">M{id}<small>{cap(fingersOf(config, id))}</small></span>
            <span className="pct num" ref={(e) => { pct.current[n] = e; }}>--</span>
            <div className="bar">
              <i className="fill" ref={(e) => { fill.current[n] = e; }} />
              <i className="target" ref={(e) => { target.current[n] = e; }} />
              <i className="tip" ref={(e) => { tip.current[n] = e; }} />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function Grip() {
  const live = useLive();
  const grip = useApp((s) => s.t?.grip);
  const max = useApp((s) => s.t?.gripMax ?? 1.5);
  const [draft, setDraft] = useState<number | null>(null);
  const sent = useRef<number | null>(null); // pointerup and touchend may both come
  const cmd = useCommand();
  const v = draft ?? grip;
  const commit = () => {
    if (draft === null || draft === sent.current) return;
    sent.current = draft;
    if (draft !== grip) cmd.run(`grip ${draft.toFixed(2)}`);
    setTimeout(() => setDraft(null), 600);
  };
  const pct = v === undefined ? 0 : (v / (max || 1)) * 100;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Grip</h2>
        <span className="grow" />
        <span className="big num">{fmt(v, 2)}<span className="unit">N·m</span></span>
      </div>
      <input
        className="slider"
        type="range"
        aria-label="Grip"
        min={0}
        max={max}
        step={0.01}
        value={v ?? 0}
        disabled={!live || grip === undefined}
        style={{ "--p": `${pct}%` } as CSSProperties}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerDown={() => (sent.current = null)}
        onPointerUp={commit}
        onKeyUp={commit}
        onTouchEnd={commit}
      />
      <div className="axis-row"><span>0</span><span>grip_max {fmt(max, 2)} N·m (the elbow fully bent)</span></div>
      <Reply cmd={cmd} />
    </section>
  );
}

function Actions() {
  const live = useLive();
  const [sheet, ask] = useAsk();
  return (
    <section className="card actions" aria-label="Actions">
      <div className="main">
        <button className="btn primary" disabled={!live} onClick={() => send("grab")}>
          <Icon name="close" />Close
        </button>
        <button className="btn soft" disabled={!live} onClick={() => send("release")}>
          <Icon name="open" />Open
        </button>
      </div>
      <button className="btn danger stop" disabled={!live} onClick={() => send("stop")}>
        <Icon name="stop" />STOP
      </button>
      <div className="row2">
        <button
          className="btn"
          disabled={!live}
          onClick={() => ask({
            title: "Home all fingers?",
            text: <><p><b>Is the hand open and empty?</b></p><p>Each finger closes to its stop, one at a time, then opens again. Nothing may be in the hand or in the way.</p></>,
            command: "homeall",
            confirm: "Homeall",
          })}
        >
          <Icon name="home" />Homeall
        </button>
        <button
          className="btn"
          disabled={!live}
          onClick={() => ask({
            title: "Free the hand?",
            text: <><p>The motors' torque goes off: <b>the fingers relax</b> and let go of what they hold.</p><p>To control the hand again: <b>Homeall</b>; or, with the hand open, <b>Enable</b> (Motors) and then <b>zero</b> (Console).</p></>,
            command: "free",
            confirm: "Free",
          })}
        >
          <Icon name="power" />Free
        </button>
      </div>
      {sheet}
    </section>
  );
}

// Phones: one column; the twin takes what the actions leave of the screen. Wide screens: the twin
// on the left, the rest on the right.
export function Hand() {
  const config = useConfig();
  const live = useLive();
  // Connected (often from the buttons further down): back to the top, to the twin and the buttons.
  useEffect(() => {
    if (live) scrollTo(0, 0);
  }, [live]);
  return (
    <div className="hand-view">
      <div className={`hand-top${live ? " fit" : ""}`}>
        <Hero config={config} />
        {live ? <Actions /> : (
          <section className="card connect">
            <div className="glyph"><Icon name="hand" size={32} /></div>
            <h2>Not connected</h2>
            <p className="note">The hand works on its own; connect to watch it, tune its inputs and send commands.</p>
            <ConnectOptions />
          </section>
        )}
      </div>
      {live && (
        <>
          <Legend />
          <FingerBars config={config} />
          <Grip />
        </>
      )}
    </div>
  );
}
