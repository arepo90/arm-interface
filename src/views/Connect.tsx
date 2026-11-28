// Reaching the hand: Bluetooth (the phone), the laptop's bridge, or the demo; and, once connected,
// the link's details (the ESP32's status from its 'E' frames).
import { useState } from "react";
import { connect, disconnect } from "../conn";
import { useApp } from "../store";
import { KIND_LABEL, bleSupported, bridgeUrl } from "../transport";
import { Icon } from "../ui/icons";
import { Sheet, fmt } from "../ui/kit";

const secure = typeof window !== "undefined" && window.isSecureContext;

export function ConnectOptions() {
  const [url, setUrl] = useState(() => bridgeUrl());
  const ble = bleSupported() && secure;
  return (
    <div className="connect-options">
      <button className="option" disabled={!ble} onClick={() => connect("ble", { pick: true })}>
        <span className="ic"><Icon name="ble" /></span>
        <span>
          <b>Bluetooth</b>
          {ble ? "The display board, “Brazo”. Chrome on Android." : secure ? "This browser has no Web Bluetooth: use Chrome on Android, or the bridge." : "Needs https (or localhost)."}
        </span>
      </button>
      <div className="option" role="group" aria-label="Laptop bridge">
        <span className="ic"><Icon name="bridge" /></span>
        <span style={{ flex: 1, minWidth: 0 }}>
          <b>Laptop bridge</b>
          <div className="field" style={{ marginTop: 6 }}>
            <input className="input" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Bridge address" spellCheck={false} />
            <button className="btn small soft" onClick={() => connect("bridge", { url: bridgeUrl(url.trim()) })}>Connect</button>
          </div>
        </span>
      </div>
      <button className="option" onClick={() => connect("demo")}>
        <span className="ic"><Icon name="demo" /></span>
        <span>
          <b>Demo</b>
          A simulated hand in the browser: try everything, nothing moves.
        </span>
      </button>
    </div>
  );
}

const dur = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

function Details() {
  const kind = useApp((s) => s.kind)!;
  const link = useApp((s) => s.link);
  const esp = useApp((s) => s.esp);
  const skipped = useApp((s) => s.skipped);
  const t = useApp((s) => s.t);
  return (
    <>
      <dl className="kv">
        <div><dt>Link</dt><dd>{KIND_LABEL[kind]} · {link.state}</dd></div>
        {link.name && <div><dt>Device</dt><dd>{link.name}</dd></div>}
        {link.detail && <div><dt>Detail</dt><dd>{link.detail}</dd></div>}
        <div><dt>Teensy uptime</dt><dd>{t ? dur(t.ms) : "--"}</dd></div>
        <div><dt>Resync skips</dt><dd>{skipped} <span className="unit">bytes</span></dd></div>
      </dl>
      <div className="section-label">Display ESP32</div>
      {esp ? (
        <dl className="kv">
          <div><dt>Teensy alive</dt><dd className={esp.teensy ? "ok-text" : "danger-text"}>{esp.teensy ? "yes" : "no poll for 2 s"}</dd></div>
          <div><dt>Queued</dt><dd>{esp.queued} <span className="unit">lines</span></dd></div>
          <div><dt>Bad I2C packets</dt><dd>{esp.bad}</dd></div>
          <div><dt>MTU</dt><dd>{esp.mtu}</dd></div>
          <div><dt>E-ink frames</dt><dd>{esp.frames}</dd></div>
          <div><dt>Uptime</dt><dd>{dur(esp.ms)}</dd></div>
        </dl>
      ) : (
        <p className="note" style={{ marginBottom: 16 }}>No status from the ESP32 yet (it sends one every second).</p>
      )}
      <div className="row2">
        <button className="btn" onClick={() => disconnect(true)}>Disconnect</button>
        <button className="btn soft" onClick={() => connect(kind, { pick: false })}>Reconnect</button>
      </div>
      <p className="note small" style={{ marginTop: 12 }}>
        Battery {fmt(t?.battery)} % · CPU load {fmt(t?.load)} %
      </p>
    </>
  );
}

export function ConnectSheet({ onClose }: { onClose: () => void }) {
  const kind = useApp((s) => s.kind);
  const state = useApp((s) => s.link.state);
  const detail = useApp((s) => s.link.detail);
  return (
    <Sheet title={kind ? "Connection" : "Connect to the hand"} onClose={onClose}>
      {kind ? <Details /> : (
        <>
          {state === "closed" && detail && <p className="note danger-text" style={{ marginBottom: 12 }}>{detail}</p>}
          <ConnectOptions />
        </>
      )}
    </Sheet>
  );
}
