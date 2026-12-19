// Reads and writes channels in a TIDRADIO TD-H8 / TD-H3 memory image.
// Layout from CHIRP's tdh8.py driver (GPL); addresses here are radio addresses
// (CHIRP's image adds an 8-byte ident in front, so its 0x0008 is our 0x0000).

export const MEM_SIZE = 0x1f00;          // radio reads/writes 0x0000..0x1EEF in 0x20 blocks
export const CHANNELS = 199;             // channels 1..199
const CH_BASE = 0x0000;                  // memory[n] at 16*n (memory[0] is unused)
const NAME_BASE = 0x0d40;                // names[n-1], 16 bytes, 8 chars used
const USED_FLAGS = 0x1a00;               // lbit usedflags[200]
const SCAN_ADD = 0x1a20;                 // lbit scanadd[200]
const FW_TAG = [0x1830, 0x183e];         // firmware tag text
const POWERON_MSG = 0x1c00;              // poweron_msg.msg1, 16 chars

export const POWER = ['Low', 'High'];    // GMRS model: Low = 1 W, High = 8-10 W

// The 4th-gen TD-H8 (ident TDH84G) keeps names in 8-byte slots, right-aligned with spaces, and marks empty
// channels with zeros. Its other settings sit elsewhere, so it is read-only here until they are mapped.
let nameStride = 16;
export function setLayout(id) { nameStride = id === 'TDH84G' ? 8 : 16; }

// ---- little-endian BCD ----
function readLbcd(buf, off, len) {
  let v = 0;
  for (let i = len - 1; i >= 0; i--) {
    const b = buf[off + i];
    v = v * 100 + (b >> 4) * 10 + (b & 0x0f);
  }
  return v;
}
function writeLbcd(buf, off, len, value) {
  for (let i = 0; i < len; i++) {
    const two = value % 100;
    buf[off + i] = ((Math.floor(two / 10)) << 4) | (two % 10);
    value = Math.floor(value / 100);
  }
}
const allFF = (buf, off, len) => { for (let i = 0; i < len; i++) if (buf[off + i] !== 0xff) return false; return true; };

// ---- tones ----
// Returned as null, {type:'CTCSS', hz}, or {type:'DCS', code, polarity:'N'|'R'}
export function decodeTone(buf, off) {
  if (allFF(buf, off, 2)) return null;
  const hi = buf[off + 1];
  if ((hi & 0x80) !== 0) {
    const polarity = (hi & 0x40) ? 'R' : 'N';
    const code = (buf[off] >> 4) * 10 + (buf[off] & 0x0f) + (hi & 0x0f) * 100;
    return { type: 'DCS', code, polarity };
  }
  const v = readLbcd(buf, off, 2);
  if (v === 0) return null;
  return { type: 'CTCSS', hz: v / 10 };
}
export function encodeTone(buf, off, tone) {
  if (!tone) { buf[off] = 0xff; buf[off + 1] = 0xff; return; }
  if (tone.type === 'CTCSS') { writeLbcd(buf, off, 2, Math.round(tone.hz * 10)); return; }
  if (tone.type === 'DCS') {
    writeLbcd(buf, off, 2, tone.code);
    buf[off + 1] |= tone.polarity === 'R' ? 0xc0 : 0x80;
    return;
  }
  throw new Error('Unknown tone type ' + tone.type);
}
export function toneText(t) {
  if (!t) return '';
  return t.type === 'CTCSS' ? t.hz.toFixed(1) : `D${String(t.code).padStart(3, '0')}${t.polarity}`;
}
export function parseTone(text) {
  const s = String(text || '').trim().toUpperCase();
  if (!s || s === 'OFF' || s === 'NONE') return null;
  const d = s.match(/^D?(\d{3})([NRI])?$/);
  if (s.startsWith('D') && d) return { type: 'DCS', code: Number(d[1]), polarity: d[2] === 'R' || d[2] === 'I' ? 'R' : 'N' };
  const hz = Number(s);
  if (Number.isFinite(hz) && hz >= 60 && hz <= 260) return { type: 'CTCSS', hz };
  throw new Error(`"${text}" is not a tone (use e.g. 141.3 or D023N)`);
}

