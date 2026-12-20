import { MEM_SIZE, CHANNELS, POWER, setLayout, readAll, writeChannel, toneText, parseTone, firmwareTag, powerOnMessage, setPowerOnMessage } from './codec.js';
import { connectRadio, download, upload, WRITE_OK } from './protocol.js';
import { openBluetooth, openSerial } from './links.js';
import { legalCheck, planFor, REPEATER_OUTPUTS, GMRS } from './gmrs.js';
import { homeStatus, listRadios, readHome, writeHome, listenUrl, talkStatus, sendTalk } from './home.js';

const $ = (id) => document.getElementById(id);
const state = { link: null, opener: null, home: null, radio: null, original: null, img: null, channels: [], dirty: new Set() };

function log(msg) { const el = $('log'); el.textContent += msg + '\n'; el.scrollTop = el.scrollHeight; }
function status(msg) { $('status').textContent = msg; }
function progress(done, total) { const p = $('prog'); p.hidden = done >= total; p.max = total; p.value = done; }
function busy(on) { for (const b of document.querySelectorAll('button')) b.disabled = on; }

async function withLink(opener, fn) {
  busy(true);
  try {
    if (!state.link) { state.link = await opener(log); state.opener = opener; }
    state.link.clear();
    return await fn(state.link);
  } catch (e) {
    log('Error: ' + e.message);
    status(e.message);
    if (state.link) { await state.link.close(); state.link = null; }
    throw e;
  } finally { busy(false); }
}

async function readRadio(opener) {
  await withLink(opener, async (link) => {
    status('Talking to the radio…');
    const r = await connectRadio(link, log);
    state.radio = r;
    status(`Found ${r.model}. Reading…`);
    setLayout(r.id);
    const img = await download(link, progress);
    loadImage(img, `${r.model} over ${link.name}`);
    downloadFile(img, backupName('before'));
    status(`Read ${r.model}. A backup of it was saved to your downloads.`);
  });
}

async function readThroughHome() {
  busy(true);
  try {
    status('Asking the home server which radios it can hear…');
    const radios = await listRadios();
    if (!radios.length) throw new Error('The home server hears no radio. Turn the radio on with Bluetooth on, keep it near the server, and close any app connected to it.');
    let pick = radios[0];
    if (radios.length > 1) {
      const n = Number(prompt(radios.map((r, i) => `${i + 1}. ${r.name} (${r.address})`).join('\n') + '\n\nWhich radio?', '1'));
      pick = radios[n - 1];
      if (!pick) { status('No radio chosen.'); return; }
    }
    log(`Home server: reading ${pick.name} (${pick.address})`);
    status(`Reading ${pick.name} through the home server. This takes about 30 seconds…`);
    const r = await readHome(pick.address);
    state.link = null; state.opener = null;
    state.home = { address: pick.address };
    state.radio = { id: r.id, model: r.model };
    setLayout(r.id);
    loadImage(r.img, `${r.model} through the home server`);
    downloadFile(r.img, backupName('before'));
    status(`Read ${r.model}. A backup of it was saved to your downloads.`);
  } catch (e) {
    log('Error: ' + e.message);
    status(e.status === 401 ? 'Your sign-in ended. Reload the page to sign in again.' : e.message);
  } finally { busy(false); }
}

function loadImage(img, source) {
  state.original = img.slice();
  state.img = img;
  state.channels = readAll(img);
  state.dirty.clear();
  const fw = firmwareTag(img);
  $('facts').innerHTML = '';
  const fact = (k, v) => { const s = document.createElement('span'); s.innerHTML = `<b>${k}:</b> `; s.append(v); $('facts').append(s); };
  fact('Radio', source);
  if (fw) fact('Firmware tag', fw);
  fact('Channels in use', String(state.channels.filter((c) => !c.empty).length));
  $('ponMsg').value = powerOnMessage(img);
  $('edit').hidden = false;
  $('write').hidden = false;
  render();
}

function render() {
  const showEmpty = $('showEmpty').checked;
  const tb = $('rows');
  tb.innerHTML = '';
  for (const c of state.channels) {
    if (c.empty && !showEmpty) continue;
    const tr = document.createElement('tr');
    if (state.dirty.has(c.number)) tr.className = 'changed';
    const td = (child) => { const d = document.createElement('td'); if (child !== undefined) d.append(child); tr.append(d); return d; };
    td(String(c.number));
    if (c.empty) {
      td('—'); for (let i = 0; i < 8; i++) td();
      tb.append(tr); continue;
    }
    const fixed = state.radio?.model?.includes('GMRS') && c.number <= 30;
    td(input('name', c.name, (v) => edit(c, { name: v.slice(0, 8) }), { maxLength: 8 }));
    td(fixed ? c.rxMHz.toFixed(4) : input('freq', c.rxMHz.toFixed(4), (v) => edit(c, { rxMHz: Number(v) })));
    td(c.txMHz === null ? 'off' : fixed ? c.txMHz.toFixed(4) : input('freq', c.txMHz.toFixed(4), (v) => edit(c, { txMHz: v.trim() === '' ? null : Number(v) })));
    const pw = document.createElement('select');
    for (const p of POWER) pw.append(new Option(p, p, false, p === c.power));
    pw.onchange = () => edit(c, { power: pw.value });
    td(pw);
    td(checkbox(c.narrow, (v) => edit(c, { narrow: v })));
    td(input('tone', toneText(c.rxTone), (v) => edit(c, { rxTone: parseTone(v) })));
    td(input('tone', toneText(c.txTone), (v) => edit(c, { txTone: parseTone(v) })));
    td(checkbox(c.scan, (v) => edit(c, { scan: v })));
    const w = td(legalCheck(c).join('; '));
    w.className = 'warn';
    tb.append(tr);
  }
}

