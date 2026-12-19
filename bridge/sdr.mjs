// Listening through an RTL-SDR: rtl_fm demodulates one GMRS channel (or scans the 462 MHz ones), ffmpeg turns it
// into an MP3 stream, and every listener gets the same stream. Receive only: an RTL-SDR has no transmitter.
// One tuner, so one channel at a time for everyone: asking for another channel retunes for all listeners.
import { spawn } from 'node:child_process';
import { GMRS } from '../src/gmrs.js';

const RATE = 12500;              // narrowband FM audio rate rtl_fm hands to ffmpeg
const SQUELCH = Number(process.env.SDR_SQUELCH || 40);
const GAIN = process.env.SDR_GAIN || '';      // empty: automatic
const IDLE_MS = 5000;            // stop the SDR this long after the last listener leaves

// "scan": the 462 MHz channels a TD-H8 can transmit on at full power (1-7, 15-22); rtl_fm holds on any that opens.
export const SCAN = GMRS.filter((g) => g.mhz < 463).map((g) => g.mhz);

export function frequencies(choice) {
  if (choice === 'scan') return SCAN;
  const g = GMRS.find((x) => String(x.ch) === String(choice));
  return g ? [g.mhz] : null;
}

export function createListener({ log = () => {}, spawnImpl = spawn } = {}) {
  let current = null;            // { choice, rtl, ffmpeg }
  const clients = new Set();
  let idleTimer = null;

  function stop() {
    if (!current) return;
    const { rtl, ffmpeg, choice } = current;
    current = null;
    rtl.kill('SIGTERM'); ffmpeg.kill('SIGTERM');
    log(`sdr stopped (${choice})`);
  }

  function start(choice) {
    stop();
    const freqs = frequencies(choice);
    const args = ['-M', 'fm', ...freqs.flatMap((f) => ['-f', `${f}M`]), '-s', String(RATE), '-l', String(SQUELCH), '-E', 'pad'];
    if (GAIN) args.push('-g', GAIN);
    const rtl = spawnImpl('rtl_fm', args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const ffmpeg = spawnImpl('ffmpeg', ['-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
      '-af', 'highpass=f=300,lowpass=f=3000', '-ar', '22050', '-f', 'mp3', '-b:a', '32k', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
    rtl.stdout.pipe(ffmpeg.stdin);
    ffmpeg.stdin.on('error', () => {});
    const me = { choice, rtl, ffmpeg };
    current = me;
    ffmpeg.stdout.on('data', (chunk) => { for (const c of clients) c.write(chunk); });
    const ended = (what) => () => {
      if (current !== me) return;
      log(`sdr ${what} exited; ending ${clients.size} listener(s)`);
      stop();
      for (const c of clients) c.end();
      clients.clear();
    };
    rtl.on('exit', ended('rtl_fm')); ffmpeg.on('exit', ended('ffmpeg'));
    rtl.on('error', ended('rtl_fm')); ffmpeg.on('error', ended('ffmpeg'));
    log(`sdr listening on ${choice} (${freqs.join(', ')} MHz)`);
  }

  return {
    status: () => ({ channel: current?.choice ?? null, listeners: clients.size }),
    // Adds a listener (a writable such as an HTTP response) on `choice`, retuning if needed. Returns a detach function.
    attach(choice, out) {
      if (!frequencies(choice)) throw Object.assign(new Error('Pick a GMRS channel 1-22, or scan.'), { status: 400 });
      clearTimeout(idleTimer);
      if (!current || current.choice !== String(choice)) start(String(choice));
      clients.add(out);
      return () => {
        clients.delete(out);
        if (!clients.size) { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!clients.size) stop(); }, IDLE_MS); }
      };
    },
    close() { clearTimeout(idleTimer); stop(); for (const c of clients) c.end(); clients.clear(); },
  };
}