// ---- bit arrays (CHIRP lbit: LSB first) ----
const getBit = (buf, base, i) => (buf[base + (i >> 3)] >> (i & 7)) & 1;
function setBit(buf, base, i, on) {
  const m = 1 << (i & 7);
  if (on) buf[base + (i >> 3)] |= m; else buf[base + (i >> 3)] &= ~m;
}

function readText(buf, off, len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = buf[off + i];
    if (c === 0x00 || c === 0xff) break;
    s += String.fromCharCode(c);
  }
  return s.trimEnd();
}
function writeText(buf, off, len, text, pad = 0x00) {
  for (let i = 0; i < len; i++) buf[off + i] = i < text.length ? text.charCodeAt(i) & 0x7f : pad;
}

// ---- channels ----
// A channel: { number, empty, rxMHz, txMHz (null = TX off), name, power, narrow, rxTone, txTone, scan, bcl }
export function readChannel(img, n) {
  const a = CH_BASE + 16 * n;
  if (img[a] === 0xff || (img[a] | img[a + 1] | img[a + 2] | img[a + 3]) === 0) return { number: n, empty: true };
  const rx = readLbcd(img, a, 4) * 10;
  const tx = allFF(img, a + 4, 4) ? null : readLbcd(img, a + 4, 4) * 10;
  return {
    number: n,
    empty: false,
    rxMHz: rx / 1e6,
    txMHz: tx === null ? null : tx / 1e6,
    name: readText(img, NAME_BASE + nameStride * (n - 1), 8).trim(),
    rxTone: decodeTone(img, a + 8),
    txTone: decodeTone(img, a + 10),
    bcl: ((img[a + 13] >> 2) & 1) === 1,
    power: POWER[(img[a + 14] >> 4) & 3] ?? `Level ${(img[a + 14] >> 4) & 3}`,
    narrow: ((img[a + 14] >> 3) & 1) === 1,
    scan: getBit(img, SCAN_ADD, n - 1) === 1,
  };
}

export function writeChannel(img, ch) {
  const n = ch.number;
  if (!(n >= 1 && n <= CHANNELS)) throw new Error('Bad channel number ' + n);
  const a = CH_BASE + 16 * n;
  setBit(img, USED_FLAGS, n - 1, !ch.empty);
  if (ch.empty) {
    img.fill(0xff, a, a + 16);
    setBit(img, SCAN_ADD, n - 1, false);
    return;
  }
  // keep the bytes the radio uses for things we don't edit (pttid, freqhop, unknown bits)
  const keep13 = img[a + 13] === 0xff ? 0 : img[a + 13] & ~0x04;
  const keep14 = img[a + 14] === 0xff ? 0 : img[a + 14] & 0xc4;
  img.fill(0x00, a, a + 16);
  writeLbcd(img, a, 4, Math.round(ch.rxMHz * 1e5));
  if (ch.txMHz === null || ch.txMHz === undefined) img.fill(0xff, a + 4, a + 8);
  else writeLbcd(img, a + 4, 4, Math.round(ch.txMHz * 1e5));
  encodeTone(img, a + 8, ch.rxTone);
  encodeTone(img, a + 10, ch.txTone);
  img[a + 13] = keep13 | (ch.bcl ? 0x04 : 0);
  const p = Math.max(0, POWER.indexOf(ch.power));
  img[a + 14] = keep14 | (p << 4) | (ch.narrow ? 0x08 : 0);
  writeText(img, NAME_BASE + nameStride * (n - 1), 8, (ch.name || '').slice(0, 8));
  setBit(img, SCAN_ADD, n - 1, ch.scan !== false);
}

export function readAll(img) {
  const out = [];
  for (let n = 1; n <= CHANNELS; n++) out.push(readChannel(img, n));
  return out;
}

export function firmwareTag(img) {
  return readText(img, FW_TAG[0], FW_TAG[1] - FW_TAG[0]);
}
export function powerOnMessage(img) { return readText(img, POWERON_MSG, 16); }
export function setPowerOnMessage(img, text) { writeText(img, POWERON_MSG, 16, text.slice(0, 16), 0x20); }