function input(cls, value, onChange, props = {}) {
  const el = document.createElement('input');
  el.className = cls; el.value = value; Object.assign(el, props);
  el.onchange = () => { try { onChange(el.value); } catch (e) { alert(e.message); el.value = value; } };
  return el;
}
function checkbox(on, onChange) {
  const el = document.createElement('input'); el.type = 'checkbox'; el.checked = on;
  el.onchange = () => onChange(el.checked); return el;
}

function edit(c, changes) {
  Object.assign(c, changes);
  writeChannel(state.img, c);
  state.dirty.add(c.number);
  render();
}

function applyPlan() {
  let n = 0;
  for (const c of state.channels) {
    const p = planFor(c);
    if (!p) continue;
    if (c.name !== p.name || c.power !== p.power || c.narrow !== p.narrow) { edit(c, p); n++; }
  }
  status(n ? `GMRS plan applied to ${n} channels. Nothing is on the radio until you write it.` : 'The channels already match the GMRS plan.');
}

function addRepeater() {
  const out = Number($('rptCh').value);
  let tone;
  try { tone = parseTone($('rptTone').value); } catch (e) { alert(e.message); return; }
  const g = GMRS.find((x) => x.mhz === out);
  const slot = state.channels.find((c) => c.empty && c.number >= 31 && c.number <= 54)
    || state.channels.find((c) => c.empty && c.number > 54);
  if (!slot) { alert('No empty channel left.'); return; }
  const name = ($('rptName').value.trim() || `RPT ${g.ch}`).slice(0, 8);
  Object.assign(slot, { empty: false, rxMHz: out, txMHz: Math.round((out + 5) * 1e4) / 1e4, name, power: 'High', narrow: false, rxTone: tone, txTone: tone, scan: true, bcl: false });
  writeChannel(state.img, slot);
  state.dirty.add(slot.number);
  $('showEmpty').checked = false;
  render();
  status(`Added ${name} on channel ${slot.number}.`);
}

async function writeRadio() {
  if (!state.opener && !state.home) { alert('Read the radio first, so this is written back to the same radio.'); return; }
  if (state.radio && !WRITE_OK.includes(state.radio.id)) { alert(`Writing to the ${state.radio.model} is turned off until its memory layout is checked. Reading is safe.`); return; }
  setPowerOnMessage(state.img, $('ponMsg').value);
  const problems = state.channels.flatMap((c) => legalCheck(c).map((p) => `Ch ${c.number}: ${p}`));
  if (problems.length && !confirm(`Some channels break GMRS rules:\n\n${problems.slice(0, 8).join('\n')}\n\nWrite anyway?`)) return;
  if (!confirm(`Write ${state.dirty.size} changed channel(s) to the radio?`)) return;
  if (state.home) {
    busy(true);
    try {
      status('Writing through the home server…');
      await writeHome(state.home.address, state.img, state.radio?.id);
      state.original = state.img.slice();
      state.dirty.clear();
      render();
      status('Written. The radio restarts with the new channels.');
    } catch (e) { log('Error: ' + e.message); status(e.message); } finally { busy(false); }
    return;
  }
  try {
    await withLink(state.opener, async (link) => {
      status('Talking to the radio…');
      const r = await connectRadio(link, log);
      if (state.radio && r.id !== state.radio.id) throw new Error(`This is a ${r.model}, not the ${state.radio.model} that was read. Nothing written.`);
      status('Writing…');
      await upload(link, state.img, progress);
      state.original = state.img.slice();
      state.dirty.clear();
      render();
      status('Written. The radio restarts with the new channels.');
    });
  } catch (e) {
    status(e.message + ' If the radio stopped answering, turn it off and on, then try again.');
  }
}

