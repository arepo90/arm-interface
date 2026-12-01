# Brazo companion

A phone app (a web page you can install, a PWA) to watch and command the robotic hand: its state,
a 3D twin, each motor's current and torques, and the voice, elbow (magnet) and EMG inputs, with
their thresholds tuned live. It talks to the display board's ESP32 over Bluetooth LE; the ESP32
passes everything to the Teensy over the I2C bus (the phone link, `../teensy_reg/src/hand_link.h`).

The hand works without it. Every limit and check stays in the Teensy; the app only sends the
Teensy's USB command lines (and asks the ESP32 for the streams the screen shows).

```
phone (Chrome) ⇄ Bluetooth LE ⇄ ESP32 "Brazo" ⇄ I2C ⇄ Teensy
laptop (Firefox) ⇄ ws://127.0.0.1:8766 ⇄ tools/ble_bridge.py ⇄ Bluetooth LE ⇄ ESP32 ...
```

## Run it

Node 22 or newer.

```bash
npm i
npm run dev          # http://localhost:5174
```

Open http://localhost:5174/?demo for the demo: a simulated hand in the browser (the elbow bends
and the fingers grip a bottle, voice words now and then, an EMG resting near 1800 counts with a
clench every few seconds). Its frames are encoded byte for byte as the ESP32's and go through the
same decoder, so everything in the app works on it; it says "Demo" in the connection chip.
Without `?demo` the Hand view offers the three ways to connect, and the app reconnects to the
last one used at the next start.

`npm run dev -- --host` serves it to the local network too (but see the phone section: Bluetooth
needs https).

| Command | Does |
| --- | --- |
| `npm run dev` | Development server, port 5174 |
| `npm run build` | Type check, then the site in `dist/` (with the service worker) |
| `npm run preview` | Serves `dist/` (port 4174) |
| `npm test` | Unit tests (vitest) |
| `npm run e2e` | End-to-end test in headless Chromium, screenshots in `docs/screenshots/` |
| `npm run typecheck` | `tsc` only |
| `npm run icons` | The PNG icons from `public/icon.svg` |

## On the laptop (the bridge)

Firefox has no Web Bluetooth. Run the bridge (`tools/README.md`), then Connect → Laptop bridge
(`ws://127.0.0.1:8766`, editable, remembered):

```bash
python3 tools/ble_bridge.py          # finds "Brazo", relays; --sim for a fake hand
```

The bridge's state (scanning, connecting, connected, MTU) shows in the connection sheet; the app
waits for "connected" before it asks for streams.

## On the phone

Chrome on Android, from an **https** address (Web Bluetooth needs a secure page; `localhost`
counts as secure, a LAN address does not): the Cloudflare Pages site below. Connect → Bluetooth
shows Chrome's chooser; pick **Brazo**. The ESP32 is open (no PIN). The app reconnects by itself
when the link drops (backoff up to 10 s), and at the next start to the same board without the
chooser where Chrome allows it (`navigator.bluetooth.getDevices`). "Add to Home screen" installs
it; it then opens offline too (the demo works offline).

iOS Safari has no Web Bluetooth.

## Deploy (Cloudflare Pages)

The repository is `arm-interface` (this folder). In Cloudflare Pages: connect the repository,
framework preset none, **build command `npm run build`**, **output directory `dist`**. The Node
version comes from `.node-version` (22). The site works at the domain root (and in a folder: the
build uses relative paths). `public/_headers` keeps `sw.js` and `hand.config.json` uncached and the
hashed assets cached forever.

After a deploy, an open app picks up the new version at its next start (the service worker
caches the app shell; `hand.config.json` is always fetched fresh when online).

## The views

- **Hand**: what the hand does, as one word (the e-ink screen's: NO POWER, HOMING, CLOSING,
  OPENING, GRIPPING, CHECK HAND, HOLDING, OPEN, MOTORS OFF) over the twin (solid at the measured
  angles, a translucent ghost at the targets, fingertips coloured by the torque on the object);
  Close (`grab`), Open (`release`), STOP (`stop`), Homeall and Free (`free`: torque off; each asks
  first); then the measured / target legend, a bar per servo (% of its closed limit, a tick at the
  target) and the grip (`grip x.xx` when released, up to `grip_max`). On a phone the twin is sized
  so that it and the buttons fill the first screen. The connection chip opens the link's details:
  the ESP32's status (Teensy alive, queued commands, bad I2C packets, MTU, uptime). Sheets close
  with Escape, a tap outside, or pulled down by their handle.
