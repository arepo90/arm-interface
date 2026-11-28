// Voice: the spectrogram the network hears, its 20 class probabilities against the threshold
// (drag it), the wake window, the mic level against the noise floor, the words heard.
import { useEffect, useRef, useState } from "react";
import { spectro } from "../buffers";
import { F_BANDS, IN_VOICE, WORDS } from "../link";
import { useApp } from "../store";
import { Switch, Reply, ago, fmt, useCanvas, useCommand, useLive } from "../ui/kit";
import { SaveCard } from "./Inputs";

// matplotlib's magma at 9 points, interpolated into a 256-entry table: perceptually even, dark is quiet.
const MAGMA = ["000004", "1c1044", "4f127b", "812581", "b5367a", "e55064", "fb8761", "fec287", "fcfdbf"];
const LUT = (() => {
  const rgb = MAGMA.map((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)));
  const out = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const f = (i / 255) * (rgb.length - 1);
    const k = Math.min(Math.floor(f), rgb.length - 2);
    const u = f - k;
    for (let c = 0; c < 3; c++) out[i * 4 + c] = rgb[k][c] + (rgb[k + 1][c] - rgb[k][c]) * u;
    out[i * 4 + 3] = 255;
  }
  return out;
})();

const FRAMES = 250; // 5 s of 20 ms frames
// Where 300 Hz, 1 kHz and 3 kHz sit among the 40 mel bands (60 Hz..7 kHz).
const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
const BAND_MARKS = [300, 1000, 3000].map((f) => [f, (mel(f) - mel(60)) / (mel(7000) - mel(60))] as const);

function Spectrogram() {
  const ref = useRef<HTMLCanvasElement>(null);
  const buf = useRef<{ c: HTMLCanvasElement; img: ImageData } | null>(null);
  const range = useRef(-20);
  useCanvas(ref, (g, w, h) => {
    if (!buf.current) {
      const c = document.createElement("canvas");
      c.width = FRAMES + 4;
      c.height = F_BANDS;
      buf.current = { c, img: new ImageData(FRAMES + 4, F_BANDS) };
    }
    const { c, img } = buf.current;
    const cols = FRAMES + 4;
    // The loudest band of the window sets the top of the scale (easing down, -30 dB at least), 55 dB below is black.
    let top = -Infinity;
    for (let k = 0; k < Math.min(spectro.count, FRAMES); k++) {
      const o = spectro.at(k);
      for (let b = 0; b < F_BANDS; b++) top = Math.max(top, spectro.data[o + b]);
    }
    if (Number.isFinite(top)) range.current = top > range.current ? top : range.current + (top - range.current) * 0.02;
    const hi = Math.max(range.current, -30);
    const lo = hi - 55;
    const d = img.data;
    for (let x = 0; x < cols; x++) {
      const k = cols - 1 - x; // age
      const o = k < spectro.count ? spectro.at(k) : -1;
      for (let b = 0; b < F_BANDS; b++) {
        const v = o < 0 ? NaN : spectro.data[o + b];
        const i = Number.isNaN(v) ? 0 : Math.min(255, Math.max(0, ((v - lo) / (hi - lo)) * 255)) | 0;
        const p = ((F_BANDS - 1 - b) * cols + x) * 4;
        d[p] = LUT[i * 4];
        d[p + 1] = LUT[i * 4 + 1];
        d[p + 2] = LUT[i * 4 + 2];
        d[p + 3] = 255;
      }
    }
    c.getContext("2d")!.putImageData(img, 0, 0);
    const px = w / FRAMES;
    const lag = spectro.lag();
    g.imageSmoothingEnabled = true;
    g.drawImage(c, 0, 0, cols, F_BANDS, w - (cols - lag) * px, 0, cols * px, h);
    g.font = "600 10px system-ui, sans-serif";
    g.textBaseline = "middle";
    g.fillStyle = "rgba(255,255,255,0.55)";
    for (const [f, y] of BAND_MARKS) g.fillText(f < 1000 ? `${f} Hz` : `${f / 1000} kHz`, 6, h - y * h);
    g.fillText("7 kHz", 6, 8);
  });
  return <canvas ref={ref} className="spectro" style={{ width: "100%", display: "block" }} role="img" aria-label="Spectrogram, last 5 s" />;
}

function Probabilities({ run, threshold }: { run: (line: string) => void; threshold: number | undefined }) {
  const v = useApp((s) => s.v);
  const live = useLive();
  const col = useRef<HTMLDivElement>(null);
  const start = useRef({ x: 0, v: 0 }); // the drag moves the threshold from where it was, no jump
  const [drag, setDrag] = useState<number | null>(null);
  const [pending, setPending] = useState<{ v: number; base: number | undefined } | null>(null);
  useEffect(() => {
    if (pending && threshold !== pending.base) setPending(null);
  }, [threshold, pending]);
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setPending(null), 4000);
    return () => clearTimeout(t);
  }, [pending]);
  const shown = drag ?? pending?.v ?? threshold;
  const at = (x: number) => {
    const r = col.current!.getBoundingClientRect();
    return Math.round(Math.min(Math.max(start.current.v + (x - start.current.x) / r.width, 0.3), 0.95) * 100) / 100;
  };
  const commit = (t: number) => {
    setPending({ v: t, base: threshold });
    run(`set voice_threshold ${t.toFixed(2)}`);
  };
  const best = v ? v.probs.indexOf(Math.max(...v.probs)) : -1;
  return (
    <div className="probs" aria-label="Class probabilities">
      {WORDS.map((w, i) => {
        const p = v?.probs[i] ?? 0;
        const hit = shown !== undefined && p >= shown && i > 1;
        return (
          <div className={`prob${hit ? " hit" : ""}`} key={w}>
            <span className={`w${i > 1 ? " cmd" : ""}`}>{w}</span>
            <span className="pb"><i style={{ width: `${p * 100}%`, opacity: i === best || hit ? 1 : 0.75 }} /></span>
            <span className="pv">{v ? Math.round(p * 100) : "--"}</span>
          </div>
        );
      })}
      <div className="thr-col" ref={col} style={{ left: 82, right: 42 }}>
        {shown !== undefined && (
          <>
            <i className="thr-line" style={{ left: `${shown * 100}%` }} />
            <button
              className={`thr-handle${drag !== null ? " dragging" : ""}`}
              style={{ left: `${shown * 100}%` }}
              disabled={!live}
              aria-label="Detection threshold: drag, or arrow keys"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                start.current = { x: e.clientX, v: shown };
                setDrag(shown);
              }}
              onPointerMove={(e) => drag !== null && setDrag(at(e.clientX))}
              onPointerUp={() => {
                if (drag === null) return;
                if (drag !== start.current.v) commit(drag); // a tap sends nothing
                setDrag(null);
              }}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                commit(Math.min(Math.max(shown + (e.key === "ArrowRight" ? 0.01 : -0.01), 0.3), 0.95));
              }}
            >
              <span>threshold {shown.toFixed(2)}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

