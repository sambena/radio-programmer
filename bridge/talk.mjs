// Talking through a TD-H8 with a USB audio cable plugged into this machine: the AIOC ("All-in-one-Cable") or a USB
// audio interface that keys the radio by itself when it hears sound (BTECH APRS-K1 PRO). A short recording from the
// page is decoded, the radio is keyed, the recording is played into the radio's mic, and the radio is unkeyed.
//
// Nothing is sent without the station's call sign: the FCC wants a GMRS station identified at least every 15 minutes
// while it transmits (47 CFR 95.1751). The bridge adds the call sign in Morse after a message when the last one sent
// is more than 10 minutes old, so the gap never reaches 15.
//
// Settings (environment, all optional except the call sign):
//   TALK_CALLSIGN  the licensee's call sign, e.g. WSAB123. Without it the bridge refuses to transmit.
//   TALK_DEVICE    ALSA playback device. Unset: the AIOC, or the only USB sound card, is found by itself.
//   TALK_PTT       "vox" (the cable keys the radio on sound) or a /dev/hidrawN path (CM108-style GPIO, as on the AIOC).
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const RATE = 48000;
export const MAX_SECONDS = 60;          // a stuck key never holds the channel longer than this
const LEAD_MS = 300;                    // silence before the voice, so the radio is fully keyed when speech starts
const ID_EVERY_MS = 10 * 60 * 1000;
const CW_WPM = 20, CW_HZ = 750, CW_LEVEL = 0.3;

const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..',
  M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
  Y: '-.--', Z: '--..', 0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...',
  8: '---..', 9: '----.', '/': '-..-.',
};

// The call sign as Morse audio (16-bit mono PCM at RATE), with soft edges so it doesn't click.
export function morse(text, { wpm = CW_WPM, hz = CW_HZ, level = CW_LEVEL, rate = RATE } = {}) {
  const unit = Math.round((1.2 / wpm) * rate);
  const ramp = Math.round(0.005 * rate);
  const parts = [];
  const tone = (units) => {
    const n = unit * units, b = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      const edge = Math.min(1, i / ramp, (n - 1 - i) / ramp);
      b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * level * edge * 32767), i * 2);
    }
    parts.push(b);
  };
  const gap = (units) => parts.push(Buffer.alloc(unit * units * 2));
  const words = String(text).toUpperCase().split(/\s+/).filter(Boolean);
  words.forEach((word, wi) => {
    if (wi) gap(7);
    [...word].forEach((ch, ci) => {
      const code = MORSE[ch]; if (!code) return;
      if (ci) gap(3);
      [...code].forEach((s, si) => { if (si) gap(1); tone(s === '.' ? 1 : 3); });
    });
  });
  return Buffer.concat(parts);
}

// Finds the cable: an AIOC (its sound card is "AllInOneCable", its HID is 1209:7388), else exactly one USB sound card.
export function detect({ env = process.env, read = (p) => readFileSync(p, 'utf8'), list = readdirSync } = {}) {
  const callsign = (env.TALK_CALLSIGN || '').trim().toUpperCase() || null;
  if (env.TALK_DEVICE) return { device: env.TALK_DEVICE, ptt: env.TALK_PTT || 'vox', callsign, cable: 'set by TALK_DEVICE' };
  let cards = '';
  try { cards = read('/proc/asound/cards'); } catch { /* no sound at all */ }
  // Lines like " 1 [AllInOneCable  ]: USB-Audio - All-In-One-Cable"
  const found = [...cards.matchAll(/^\s*\d+\s+\[([^\]\s]+)\s*\]:\s*(\S+)\s*-\s*(.*)$/gm)].map((m) => ({ id: m[1], driver: m[2], name: m[3].trim() }));
  const aioc = found.find((c) => /allinone|aioc/i.test(c.id + c.name));
  const usb = found.filter((c) => c.driver === 'USB-Audio');
  const card = aioc || (usb.length === 1 ? usb[0] : null);
  if (!card) return { device: null, ptt: null, callsign, cable: usb.length > 1 ? 'more than one USB sound card: set TALK_DEVICE' : null };
  let ptt = env.TALK_PTT || 'vox';
  if (aioc && !env.TALK_PTT) {
    try {
      for (const h of list('/sys/class/hidraw')) {
        const uevent = read(`/sys/class/hidraw/${h}/device/uevent`);
        if (/HID_ID=\w+:0*1209:0*7388/i.test(uevent) || /HID_NAME=.*AIOC/i.test(uevent)) { ptt = `/dev/${h}`; break; }
      }
    } catch { /* no HID: rely on the cable's own keying */ }
  }
  return { device: `plughw:CARD=${card.id},DEV=0`, ptt, callsign, cable: card.name };
}

