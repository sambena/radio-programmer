// The talk path without a radio: finding the cable, refusing without a call sign, and the Morse ID's timing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { detect, morse, createTalker, RATE } from '../bridge/talk.mjs';

const cards = ' 0 [PCH            ]: HDA-Intel - HDA Intel PCH\n 1 [AllInOneCable  ]: USB-Audio - All-In-One-Cable\n                      skuep AIOC at usb-1\n';
const fs = (files) => (p) => { if (p in files) return files[p]; throw new Error('ENOENT'); };

test('finds the AIOC and its PTT', () => {
  const c = detect({ env: { TALK_CALLSIGN: 'wsab123' }, read: fs({ '/proc/asound/cards': cards, '/sys/class/hidraw/hidraw0/device/uevent': 'HID_ID=0003:00001209:00007388\nHID_NAME=AIOC' }), list: () => ['hidraw0'] });
  assert.deepEqual(c, { device: 'plughw:CARD=AllInOneCable,DEV=0', ptt: '/dev/hidraw0', callsign: 'WSAB123', cable: 'All-In-One-Cable' });
});

test('uses the only USB sound card, keyed by sound; none or several means not set up', () => {
  const one = ' 1 [Device         ]: USB-Audio - USB Audio Device\n';
  assert.equal(detect({ env: {}, read: fs({ '/proc/asound/cards': one }), list: () => [] }).device, 'plughw:CARD=Device,DEV=0');
  assert.equal(detect({ env: {}, read: fs({ '/proc/asound/cards': one }), list: () => [] }).ptt, 'vox');
  assert.equal(detect({ env: {}, read: fs({}), list: () => [] }).device, null);
  assert.equal(detect({ env: {}, read: fs({ '/proc/asound/cards': one + one.replace('1 [Device ', '2 [Other  ') }), list: () => [] }).device, null);
});

test('Morse "E" is one dit at 20 wpm: 60 ms', () => {
  assert.equal(morse('E').length, Math.round(0.06 * RATE) * 2);
  assert.equal(morse('EE').length, Math.round(0.06 * RATE) * 2 * 5); // dit, 3-unit gap, dit
});

function fakeSpawn(log) {
  return (cmd, args) => {
    const p = new EventEmitter();
    p.stdin = new PassThrough(); p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.kill = () => {};
    const got = [];
    p.stdin.on('data', (c) => got.push(c));
    p.stdin.on('end', () => { log.push({ cmd, args, bytes: Buffer.concat(got).length });
      if (cmd === 'ffmpeg') p.stdout.end(Buffer.alloc(RATE * 2)); else p.stdout.end();
      setImmediate(() => p.emit('close', 0)); });
    return p;
  };
}

test('refuses without a cable or a call sign; keys, plays, unkeys, and identifies every 10 minutes', async () => {
  const runs = [], keys = [];
  let cfg = { device: null, ptt: null, callsign: null };
  let t = 1_000_000;
  const talker = createTalker({ spawnImpl: fakeSpawn(runs), config: () => cfg, now: () => t, writePtt: (p, b) => keys.push(b[3]) });
  await assert.rejects(talker.transmit(Buffer.from('x')), { code: 'no_cable' });
  cfg = { device: 'plughw:CARD=AllInOneCable,DEV=0', ptt: '/dev/hidraw0', callsign: null };
  await assert.rejects(talker.transmit(Buffer.from('x')), { code: 'no_callsign' });
  cfg.callsign = 'WSAB123';
  const first = await talker.transmit(Buffer.from('x'));
  assert.equal(first.identified, true);
  assert.deepEqual(keys, [4, 0]);
  t += 5 * 60_000;
  assert.equal((await talker.transmit(Buffer.from('x'))).identified, false);
  t += 6 * 60_000;
  assert.equal((await talker.transmit(Buffer.from('x'))).identified, true);
  assert.ok(runs.filter((r) => r.cmd === 'aplay').every((r) => r.args.includes('plughw:CARD=AllInOneCable,DEV=0')));
  assert.equal(talker.status().busy, false);
});
