// GMRS channel facts (47 CFR 95.1763 / 95.1767) and the family channel plan.

const mhz = (x) => Math.round(x * 1e4) / 1e4;

// 22 GMRS channels: 1-7 and 15-22 at 462 MHz, 8-14 at 467 MHz (interstitial).
export const GMRS = [];
for (let i = 0; i < 7; i++) GMRS.push({ ch: i + 1, mhz: mhz(462.5625 + 0.025 * i) });
for (let i = 0; i < 7; i++) GMRS.push({ ch: i + 8, mhz: mhz(467.5625 + 0.025 * i) });
for (let i = 0; i < 8; i++) GMRS.push({ ch: i + 15, mhz: mhz(462.55 + 0.025 * i) });

export function gmrsChannelFor(rxMHz) {
  const f = mhz(rxMHz);
  return GMRS.find((g) => g.mhz === f) || null;
}

// Repeater outputs are the 462 MHz main channels 15-22; inputs are +5 MHz.
export const REPEATER_OUTPUTS = GMRS.filter((g) => g.ch >= 15).map((g) => g.mhz);

// What the rules allow on each channel, for the radio's two power levels (Low 1 W, High 8-10 W).
export function legalCheck(c) {
  if (c.empty || c.txMHz === null) return [];
  const problems = [];
  const tx = gmrsChannelFor(c.txMHz);
  const rptIn = REPEATER_OUTPUTS.some((o) => mhz(o + 5) === mhz(c.txMHz));
  if (!tx && !rptIn) problems.push(`transmits on ${c.txMHz.toFixed(4)}, which isn't a GMRS frequency`);
  if (tx && tx.ch <= 7 && c.power === 'High') problems.push('channels 1-7 allow 5 W at most: set power to Low');
  if (tx && tx.ch >= 8 && tx.ch <= 14) {
    if (c.power === 'High') problems.push('channels 8-14 allow 0.5 W: set power to Low');
    if (!c.narrow) problems.push('channels 8-14 must be narrow');
  }
  return problems;
}

// Suggested name and power for a channel by its frequency. Frequencies are never changed:
// the GMRS radio fixes channels 1-30 itself.
export function planFor(c) {
  if (c.empty) return null;
  const rx = gmrsChannelFor(c.rxMHz);
  if (!rx) return null;
  const isRepeater = c.txMHz !== null && mhz(c.txMHz) === mhz(c.rxMHz + 5);
  if (isRepeater) return { name: `RPT ${rx.ch}`.slice(0, 8), power: 'High', narrow: false };
  if (rx.ch <= 7) return { name: `GMRS ${rx.ch}`, power: 'Low', narrow: false };
  if (rx.ch <= 14) return { name: `GMRS ${rx.ch}`, power: 'Low', narrow: true };
  return { name: `GMRS ${rx.ch}`, power: 'High', narrow: false };
}