function run(spawnImpl, cmd, args, input, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const p = spawnImpl(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = timeoutMs ? setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd} ran too long and was stopped.`)); }, timeoutMs) : null;
    p.on('close', () => clearTimeout(timer));
    const out = [], err = [];
    p.stdout.on('data', (c) => out.push(c)); p.stderr.on('data', (c) => err.push(c));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} failed: ${Buffer.concat(err).toString().trim().slice(-200)}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

export function createTalker({ log = () => {}, spawnImpl = spawn, config = detect, now = Date.now, writePtt = writeFileSync } = {}) {
  let busy = false;
  let lastId = 0;
  let keyed = null; // the hidraw path while the radio is keyed, so it can always be let go

  const key = (path, on) => writePtt(path, Buffer.from([0, 0, 0x04, on ? 0x04 : 0x00, 0])); // CM108 GPIO3 = PTT
  const unkey = () => { if (keyed) { try { key(keyed, false); } catch { /* unplugged */ } keyed = null; } };
  process.once('exit', unkey);

  function status() {
    const c = config();
    return { ready: !!(c.device && c.callsign), cable: c.cable, device: c.device, keying: c.ptt === 'vox' ? 'by sound' : c.ptt ? 'by button' : null, callsign: !!c.callsign, busy };
  }

  // Sends one recording (any format ffmpeg reads: WebM/Opus from Chrome, MP4/AAC from Safari). Resolves when the radio
  // has been unkeyed, with how long it transmitted.
  async function transmit(audio) {
    const c = config();
    if (!c.device) throw Object.assign(new Error('No audio cable is plugged into the home server yet.'), { status: 503, code: 'no_cable' });
    if (!c.callsign) throw Object.assign(new Error('Add your call sign to the home server first; the radio may not transmit without it.'), { status: 403, code: 'no_callsign' });
    if (busy) throw Object.assign(new Error('The radio is already transmitting.'), { status: 409, code: 'busy' });
    busy = true;
    const file = join(tmpdir(), `talk-${randomBytes(6).toString('hex')}`);
    try {
      writeFileSync(file, audio);
      const voice = await run(spawnImpl, 'ffmpeg', ['-loglevel', 'error', '-i', file, '-t', String(MAX_SECONDS),
        '-af', 'highpass=f=300,lowpass=f=3000,loudnorm=I=-16:TP=-2', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], undefined, 30_000);
      if (voice.length < RATE * 2 * 0.2) throw Object.assign(new Error('That recording was too short to send.'), { status: 400, code: 'too_short' });
      const sendId = now() - lastId >= ID_EVERY_MS;
      const tail = sendId ? Buffer.concat([Buffer.alloc(RATE * 2 * 0.3), morse(c.callsign)]) : Buffer.alloc(0);
      const pcm = Buffer.concat([Buffer.alloc((RATE * 2 * LEAD_MS) / 1000), voice, tail, Buffer.alloc(RATE * 2 * 0.1)]);
      const seconds = pcm.length / (RATE * 2);
      if (c.ptt && c.ptt !== 'vox') { key(c.ptt, true); keyed = c.ptt; }
      const began = now();
      try {
        await run(spawnImpl, 'aplay', ['-q', '-D', c.device, '-t', 'raw', '-f', 'S16_LE', '-r', String(RATE), '-c', '1'], pcm, (seconds + 5) * 1000);
      } finally { unkey(); }
      if (sendId) lastId = began;
      log(`talk: sent ${seconds.toFixed(1)} s${sendId ? ' with call sign' : ''}`);
      return { ok: true, seconds: Math.round(seconds * 10) / 10, identified: sendId };
    } finally {
      busy = false;
      try { unlinkSync(file); } catch { /* already gone */ }
    }
  }

  return { status, transmit };
}