- **Motors**: a card per servo: link and mode, flags, the angle against its target and closed
  limit, current with its last 20 s, motor torque and torque on the object, duty, temperature,
  supply, alarm; Enable, Free, Stop, Move (to an angle).
- **Inputs / Voice**: the spectrogram the network hears (40 mel bands, 5 s), the 20 class
  probabilities with the threshold (drag it: `set voice_threshold`), the wake window, the mic level
  against the noise floor, the words heard; voice on/off.
- **Inputs / Elbow**: X, Y, Z and |B| for 10 s with the open and closed thresholds (drag the pills:
  `set hall_open`, `set hall_closed`), the closure, the curve that maps |B| to closure with
  `hall_gamma` and `hall_dead`, calibration where the arm is now (`hall open` / `hall closed`,
  after saying how the arm must be); elbow on/off.
- **Inputs / EMG**: the signal raw and smoothed (pin 38, 500 Hz, 10 s, ADC counts; the axis
  follows the signal and the lines) with the relax and clench lines (drag the pills: `set
  emg_relax`, `set emg_clench`; clench stays above relax), the clenches reported, the level and
  "relaxed / between / clenched / not calibrated"; Set relaxed (the mean of the last second) and
  Set clenched (its peak, while clenching) put relax 30 % and clench 60 % of the way from rest to
  peak (one of them alone: 3 % of 4095 beside it); Smoothing, Hold and Min. gap; EMG on/off. A
  clench (above clench for Hold, after Min. gap, then below relax again) toggles open / grasp;
  priority voice > EMG > magnet.
- **Console**: every line from the hand (filters), a command line with history (↑ ↓), quick
  commands.

Data older than 1.5 s is greyed ("no data"). The app asks only for what the visible view shows:
`@period 50` under the twin and 100 elsewhere, `@streams` 1 (voice) plus 2 (spectrogram) on Voice,
4 (field) on Elbow, 8 (EMG) on EMG; `@period 1000` and `@streams 0` while the page is hidden.
Canvases draw only while their view is open; the twin stops rendering when off screen.

## Tuning and saving

Every change acts at once (`set <name> <value>`), and its reply shows in place (`OK set`, or the
`ERR` with the allowed range). Values come from the firmware's `P` lines (its hello on connect
brings the input settings; a missing one is asked with a read-only `get <name>`).

Each input ends with **Reset** and **Save**. **Reset** sets that input's settings back to the
firmware's built-in values (`default_settings()` in `../teensy_reg/src/main.c`, in `DEFAULTS` in
`src/link.ts`), live and not saved, after a list of what changes: voice `voice_threshold`; elbow
`hall_open`, `hall_closed`, `hall_gamma`, `hall_dead`, `hall_tau`; EMG `emg_clench`, `emg_relax`
(0 and 0: not calibrated), `emg_env_tau`, `emg_hold`, `emg_refractory`. The on/off switches stay
as they are.

**Save** sends `save`, which writes flash. The firmware refuses while any servo is under
its control, so the app asks first: *Saving writes flash and needs the motors released. Free the
hand (the fingers relax), save, then Homeall or Enable again.* With motors active it sends `free`
then `save`.

## The twin

`public/hand.config.json` describes it; edit and reload (no rebuild; `?config=<file>` loads
another). Lengths in metres, angles in degrees; hand frame: wrist at the origin, fingers along +y,
palm toward +z, thumb toward +x.

- `servos.<id>.closedDeg`: the angle meaning "closed" until telemetry brings the closed limit.
- `view`: what the camera frames, a box `size` m tall around `center`.
- `fingers[]`: `servo` (which servo pulls it: **M1 thumb, M2 index + middle, M3 ring + little**,
  confirmed), `base` (its first joint), `points` (the open finger's direction), `curls` (the way
  the tip moves when it starts closing), `radius`, `joints[]` (`length`, `maxDeg` at full closure),
  palm side first. A finger's joints bend in proportion to its servo's closure (angle / closed
  limit). The numbers come from the CAD (the script below prints them).
- `palm`, the radii: only for the drawn stand-in hand.
- `colors.fingertipMaxNm`: the torque on the object that turns a fingertip red.
- `model`: the CAD (`public/hand.glb`), or `null` for the drawn hand:

