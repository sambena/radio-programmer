// The home server: a bridge (bridge/) next to the radio, reached through a signed-in web app that serves this page
// and forwards api/bridge/* to it. On a plain static copy of the page these routes don't exist and the option stays hidden.
const BASE = 'api/bridge/';

async function call(path, body) {
  const res = await fetch(BASE + path, body === undefined
    ? { credentials: 'same-origin' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-cave-request': '1' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `The home server answered ${res.status}.`), { status: res.status, code: data.error });
  return data;
}

// { available: false } on a static copy; otherwise { available: true, signedIn, name, owner, signin }.
export async function homeStatus() {
  try {
    const res = await fetch(BASE + 'status', { credentials: 'same-origin' });
    if (res.status === 404) return { available: false };
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) return { available: true, signedIn: false, signin: data.signin || 'auth/login' };
    if (!res.ok) return { available: false };
    return { available: true, signedIn: true, ...data };
  } catch { return { available: false }; }
}

export const listRadios = () => call('radios').then((d) => d.radios);

export async function readHome(address) {
  const d = await call('read', { address });
  const img = Uint8Array.from(atob(d.image), (c) => c.charCodeAt(0));
  return { id: d.id, model: d.model, img };
}

export async function writeHome(address, img, expectId) {
  let s = '';
  for (let i = 0; i < img.length; i += 0x8000) s += String.fromCharCode(...img.subarray(i, i + 0x8000));
  return call('write', { address, image: btoa(s), expectId });
}

// The SDR next to the home server, as an MP3 stream of a GMRS channel (1-22) or "scan".
export function listenUrl(ch) { return BASE + 'listen?ch=' + encodeURIComponent(ch); }

// Talking through the radio at home: whether a cable and call sign are set up, and sending one recording.
export const talkStatus = () => call('talk/status');

export async function sendTalk(blob) {
  const res = await fetch(BASE + 'talk', { method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': (blob.type || 'audio/webm').split(';')[0], 'x-cave-request': '1' }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `The home server answered ${res.status}.`), { status: res.status, code: data.error });
  return data;
}
