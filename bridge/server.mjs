// Radio bridge: lets the Radio Programmer read and write a TD-H8 through this machine's Bluetooth.
// Every request needs the bridge token. Run it on the home network only; put sign-in in front of it to
// reach it from the internet. It keeps nothing: backups go back to the caller.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { connectRadio, download, upload, WRITE_OK } from '../src/protocol.js';
import { MEM_SIZE, setLayout } from '../src/codec.js';
import { scan, openRadio } from './ble.mjs';
import { createListener, frequencies } from './sdr.mjs';
import { createTalker } from './talk.mjs';

const PORT = Number(process.env.PORT || 8797);
const HOST = process.env.HOST || '0.0.0.0';
const token = readFileSync(process.env.BRIDGE_TOKEN_FILE || '/etc/radio-bridge/token', 'utf8').trim();
if (token.length < 32) throw new Error('Bridge token must be at least 32 characters');

const log = (...a) => console.log(new Date().toISOString(), ...a);
let busy = null; // one radio job at a time
const listener = createListener({ log });
const talker = createTalker({ log });

function authorized(req) {
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
  const want = Buffer.from(token);
  return got.length === want.length && timingSafeEqual(got, want);
}
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}
async function body(req, limit = 64 * 1024) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('too large'), { status: 413 }); parts.push(c); }
  return parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {};
}
const isAddress = (s) => typeof s === 'string' && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(s);

async function job(name, fn) {
  if (busy) throw Object.assign(new Error(`The radio is busy (${busy}). Try again in a minute.`), { status: 409 });
  busy = name;
  try { return await fn(); } finally { busy = null; }
}

async function withRadio(address, fn) {
  const steps = [];
  const link = await openRadio(address, (m) => steps.push(m));
  try {
    const radio = await connectRadio(link, (m) => steps.push(m));
    return await fn(link, radio, steps);
  } finally { await link.close(); }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://bridge');
  try {
    if (req.method === 'GET' && url.pathname === '/healthz') return send(res, 200, { ok: true, busy: !!busy });
    if (!authorized(req)) return send(res, 401, { error: 'unauthorized', message: 'Bridge token required.' });

    // Listening through the SDR (if there is one): an MP3 stream of a GMRS channel, or "scan".
    if (req.method === 'GET' && url.pathname === '/api/listen/status') return send(res, 200, listener.status());
    if (req.method === 'GET' && url.pathname === '/api/listen') {
      const choice = url.searchParams.get('ch') || 'scan';
      if (!frequencies(choice)) return send(res, 400, { error: 'bad_channel', message: 'Pick a GMRS channel 1-22, or scan.' });
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      const detach = listener.attach(choice, res);
      req.on('close', detach);
      return;
    }
    // Talking through a radio with an audio cable plugged into this machine: one short recording per request.
    if (req.method === 'GET' && url.pathname === '/api/talk/status') return send(res, 200, talker.status());
    if (req.method === 'POST' && url.pathname === '/api/talk') {
      let size = 0; const parts = [];
      for await (const c of req) { size += c.length; if (size > 4 * 1024 * 1024) return send(res, 413, { error: 'too_large', message: 'That recording is too long.' }); parts.push(c); }
      try { return send(res, 200, await talker.transmit(Buffer.concat(parts))); }
      catch (e) { if (e.code) return send(res, e.status || 502, { error: e.code, message: e.message }); throw e; }
    }
    if (req.method === 'GET' && url.pathname === '/api/radios') {
      return send(res, 200, { radios: await job('scan', () => scan(8000)) });
    }
    if (req.method === 'POST' && url.pathname === '/api/read') {
      const { address } = await body(req);
      if (!isAddress(address)) return send(res, 400, { error: 'bad_address', message: 'Give the radio\'s Bluetooth address.' });
      const out = await job('read', () => withRadio(address, async (link, radio) => {
        setLayout(radio.id);
        const img = await download(link);
        log(`read ${radio.model} ${address}`);
        return { id: radio.id, model: radio.model, image: Buffer.from(img).toString('base64') };
      }));
      return send(res, 200, out);
    }
    if (req.method === 'POST' && url.pathname === '/api/write') {
      const { address, image, expectId } = await body(req, 32 * 1024);
      if (!isAddress(address)) return send(res, 400, { error: 'bad_address', message: 'Give the radio\'s Bluetooth address.' });
      const img = new Uint8Array(Buffer.from(String(image || ''), 'base64'));
      if (img.length !== MEM_SIZE) return send(res, 400, { error: 'bad_image', message: `Image must be ${MEM_SIZE} bytes.` });
      const out = await job('write', () => withRadio(address, async (link, radio) => {
        if (expectId && radio.id !== expectId) throw Object.assign(new Error(`That is a ${radio.model}, not the radio that was read. Nothing written.`), { status: 409 });
        if (!WRITE_OK.includes(radio.id)) throw Object.assign(new Error(`Writing to the ${radio.model} is turned off until its layout is checked.`), { status: 409 });
        await upload(link, img);
        log(`wrote ${radio.model} ${address}`);
        return { ok: true };
      }));
      return send(res, 200, out);
    }
    send(res, 404, { error: 'not_found', message: 'No such route.' });
  } catch (e) {
    log('error', req.method, url.pathname, e.message);
    send(res, e.status || 502, { error: 'radio_error', message: e.message });
  }
}).listen(PORT, HOST, () => log(`radio bridge on ${HOST}:${PORT}`));
