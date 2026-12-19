import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MEM_SIZE, readChannel, writeChannel, encodeTone, decodeTone, parseTone, toneText } from '../src/codec.js';
import { connectRadio, download, upload } from '../src/protocol.js';
import { legalCheck, planFor, GMRS } from '../src/gmrs.js';

const blank = () => new Uint8Array(MEM_SIZE).fill(0xff);

test('frequencies are little-endian BCD in 10 Hz units', () => {
  const img = blank();
  writeChannel(img, { number: 1, empty: false, rxMHz: 462.5625, txMHz: 462.5625, name: 'GMRS 1', power: 'Low', narrow: false, rxTone: null, txTone: null, scan: true });
  assert.deepEqual([...img.slice(16, 24)], [0x50, 0x62, 0x25, 0x46, 0x50, 0x62, 0x25, 0x46]);
  const c = readChannel(img, 1);
  assert.equal(c.rxMHz, 462.5625);
  assert.equal(c.name, 'GMRS 1');
  assert.equal(c.power, 'Low');
  assert.equal(c.scan, true);
});

test('tones match CHIRP encoding', () => {
  const b = new Uint8Array(2);
  encodeTone(b, 0, { type: 'CTCSS', hz: 141.3 });
  assert.deepEqual([...b], [0x13, 0x14]);
  assert.deepEqual(decodeTone(b, 0), { type: 'CTCSS', hz: 141.3 });
  encodeTone(b, 0, { type: 'DCS', code: 754, polarity: 'R' });
  assert.deepEqual([...b], [0x54, 0xc7]);
  assert.deepEqual(decodeTone(b, 0), { type: 'DCS', code: 754, polarity: 'R' });
  encodeTone(b, 0, { type: 'DCS', code: 23, polarity: 'N' });
  assert.deepEqual([...b], [0x23, 0x80]);
  encodeTone(b, 0, null);
  assert.equal(decodeTone(b, 0), null);
  assert.equal(toneText(parseTone('d023n')), 'D023N');
  assert.equal(toneText(parseTone('100')), '100.0');
  assert.throws(() => parseTone('abc'));
});

test('repeater channel round-trips with +5 MHz and tones', () => {
  const img = blank();
  const ch = { number: 31, empty: false, rxMHz: 462.625, txMHz: 467.625, name: 'Hilltop', power: 'High', narrow: false, rxTone: { type: 'CTCSS', hz: 123 }, txTone: { type: 'CTCSS', hz: 123 }, scan: false };
  writeChannel(img, ch);
  const c = readChannel(img, 31);
  assert.equal(c.txMHz, 467.625);
  assert.equal(c.power, 'High');
  assert.equal(c.scan, false);
  assert.equal(toneText(c.txTone), '123.0');
  assert.deepEqual(legalCheck(c), []);
});

test('empty channel clears used and scan flags', () => {
  const img = blank();
  writeChannel(img, { number: 9, empty: false, rxMHz: 467.5875, txMHz: 467.5875, name: 'x', power: 'Low', narrow: true, scan: true });
  writeChannel(img, { number: 9, empty: true });
  assert.equal(readChannel(img, 9).empty, true);
  assert.equal((img[0x1a00 + 1] >> 0) & 1, 0);
});

test('rules: power and bandwidth limits', () => {
  const ch = (n, power, narrow) => ({ empty: false, rxMHz: GMRS[n - 1].mhz, txMHz: GMRS[n - 1].mhz, power, narrow });
  assert.match(legalCheck(ch(3, 'High', false))[0], /5 W/);
  assert.equal(legalCheck(ch(3, 'Low', false)).length, 0);
  assert.equal(legalCheck(ch(10, 'Low', false)).length, 1);
  assert.equal(legalCheck(ch(18, 'High', false)).length, 0);
  assert.match(legalCheck({ empty: false, rxMHz: 146.52, txMHz: 146.52, power: 'Low' })[0], /isn't a GMRS/);
  assert.deepEqual(planFor(ch(3, 'High', false)), { name: 'GMRS 3', power: 'Low', narrow: false });
  assert.deepEqual(planFor({ empty: false, rxMHz: 462.7, txMHz: 467.7 }), { name: 'RPT 21', power: 'High', narrow: false });
});

// A fake radio that speaks the clone protocol, to test download/upload end to end.
function fakeRadio(mem) {
  let inbox = [], out = [], mode = 'idle', written = 0, exited = false;
  const reply = (...b) => out.push(...b);
  function process() {
    for (;;) {
      if (mode === 'clone' && inbox[0] === 0x50) mode = 'idle'; // a new ident restarts the session
      if (mode === 'idle' && inbox.length >= 7) {
        const m = inbox.splice(0, 7);
        if (m[5] === 0x1c) { reply(0x06); mode = 'ident'; } // answer the TD-H8 magic
      } else if (mode === 'ident' && inbox.length >= 1) {
        inbox.shift(); reply(...[...'P31184'].map((c) => c.charCodeAt(0)), 0xff, 0xff); mode = 'ack';
      } else if (mode === 'ack' && inbox.length >= 1) {
        inbox.shift(); reply(0x06); mode = 'clone';
      } else if (mode === 'clone' && inbox.length >= 1 && inbox[0] === 0x52 && inbox.length >= 4) {
        const [, hi, lo, n] = inbox.splice(0, 4); const a = (hi << 8) | lo;
        reply(0x57, hi, lo, n, ...mem.slice(a, a + n), 0);
      } else if (mode === 'clone' && inbox[0] === 0x57 && inbox.length >= 37) {
        const p = inbox.splice(0, 37); const a = (p[1] << 8) | p[2];
        const data = p.slice(4, 36);
        if (data.reduce((s, b) => (s + b) & 0xff, 0) !== p[36]) { reply(0x15); continue; }
        mem.set(data, a); written++; reply(0x06);
      } else if (mode === 'clone' && inbox[0] === 0x45) { inbox.shift(); exited = true; mode = 'idle'; }
      else break;
    }
  }
  return {
    get written() { return written; }, get exited() { return exited; },
    link: {
      name: 'fake', clear() {},
      async write(bytes) { inbox.push(...bytes); process(); },
      async read(n) { return new Uint8Array(out.splice(0, n)); },
    },
  };
}

test('download and upload through the clone protocol', async () => {
  const mem = blank();
  writeChannel(mem, { number: 1, empty: false, rxMHz: 462.5625, txMHz: 462.5625, name: 'GMRS 1', power: 'High', narrow: false, scan: true });
  const radio = fakeRadio(mem);
  const r = await connectRadio(radio.link);
  assert.equal(r.model, 'TD-H8 GMRS');
  const img = await download(radio.link);
  assert.deepEqual(img, mem);

  writeChannel(img, { ...readChannel(img, 1), power: 'Low' });
  await connectRadio(radio.link);
  await upload(radio.link, img);
  assert.equal(radio.written, MEM_SIZE / 0x20);
  assert.equal(radio.exited, true);
  assert.equal(readChannel(mem, 1).power, 'Low');
});
