const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/renderer/protocol.js');

test('checksum byte 7 = 255 - (sum byte0..6 & 0xFF), dipad ke 64', () => {
  const p = T.encodeCmd([0x8f]);
  assert.strictEqual(p.length, 64);
  assert.strictEqual(p[7], 255 - 0x8f);
  const q = T.encodeCmd([0xd4, 3]);
  assert.strictEqual(q[7], 255 - ((0xd4 + 3) & 0xff));
});

test('option1 (DPI) encode -> decode round trip', () => {
  const dpis = [
    { isOpen: true, x: 400, y: 400, rgb: 0xff0000 },
    { isOpen: true, x: 42000, y: 42000, rgb: 0x00ff00 },
    { isOpen: false, x: 1600, y: 1600, rgb: 0 },
  ];
  const buf = T.encodeOption1(2, 1, dpis);
  assert.deepStrictEqual([buf[0], buf[1], buf[2], buf[3]], [0x54, 2, 1, 3]);
  assert.deepStrictEqual([buf[10], buf[11]], [42000 & 255, 42000 >> 8]);
  const out = T.decodeOption1(buf);
  assert.strictEqual(out.current, 1);
  assert.deepStrictEqual(out.dpis[0], dpis[0]);
  assert.deepStrictEqual(out.dpis[1], dpis[1]);
  assert.deepStrictEqual(out.dpis[2], { isOpen: false, x: 0, y: 0, rgb: 0 });
});

test('option0 encode -> decode menjaga semua field', () => {
  const o = {
    profile: 3, reportRate: 8000, debounce: 4,
    mp: { lightOff: false, wheelLightOff: true, smooth: true, ledSelect: false, powerSaveMode: true,
      buttonChange: 1, wheelToButton: 10, buttonToWheel: 10, xSensitivity: 100, ySensitivity: 100,
      liftCutOff: 1, angleSnap: true, FPS: false },
    light: [1, 2, 3, 4, 5, 6, 7, 8],
    sleep: { time_bt: 300, deepTime_bt: 1680, time_24: 120, deepTime_24: 1680 },
    batteryColors: [0x000000, 0x112233],
    chargingSwitch: true,
  };
  const buf = T.encodeOption0(o);
  assert.strictEqual(buf[0], 0x53);
  assert.strictEqual(buf[9], 129); // 8000 Hz
  assert.deepStrictEqual([buf[17], buf[18]], [255, 8]);
  const d = T.decodeOption0(buf);
  assert.strictEqual(d.profile, 3);
  assert.strictEqual(d.reportRate, 8000);
  assert.strictEqual(d.debounce, 4);
  assert.deepStrictEqual(d.sleep, o.sleep);
  assert.deepStrictEqual(d.light, o.light);
  assert.strictEqual(d.mp.liftCutOff, 1);
  assert.strictEqual(d.mp.angleSnap, true);
  assert.strictEqual(d.mp.smooth, true);
  assert.strictEqual(d.mp.wheelLightOff, true);
  assert.strictEqual(d.mp.powerSaveMode, true);
  assert.strictEqual(d.chargingSwitch, true);
});

test('polling rate encoding sesuai web driver', () => {
  const enc = (r) => T.encodeOption0({ profile: 0, reportRate: r, debounce: 0, mp: {}, light: [],
    sleep: { time_bt: 0, deepTime_bt: 0, time_24: 0, deepTime_24: 0 }, batteryColors: [] })[9];
  assert.deepStrictEqual([125, 250, 500, 1000, 2000, 4000, 8000].map(enc), [8, 4, 2, 1, 132, 130, 129]);
});

test('key matrix dikirim 2 paket 56 byte dengan header benar', () => {
  const pk = T.encodeKeyMatrixPackets(5, T.DEFAULT_MATRIX);
  assert.strictEqual(pk.length, 2);
  assert.deepStrictEqual(Array.from(pk[0].slice(0, 5)), [9, 5, 64, 0, 0]);
  assert.deepStrictEqual(Array.from(pk[1].slice(0, 5)), [9, 5, 64, 0, 1]);
  assert.deepStrictEqual(Array.from(pk[0].slice(8, 12)), [1, 0, 240, 0]);
  assert.deepStrictEqual(Array.from(pk[1].slice(8, 16)), T.DEFAULT_MATRIX.slice(56, 64));
});

