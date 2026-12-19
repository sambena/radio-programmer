// BlueZ (Linux) Bluetooth link to a TD-H8, with the same write/read interface as the browser links.
import NodeBle from 'node-ble';

const SERVICE = '0000ff00-0000-1000-8000-00805f9b34fb';
const NOTIFY = '0000ff01-0000-1000-8000-00805f9b34fb';
const WRITE = '0000ff02-0000-1000-8000-00805f9b34fb';

let ble = null;
async function adapter() {
  if (!ble) ble = NodeBle.createBluetooth();
  return ble.bluetooth.defaultAdapter();
}

// Radios seen in a short scan: [{ address, name }]
export async function scan(ms = 8000) {
  const a = await adapter();
  if (!(await a.isDiscovering())) await a.startDiscovery();
  await new Promise((r) => setTimeout(r, ms));
  const found = [];
  for (const address of await a.devices()) {
    try {
      const d = await a.getDevice(address);
      const name = await d.getName().catch(() => '');
      if (/^TD-H/i.test(name)) found.push({ address, name });
    } catch {}
  }
  await a.stopDiscovery().catch(() => {});
  return found;
}

export async function openRadio(address, log = () => {}) {
  const a = await adapter();
  if (!(await a.isDiscovering())) await a.startDiscovery().catch(() => {});
  const device = await a.waitDevice(address.toUpperCase(), 20000, 500);
  await a.stopDiscovery().catch(() => {});
  log(`Connecting to ${await device.getName().catch(() => address)}`);
  await device.connect();
  const gatt = await device.gatt();
  const svc = await gatt.getPrimaryService(SERVICE);
  const rx = await svc.getCharacteristic(NOTIFY);
  const tx = await svc.getCharacteristic(WRITE);
  let buf = [], waiters = [];
  rx.on('valuechanged', (b) => { for (const x of b) buf.push(x); const w = waiters; waiters = []; w.forEach((f) => f()); });
  await rx.startNotifications();
  return {
    name: 'home server Bluetooth',
    async write(bytes) {
      for (let i = 0; i < bytes.length; i += 20) await tx.writeValue(Buffer.from(bytes.slice(i, i + 20)), { type: 'command' });
    },
    async read(count, timeoutMs) {
      const end = Date.now() + timeoutMs;
      while (buf.length < count) {
        const left = end - Date.now();
        if (left <= 0) break;
        await new Promise((res) => { const t = setTimeout(res, left); waiters.push(() => { clearTimeout(t); res(); }); });
      }
      return new Uint8Array(buf.splice(0, count));
    },
    clear() { buf = []; },
    async close() {
      try { await rx.stopNotifications(); } catch {}
      try { await device.disconnect(); } catch {}
    },
  };
}