const DB_LO = -90;
const DB_HI = -10;
const dbPct = (db: number) => `${(Math.min(Math.max((db - DB_LO) / (DB_HI - DB_LO), 0), 1) * 100).toFixed(1)}%`;

function Level() {
  const v = useApp((s) => s.v);
  return (
    <section className="card">
      <div className="card-head"><h2>Microphone</h2><span className="grow" /><span className="num big">{fmt(v?.level)}<span className="unit">dBFS</span></span></div>
      <div className="meter" aria-hidden="true">
        <i className="lv" style={{ width: v ? dbPct(v.level) : 0 }} />
        {v && <i className="nf" style={{ left: dbPct(v.noise) }} />}
        {v && <i className="gate" style={{ left: dbPct(v.noise + 10) }} />}
        {v && <i className="pk" style={{ left: dbPct(v.peak) }} />}
      </div>
      <div className="meter-scale"><span>{DB_LO}</span><span>−50</span><span>{DB_HI} dBFS</span></div>
      <div className="legend">
        <span><i className="tick" style={{ color: "var(--muted)" }} />noise floor <b className="num">{fmt(v?.noise)}</b></span>
        <span><i className="tick dotted" />+10 dB: a word must peak above it</span>
        <span><i className="tick" style={{ color: "var(--fg)" }} />peak, last 1 s <b className="num">{fmt(v?.peak)}</b></span>
      </div>
    </section>
  );
}

function Wake() {
  const v = useApp((s) => s.v);
  const runs = v?.awake ?? 0;
  const left = runs * 0.16;
  const r = 17;
  const len = 2 * Math.PI * r;
  return (
    <div className="wake">
      <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r={r} fill="none" strokeWidth="4" className="ring-bg" />
        <circle cx="22" cy="22" r={r} fill="none" strokeWidth="4" className="ring-fg" strokeLinecap="round"
          strokeDasharray={len} strokeDashoffset={len * (1 - Math.min(runs / 19, 1))} transform="rotate(-90 22 22)" />
      </svg>
      <div>
        <div style={{ fontWeight: 650 }}>{runs ? <>Listening <span className="num">{left.toFixed(1)} s</span></> : "Asleep"}</div>
        <div className="note small">{runs ? "a command word now acts" : "say “computer” to wake it; “stop” always acts"}</div>
      </div>
    </div>
  );
}

function Heard() {
  const heard = useApp((s) => s.heard);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <section className="card">
      <div className="card-head"><h2>Heard</h2></div>
      {heard.length ? (
        <div className="heard">
          {heard.slice(0, 12).map((h, i) => <span className="word" key={`${h.at}-${i}`}>{h.word}<small>{ago(h.at)}</small></span>)}
        </div>
      ) : <p className="note">No command word yet.</p>}
    </section>
  );
}

export function Voice() {
  const on = useApp((s) => !!s.t && (s.t.inputs & IN_VOICE) !== 0);
  const known = useApp((s) => !!s.t);
  const live = useLive();
  const vThr = useApp((s) => s.v?.threshold);
  const sThr = useApp((s) => s.settings.voice_threshold);
  const stale = useApp((s) => s.stale);
  const cmd = useCommand();
  return (
    <div className="cols two">
      <div className="stack">
        <section className={`card${stale ? " stale" : ""}`}>
          <div className="status-row">
            <Switch label="Voice" on={on} disabled={!live || !known} onChange={(v) => cmd.run(`voice ${v ? "on" : "off"}`)} />
            <span className="grow" />
            <Wake />
          </div>
          <Reply cmd={cmd} />
          {!on && known && <p className="note small">Off: it still listens and reports, it doesn't act.</p>}
        </section>
        <section className="card">
          <div className="card-head"><h2>Spectrogram</h2><span className="grow" /><span className="label">what the network hears</span></div>
          <Spectrogram />
          <div className="axis-row"><span>−5 s</span><span>40 log-mel bands, 20 ms frames</span><span>now</span></div>
        </section>
        <Level />
      </div>
      <div className="stack">
        <section className="card">
          <div className="card-head"><h2>Words</h2><span className="grow" /><span className="label">probability, %</span></div>
          <Probabilities run={cmd.run} threshold={vThr ?? sThr} />
          <p className="note small" style={{ marginTop: 10 }}>A word counts when the mean of two runs passes the threshold. Drag it.</p>
        </section>
        <Heard />
        <SaveCard />
      </div>
    </div>
  );
}

