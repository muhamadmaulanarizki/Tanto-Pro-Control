/* global Tanto */
const $ = (id) => document.getElementById(id);
const state = { dev: null, opt0: null, dpi: null, matrix: null, profile: 0 };

function toast(msg, bad = false) {
  console.log('TOAST ' + msg);
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (bad ? ' bad' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

const hex = (b) => Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(' ');
function log(dir, bytes) {
  const el = $('log');
  const line = `${new Date().toLocaleTimeString()} ${dir} ${hex(bytes)}`;
  console.debug(line);
  el.textContent = line + '\n' + el.textContent.slice(0, 20000);
}

function setStatus(text, ok) {
  $('status').textContent = text;
  $('status').className = 'status ' + (ok ? 'on' : 'off');
  $('app').classList.toggle('disabled', !ok);
}

async function busy(label, fn) {
  try {
    document.body.classList.add('busy');
    await fn();
    if (label) toast(label);
  } catch (e) {
    console.error(e);
    toast('Failed: ' + e.message, true);
  } finally {
    document.body.classList.remove('busy');
  }
}

// ---------- Koneksi ----------
async function pickDevice(devices) {
  return devices.find(Tanto.TantoDevice.matches);
}

async function connect(interactive) {
  if (state.dev) {
    await state.dev.close().catch(() => {});
    state.dev = null;
  }
  const seen = await navigator.hid.getDevices();
  for (const d of seen) {
    const cols = d.collections.map((c) => `${c.usagePage.toString(16)}/${c.usage.toString(16)} f${c.featureReports.length} o${c.outputReports.length}`);
    const line = `HID ${d.vendorId.toString(16)}:${d.productId.toString(16)} "${d.productName}" [${cols.join(', ')}]`;
    console.log(line);
    $('log').textContent = line + '\n' + $('log').textContent;
  }
  let hid = await pickDevice(seen);
  if (!hid && interactive) {
    const filters = [{ vendorId: Tanto.VID }];
    hid = await pickDevice(await navigator.hid.requestDevice({ filters }));
    if (!hid) hid = await pickDevice(await navigator.hid.getDevices());
  }
  if (!hid) {
    if (interactive) toast('Tanto PRO mouse not found (check cable / dongle / Bluetooth)', true);
    return;
  }
  const dev = new Tanto.TantoDevice(hid);
  dev.onLog = log;
  dev.onNotify = onMouseNotify;
  await dev.open();
  await dev.attachNotify(await navigator.hid.getDevices());
  state.dev = dev;
  await busy(null, async () => {
    if (await loadAll()) toast('Mouse connected');
  });
  startDongleWatch();
}

// ---------- Dongle: pantau mouse tidur / bangun (web driver juga cek tiap 2 detik) ----------
let dongleTimer = null;
function startDongleWatch() {
  clearInterval(dongleTimer);
  const dev = state.dev;
  if (!dev?.isDongle) return;
  let online = state.mouseOnline;
  dongleTimer = setInterval(async () => {
    if (state.dev !== dev) return clearInterval(dongleTimer);
    if (document.body.classList.contains('busy')) return;
    let st;
    try { st = await dev.pollDongle(); } catch { return; }
    if (st.battery !== undefined) $('infoBat').textContent = st.battery + '%';
    if (st.mouseOnline === online) return;
    online = st.mouseOnline;
    if (!online) {
      state.mouseOnline = false;
      setStatus('Mouse asleep – move the mouse', false);
    } else {
      await busy(null, async () => {
        if (await loadAll()) toast('Mouse woke up, reconnected');
      });
      online = state.mouseOnline;
    }
  }, 2000);
}

async function loadAll() {
  const dev = state.dev;
  if (dev.isDongle) {
    const st = await dev.dongleStatus();
    $('infoBat').textContent = st.battery !== undefined ? st.battery + '%' : '-';
    state.mouseOnline = st.mouseOnline;
    if (!st.mouseOnline) {
      $('infoMode').textContent = `2.4G (dongle, max ${dev.maxRate} Hz)`;
      setStatus('Mouse asleep – move the mouse', false);
      return false;
    }
  } else if (dev.isBt) {
    const bat = await dev.btBattery();
    $('infoBat').textContent = bat !== undefined ? bat + '%' : '-';
  } else $('infoBat').textContent = 'Wired';

  $('infoMode').textContent = { usb: 'USB cable', dongle: `2.4G (dongle, max ${dev.maxRate} Hz)`, bt: 'Bluetooth' }[dev.mode];
  const id = await dev.getId();
  $('infoId').textContent = id ?? '?';
  if (id !== undefined && id !== Tanto.TANTO_PRO_ID) {
    toast(`Warning: ID ${id} is not a Tanto PRO (${Tanto.TANTO_PRO_ID}). Proceed with care.`, true);
  }
  const fw = await dev.getFirmware();
  $('infoFw').textContent = fw !== undefined ? 'v' + fw.toString(16) : '-';

  state.opt0 = await dev.getOption0();
  state.profile = state.opt0.profile < Tanto.PROFILES ? state.opt0.profile : 0;
  await loadProfileData();
  setStatus('Connected', true);
  return true;
}

// Mouse memberi tahu bahwa DPI / polling / profil diganti lewat tombol fisiknya
function onMouseNotify(type) {
  if (!state.opt0 || document.body.classList.contains('busy')) return;
  busy(null, async () => {
    if (type === 'dpi') {
      state.dpi = await state.dev.getDpi(state.profile);
      renderDpi();
      toast(`DPI changed on mouse: ${state.dpi.dpis[state.dpi.current]?.x ?? '?'}`);
    } else {
      state.opt0 = await state.dev.getOption0();
      if (type === 'profile') {
        state.profile = state.opt0.profile < Tanto.PROFILES ? state.opt0.profile : 0;
        await loadProfileData();
      } else renderPerf();
    }
  });
}

async function loadProfileData() {
  state.dpi = await state.dev.getDpi(state.profile);
  state.matrix = await state.dev.getKeyMatrix(state.profile);
  render();
}

// ---------- Render ----------
function render() {
  renderProfiles();
  renderDpi();
  renderPerf();
  renderButtons();
  renderPower();
}

function renderProfiles() {
  const box = $('profiles');
  box.innerHTML = '';
  for (let i = 0; i < Tanto.PROFILES; i++) {
    const b = document.createElement('button');
    b.textContent = i + 1;
    b.className = i === state.profile ? 'active' : '';
    b.onclick = () => busy(`Profile ${i + 1} active`, async () => {
      state.opt0.profile = i;
      await state.dev.setOption0(state.opt0);
      state.opt0 = await state.dev.getOption0();
      state.profile = i;
      await loadProfileData();
    });
    box.appendChild(b);
  }
}

function renderDpi() {
  const box = $('dpiList');
  box.innerHTML = '';
  const { DPI } = Tanto;
  // Pastikan ada 5 slot
  while (state.dpi.dpis.length < DPI.count) state.dpi.dpis.push({ isOpen: false, x: 800, y: 800, rgb: 0 });
  state.dpi.dpis = state.dpi.dpis.slice(0, DPI.count);

  state.dpi.dpis.forEach((d, i) => {
    const row = document.createElement('div');
    row.className = 'dpi-row' + (i === state.dpi.current ? ' current' : '') + (d.isOpen ? '' : ' off');
    row.innerHTML = `
      <span class="idx">${i + 1}</span>
      <input type="checkbox" ${d.isOpen ? 'checked' : ''} title="Enable stage" />
      <input type="range" min="${DPI.min}" max="${DPI.max}" step="${DPI.step}" value="${d.x || 800}" />
      <input type="number" min="${DPI.min}" max="${DPI.max}" step="${DPI.step}" value="${d.x || 800}" />
      <input type="color" value="#${(d.rgb || 0).toString(16).padStart(6, '0')}" title="Indicator color" />`;
    const [chk, range, num, color] = row.querySelectorAll('input');
    const setVal = (v) => {
      v = Math.round(Math.min(DPI.max, Math.max(DPI.min, Number(v) || DPI.min)) / DPI.step) * DPI.step;
      d.x = d.y = v;
      range.value = num.value = v;
    };
    range.oninput = () => setVal(range.value);
    num.onchange = () => setVal(num.value);
    chk.onchange = () => {
      d.isOpen = chk.checked;
      if (d.isOpen && !d.x) setVal(800);
      row.classList.toggle('off', !d.isOpen);
    };
    color.oninput = () => { d.rgb = parseInt(color.value.slice(1), 16); };
    row.querySelector('.idx').onclick = () => { if (d.isOpen) { state.dpi.current = i; renderDpi(); } };
    box.appendChild(row);
  });
}

function renderPerf() {
  const o = state.opt0;
  const rates = [125, 250, 500, 1000, 2000, 4000, 8000].filter((r) => r <= state.dev.maxRate || r === o.reportRate);
  $('rate').innerHTML = rates.map((r) => `<option value="${r}" ${r === o.reportRate ? 'selected' : ''}>${r} Hz</option>`).join('');
  const lod = $('lod');
  if (![...lod.options].some((op) => Number(op.value) === o.mp.liftCutOff)) {
    lod.add(new Option(`Nilai perangkat: ${o.mp.liftCutOff}`, o.mp.liftCutOff));
  }
  lod.value = o.mp.liftCutOff;
  $('debounce').value = o.debounce;
  $('scrollEmu').value = o.mp.wheelToButton;
  $('scrollEmuVal').textContent = o.mp.wheelToButton + ' ms';
  $('angleSnap').checked = o.mp.angleSnap;
  $('ripple').checked = o.mp.smooth;
}

const codeAt = (slot) => state.matrix.slice(slot * 4, slot * 4 + 4);
const comboLabel = (keys) => keys.map(Tanto.keyLabel).join(' + ');

function describeCode(code) {
  if (code[0] === 9) return `Macro #${code[2]} (${['repeat', 'on/off', 'while held'][code[1]] ?? code[1]})`;
  const keys = Tanto.comboKeys(code);
  if (keys && keys.length) return 'Combo: ' + comboLabel(keys);
  return `Custom [${code.join(',')}]`;
}

function renderButtons() {
  const box = $('buttonList');
  box.innerHTML = '';
  Tanto.BUTTONS.forEach(({ name, slot }) => {
    const code = codeAt(slot);
    const known = Tanto.actionName(code);
    const row = document.createElement('div');
    row.className = 'btn-row';
    const opts = Tanto.ACTIONS.map(([n], k) => `<option value="${k}" ${n === known ? 'selected' : ''}>${n}</option>`);
    if (!known) opts.unshift(`<option value="cur" selected>${describeCode(code)}</option>`);
    opts.push('<option value="combo">Combo Keys (record keys)…</option>');
    opts.push('<option value="macro">Macro…</option>');
    row.innerHTML = `<span>${name}</span><select>${opts.join('')}</select>`;
    const sel = row.querySelector('select');
    sel.onchange = () => {
      const v = sel.value;
      if (v === 'cur') return;
      if (v === 'combo') return captureCombo(slot, sel);
      if (v === 'macro') return openMacroEditor(slot, name);
      state.matrix.splice(slot * 4, 4, ...Tanto.ACTIONS[Number(v)][1]);
    };
    box.appendChild(row);
  });
}

// Combo: tekan 1-3 tombol keyboard, lepas semua untuk selesai
function captureCombo(slot, sel) {
  const keys = [];
  toast('Press 1–3 keyboard keys (e.g. Ctrl + Shift + S), then release.');
  const down = (e) => {
    e.preventDefault();
    const k = Tanto.HID_KEYS[e.code];
    if (k !== undefined && !keys.includes(k) && keys.length < 3) keys.push(k);
  };
  const up = (e) => {
    e.preventDefault();
    if (!keys.length) return;
    window.removeEventListener('keydown', down, true);
    window.removeEventListener('keyup', up, true);
    state.matrix.splice(slot * 4, 4, ...Tanto.comboCode(keys));
    toast(`Combo ${comboLabel(keys)} assigned. Click "Save Buttons".`);
    renderButtons();
  };
  window.addEventListener('keydown', down, true);
  window.addEventListener('keyup', up, true);
  sel.blur();
}

// ---------- Macro ----------
// Isi macro tidak bisa dibaca dari mouse (web driver juga menyimpannya lokal), jadi disimpan di localStorage.
const macroStore = {
  key: (idx) => `tanto_macro_${idx}`,
  get: (idx) => JSON.parse(localStorage.getItem(macroStore.key(idx)) || 'null'),
  set: (idx, m) => localStorage.setItem(macroStore.key(idx), JSON.stringify(m)),
};
const macro = { slot: null, events: [], recording: false, last: 0 };

function openMacroEditor(slot, name) {
  macro.slot = slot;
  const code = codeAt(slot);
  const saved = code[0] === 9 ? macroStore.get(code[2]) : null;
  macro.events = saved?.events ?? [];
  $('macroMode').value = saved?.mode ?? (code[0] === 9 ? ['repeat', 'toggle', 'hold'][code[1]] : 'repeat');
  $('macroRepeat').value = saved?.repeat ?? 1;
  $('macroTitle').textContent = `Macro for button ${name}`;
  $('macroPanel').classList.remove('hidden');
  if (code[0] === 9 && !saved) toast('This macro was made elsewhere and cannot be read back from the mouse. Please record it again.', true);
  renderMacro();
}

function renderMacro() {
  $('macroEvents').innerHTML = macro.events.length
    ? macro.events.map((ev, i) => `<span class="chip ${ev.down ? 'down' : 'up'}" data-i="${i}" title="Click to remove">
        ${Tanto.keyLabel(ev.key)} ${ev.down ? '↓' : '↑'} <small>${ev.delay} ms</small></span>`).join('')
    : '<span class="hint">No steps yet. Click "Record" and press keyboard keys.</span>';
  $('macroEvents').querySelectorAll('.chip').forEach((c) => {
    c.onclick = () => { macro.events.splice(Number(c.dataset.i), 1); renderMacro(); };
  });
  $('macroRepeat').disabled = $('macroMode').value !== 'repeat';
  $('macroRec').textContent = macro.recording ? '■ Stop' : '● Record';
}

function macroKey(e) {
  if (!macro.recording || e.repeat) return;
  const key = Tanto.HID_KEYS[e.code];
  if (key === undefined) return;
  e.preventDefault();
  const now = performance.now();
  if (macro.events.length) macro.events[macro.events.length - 1].delay = Math.max(1, Math.round(now - macro.last));
  macro.last = now;
  macro.events.push({ key, down: e.type === 'keydown', delay: Number($('macroDelay').value) || 10 });
  renderMacro();
}
window.addEventListener('keydown', macroKey, true);
window.addEventListener('keyup', macroKey, true);

$('macroRec').onclick = () => {
  macro.recording = !macro.recording;
  if (macro.recording) { macro.events = []; macro.last = performance.now(); }
  $('macroRec').blur();
  renderMacro();
};
$('macroMode').onchange = renderMacro;
$('macroClear').onclick = () => { macro.events = []; renderMacro(); };
$('macroClose').onclick = () => { macro.recording = false; $('macroPanel').classList.add('hidden'); renderButtons(); };
$('macroFixed').onclick = () => {
  const d = Number($('macroDelay').value) || 10;
  macro.events.forEach((ev) => { ev.delay = d; });
  renderMacro();
};

// Cari nomor macro yang belum dipakai di 8 profil
async function freeMacroIndex() {
  const used = new Set();
  for (let p = 0; p < Tanto.PROFILES; p++) {
    const m = p === state.profile ? state.matrix : await state.dev.getKeyMatrix(p);
    for (let i = 0; i < m.length; i += 4) if (m[i] === 9) used.add(m[i + 2]);
  }
  for (let i = 0; i < Tanto.MAX_MACROS; i++) if (!used.has(i)) return i;
  throw new Error('All macro slots are used (max 50)');
}

$('macroSave').onclick = () => busy('Macro saved to mouse', async () => {
  macro.recording = false;
  if (!macro.events.length) throw new Error('Macro is empty');
  const ups = macro.events.filter((e) => !e.down).length, downs = macro.events.length - ups;
  if (ups !== downs) throw new Error('Key down and key up counts do not match, please record again');
  const cur = codeAt(macro.slot);
  const idx = cur[0] === 9 ? cur[2] : await freeMacroIndex();
  const mode = $('macroMode').value;
  const repeat = Math.min(65535, Math.max(1, Number($('macroRepeat').value) | 0));
  await state.dev.setMacro(idx, macro.events, mode === 'repeat' ? repeat : 1);
  state.matrix.splice(macro.slot * 4, 4, ...Tanto.macroCode(mode, idx));
  await state.dev.setKeyMatrix(state.profile, state.matrix);
  macroStore.set(idx, { events: macro.events, mode, repeat });
  state.matrix = await state.dev.getKeyMatrix(state.profile);
  $('macroPanel').classList.add('hidden');
  renderButtons();
});

function renderPower() {
  $('sleep24').value = state.opt0.sleep.time_24;
  $('sleepBt').value = state.opt0.sleep.time_bt;
}

// ---------- Simpan ----------
$('saveDpi').onclick = () => busy('DPI saved', async () => {
  const d = state.dpi;
  if (!d.dpis.some((x) => x.isOpen)) throw new Error('At least one DPI stage must be enabled');
  if (!d.dpis[d.current]?.isOpen) d.current = d.dpis.findIndex((x) => x.isOpen);
  await state.dev.setDpi(state.profile, d.current, d.dpis);
  state.dpi = await state.dev.getDpi(state.profile);
  renderDpi();
});

$('savePerf').onclick = () => busy('Performance saved', async () => {
  const o = state.opt0;
  o.profile = state.profile;
  o.reportRate = Number($('rate').value);
  o.mp.liftCutOff = Number($('lod').value);
  o.debounce = Math.min(10, Math.max(1, Number($('debounce').value) | 0));
  o.mp.wheelToButton = Math.min(255, Math.max(1, Number($('scrollEmu').value) | 0));
  o.mp.angleSnap = $('angleSnap').checked;
  o.mp.smooth = $('ripple').checked;
  await state.dev.setOption0(o);
  state.opt0 = await state.dev.getOption0();
  renderPerf();
});

$('savePower').onclick = () => busy('Power settings saved', async () => {
  const clamp = (v) => Math.min(3600, Math.max(10, Number(v) | 0));
  state.opt0.profile = state.profile;
  state.opt0.sleep.time_24 = clamp($('sleep24').value);
  state.opt0.sleep.time_bt = clamp($('sleepBt').value);
  await state.dev.setOption0(state.opt0);
  state.opt0 = await state.dev.getOption0();
  renderPower();
});

$('saveButtons').onclick = () => busy('Buttons saved', async () => {
  const leftOk = Tanto.BUTTONS.some(({ slot: i }) => Tanto.actionName(state.matrix.slice(i * 4, i * 4 + 4)) === 'Left Click');
  if (!leftOk && !confirm('No button is set to Left Click. Save anyway?')) return;
  await state.dev.setKeyMatrix(state.profile, state.matrix);
  state.matrix = await state.dev.getKeyMatrix(state.profile);
  renderButtons();
});

$('defaultButtons').onclick = () => {
  state.matrix = [...Tanto.DEFAULT_MATRIX];
  renderButtons();
  toast('Defaults loaded. Click "Save Buttons" to write them to the mouse.');
};

$('factoryReset').onclick = () => {
  if (!confirm('All mouse settings will be reset to factory defaults. Continue?')) return;
  busy('Factory reset complete', async () => {
    await state.dev.factoryReset();
    await new Promise((r) => setTimeout(r, 1500));
    await loadAll();
  });
};

$('scrollEmu').oninput = () => { $('scrollEmuVal').textContent = $('scrollEmu').value + ' ms'; };

// ---------- Navigasi ----------
document.querySelectorAll('nav button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== 'tab-' + b.dataset.tab));
  };
});

$('btnConnect').onclick = () => connect(true).catch((e) => toast('Failed: ' + e.message, true));

navigator.hid.addEventListener('disconnect', (e) => {
  if (state.dev && e.device === state.dev.hid) {
    state.dev = null;
    clearInterval(dongleTimer);
    setStatus('Disconnected', false);
    toast('Mouse disconnected', true);
  }
});
navigator.hid.addEventListener('connect', () => { if (!state.dev) connect(false).catch(() => {}); });

connect(false).catch((e) => toast('Failed: ' + e.message, true));
