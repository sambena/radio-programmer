# Radio Programmer

A web page that programs TIDRADIO TD-H8 radios over the radio's own Bluetooth (Web Bluetooth) or a USB programming cable (Web Serial).
It reads and writes the channel memory only. It has no firmware commands, so it can never update the radio's firmware.
(Firmware V1.0.11 keeps 8–10 W; V1.0.12 and later cap the radio at 5 W.)

- **Connect** by Bluetooth or cable, then **read** the radio. A backup of what it had is saved to downloads automatically.
- **Apply GMRS plan** names the channels and sets legal power: Low on 1–14, narrow on 8–14, High on 15–22 and repeaters.
- **Add repeater** puts a GMRS repeater (output 15R–22R, input +5 MHz, one tone) in the first free channel from 31.
- A **Rules** column flags anything that breaks GMRS rules (47 CFR 95 Subpart E).
- **Write to radio** checks that it's the same model it read, then writes.

The memory layout and clone protocol come from CHIRP's `tdh8.py` driver.
The Bluetooth side is untested on a real radio: the page searches common BLE serial services and logs what it finds under "Connection log".

## On a phone

Open https://cougarcave.dev/radio/ in Chrome on Android, then menu → **Add to Home screen** (or **Install app**). It opens like an app and works without signal once loaded. iPhone browsers have no Web Bluetooth.

The live copy is in the cougarcave-site repo under `site/radio/`. Publish with `node publish.mjs D:/Work/cougarcave-site` (it stamps every script address with the commit, so no cache serves a mixed release), then open a PR there and run its `deploy.sh`.

## Run

```
npm start      # http://127.0.0.1:5180 (Web Bluetooth needs localhost or https)
npm test
```

Works in Chrome on Android, Windows and Mac. iPhone browsers have no Web Bluetooth.