function backupName(tag) {
  const d = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return `td-h8-${tag}-${d}.img`;
}
function downloadFile(bytes, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---- wire up ----
for (const f of REPEATER_OUTPUTS) {
  const g = GMRS.find((x) => x.mhz === f);
  $('rptCh').append(new Option(`${g.ch}R (${f.toFixed(3)})`, f));
}
$('btBle').onclick = () => { state.home = null; readRadio(openBluetooth).catch(() => {}); };
$('btSerial').onclick = () => { state.home = null; readRadio(openSerial).catch(() => {}); };
$('btHome').onclick = readThroughHome;
homeStatus().then((h) => {
  if (!h.available) return;
  const who = $('who');
  who.hidden = false;
  if (!h.signedIn) {
    who.textContent = 'The home server needs you to sign in. ';
    const a = document.createElement('a'); a.href = h.signin; a.textContent = 'Sign in'; who.append(a);
    return;
  }
  if (!h.owner) { who.textContent = `Signed in as ${h.name}. Only the owner can use the home server.`; return; }
  $('btHome').hidden = false;
  setupListen();
  setupTalk();
  $('btBle').classList.remove('primary');
  who.textContent = `Signed in as ${h.name}. The home server can reach a radio near it, from anywhere.`;
});
function setupListen() {
  const sel = $('lsCh');
  sel.add(new Option('Scan 462 MHz channels', 'scan'));
  for (const g of GMRS) sel.add(new Option(`${g.ch} — ${g.mhz} MHz`, String(g.ch)));
  const audio = $('lsAudio'), btn = $('btListen');
  const stop = () => { $('status').textContent = ''; audio.pause(); audio.removeAttribute('src'); audio.load(); audio.hidden = true; btn.textContent = 'Listen'; };
  const say = (t) => { $('status').textContent = t; };
  const play = () => { audio.src = listenUrl(sel.value); audio.hidden = false; btn.textContent = 'Stop';
    say('Starting the receiver… sound comes in a few seconds.');
    audio.play().catch((e) => { stop(); say('Could not start listening: ' + e.message); }); };
  audio.onplaying = () => say(`Listening on ${sel.options[sel.selectedIndex].text}.`);
  btn.onclick = () => (audio.hidden ? play() : stop());
  sel.onchange = () => { if (!audio.hidden) play(); };
  audio.onerror = () => { if (!audio.hidden) { stop(); $('status').textContent = 'Listening stopped: the home receiver is not answering.'; } };
  $('listen').hidden = false;
}
// Hold to talk: records while the button is held, then sends the recording to the radio at home in one piece.
async function setupTalk() {
  const btn = $('btTalk'), note = $('talkNote');
  $('talk').hidden = false;
  const MAX_MS = 60_000;
  let st;
  try { st = await talkStatus(); } catch (e) { note.textContent = 'The home server could not say whether it can talk: ' + e.message; return; }
  if (!st.device) { note.textContent = 'Waiting for the audio cable: plug it into a TD-H8 and the home server, and this button turns on.'; return; }
  if (!st.callsign) { note.textContent = `Cable found (${st.cable}). Waiting for your call sign to be added to the home server.`; return; }
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) { note.textContent = 'This browser cannot record from the microphone.'; return; }
  note.textContent = `Ready: ${st.cable}, keyed ${st.keying}.`;
  btn.disabled = false;
  let mic = null, rec = null, chunks = [], began = 0, cap = null;
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const begin = async (ev) => {
    ev.preventDefault();
    if (rec || btn.disabled) return;
    try { mic ||= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) { note.textContent = 'The microphone is not allowed: ' + e.message; return; }
    chunks = []; rec = new MediaRecorder(mic, type ? { mimeType: type } : undefined);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = send;
    rec.start(); began = Date.now();
    btn.classList.add('live'); btn.textContent = 'Recording… let go to send';
    cap = setTimeout(end, MAX_MS);
  };
  const end = () => { clearTimeout(cap); if (rec && rec.state === 'recording') rec.stop(); };
  async function send() {
    const held = Date.now() - began, blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' });
    rec = null; btn.classList.remove('live');
    if (held < 400) { btn.textContent = 'Hold to talk'; note.textContent = 'Hold the button while you speak.'; return; }
    btn.disabled = true; btn.textContent = 'Sending…';
    note.textContent = 'The radio at home is transmitting…';
    try { const r = await sendTalk(blob); note.textContent = `Sent: ${r.seconds} seconds on the air${r.identified ? ', with your call sign' : ''}.`; }
    catch (e) { note.textContent = 'Not sent: ' + e.message; }
    finally { btn.disabled = false; btn.textContent = 'Hold to talk'; }
  }
  btn.addEventListener('pointerdown', begin);
  for (const e of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(e, end);
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
$('btOpen').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; if (!f) return;
  const buf = new Uint8Array(await f.arrayBuffer());
  if (buf.length !== MEM_SIZE) { status(`That file is ${buf.length} bytes; a TD-H8 backup is ${MEM_SIZE}.`); return; }
  loadImage(buf, `backup file ${f.name}`);
  status('Backup opened. Connect to the radio to write it back.');
};
$('btPlan').onclick = applyPlan;
$('btRpt').onclick = addRepeater;
$('showEmpty').onchange = render;
$('btBackup').onclick = () => { setPowerOnMessage(state.img, $('ponMsg').value); downloadFile(state.img, backupName('edited')); };
$('btWrite').onclick = writeRadio;
if (!navigator.bluetooth) log('Web Bluetooth is not available in this browser.');
log(`Ready. ${CHANNELS} channels.`);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch((e) => log('Offline mode unavailable: ' + e.message));