test('nama aksi tombol bawaan terdeteksi', () => {
  const names = T.BUTTONS.map(({ slot: i }) => T.actionName(T.DEFAULT_MATRIX.slice(i * 4, i * 4 + 4)));
  assert.deepStrictEqual(names, ['Left Click', 'Right Click', 'Forward', 'Back', 'Middle Click',
    'Wheel Up (scroll)', 'Wheel Down (scroll)']);
});

// ---- Transport dengan HID tiruan ----
function fakeHid(pid, reportId = 0) {
  const sent = [];
  let last = null;
  let pending = null;
  const optionResp = new Uint8Array(64);
  optionResp.set([0xd4, 0, 2, 2, 0, 0, 0, 0, 0x90, 0x01, 0x20, 0x03]); // DPI 400 & 800, aktif idx 2->dibatasi
  const hid = {
    vendorId: 0x3151, productId: pid, opened: false, isDongle: pid !== T.PID_WIRED,
    collections: [{ usagePage: 0xffff, featureReports: [{ reportId, items: [{ reportSize: 8, reportCount: 64 }] }] }],
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async sendFeatureReport(id, data) {
      sent.push({ id, data: Array.from(data) });
      last = data;
      if (![0xf7, 0xf6, 0xfc].includes(data[0])) pending = data;
    },
    async receiveFeatureReport() {
      let body;
      // Kabel: balas perintah terakhir. Dongle asli: selalu status F7, kecuali tepat setelah 0xFC.
      const src = !this.isDongle ? pending : last[0] === 0xfc ? pending : last;
      if (src[0] === 0xf7 || src[0] === 0xf6) { body = new Uint8Array(64); body.set([1, 0, 77, 0, 0, 1, 2]); }
      else if (src[0] === 0x8f) { body = new Uint8Array(64); body.set([0x8f]); new DataView(body.buffer).setUint32(1, 3109, true); }
      else body = optionResp;
      const out = reportId ? new Uint8Array([reportId, ...body]) : body;
      return new DataView(out.buffer);
    },
  };
  return { hid, sent };
}

test('kabel: query mengirim paket ber-checksum dan membaca ID', async () => {
  const { hid, sent } = fakeHid(T.PID_WIRED);
  const d = new T.TantoDevice(hid);
  assert.strictEqual(d.isDongle, false);
  assert.strictEqual(await d.getId(), 3109);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].data[7], 255 - 0x8f);
  const dpi = await d.getDpi(0);
  assert.deepStrictEqual(dpi.dpis.map((x) => x.x), [400, 800]);
});

test('dongle: cek status F7, pilih mouse F6, lalu perintah; report id dibuang', async () => {
  const { hid, sent } = fakeHid(0x5007, 6);
  const d = new T.TantoDevice(hid);
  assert.strictEqual(d.isDongle, true);
  assert.strictEqual(d.maxRate, 8000);
  const st = await d.dongleStatus();
  assert.deepStrictEqual(st, { mouseOnline: true, battery: 77, canRead: true, canSend: true });
  sent.length = 0;
  assert.strictEqual(await d.getId(), 3109);
  assert.deepStrictEqual(sent.map((s) => s.data[0]), [0xf7, 0xf6, 0x8f, 0xf7, 0xfc]);
  assert.strictEqual(sent[1].data[1], 5);
  assert.ok(sent.every((s) => s.id === 6));
  // cek status berkala lewat antrean tidak bertabrakan dengan perintah yang sedang jalan
  const [id, st2] = await Promise.all([d.getId(), d.pollDongle()]);
  assert.strictEqual(id, 3109);
  assert.strictEqual(st2.mouseOnline, true);
});

