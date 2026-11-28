// The console: the hand's messages, filtered; a command line with history (the USB commands; lines
// starting with '@' are the ESP32's).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { send } from "../conn";
import { type LogKind, useApp } from "../store";
import { Icon } from "../ui/icons";
import { useAsk, useLive } from "../ui/kit";

const FILTERS: { label: string; kinds: LogKind[] | null }[] = [
  { label: "All", kinds: null },
  { label: "Messages", kinds: ["msg"] },
  { label: "Replies", kinds: ["ok", "err"] },
  { label: "Errors", kinds: ["err"] },
  { label: "Settings", kinds: ["param"] },
  { label: "Sent", kinds: ["sent"] },
  { label: "Link", kinds: ["sys"] },
];
const QUICK = ["info", "status", "get", "help", "hall", "emg", "poses"];
const HISTORY = "brazo.history";
// Typed here too, these go only after a confirmation (the firmware reads commands in lower case).
const GUARDED: [RegExp, string][] = [
  [/^homeall\b/, "Each finger closes to its stop, one at a time, then opens again. Nothing may be in the hand."],
  [/^park\b/, "The hand opens, then the motors' torque goes off. The fingers go limp."],
  [/^free\b/, "The motors' torque goes off: the fingers go limp and let go of what they hold."],
  [/^save\b/, "Writes the settings to flash. It needs the motors freed first."],
  [/^hall\s+(open|closed)\b/, "The field now becomes the elbow's threshold."],
];

function loadHistory(): string[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY) ?? "[]");
  } catch {
    return [];
  }
}

const time = (at: number) => new Date(at).toLocaleTimeString([], { hour12: false });

export function Console() {
  const log = useApp((s) => s.log);
  const live = useLive();
  const [filter, setFilter] = useState(0);
  const [text, setText] = useState("");
  const [history, setHistory] = useState(loadHistory);
  const [pos, setPos] = useState(-1); // in history while browsing it
  const box = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [sheet, ask] = useAsk();
  const kinds = FILTERS[filter].kinds;
  const shown = (kinds ? log.filter((l) => kinds.includes(l.kind)) : log).slice(-400);

  useLayoutEffect(() => {
    const b = box.current;
    if (b && follow.current) b.scrollTop = b.scrollHeight;
  }, [shown.length, filter, shown[shown.length - 1]?.id]);
  useEffect(() => {
    try {
      localStorage.setItem(HISTORY, JSON.stringify(history.slice(0, 50)));
    } catch {
      /* not remembered */
    }
  }, [history]);

  const run = (line: string) => {
    const l = line.trim();
    if (!l) return;
    const guard = GUARDED.find(([re]) => re.test(l.toLowerCase()));
    if (guard) ask({ title: `Send “${l}”?`, text: <p>{guard[1]}</p>, command: l, confirm: "Send" });
    else send(l);
    setHistory((h) => [l, ...h.filter((x) => x !== l)].slice(0, 50));
    setText("");
    setPos(-1);
    follow.current = true;
  };

  return (
    <div className="console">
      <div className="filters" role="toolbar" aria-label="Filter">
        {FILTERS.map((f, i) => (
          <button key={f.label} aria-pressed={i === filter} onClick={() => setFilter(i)}>{f.label}</button>
        ))}
      </div>
      <div
        className="log"
        ref={box}
        role="log"
        aria-live="polite"
        onScroll={(e) => {
          const b = e.currentTarget;
          follow.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
        }}
      >
        {shown.length ? shown.map((l) => (
          <div className={`ln k-${l.kind}`} key={l.id}>
            <time>{time(l.at)}</time>
            <span>{l.text}</span>
          </div>
        )) : <div className="empty">{log.length ? "Nothing here with this filter." : "The hand's messages appear here."}</div>}
      </div>
      <div className="quick" role="toolbar" aria-label="Quick commands">
        {QUICK.map((q) => <button key={q} disabled={!live} onClick={() => run(q)}>{q}</button>)}
      </div>
      <form className="cmdline" onSubmit={(e) => { e.preventDefault(); run(text); }}>
        <input
          className="input"
          value={text}
          placeholder={live ? "command, e.g. get grip" : "not connected"}
          aria-label="Command"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="send"
          maxLength={159}
          onChange={(e) => { setText(e.target.value); setPos(-1); }}
          onKeyDown={(e) => {
            if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
            e.preventDefault();
            const next = Math.min(Math.max(pos + (e.key === "ArrowUp" ? 1 : -1), -1), history.length - 1);
            setPos(next);
            setText(next < 0 ? "" : history[next]);
          }}
        />
        <button className="btn primary" type="submit" disabled={!live || !text.trim()} aria-label="Send">
          <Icon name="send" />
        </button>
      </form>
      {sheet}
    </div>
  );
}