```json
"model": {
  "url": "hand.glb",
  "scale": 1,
  "axis": [1, 0, 0],
  "links": { "thumb": ["thumb_1", "thumb_2"], "index": ["index_1", "index_2"], "...": [] }
}
```

Each link node turns about `axis` (in its own frame) by its joint's angle on top of its pose in
the file (the open hand); the ghost is a copy of the fingers. A wrong node name is reported in the
browser's console; the rest still works. If `hand.glb` does not load, the drawn hand takes its
place (a warning in the console). Without WebGL the app shows a 2D side view instead.

### The CAD model

`public/hand.glb` comes from the SolidWorks assembly (`../arm_cad/Assem1.STEP`: the hand open, 21
parts placed by mates, millimetres). After a new export, one command (in this folder) makes it
again:

```bash
~/.cache/brazo-cad-venv/bin/python tools/cad_to_glb.py ~/brazo/arm_cad/Assem1.STEP
```

It takes ~15 s. That venv has cascadio (STEP → mesh), trimesh, fast_simplification and
python-fcl (collision checks). It prints the frame, each joint, where the segments touch, the
triangle counts and the numbers for `fingers[]`; copy those into `hand.config.json` if the
geometry changed. Then `npm test` checks the model against the config (below).

The parts, by name: `Palm`; per finger two segments and two hinges: thumb `F1-2` (proximal) +
`F2` (distal), hinges `HF1` (palm to proximal) + `HF2` (proximal to distal); index `F3-4`, `F4`,
`HF3`, `HF4`; middle 5-6; ring 7-8; little 9-10.

How it finds the frame and the joints:

- **Hinges.** Each hinge is an H-shaped flexure: two legs along the finger, held in both
  segments, joined by a cross bar in the gap between them; on the back of the finger the bar grows
  into a half disc (the stop that keeps the finger from bending backwards). The hinge part's own
  axes (from its STEP file) are its box's edges: the one nearest the finger's direction is
  *along*; of the other two the thinner is the *thickness* and the wider runs *across* the finger:
  **the joint axis**. The palm side is the side away from the half disc (the tendon runs there).
- **Pivot.** Along the finger: the middle of the cross bar (the middle of the gap). Toward the
  palm: the edge where the two segments' end faces meet on the palm side (~6 mm in front of the
  legs). As the finger bends, the gap closes there first and the segments then roll on that edge;
  turning about the legs instead, the segments would run into each other at ~40°.
- **Hand frame.** +y: the mean direction of the four fingers' proximal segments; +z: their mean
  palm side; x = y × z (the script warns if the thumb is not on +x: a left hand). Origin: the
  middle of the palm part's lowest end (its wrist end). Metres in the file (`scale` 1).
- **Links.** Node tree `hand > palm > <finger>_1 > <finger>_2`. Each link's origin is on its
  pivot; its x is the joint axis (a positive turn bends toward the palm), y along the segment, z
  its palm side. A link holds its segment, the far half of the hinge it turns on and the near half
  of the next hinge (each hinge is cut across the finger at its pivot, so the halves stay in
  their segments when it bends); the palm holds the near halves of the first hinges.
- **Size.** Tessellated at 0.3 mm / 0.5 rad, the palm cut down to ~29 k triangles and each segment
  to ~4.3 k: ~75 k triangles, 1.5 MB (no Draco). One grey material, both sides drawn (the cut
  hinges are open).

Joint limits (`maxDeg`, the bend at closure 1): the script turns each link about its pivot until
it touches the part before (the palm or the proximal segment; hinges left out): fingers at
98-103°, the thumb at 80-82°. The config uses less: **75° per finger joint, 55° per thumb joint**
(2026-11-30; 95° / 75° before, a tight fist): the real hand at its closed limits (the calibration's
current limit) is never a closed fist. At closure 1 the fingers curl in with the tips short of the
palm, and the thumb lies across in front of the index and middle fingers. The real tendon may bend
the two joints unevenly; the twin bends them in proportion.

