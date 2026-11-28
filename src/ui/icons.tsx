// Line icons, 24 x 24, drawn with the current colour.
const PATHS: Record<string, string> = {
  hand: "M8 13V5.5a1.5 1.5 0 0 1 3 0V12m0-7.5v-1a1.5 1.5 0 0 1 3 0V12m0-7a1.5 1.5 0 0 1 3 0v7.5m0-4a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1.2a6 6 0 0 1-4.9-2.6L4.4 15.2a1.6 1.6 0 0 1 2.5-2L8 14.5",
  motors: "M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  voice: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm7 9a7 7 0 0 1-14 0m7 7v3",
  elbow: "M12.4 13A5 5 0 0 1 22 15c0 3.9-4 7-9 7-4.1 0-8.2-.8-10.4-2.5-.4-.3-.6-.8-.6-1.4C2.1 12.7 2.6 2 10 2a3 3 0 0 1 3 3 2 2 0 0 1-2 2c-1.1 0-1.6-.4-2-1M15 14a5 5 0 0 0-7.6 2M10 6.8C8 8 9.5 13 8 15",
  console: "M4 5h16v14H4zM7.5 9.5 10 12l-2.5 2.5M12.5 15H16",
  ble: "m7 7 10 10-5 4V3l5 4L7 17",
  bridge: "M4 6h16v10H4zM2 19h20M9 11h6",
  demo: "M8 5v14l11-7z",
  stop: "M7 7h10v10H7z",
  close: "M4 4l6 6m0-5v5H5m15-6-6 6m0-5v5h5M4 20l6-6m0 5v-5H5m15 6-6-6m0 5v-5h5",
  open: "M10 10 4 4m0 5V4h5m5 6 6-6m-5 0h5v5M10 14l-6 6m0-5v5h5m5-6 6 6m-5 0h5v-5",
  home: "M4 11 12 4l8 7M6 9.5V20h12V9.5",
  power: "M12 3v8m5.7-4.7a8 8 0 1 1-11.4 0",
  send: "M4 12 20 4l-6 16-3-7z",
  x: "M6 6l12 12M18 6 6 18",
  check: "m5 12 5 5 9-10",
  alert: "M12 4 2.5 20h19zm0 6v4m0 3v.01",
  inputs: "M4 7h9m4 0h3M4 17h3m4 0h9M15 4.5v5M9 14.5v5",
  emg: "M3 12h3.5l2-5 3.5 11 2.5-8 1.5 2H21",
  save: "M5 4h11l3 3v13H5zM8 4v4.5h7V4M8 20v-6h8v6",
  reset: "M4 4.5V9h4.5M4.6 9A8 8 0 1 1 4 12",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-10v5.5m0-9v.01",
  chev: "m9 6 6 6-6 6",
  wake: "M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6Zm-2 16a2 2 0 0 0 4 0",
};

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

export function Battery({ pct }: { pct: number | null }) {
  const w = pct === null ? 0 : Math.max(1.5, (pct / 100) * 13);
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="2.5" y="7" width="17" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M21.5 10.5v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="4.5" y="9" width={w} height="6" rx="1" fill="currentColor" />
    </svg>
  );
}
