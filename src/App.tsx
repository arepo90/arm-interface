// The shell: a top bar (connection, battery), the views, a tab bar (a side rail on wide screens)
// and the connection sheet.
import { ConnectSheet } from "./views/Connect";
import { Console } from "./views/Console";
import { Hand } from "./views/Hand";
import { Inputs } from "./views/Inputs";
import { Motors } from "./views/Motors";
import { show, useApp, type ViewName } from "./store";
import { KIND_LABEL } from "./transport";
import { Battery, Icon } from "./ui/icons";

const TABS: { view: ViewName; label: string; icon: string }[] = [
  { view: "hand", label: "Hand", icon: "hand" },
  { view: "motors", label: "Motors", icon: "motors" },
  { view: "voice", label: "Inputs", icon: "inputs" },
  { view: "console", label: "Console", icon: "console" },
];

const isInput = (v: ViewName) => v === "voice" || v === "elbow" || v === "emg";
const tabOf = (v: ViewName): ViewName => (isInput(v) ? "voice" : v);

function LinkChip() {
  const kind = useApp((s) => s.kind);
  const link = useApp((s) => s.link);
  const stale = useApp((s) => s.stale);
  const { state } = link;
  const dot = state === "connected" ? (stale ? "busy" : "ok") : state === "closed" ? "" : "busy";
  const text =
    state === "closed" ? "Connect"
    : state === "connected" ? (stale ? "No data" : kind ? KIND_LABEL[kind] : "Connected")
    : state === "waiting" ? "Waiting"
    : state === "reconnecting" ? "Reconnecting"
    : "Connecting";
  return (
    <button className="chip" onClick={() => useApp.setState({ sheet: "connect" })} aria-label={`Connection: ${text}`}>
      <i className={`dot ${dot}`} />
      {kind && state !== "closed" && <Icon name={kind} size={16} />}
      {text}
    </button>
  );
}

function BatteryChip() {
  const pct = useApp((s) => s.t?.battery ?? null);
  const stale = useApp((s) => s.stale);
  if (pct === null) return null;
  return (
    <span className={`battery num${pct < 20 ? " low" : ""}${stale ? " live stale" : ""}`} aria-label={`Battery ${pct} %`}>
      <Battery pct={pct} />
      {pct}%
    </span>
  );
}

export function App() {
  const view = useApp((s) => s.view);
  const inputView = useApp((s) => s.inputView);
  const sheet = useApp((s) => s.sheet);
  const update = useApp((s) => s.update);
  const title = TABS.find((t) => t.view === tabOf(view))!.label;
  return (
    <>
      <header className="topbar">
        <div className="brand">
          <span className="mark"><Icon name="hand" size={18} /></span>
          Brazo
        </div>
        <div className="title wide-only">{title}</div>
        <span className="spacer" />
        <BatteryChip />
        <LinkChip />
      </header>
      <main className="shell">
        <div className="view" key={isInput(view) ? "inputs" : view}>
          {view === "hand" ? <Hand /> : view === "motors" ? <Motors /> : view === "console" ? <Console /> : <Inputs />}
        </div>
      </main>
      <nav className="tabs" aria-label="Views">
        <div className="rail-brand" aria-hidden="true"><span><Icon name="hand" size={22} /></span></div>
        {TABS.map((t) => (
          <button
            key={t.view}
            className="tab"
            aria-current={tabOf(view) === t.view ? "page" : undefined}
            onClick={() => show(t.view === "voice" ? inputView : t.view)}
          >
            <span className="pill"><Icon name={t.icon} size={22} /></span>
            {t.label}
          </button>
        ))}
      </nav>
      {update && <button className="update" onClick={() => location.reload()}>New version: tap to reload</button>}
      {sheet === "connect" && <ConnectSheet onClose={() => useApp.setState({ sheet: null })} />}
    </>
  );
}
