// Byte links to the radio: Web Bluetooth (the radio's built-in Bluetooth) and Web Serial (USB cable).
// Both expose write(Uint8Array) and read(count, timeoutMs) -> Uint8Array.

class ByteQueue {
  constructor() { this.buf = []; this.waiters = []; }
  push(bytes) { for (const b of bytes) this.buf.push(b); this.wake(); }
  wake() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  clear() { this.buf = []; }
  async read(count, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (this.buf.length < count) {
      const left = end - Date.now();
      if (left <= 0) break;
      await new Promise((res) => { const t = setTimeout(res, left); this.waiters.push(() => { clearTimeout(t); res(); }); });
    }
    return new Uint8Array(this.buf.splice(0, count));
  }
}

// Common BLE serial-bridge services. The radio's module is found by looking for a
// characteristic that can notify and one that can be written.
const BLE_SERVICES = [
  0xffe0, 0xfff0, 0xff00, 0xffd0, 0xae30, 0x18f0,
  '0000ffe0-0000-1000-8000-00805f9b34fb',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip transparent UART
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
];

export async function openBluetooth(log = () => {}) {
  if (!navigator.bluetooth) throw new Error('This browser has no Web Bluetooth. Use Chrome on Android, Windows or Mac (not iPhone).');
  const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES });
  log(`Device: ${device.name || '(no name)'}`);
  const server = await device.gatt.connect();
  const services = await server.getPrimaryServices();
  let rxChar = null, txChar = null;
  for (const s of services) {
    const chars = await s.getCharacteristics();
    for (const c of chars) {
      const p = c.properties;
      log(`  ${s.uuid} / ${c.uuid}: ${['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => p[k]).join(',')}`);
      if (!rxChar && (p.notify || p.indicate)) rxChar = c;
      if (!txChar && (p.writeWithoutResponse || p.write)) txChar = c;
    }
  }
  if (!rxChar || !txChar) { server.disconnect(); throw new Error('No serial service found on this device. Is it the radio?'); }
  log(`Using notify ${rxChar.uuid}, write ${txChar.uuid}`);
  const q = new ByteQueue();
  rxChar.addEventListener('characteristicvaluechanged', (e) => q.push(new Uint8Array(e.target.value.buffer)));
  await rxChar.startNotifications();
  const noResp = txChar.properties.writeWithoutResponse;
  return {
    name: device.name || 'Bluetooth radio',
    async write(bytes) {
      for (let i = 0; i < bytes.length; i += 20) {
        const part = bytes.slice(i, i + 20);
        if (noResp) await txChar.writeValueWithoutResponse(part); else await txChar.writeValueWithResponse(part);
      }
    },
    read: (n, t) => q.read(n, t),
    clear: () => q.clear(),
    async close() { try { await rxChar.stopNotifications(); } catch {} server.disconnect(); },
  };
}

export async function openSerial(log = () => {}) {
  if (!navigator.serial) throw new Error('This browser has no Web Serial. Use Chrome or Edge on a computer.');
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 38400 });
  log('Serial port open at 38400 baud');
  const q = new ByteQueue();
  const reader = port.readable.getReader();
  (async () => {
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; q.push(value); } } catch {}
  })();
  const writer = port.writable.getWriter();
  return {
    name: 'USB cable',
    write: (bytes) => writer.write(bytes),
    read: (n, t) => q.read(n, t),
    clear: () => q.clear(),
    async close() { try { await reader.cancel(); reader.releaseLock(); writer.releaseLock(); await port.close(); } catch {} },
  };
}
