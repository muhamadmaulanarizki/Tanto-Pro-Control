// Shim WebHID untuk versi Rust (Tauri). Di Electron file ini tidak melakukan apa-apa.
// Meniru navigator.hid / HIDDevice di atas perintah Rust (hidapi), supaya protocol.js & app.js
// dipakai tanpa perubahan di kedua versi.
(function () {
  if (!window.__TAURI__) return;
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  const toReports = (list) => list.map((r) => ({ reportId: r.id, items: [{ reportSize: 8, reportCount: r.len }] }));
  const lenOf = (rep) => rep.items[0].reportCount;

  class TauriHIDDevice {
    constructor(group) {
      this.group = group;
      this.opened = false;
      this._listeners = new Set();
      this._colls = [];
    }
    _update(colls) {
      this._colls = colls;
      const c = colls[0];
      this.vendorId = c.vendor_id;
      this.productId = c.product_id;
      this.productName = c.product;
      this.collections = colls.map((x) => ({
        usagePage: x.usage_page,
        usage: x.usage,
        inputReports: toReports(x.reports.input),
        outputReports: toReports(x.reports.output),
        featureReports: toReports(x.reports.feature),
        _path: x.path,
      }));
    }
    _pathFor(kind, id) {
      const c = this.collections.find((x) => x[kind].some((r) => r.reportId === id));
      if (!c) throw new Error(`Report ${id} (${kind}) tidak ada`);
      return { path: c._path, rep: c[kind].find((r) => r.reportId === id) };
    }
    async open() {
      for (const c of this._colls) {
        if (c.usage_page < 0xff00) continue;
        const r = c.reports;
        if (!r.input.length && !r.output.length && !r.feature.length) continue;
        await invoke('hid_open', { path: c.path, numbered: r.input.some((x) => x.id !== 0) });
      }
      this.opened = true;
    }
    async close() {
      for (const c of this._colls) await invoke('hid_close', { path: c.path });
      this.opened = false;
    }
    async sendFeatureReport(id, data) {
      const { path } = this._pathFor('featureReports', id);
      await invoke('hid_send_feature', { path, data: [id, ...data] });
    }
    async receiveFeatureReport(id) {
      const { path, rep } = this._pathFor('featureReports', id);
      const buf = Uint8Array.from(await invoke('hid_get_feature', { path, id, len: lenOf(rep) }));
      // WebHID: byte ID ikut di depan hanya kalau ID bukan 0
      const out = id === 0 ? buf.slice(1) : buf;
      return new DataView(out.buffer);
    }
    async sendReport(id, data) {
      const { path } = this._pathFor('outputReports', id);
      await invoke('hid_write', { path, data: [id, ...data] });
    }
    addEventListener(type, fn) { if (type === 'inputreport') this._listeners.add(fn); }
    removeEventListener(type, fn) { if (type === 'inputreport') this._listeners.delete(fn); }
    _input(path, data) {
      if (!this._colls.some((c) => c.path === path)) return;
      const body = Uint8Array.from(data.slice(1));
      const ev = { reportId: data[0], data: new DataView(body.buffer), device: this };
      this._listeners.forEach((fn) => fn(ev));
    }
  }

  const devices = new Map(); // group -> TauriHIDDevice
  const hubListeners = { connect: new Set(), disconnect: new Set() };
  let firstScan = true; // seperti WebHID: perangkat yang sudah ada tidak memicu event connect
  const fire = (type, device) => { if (!firstScan) hubListeners[type].forEach((fn) => fn({ device })); };
  const sig = (colls) => colls.map((c) => c.path).sort().join('|');

  async function refresh() {
    const list = await invoke('hid_list');
    const groups = new Map();
    for (const c of list) {
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    }
    for (const [g, colls] of groups) {
      let d = devices.get(g);
      if (!d) {
        d = new TauriHIDDevice(g);
        d._update(colls);
        devices.set(g, d);
        fire('connect', d);
      } else if (sig(d._colls) !== sig(colls)) {
        d._update(colls); // collection baru muncul (mis. BT baru bangun)
        fire('connect', d);
      }
    }
    for (const [g, d] of devices) {
      if (!groups.has(g)) {
        devices.delete(g);
        d.opened = false;
        fire('disconnect', d);
      }
    }
    firstScan = false;
    return [...devices.values()];
  }

  listen('hid-input', (e) => devices.forEach((d) => d._input(e.payload.path, e.payload.data)));
  setInterval(() => refresh().catch(() => {}), 2000);

  Object.defineProperty(navigator, 'hid', {
    configurable: true,
    value: {
      getDevices: refresh,
      requestDevice: refresh, // tanpa dialog pemilih; semua perangkat VID 0x3151
      addEventListener: (type, fn) => hubListeners[type]?.add(fn),
      removeEventListener: (type, fn) => hubListeners[type]?.delete(fn),
    },
  });
})();