test('bluetooth: kirim output report [0x55, paket], baca balasan dari input report', async () => {
  const sent = [];
  const listeners = [];
  const reply = new Uint8Array(64); reply[0] = 0x8f; new DataView(reply.buffer).setUint32(1, 3109, true);
  const hid = {
    vendorId: 0x3151, productId: 0x402c, opened: false,
    collections: [
      { usagePage: 0x01, featureReports: [], outputReports: [] },
      { usagePage: 0xff55, featureReports: [], outputReports: [{ reportId: 6, items: [{ reportSize: 8, reportCount: 64 }] }] },
    ],
    addEventListener(_t, fn) { listeners.push(fn); },
    removeEventListener() {},
    async sendReport(id, data) {
      sent.push({ id, data: Array.from(data) });
      const body = data[0] === 0x77 ? [0x77, 88] : [0x55, ...reply.slice(0, 63)];
      setTimeout(() => listeners.forEach((f) => f({ data: new DataView(Uint8Array.from(body).buffer) })), 5);
    },
  };
  assert.ok(T.TantoDevice.matches(hid));
  const d = new T.TantoDevice(hid);
  assert.strictEqual(d.mode, 'bt');
  assert.strictEqual(await d.getId(), 3109);
  assert.strictEqual(sent[0].id, 6);
  assert.deepStrictEqual(sent[0].data.slice(0, 2), [0x55, 0x8f]);
  assert.strictEqual(sent[0].data[8], 255 - 0x8f); // checksum bergeser 1 karena awalan 0x55
  assert.strictEqual(await d.btBattery(), 88);
  // paket 64 byte + awalan harus muat: nol di ujung dibuang
  await d.setOption0(T.decodeOption0(T.encodeOption0({ profile: 0, reportRate: 1000, debounce: 0, mp: {}, light: [],
    sleep: { time_bt: 0, deepTime_bt: 0, time_24: 0, deepTime_24: 0 }, batteryColors: [] })));
  assert.strictEqual(sent.at(-1).data.length, 64);
});

// Paket asli dari Tanto PRO (BT, firmware ID3109_V302), dibandingkan dengan tampilan web driver
const hexb = (s) => Uint8Array.from(s.trim().split(/\s+/).map((x) => parseInt(x, 16)));
test('paket asli mouse cocok dengan nilai di web driver', () => {
  const o0 = T.decodeOption0(hexb(`d3 00 00 00 00 00 00 2c 00 84 02 00 00 00 0c 01 01 00 00 00 00 00 00 00
    03 03 04 07 ff 00 00 00 00 00 00 00 00 00 00 00 1e 00 05 00 78 00 05 00 00 00 64 64 02 00 00 00 00 00 00 00 00 00 00 00`));
  assert.strictEqual(o0.mp.liftCutOff, 2); // web: Silent Height 2mm
  assert.strictEqual(o0.debounce, 2); // web: slider debounce di posisi 2
  assert.strictEqual(o0.mp.wheelToButton, 1); // web: Scroll Emulation 1 ms
  assert.strictEqual(o0.mp.angleSnap, false); // web: Straight Correction off
  assert.strictEqual(o0.mp.smooth, false); // web: Ripple Correction off
  assert.strictEqual(o0.sleep.time_24, 120); // web: 2.4G Standby 120 s
  assert.strictEqual(o0.sleep.time_bt, 30); // web: Bluetooth Standby 30 s
  const o1 = T.decodeOption1(hexb(`d4 00 01 05 00 00 00 2b 90 01 20 03 40 06 60 09 80 0c 00 00 00 00 00 00
    90 01 20 03 40 06 60 09 80 0c 00 00 00 00 00 00 ff 00 00 00 ff 00 00 00 ff ff e6 00 64 95 ed 00 00 00 00 00 00 00 00 00`));
  assert.strictEqual(o1.current, 1); // web: DPI2 aktif
  assert.deepStrictEqual(o1.dpis.map((d) => d.x), [400, 800, 1600, 2400, 3200]);
  assert.deepStrictEqual(o1.dpis.map((d) => d.rgb.toString(16).padStart(6, '0')),
    ['ff0000', '00ff00', '0000ff', 'ffe600', '6495ed']); // merah, hijau, biru, kuning, biru muda
  // encode ulang tidak mengubah apa pun
  const re = T.decodeOption0(T.encodeOption0(o0));
  assert.deepStrictEqual(re, o0);
});

