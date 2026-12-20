// Listening through an RTL-SDR: rtl_fm demodulates one GMRS channel (or scans the 462 MHz ones), ffmpeg turns it
// into an MP3 stream, and every listener gets the same stream. Receive only: an RTL-SDR has no transmitter.
// One tuner, so one channel at a time for everyone: asking for another channel retunes for all listeners.
import { spawn } from 'node:child_process';
import { GMRS } from '../src/gmrs.js';

const RATE = 12500;              // narrowband FM audio rate rtl_fm hands to ffmpeg
// Measured 2026-12-19 on the home SDR (telescopic whip, indoors): at gain 30, squelch 40 already shuts out the static
// on an idle channel; 50 leaves a margin. Automatic gain needed about 80, so a fixed gain keeps weak voices audible.
const SQUELCH = Number(process.env.SDR_SQUELCH || 50);
const GAIN = process.env.SDR_GAIN ?? '30';     // empty string: automatic
const TICK_MS = 100;             // with the squelch shut rtl_fm sends nothing; fill each quiet tick with silence
const SILENCE = Buffer.alloc((RATE * 2 * TICK_MS) / 1000);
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
  let released = Promise.resolve(); // settles once the last rtl_fm has exited and let go of the tuner
  let generation = 0;

  function stop() {
    if (!current) return;
    const { rtl, ffmpeg, choice } = current;
    current = null;
    released = new Promise((done) => {
      if (rtl.exitCode !== null || rtl.signalCode !== null) return done();
      rtl.once('exit', done); rtl.once('error', done);
      setTimeout(() => { rtl.kill('SIGKILL'); done(); }, 3000).unref?.();
    });
    rtl.kill('SIGTERM'); ffmpeg.kill('SIGTERM');
    log(`sdr stopped (${choice})`);
  }

  // Retunes to `choice`: waits for the previous rtl_fm to release the tuner, since only one program can hold it.
  // A tuner that is still busy makes rtl_fm exit at once; that is retried a few times before the listeners are ended.
  function start(choice, tries = 3) {
    stop();
    const gen = ++generation;
    const placeholder = { choice, rtl: null, ffmpeg: null };
    current = placeholder;
    released.then(() => {
      if (generation !== gen) return;
      const freqs = frequencies(choice);
      const args = ['-M', 'fm', ...freqs.flatMap((f) => ['-f', `${f}M`]), '-s', String(RATE), '-l', String(SQUELCH), '-E', 'pad'];
      if (GAIN) args.push('-g', GAIN);
      const rtl = spawnImpl('rtl_fm', args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const ffmpeg = spawnImpl('ffmpeg', ['-loglevel', 'error', '-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', 'pipe:0',
        '-af', 'highpass=f=300,lowpass=f=3000,afftdn=nf=-25', '-ar', '22050', '-f', 'mp3', '-b:a', '32k', 'pipe:1'], { stdio: ['pipe', 'pipe', 'ignore'] });
      // A steady stream for the listeners: rtl_fm's audio when a channel is open, silence while the squelch is shut.
      let heard = false;
      rtl.stdout.on('data', (chunk) => { heard = true; ffmpeg.stdin.write(chunk); });
      const pump = setInterval(() => { if (!heard) ffmpeg.stdin.write(SILENCE); heard = false; }, TICK_MS);
      rtl.once('exit', () => clearInterval(pump));
      ffmpeg.stdin.on('error', () => {});
      const me = { choice, rtl, ffmpeg };
      current = me;
      const began = Date.now();
      ffmpeg.stdout.on('data', (chunk) => { for (const c of clients) c.write(chunk); });
      let done = false;
      const ended = (what) => () => {
        if (done || current !== me) return;
        done = true;
        if (Date.now() - began < 3000 && tries > 1 && clients.size) {
          log(`sdr ${what} exited at start (tuner busy?); retrying`);
          current = null; rtl.kill('SIGTERM'); ffmpeg.kill('SIGTERM');
          released = new Promise((r) => setTimeout(r, 1000));
          start(choice, tries - 1);
          return;
        }
        log(`sdr ${what} exited; ending ${clients.size} listener(s)`);
        stop();
        for (const c of clients) c.end();
        clients.clear();
      };
      rtl.on('exit', ended('rtl_fm')); ffmpeg.on('exit', ended('ffmpeg'));
      rtl.on('error', ended('rtl_fm')); ffmpeg.on('error', ended('ffmpeg'));
      log(`sdr listening on ${choice} (${freqs.join(', ')} MHz)`);
    });
  }

  function stopPlaceholderSafe() { if (current && !current.rtl) { generation++; current = null; } else stop(); }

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
        if (!clients.size) { clearTimeout(idleTimer); idleTimer = setTimeout(() => { if (!clients.size) stopPlaceholderSafe(); }, IDLE_MS); }
      };
    },
    close() { clearTimeout(idleTimer); stopPlaceholderSafe(); for (const c of clients) c.end(); clients.clear(); },
  };
}
