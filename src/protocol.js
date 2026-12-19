// TIDRADIO clone protocol (from CHIRP's tdh8.py). Works over any link that has
// write(Uint8Array) and read(count, timeoutMs) -> Uint8Array.
// This only reads and writes the radio's settings memory. It has no firmware commands.

import { MEM_SIZE } from './codec.js';

const MAGICS = [
  { name: 'TD-H8', bytes: [0x50, 0x56, 0x4f, 0x4a, 0x48, 0x1c, 0x14] },
  { name: 'TD-H8 Gen3', bytes: [0x50, 0x56, 0x4f, 0x4a, 0x48, 0x3c, 0x14] },
  // TD-H3 uses a different memory layout; not supported here.
];
const ACK = 0x06;
const BLOCK = 0x20;

export const MODELS = { 'P31183': 'TD-H8 (open)', 'P31184': 'TD-H8 GMRS', 'P31185': 'TD-H8 ham', 'TDH84G': 'TD-H8 GMRS 4th gen' };
// Models whose memory layout is confirmed to match CHIRP's. Others may be read, but not written.
export const WRITE_OK = ['P31183', 'P31184', 'P31185'];

const hex = (a) => Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(' ');

async function ident(link, magic, log) {
  log(`→ ident ${magic.name}`);
  await link.write(new Uint8Array(magic.bytes));
  const ack = await link.read(1, 1500);
  if (ack.length === 0) return null;
  if (ack[0] !== ACK) throw new Error(`Radio refused programming mode (got ${hex(ack)})`);
  await link.write(new Uint8Array([0x02]));
  let resp = [];
  for (let i = 0; i < 12; i++) {
    const b = await link.read(1, 1000);
    if (!b.length) break;
    resp.push(b[0]);
    if (b[0] === 0xdd || resp.length === 8) break;
  }
  log(`← ${hex(resp)}`);
  if (resp.length === 12) resp = [resp[0], resp[3], resp[5], ...resp.slice(7)];
  if (resp.length !== 8) throw new Error(`Unexpected ident reply: ${hex(resp)}`);
  await link.write(new Uint8Array([ACK]));
  const ack2 = await link.read(1, 1500);
  if (ack2[0] !== ACK) throw new Error('Radio refused clone');
  const id = String.fromCharCode(...resp.slice(0, 6));
  return { id, raw: resp, model: MODELS[id] || `unknown (${id})`, magic: magic.name };
}

export async function connectRadio(link, log = () => {}) {
  for (const m of MAGICS) {
    const r = await ident(link, m, log);
    if (r) return r;
    log('  no answer');
  }
  throw new Error('The radio did not answer. Is it on, with Bluetooth enabled, and not in a menu?');
}

async function readBlock(link, addr) {
  const cmd = new Uint8Array([0x52, addr >> 8, addr & 0xff, BLOCK]);
  await link.write(cmd);
  const resp = await link.read(4 + BLOCK, 3000);
  if (resp.length < 4 + BLOCK || resp[0] !== 0x57 || resp[1] !== cmd[1] || resp[2] !== cmd[2]) {
    throw new Error(`Bad reply reading block ${addr.toString(16)} (${resp.length} bytes): ${hex(resp.slice(0, 8))}`);
  }
  // Older radios add a checksum byte after the data; the 4th-gen TD-H8 does not. Take it if it comes.
  await link.read(1, addr === 0 ? 400 : 60);
  return resp.slice(4, 4 + BLOCK);
}

export async function download(link, onProgress = () => {}) {
  const img = new Uint8Array(MEM_SIZE);
  for (let a = 0; a < MEM_SIZE; a += BLOCK) {
    img.set(await readBlock(link, a), a);
    onProgress(a + BLOCK, MEM_SIZE);
  }
  return img;
}

export async function upload(link, img, onProgress = () => {}) {
  if (img.length !== MEM_SIZE) throw new Error('Image is the wrong size');
  for (let a = 0; a < MEM_SIZE; a += BLOCK) {
    const data = img.slice(a, a + BLOCK);
    const sum = data.reduce((s, b) => (s + b) & 0xff, 0);
    const pkt = new Uint8Array(4 + BLOCK + 1);
    pkt.set([0x57, a >> 8, a & 0xff, BLOCK]);
    pkt.set(data, 4);
    pkt[4 + BLOCK] = sum;
    await link.write(pkt);
    const ack = await link.read(1, 3000);
    if (ack[0] !== ACK) throw new Error(`Radio refused block ${a.toString(16)}`);
    onProgress(a + BLOCK, MEM_SIZE);
  }
  await link.write(new Uint8Array([0x45])); // 'E' = leave programming mode
}