test('macro: format event sama dengan macroEventToByte web driver', () => {
  const buf = T.encodeMacro([
    { key: 4, down: true, delay: 50 }, // A turun, 50 ms
    { key: 4, down: false, delay: 300 }, // A naik, 300 ms (>127 -> 4 byte)
  ], 3);
  assert.deepStrictEqual(Array.from(buf.slice(0, 10)), [3, 0, 4, 128 + 50, 4, 0, 300 & 255, 300 >> 8, 0, 0]);
  const pk = T.encodeMacroPackets(7, buf);
  assert.strictEqual(pk.length, 1);
  assert.deepStrictEqual(Array.from(pk[0].slice(0, 5)), [0x16, 7, 0, 56, 1]);
  assert.deepStrictEqual(Array.from(pk[0].slice(8, 16)), Array.from(buf.slice(0, 8)));
  assert.deepStrictEqual(T.macroCode('toggle', 7), [9, 1, 7, 0]);
  // delay 0 dinaikkan ke 1 agar tidak ambigu dengan penanda delay panjang
  assert.strictEqual(T.encodeMacro([{ key: 5, down: true, delay: 0 }], 1)[3], 129);
});

test('macro panjang dikirim beberapa paket, paket terakhir ditandai', () => {
  const ev = Array.from({ length: 60 }, (_, i) => ({ key: 4 + (i % 26), down: i % 2 === 0, delay: 10 }));
  const pk = T.encodeMacroPackets(0, T.encodeMacro(ev, 1)); // 2 + 120 byte = 3 paket
  assert.deepStrictEqual(pk.map((p) => [p[2], p[4]]), [[0, 0], [1, 0], [2, 1]]);
});

test('combo key dan notifikasi mouse', () => {
  assert.deepStrictEqual(T.comboCode([224, 6]), [0, 0, 224, 6]); // Ctrl+C sama dengan tabel web
  assert.deepStrictEqual(T.comboCode([227, 225, 114]), [0, 227, 225, 114]);
  assert.deepStrictEqual(T.comboKeys([0, 0, 224, 6]), [224, 6]);
  assert.strictEqual(T.decodeNotify([12, 2, 0]), 'dpi');
  assert.strictEqual(T.decodeNotify([2, 1, 0]), 'rate');
  assert.strictEqual(T.decodeNotify([1, 0, 0]), 'profile');
  assert.strictEqual(T.decodeNotify([4, 0, 0]), undefined);
});

test('dongle 8K Tanto PRO (0x402D) dikenali, keyboard 0x502C tidak', () => {
  const coll = [{ usagePage: 0xffff, usage: 2, featureReports: [{ reportId: 0, items: [{ reportSize: 8, reportCount: 64 }] }], outputReports: [], inputReports: [] }];
  const dongle = { vendorId: 0x3151, productId: 0x402d, collections: coll };
  assert.ok(T.TantoDevice.matches(dongle));
  const d = new T.TantoDevice(dongle);
  assert.strictEqual(d.mode, 'dongle');
  assert.strictEqual(d.maxRate, 8000);
  assert.ok(!T.TantoDevice.matches({ vendorId: 0x3151, productId: 0x502c, collections: coll }));
});

test('dongle: notifikasi DPI dari interface vendor usage 1 (terpisah) diteruskan', async () => {
  const { hid } = fakeHid(0x402d);
  const listeners = [];
  const notifyHid = {
    vendorId: 0x3151, productId: 0x402d, opened: false,
    collections: [{ usagePage: 1, usage: 6, inputReports: [{ reportId: 1 }] },
      { usagePage: 0xffff, usage: 1, inputReports: [{ reportId: 8 }], featureReports: [], outputReports: [] }],
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    addEventListener(t, fn) { listeners.push(fn); },
    removeEventListener(t, fn) { listeners.splice(listeners.indexOf(fn), 1); },
  };
  const other = { ...notifyHid, productId: 0x502c, collections: notifyHid.collections };
  const d = new T.TantoDevice(hid);
  const got = [];
  d.onNotify = (type) => got.push(type);
  assert.strictEqual(await d.attachNotify([hid, notifyHid, other]), 1);
  assert.ok(notifyHid.opened);
  const ev = (id, bytes) => ({ reportId: id, data: new DataView(new Uint8Array(bytes).buffer) });
  listeners[0](ev(1, [0, 0, 4, 0])); // laporan keyboard: diabaikan
  listeners[0](ev(8, [12, 2, 0, 0]));
  await new Promise((r) => setTimeout(r, 350));
  assert.deepStrictEqual(got, ['dpi']);
  await d.close();
  assert.strictEqual(listeners.length, 0);
  assert.ok(!notifyHid.opened);
});
