// Protokol Fantech Tanto PRO (chip PAN1080, sensor PAW3950).
// Hasil analisa web driver https://qmk.top/v4/ (class CommonMsPan1080, file 603707c1.js).
// Kabel/dongle: HID *feature report* 64 byte ke interface vendor (usagePage 0xFFFF, usage 2).
// Bluetooth: output report [0x55, paket] ke usagePage 0xFF55, balasan input report [0x55, data]. Byte[7] = checksum: 255 - (sum(byte0..6) & 0xFF).
(function (root) {
  const VID = 0x3151;
  const PID_WIRED = 0x4026; // 16422, mode kabel (1000 Hz)
  // Dongle 2.4G keluarga RongYuan (pid -> polling maksimum), daftar lengkap dari web driver.
  // 0x402D = dongle 8K bawaan Tanto PRO.
  const DONGLES = {
    0x4011: 1000, 0x4014: 1000, 0x4017: 1000, 0x4021: 1000, 0x4027: 1000, 0x402d: 8000, 0x4038: 1000,
    0x5006: 1000, 0x5007: 8000, 0x5008: 1000, 0x5020: 1000, 0x5026: 1000, 0x502b: 8000, 0x5031: 1000,
    0x5037: 8000, 0x5038: 8000, 0x503d: 8000, 0x503f: 8000, 0x5040: 8000, 0x5042: 1000, 0x5045: 1000,
    0x504b: 1000, 0x504e: 8000, 0x5050: 1000, 0x5052: 1000, 0x5055: 8000, 0x505a: 8000,
  };
  const TANTO_PRO_ID = 3109; // ID firmware yang dibalas perintah 0x8F

  const CMD = {
    GET_REV: 0x80,
    RESET: 0x02,
    GET_INFO: 0x8f,
    SET_KEYMATRIX: 0x09,
    SET_MACRO: 0x16,
    MOUSE_GET_KEYMATRIX: 0xd0,
    MOUSE_SET_OPTION0: 0x53,
    MOUSE_GET_OPTION0: 0xd3,
    MOUSE_SET_OPTION1: 0x54,
    MOUSE_GET_OPTION1: 0xd4,
    DONGLE_STATUS: 0xf7,
    DONGLE_SELECT: 0xf6,
    DONGLE_READ: 0xfc, // beri tahu dongle bahwa balasan akan dibaca
  };

  const DPI = { count: 5, min: 50, max: 42000, step: 50 };
  const PROFILES = 8;

  // Matriks tombol bawaan Tanto PRO (16 slot x 4 byte)
  const DEFAULT_MATRIX = [
    1, 0, 240, 0, 1, 0, 241, 0, 1, 0, 242, 0, 1, 0, 244, 0, 1, 0, 243, 0, 20, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 0, 249, 1, 1, 0, 249, 255, 1, 0, 245, 1, 1, 0, 245, 255,
  ];
  // Tombol yang bisa diatur, urutan & nomor sama dengan web driver (slot = indeks di matriks)
  const BUTTONS = [
    { name: '1 · Left Click', slot: 0 },
    { name: '2 · Right Click', slot: 1 },
    { name: '3 · Side Front', slot: 3 },
    { name: '4 · Side Back', slot: 4 },
    { name: '5 · Middle Click', slot: 2 },
    { name: '6 · Wheel Up', slot: 12 },
    { name: '7 · Wheel Down', slot: 13 },
  ];

  // Aksi yang bisa dipasang ke tombol (kode 4 byte dari tabel web driver)
  const ACTIONS = [
    ['Left Click', [1, 0, 240, 0]],
    ['Right Click', [1, 0, 241, 0]],
    ['Middle Click', [1, 0, 242, 0]],
    ['Forward', [1, 0, 244, 0]],
    ['Back', [1, 0, 243, 0]],
    ['DPI Cycle', [20, 0, 0, 0]],
    ['DPI +', [20, 0, 1, 0]],
    ['Wheel Up (scroll)', [1, 0, 249, 1]],
    ['Wheel Down (scroll)', [1, 0, 249, 255]],
    ['Scroll Up', [4, 1, 0, 0]],
    ['Scroll Down', [4, 2, 0, 0]],
    ['Play / Pause', [3, 0, 205, 0]],
    ['Next Track', [3, 0, 181, 0]],
    ['Previous Track', [3, 0, 182, 0]],
    ['Volume +', [3, 0, 233, 0]],
    ['Volume -', [3, 0, 234, 0]],
    ['Mute', [3, 0, 226, 0]],
    ['Ctrl + C', [0, 0, 224, 6]],
    ['Ctrl + V', [0, 0, 224, 25]],
    ['Ctrl + X', [0, 0, 224, 27]],
    ['Print Screen', [0, 0, 70, 0]],
    ['Win + D (Desktop)', [0, 0, 227, 7]],
    ['Page Up', [0, 0, 75, 0]],
    ['Page Down', [0, 0, 78, 0]],
    ['Profile Cycle', [8, 0, 3, 0]],
    ['Polling Rate (loop)', [5, 0, 3, 0]],
    ['Disabled', [0, 0, 0, 0]],
  ];

  const RATE_DECODE = { 129: 8000, 130: 4000, 132: 2000, 1: 1000, 2: 500, 4: 250, 8: 125 };
  const RATE_ENCODE = Object.fromEntries(Object.entries(RATE_DECODE).map(([k, v]) => [v, Number(k)]));

  const sum = (a) => a.reduce((s, x) => s + x, 0);

  // Bit7: isi checksum di byte 7. Panjang minimal 9 byte, diisi 0.
  function encodeCmd(bytes, len = 64) {
    const out = new Uint8Array(Math.max(len, bytes.length, 9));
    out.set(bytes);
    out[7] = 255 - (sum(Array.from(out.slice(0, 7))) & 0xff);
    return out;
  }

  const u16 = (b, i) => b[i] | (b[i + 1] << 8);
  const rgbNum = (r, g, b) => (r << 16) | (g << 8) | b;
  const numRgb = (n) => [(n >> 16) & 255, (n >> 8) & 255, n & 255];

  // ---- OPTION0: profil, polling, debounce, LOD, angle snap, ripple, sleep ----
  function decodeOption0(t) {
    const flags = u16(t, 12);
    return {
      profile: t[8],
      reportRate: RATE_DECODE[t[9]] ?? 125,
      debounce: t[10],
      mp: {
        lightOff: !(flags & 1),
        wheelLightOff: !!(flags & 2),
        smooth: !!(flags & 4), // Ripple control
        ledSelect: !!(flags & 8),
        powerSaveMode: !!(flags & 16),
        buttonChange: t[14],
        wheelToButton: t[15],
        buttonToWheel: t[16],
        xSensitivity: t[50],
        ySensitivity: t[51],
        liftCutOff: t[52], // LOD
        angleSnap: t[53] === 1,
        FPS: t[54] === 1,
      },
      light: Array.from(t.slice(24, 32)),
      sleep: {
        time_bt: u16(t, 40),
        deepTime_bt: u16(t, 42),
        time_24: u16(t, 44),
        deepTime_24: u16(t, 46),
      },
      batteryColors: [rgbNum(t[54], t[55], t[56]), rgbNum(t[57], t[58], t[59])],
      chargingSwitch: t[60] === 1,
    };
  }

  function encodeOption0(o) {
    const e = new Uint8Array(64);
    e[0] = CMD.MOUSE_SET_OPTION0;
    e[8] = o.profile;
    e[9] = RATE_ENCODE[o.reportRate] ?? 0;
    e[10] = o.debounce;
    e[11] = 0;
    const m = o.mp;
    const flags =
      (m.lightOff ? 0 : 1) | ((m.wheelLightOff ? 1 : 0) << 1) | ((m.smooth ? 1 : 0) << 2) |
      ((m.ledSelect ? 1 : 0) << 3) | ((m.powerSaveMode ? 1 : 0) << 4);
    e[12] = flags & 255;
    e[13] = flags >> 8;
    e[14] = m.buttonChange ?? 1;
    e[15] = m.wheelToButton ?? 10;
    e[16] = m.buttonToWheel ?? 10;
    e[17] = 255;
    e[18] = 8;
    e.set(o.light.slice(0, 8), 24);
    const s = o.sleep;
    e.set([s.time_bt & 255, s.time_bt >> 8, s.deepTime_bt & 255, s.deepTime_bt >> 8,
      s.time_24 & 255, s.time_24 >> 8, s.deepTime_24 & 255, s.deepTime_24 >> 8], 40);
    e[50] = m.xSensitivity ?? 100;
    e[51] = m.ySensitivity ?? 100;
    e[52] = m.liftCutOff ?? 0;
    e[53] = m.angleSnap ? 1 : 0;
    o.batteryColors.forEach((c, i) => e.set(numRgb(c), 54 + i * 3));
    e[54] = m.FPS ? 1 : 0; // sama seperti web driver: FPS menimpa byte 54
    e[60] = o.chargingSwitch ? 1 : 0;
    return e;
  }

  // ---- OPTION1: daftar DPI per profil ----
  function decodeOption1(e) {
    const current = e[2] > 8 ? 0 : e[2];
    const count = Math.min(e[3], 8);
    const dpis = [];
    for (let i = 0; i < count; i++) {
      const x = u16(e, 8 + i * 2), y = u16(e, 24 + i * 2);
      dpis.push({ isOpen: !(x === 0 && y === 0), x, y, rgb: rgbNum(e[40 + i * 3], e[41 + i * 3], e[42 + i * 3]) });
    }
    return { current, dpis };
  }

  function encodeOption1(profile, current, dpis) {
    const e = new Uint8Array(64);
    e[0] = CMD.MOUSE_SET_OPTION1;
    e[1] = profile;
    e[2] = current > 8 ? 0 : current;
    e[3] = dpis.length;
    dpis.forEach((d, i) => {
      const x = d.isOpen ? d.x : 0, y = d.isOpen ? d.y : 0;
      e[8 + i * 2] = x & 255; e[9 + i * 2] = x >> 8;
      e[24 + i * 2] = y & 255; e[25 + i * 2] = y >> 8;
      e.set(numRgb(d.rgb ?? 0), 40 + i * 3);
    });
    return e;
  }

  // ---- Matriks tombol: 2 paket (header 8 byte + 56 byte data) ----
  function encodeKeyMatrixPackets(profile, matrix) {
    const data = [...matrix, ...new Array(112 - matrix.length).fill(0)];
    return [0, 1].map((page) => {
      const p = new Uint8Array(64);
      p.set([CMD.SET_KEYMATRIX, profile, 64, 0, page], 0);
      p.set(data.slice(page * 56, page * 56 + 56), 8);
      return p;
    });
  }

  // ---- Kode HID keyboard (KeyboardEvent.code -> HID usage) ----
  const HID_KEYS = {};
  'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((c, i) => { HID_KEYS['Key' + c] = 4 + i; });
  '1234567890'.split('').forEach((c, i) => { HID_KEYS['Digit' + c] = 30 + i; });
  for (let i = 1; i <= 12; i++) HID_KEYS['F' + i] = 57 + i;
  Object.assign(HID_KEYS, {
    Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Minus: 45, Equal: 46, BracketLeft: 47,
    BracketRight: 48, Backslash: 49, Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
    CapsLock: 57, PrintScreen: 70, ScrollLock: 71, Pause: 72, Insert: 73, Home: 74, PageUp: 75, Delete: 76,
    End: 77, PageDown: 78, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
    ControlLeft: 224, ShiftLeft: 225, AltLeft: 226, MetaLeft: 227,
    ControlRight: 228, ShiftRight: 229, AltRight: 230, MetaRight: 231,
  });
  const HID_NAMES = Object.fromEntries(Object.entries(HID_KEYS).map(([k, v]) => [v,
    k.replace(/^Key|^Digit/, '').replace(/Left$/, '').replace('Control', 'Ctrl').replace('Meta', 'Win')]));
  const keyLabel = (code) => HID_NAMES[code] ?? `0x${code.toString(16)}`;

  // Combo key (maks 3 tombol): 1 -> [0,0,k,0], 2 -> [0,0,k1,k2], 3 -> [0,k1,k2,k3]
  function comboCode(keys) {
    if (keys.length === 1) return [0, 0, keys[0], 0];
    if (keys.length === 2) return [0, 0, keys[0], keys[1]];
    if (keys.length === 3) return [0, keys[0], keys[1], keys[2]];
    throw new Error('A combo must have 1-3 keys');
  }
  const comboKeys = (code) => (code[0] === 0 ? code.slice(1).filter((x) => x) : null);

  // ---- Macro (sama dengan macroEventToByte web driver) ----
  // events: [{ key: hidCode, down: bool, delay: ms setelah event }]
  const MACRO_MODES = { repeat: 0, toggle: 1, hold: 2 }; // jumlah ulang / on-off / selama ditekan
  const MAX_MACROS = 50;
  function encodeMacro(events, repeatCount) {
    const buf = new Uint8Array(256);
    buf[0] = repeatCount & 255;
    buf[1] = repeatCount >> 8;
    let pos = 2;
    for (const ev of events) {
      const d = Math.min(65535, Math.max(1, Math.round(ev.delay))); // 0 ambigu dengan delay panjang
      const bytes = d <= 127 ? [ev.key, (ev.down ? 128 : 0) + d] : [ev.key, ev.down ? 128 : 0, d & 255, d >> 8];
      if (pos + bytes.length > 256) throw new Error('Macro is too long');
      buf.set(bytes, pos);
      pos += bytes.length;
    }
    return buf;
  }
  function encodeMacroPackets(index, buf) {
    const data = Array.from(buf);
    let pages = 0;
    for (let s = 0; s < 5; s++) if (data.slice(s * 56, s * 56 + 56).some((x) => x !== 0)) pages++;
    const out = [];
    for (let s = 0; s < pages; s++) {
      const p = new Uint8Array(64);
      p.set([CMD.SET_MACRO, index, s, 56, s === pages - 1 ? 1 : 0], 0);
      p.set(data.slice(s * 56, s * 56 + 56), 8);
      out.push(p);
    }
    return out;
  }
  const macroCode = (mode, index) => [9, MACRO_MODES[mode] ?? 0, index, 0];

  // ---- Notifikasi dari mouse (tombol DPI / polling / profil ditekan) ----
  function decodeNotify(d) {
    if (d[0] === 12 && d[2] === 0) return 'dpi';
    if (d[0] === 2 && d[2] === 0) return 'rate';
    if (d[0] === 1) return 'profile';
    return undefined;
  }

  function actionName(code) {
    const hit = ACTIONS.find(([, c]) => c.every((v, i) => v === code[i]));
    return hit ? hit[0] : null;
  }

  // ---- Transport WebHID: kabel, dongle 2.4G, atau Bluetooth ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const BT_PAGES = [0xff55, 0xff66]; // collection vendor HID-over-Bluetooth
  const repLen = (rep) => {
    const bits = rep.items.reduce((s, it) => s + it.reportSize * it.reportCount, 0);
    return bits ? bits / 8 : 64;
  };
  const btCollection = (hid) =>
    hid.collections.find((c) => BT_PAGES.includes(c.usagePage) && c.outputReports.length);

  class TantoDevice {
    constructor(hid) {
      this.hid = hid;
      this.busy = Promise.resolve();
      this.onLog = () => {};
      this.onNotify = () => {};
      const bt = !(hid.productId === PID_WIRED || hid.productId in DONGLES) && btCollection(hid);
      if (bt) {
        // Bluetooth: kirim lewat output report [0x55, paket], balasan datang via input report
        this.isBt = true;
        this.isDongle = false;
        this.maxRate = 8000; // polling disimpan untuk mode 2.4G (dongle 8K), bisa diatur via BT
        this.outId = bt.outputReports[0].reportId;
        this.outLen = repLen(bt.outputReports[0]);
        this.btReads = [];
        this.battery = undefined;
        this._onInput = (ev) => {
          const d = new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
          if (d[0] === 0x55) { this.onLog('RX', d.slice(1)); this.btReads.push(d.slice(1)); }
          if (d[0] === 0x77) this.battery = d[1];
          if (d[0] === 0x66) this._notify(d.slice(1));
        };
        hid.addEventListener('inputreport', this._onInput);
        return;
      }
      this.isBt = false;
      this.isDongle = hid.productId in DONGLES;
      this.maxRate = this.isDongle ? DONGLES[hid.productId] : 1000;
      const col = hid.collections.find((c) => c.usagePage === 0xffff && c.featureReports.length) ||
        hid.collections.find((c) => c.featureReports.length);
      if (!col) throw new Error('Vendor interface (feature report) not found');
      const rep = col.featureReports[0];
      this.reportId = rep.reportId;
      this.reportLen = repLen(rep);
      // Notifikasi vendor datang sebagai input report di collection vendor (usagePage >= 0xFF00)
      this._onInput = this._vendorListener(hid);
      if (hid.addEventListener) hid.addEventListener('inputreport', this._onInput);
    }

    _vendorListener(hid) {
      const vendorIds = new Set(hid.collections.filter((c) => c.usagePage >= 0xff00)
        .flatMap((c) => (c.inputReports || []).map((r) => r.reportId)));
      return (ev) => {
        if (!vendorIds.has(ev.reportId)) return;
        this._notify(new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength));
      };
    }

    // Seperti web driver: notifikasi (ganti DPI/polling/profil) dikirim lewat interface lain
    // dari perangkat yang sama, collection vendor usagePage 0xFFFF usage 1. Buka dan dengarkan juga.
    static isNotifyInterface(hid, main) {
      return hid !== main && hid.vendorId === main.vendorId && hid.productId === main.productId &&
        hid.collections.some((c) => c.usagePage === 0xffff && c.usage === 1);
    }
    async attachNotify(devices) {
      if (this.isBt) return 0;
      this._extra = this._extra || [];
      for (const h of devices) {
        if (!TantoDevice.isNotifyInterface(h, this.hid) || this._extra.some((x) => x.hid === h)) continue;
        try {
          if (!h.opened) await h.open();
          const fn = this._vendorListener(h);
          h.addEventListener('inputreport', fn);
          this._extra.push({ hid: h, fn });
        } catch (e) {
          this.onLog('ERR', new TextEncoder().encode('notify ' + e.message));
        }
      }
      return this._extra.length;
    }

    // Panggil onNotify sekali setelah 300 ms tenang (mouse bisa kirim beberapa paket)
    _notify(d) {
      const type = decodeNotify(d);
      this.onLog('EVT', d.slice(0, 8));
      if (!type) return;
      clearTimeout(this._notifyTimer);
      this._notifyTimer = setTimeout(() => this.onNotify(type), 300);
    }

    static matches(hid) {
      if (hid.vendorId !== VID) return false;
      if (hid.productId === PID_WIRED || hid.productId in DONGLES) {
        return hid.collections.some((c) => c.usagePage === 0xffff && c.featureReports.length);
      }
      return !!btCollection(hid);
    }

    get mode() { return this.isBt ? 'bt' : this.isDongle ? 'dongle' : 'usb'; }

    async open() { if (!this.hid.opened) await this.hid.open(); }
    async close() {
      if (this._onInput && this.hid.removeEventListener) this.hid.removeEventListener('inputreport', this._onInput);
      for (const { hid, fn } of this._extra || []) {
        hid.removeEventListener('inputreport', fn);
        if (hid.opened) await hid.close().catch(() => {});
      }
      this._extra = [];
      if (this.hid.opened) await this.hid.close();
    }

    // ---- Bluetooth ----
    async _btWrite(bytes) {
      let data = Array.from(bytes);
      while (data.length > this.outLen && data[data.length - 1] === 0) data.pop(); // buang nol di ujung
      if (data.length > this.outLen) throw new Error(`Packet of ${data.length} bytes exceeds BT report size ${this.outLen}`);
      this.onLog('TX', Uint8Array.from(data));
      const p = new Uint8Array(this.outLen);
      p.set(data);
      await this.hid.sendReport(this.outId, p);
    }
    async btBattery() {
      this.battery = undefined;
      await this._btWrite([0x77]);
      for (let i = 0; i < 10 && this.battery === undefined; i++) await sleep(50);
      return this.battery;
    }

    _pad(buf) {
      const p = new Uint8Array(this.reportLen);
      p.set(buf.slice(0, this.reportLen));
      return p;
    }
    async _sendRaw(buf) {
      this.onLog('TX', buf);
      await this.hid.sendFeatureReport(this.reportId, this._pad(buf));
    }
    async _recvRaw() {
      const dv = await this.hid.receiveFeatureReport(this.reportId);
      let b = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      if (this.reportId !== 0) b = b.slice(1);
      this.onLog('RX', b);
      return b;
    }

    // Dongle: tanya status (0xF7). b[0]=bisa baca, b[5]=bisa kirim, b[6]&2=mouse ada
    async dongleStatus() {
      await sleep(10);
      await this._sendRaw(new Uint8Array([CMD.DONGLE_STATUS]));
      await sleep(10);
      const b = await this._recvRaw();
      const hasMouse = b[6] === 2 || b[6] === 3; // 1=keyboard, 2=mouse, 3=keduanya
      return {
        mouseOnline: hasMouse && b[4] === 0,
        battery: hasMouse ? b[2] : undefined,
        canRead: hasMouse && b[0] === 1,
        canSend: hasMouse && b[5] === 1,
      };
    }
    // Cek status dongle lewat antrean, supaya tidak bertabrakan dengan perintah lain
    pollDongle() { return this._queue(() => this.dongleStatus()); }

    async _waitDongle(key) {
      for (let i = 0; i < 5; i++) {
        await sleep(100);
        if ((await this.dongleStatus())[key]) return true;
      }
      return false;
    }

    // Antrikan agar perintah tidak bertabrakan
    _queue(fn) {
      const run = this.busy.then(fn, fn);
      this.busy = run.catch(() => {});
      return run;
    }

    send(bytes) {
      return this._queue(() => this._send(bytes));
    }
    async _send(bytes) {
      const pkt = encodeCmd(bytes);
      if (this.isBt) {
        await sleep(100);
        this.btReads = [];
        return this._btWrite([0x55, ...pkt]);
      }
      if (this.isDongle) {
        if (!(await this._waitDongle('canSend'))) throw new Error('Mouse not responding via dongle (off or asleep?)');
        await sleep(10);
        await this._sendRaw(new Uint8Array([CMD.DONGLE_SELECT, 5]));
        await sleep(10);
      } else await sleep(10);
      await this._sendRaw(pkt);
    }
    query(bytes) {
      return this._queue(async () => {
        if (this.isBt) {
          // Seperti web driver: tunggu 200 ms, ambil balasan terakhir, ulang maks 3x
          for (let i = 0; i < 4; i++) {
            await this._send(bytes);
            for (let w = 0; w < 10 && !this.btReads.length; w++) await sleep(50);
            if (this.btReads.length) return this.btReads[this.btReads.length - 1];
          }
          throw new Error('Bluetooth mouse did not respond');
        }
        await this._send(bytes);
        if (this.isDongle) {
          if (!(await this._waitDongle('canRead'))) throw new Error('Timed out reading from dongle');
          // Seperti web driver: kirim 0xFC dulu, baru getFeature berisi balasan (bukan status F7)
          await sleep(10);
          await this._sendRaw(new Uint8Array([CMD.DONGLE_READ]));
        }
        await sleep(this.isDongle ? 10 : 20);
        return this._recvRaw();
      });
    }
    async write(bytes) { await this.send(bytes); await sleep(100); }

    // ---- API tingkat tinggi ----
    async getId() {
      const b = await this.query([CMD.GET_INFO]);
      if (b[0] !== CMD.GET_INFO) return undefined;
      return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(1, true);
    }
    async getFirmware() {
      const b = await this.query([CMD.GET_REV]);
      return b[0] === CMD.GET_REV ? u16(b, 1) : undefined;
    }
    async getOption0() { return decodeOption0(await this.query([CMD.MOUSE_GET_OPTION0])); }
    async setOption0(o) { await this.write(encodeOption0(o)); }
    async getDpi(profile) { return decodeOption1(await this.query([CMD.MOUSE_GET_OPTION1, profile])); }
    async setDpi(profile, current, dpis) { await this.write(encodeOption1(profile, current, dpis)); }
    async getKeyMatrix(profile) { return Array.from(await this.query([CMD.MOUSE_GET_KEYMATRIX, profile])).slice(0, 64); }
    async setKeyMatrix(profile, matrix) {
      for (const p of encodeKeyMatrixPackets(profile, matrix)) await this.send(p);
      await sleep(100);
    }
    async setMacro(index, events, repeatCount) {
      for (const p of encodeMacroPackets(index, encodeMacro(events, repeatCount))) await this.send(p);
      await sleep(100);
    }
    async factoryReset() { await this.write([CMD.RESET]); }
  }

  const api = {
    VID, PID_WIRED, DONGLES, TANTO_PRO_ID, CMD, DPI, PROFILES, DEFAULT_MATRIX, BUTTONS, ACTIONS,
    encodeCmd, decodeOption0, encodeOption0, decodeOption1, encodeOption1, encodeKeyMatrixPackets,
    actionName, TantoDevice, HID_KEYS, keyLabel, comboCode, comboKeys, MACRO_MODES, MAX_MACROS,
    encodeMacro, encodeMacroPackets, macroCode, decodeNotify,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Tanto = api;
})(typeof window !== 'undefined' ? window : globalThis);