`test/model.test.ts` checks the model against the config: every link exists in the right tree,
each pivot sits where its two parts meet (within 6 mm), a positive turn moves each fingertip toward
the palm (+z; the thumb toward the fingers, +y), under 4 MB and 110 k triangles. The e2e test
renders it in four poses (`docs/screenshots/cad-*.png`: open, half, closed, and M1 closed / M2
half / M3 open; from the palm and from the little finger's side), and the drawn hand when
`hand.glb` fails (`cad-fallback.png`). It also still drives a generated stand-in GLB through
`?config=` (`test/glb.mjs`).

## Code

```
index.html, vite.config.ts   the page; Vite (port 5174), vitest, and the service worker's file list
public/                      hand.config.json, hand.glb (the CAD), manifest, icons, Cloudflare's _headers
src/link.ts                  the protocol: frames -> numbers (and back, for the demo and tests), the stream parser
src/transport.ts             Web Bluetooth (Nordic UART), the WebSocket bridge
src/demo.ts                  the simulated hand (the same frames, the same answers to commands)
src/conn.ts                  one connection: bytes -> store and buffers, the streams each view asks for
src/store.ts, buffers.ts     app state (zustand); the fast streams in rings, read by the canvases
src/App.tsx, views/          the shell and the views
src/ui/                      the small kit: sheets, switches, the live chart with draggable thresholds, a setting
src/twin/                    the 3D twin (three.js, loaded lazily), its config, the 2D fallback
src/sw.js                    the service worker (offline app shell)
test/                        unit tests (vitest), e2e.mjs (Chromium), glb.mjs (a stand-in model), model.test.ts (the CAD model)
tools/                       ble_bridge.py for the laptop (its own README); cad_to_glb.py, the CAD -> public/hand.glb
```

The protocol is `../teensy_reg/src/hand_link.h` (the contract) and the Teensy's USB commands
(`../teensy_reg/ARCHITECTURE.md` §7, §8). `src/link.ts` mirrors the header's offsets.

## Tested

- `npx tsc -p .` and `npm run build` clean.
- `npm test`: the decoder against frames built byte by byte from `hand_link.h`'s offsets (`T`,
  `V`, `F`, `H`, `G`, `M`, `E` with its 12 status bytes), the encoders giving the same bytes, the
  stream parser across notifications of 20 and 182 bytes (MTU 23 and 185), several frames in one,
  starting mid-frame and resyncing after garbage; the buffers; the demo's frames at the firmware's
  rates through the decoder, byte-exact round trips, and its answers (`set` ranges, `save` refused
  while active, the ESP32's `@` replies, the hello's P lines). And the fixtures (`test/fixtures`):
  `phone.jsonl`, the Teensy firmware's packets on the simulated hand with the values the rig decoded
  (`make -C ../teensy_reg/test/main fixture`), and `sim.jsonl`, `tools/ble_bridge.py --sim`'s
  frames (`python3 -I tools/test_decode.py --write`): every field, and read back at MTU 23 / 185 / 247.
  `python3 -I tools/test_decode.py` checks the bridge's decoders on the same fixtures.
  `test/model.test.ts`: `hand.glb` against `hand.config.json` (links, pivots, bend direction, size).
- `npm run e2e`: headless Chromium with WebGL on SwiftShader, the demo at 390 × 844, 411 × 780 (a
  Galaxy S24 FE in Chrome, `s24-*.png`) and 1280 × 800, dark and light: every view and segment, the
  `@period` / `@streams` each one sends, the Hand view's order and the twin with the buttons on the
  first screen, the page at the screen's width again after a turn to landscape and back (not zoomed
  out), sheets locking the page and pulled down by their handle (touch on the phones, the
  mouse on the laptop; a short pull springs back, a flick closes), dragging the voice and elbow
  thresholds (`set ...` answered `OK set`), the elbow's Reset, the EMG switch and a clench reported,
  the EMG lines on the chart near the signal, dragged (clench stopped above relax), Set relaxed /
  Set clenched, its sliders and Reset,
  the save flow (`free`, `save`, `OK save`), a console command, Homeall, Free; no console errors; the 2D
  fallback without WebGL; a GLB model through `?config=`; the CAD twin in four poses (`cad-*.png`) and
  the drawn hand when `hand.glb` fails; the production build opening offline.
  Screenshots: `docs/screenshots/`.
- On the hardware (2026-11-27): BLE through the display's ESP32 to the Teensy, from the user's
  Samsung Galaxy S24 FE in Chrome (MTU 517, auto-reconnect) and from the laptop through
  `tools/ble_bridge.py`: every stream, and commands incl. a `homeall` from the phone
  (`../teensy_reg/ARCHITECTURE.md` §7, "On the hardware (2026-11-27)").
