# Laptop Bluetooth bridge

`ble_bridge.py` connects to the display board's ESP32 over Bluetooth LE and
serves the hand's phone link (`../../teensy_reg/src/hand_link.h`) on a
WebSocket, for a browser without Web Bluetooth (Firefox on the laptop). On a
phone the app talks Bluetooth directly; the bytes are the same.

```
app (Firefox) ⇄ WebSocket ws://127.0.0.1:8766 ⇄ ble_bridge.py ⇄ Bluetooth LE ⇄ ESP32 (Brazo) ⇄ I2C ⇄ Teensy
```

Needs Python 3.10, `bleak` (1.1.1) and `websockets` (>= 14), and a Bluetooth adapter (BlueZ).

## Run it

| Command | Does |
| --- | --- |
| `python3 ble_bridge.py` | Looks for the device named **Brazo** advertising the Nordic UART service, connects, relays. Reconnects by itself (back-off 1 → 10 s). |
| `python3 ble_bridge.py --address XX:XX:XX:XX:XX:XX` | That device instead of looking by name. |
| `python3 ble_bridge.py --sim` | No Bluetooth: a simulated hand (`T` 10/s, `E` 1/s; `V` 6.25/s, `F` 25/s, `H` 20/s, `G` 25/s only while their `@streams` bit is on: 1 by default, the voice), answers each command line with `M` "OK <first word>", and `@period` / `@streams` like the ESP32. `--mtu 23` packs its notifications for that MTU (frames split; its `E` reports it), default 517. |
| `--dump` | Also prints each frame decoded, one line each (with `--sim` too): bring-up without the app. |
| `python3 -I test_decode.py` | Checks `decode()` and the packing on `../test/fixtures` (the Teensy firmware's frames, and `--sim`'s: `--write` makes `sim.jsonl` again). |
| `--host 0.0.0.0 --port 8766` | WebSocket address (default 127.0.0.1:8766). |
| `--origin https://...` | Also accept the app from that address. Pages from this computer and the deployed app (https://arm-interface.arepo90.workers.dev) are always accepted; other sites are refused, so a random web page can't command the hand. |

Only pages from this machine (or from the host name the bridge was reached by)
may connect, as with `../../teensy/scripts/bridge.py`.

## WebSocket messages

| Direction | Kind | Content |
| --- | --- | --- |
| bridge → app | binary | The bytes of one notification, unchanged: `T` `V` `F` `H` `G` `M` `E` frames. One may hold several frames or part of one: the app reads them as a stream, each frame's length from its type (`T` 99, `V` 27, `F` 82, `H` 32, `G` 46, `E` 14, `M` 2 + n). `E` (the ESP32's status) ends with the connection's ATT MTU. |
| bridge → app | text | The bridge's state, JSON, on change and to each new client: `{"bridge":"ble","state":"scanning\|connecting\|connected\|disconnected","name":...,"address":...,"mtu":...}` (`null` when unknown). |
| app → bridge | text | Command lines; `\n` is added if missing. Written to the ESP32's RX characteristic in pieces of at most MTU − 3 bytes and 512 (an attribute's longest value), write without response. Lines starting with `@` are the ESP32's: `@period <ms>`, `@streams <bits>`. Dropped (and logged) while not connected. |
