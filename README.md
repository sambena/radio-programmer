# Radio Programmer

Program TIDRADIO TD-H8 GMRS radios from your phone or computer, over the radio's own Bluetooth or a USB programming cable.
It reads and writes the channel memory only. It has no firmware commands, so it can never update the radio's firmware.
(On the TD-H8, firmware V1.0.11 keeps 8–10 W; V1.0.12 and later cap the radio at 5 W.)

**Try it:** https://cougarcave.dev/radio/ in Chrome on Android, Windows or Mac.

## Before you transmit: get your FCC GMRS license

**You need an FCC GMRS license to transmit on these radios in the United States, and you must pay its $35 FCC fee.**
This tool is only for licensed GMRS operators. Listening needs no license; transmitting does.

- **Cost:** $35, paid to the FCC. No exam.
- **Term:** 10 years.
- **Who it covers:** you and your immediate family members.
- **How to get it:**
  1. Register for an FCC Registration Number (FRN) in CORES: https://apps.fcc.gov/cores/
  2. Apply in the FCC's License Manager (ULS) for **ZA – General Mobile Radio (GMRS)**: https://wireless2.fcc.gov/UlsEntry/licManager/login.jsp
  3. Pay the $35 fee in CORES (Manage Existing FRNs → FRN Financial). It must be paid within 10 days of applying.
  4. The FCC emails your call sign, usually within a few business days.
- **Once licensed:** say your call sign at the end of each conversation and at least every 15 minutes.

The app's Rules column checks power and bandwidth limits, but you are responsible for operating within FCC rules (47 CFR Part 95 Subpart E).

## What it does

- **Connect** by Bluetooth or cable, then **read** the radio. A backup of what it had is saved to your downloads automatically.
- **Apply GMRS plan** names the channels and sets legal power: Low on 1–14, narrow on 8–14, High on 15–22 and repeaters.
- **Add repeater** puts a GMRS repeater (output 15R–22R, input +5 MHz, one tone) in the first free channel from 31.
  Ask the repeater's owner before you use it.
- A **Rules** column flags anything that breaks GMRS rules.
- **Write to radio** checks that it's the same model it read, then writes.

## Radios

| Radio | Ident | Read | Write |
|---|---|---|---|
| TD-H8 (open, GMRS, ham), 1st–3rd gen | `P31183`/`P31184`/`P31185` | yes, from CHIRP's layout | yes, from CHIRP's layout; not yet tried on a real radio |
| TD-H8 GMRS 4th gen | `TDH84G` | yes, tested on a real radio | off until its settings layout is mapped |

The clone protocol and memory layout come from CHIRP's `tdh8.py` driver. The 4th gen differs: block replies have no checksum byte,
names are 8-byte slots, and empty channels are zeros. Over Bluetooth it uses service `ff00` (notify `ff01`, write `ff02`).

## On a phone

Open https://cougarcave.dev/radio/ in Chrome on Android, then menu → **Add to Home screen** (or **Install app**).
It opens like an app and works without signal once loaded. iPhone browsers have no Web Bluetooth.

## Run it yourself

```
npm start      # http://127.0.0.1:5180 (Web Bluetooth needs localhost or https)
npm test
```

To host it, serve the folder over https. `node publish.mjs <site checkout>` writes a copy to `<site checkout>/site/radio/` with every
script address stamped with the commit, so no cache serves a mixed release.

## Home server bridge

`bridge/` lets a Linux machine with Bluetooth read and write the radio for you, so the radio can stay at home.
It uses BlueZ through `node-ble` and the same protocol code as the page, keeps nothing, and needs a bearer token on every request.
Keep it on your home network; put sign-in in front of it before reaching it from the internet.

```
sudo apt install bluez nodejs npm   # plus firmware for your Bluetooth chip, e.g. firmware-mediatek
cd bridge && npm install --omit=dev
sudo useradd --system -G bluetooth radio
sudo cp dbus-radio-bridge.conf /etc/dbus-1/system.d/radio-bridge.conf && sudo systemctl reload dbus
head -c 32 /dev/urandom | base64 | sudo tee /etc/radio-bridge/token   # chown root:radio, chmod 640
sudo cp radio-bridge.service /etc/systemd/system/ && sudo systemctl enable --now radio-bridge
```

`GET /api/radios` scans; `POST /api/read {address}` returns the memory image (base64); `POST /api/write {address, image, expectId}` writes it.

### Listening and talking

With an RTL-SDR on the bridge (`apt install rtl-sdr ffmpeg`, user `radio` in `plugdev`), `GET /api/listen?ch=1..22|scan` streams a channel as MP3.

With a USB audio cable between a TD-H8's K1 jack and the bridge, the page's **Hold to talk** button sends what you say through that radio.
Either an [AIOC](https://github.com/skuep/AIOC) (keyed through its HID push-to-talk) or a cable that keys the radio by itself on sound, such as the BTECH APRS-K1 PRO, is found automatically.

```
sudo apt install alsa-utils ffmpeg && sudo usermod -aG audio radio
sudo cp 99-radio-talk.rules /etc/udev/rules.d/ && sudo udevadm control --reload   # AIOC push-to-talk
# your call sign: nothing is transmitted without it
sudo systemctl edit radio-bridge   # [Service] Environment=TALK_CALLSIGN=WSAB123
```

The bridge sends your call sign in Morse after a message whenever the last one is over 10 minutes old (47 CFR 95.1751), and caps each message at 60 seconds.
`GET /api/talk/status` says what it found; `POST /api/talk` takes one recording (WebM, Ogg or MP4 audio).
Check the FCC's rules for remote control of your GMRS station before using it from away from home.

## License

GPL-3.0, like CHIRP, whose TD-H8 driver this builds on.
