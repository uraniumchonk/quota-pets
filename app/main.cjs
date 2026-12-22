// Quota pets: a transparent always-on-top strip of characters that show AI subscription quota.
// Main process owns the window, the pets folder (config + art), polling and the menus.
const { app, BrowserWindow, dialog, ipcMain, screen, Menu, Tray, shell, nativeImage, globalShortcut } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const { WinBind } = require('./winbind.cjs');
const STR = require('./i18n.json');

// UI language: config "lang" = "zh-TW" | "en" | "auto" (follows the system locale)
function langOf(c) {
  const l = c && c.lang;
  if (l && STR[l]) return l;
  return /^zh/i.test(app.getLocale()) ? 'zh-TW' : 'en';
}
function t(key, vars) {
  let s = (STR[langOf(cfg)] || STR.en)[key] ?? STR.en[key] ?? key;
  for (const [k, v] of Object.entries(vars || {})) s = s.split('{' + k + '}').join(v);
  return s;
}

const BUNDLED = path.join(__dirname, 'pets');
let PETS;                       // user copy, editable: %APPDATA%/quota-pets/pets
let win, tray, cfg;
let editing = false;
const noData = () => ({ quota: null, agents: null, quotaAt: 0, agentsAt: 0, error: null });
let data = noData();
let timers = [], retry;
let suppressWatchUntil = 0;
let binder, shown = true, hideTimer = null;

if (!app.requestSingleInstanceLock()) app.quit();

// ---------- pets folder ----------
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}
function readJson(p) {
  const text = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');   // Notepad and PowerShell may put a BOM first
  try { return JSON.parse(text); } catch (e) { throw new Error(path.basename(p) + ': ' + e.message); }
}
// A full disk or a power cut during a save leaves the old file, never half of the new one.
function writeJson(p, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(p + '.tmp', text, { flush: true });
  try { fs.renameSync(p + '.tmp', p); } catch { fs.writeFileSync(p, text); }   // Windows: another program holds the file
}

// A newer bundle (config.json bundleVersion) replaces the user's copy; the old copy is kept as pets.bak-<time>.
function installPets() {
  const bundled = readJson(path.join(BUNDLED, 'config.json')).bundleVersion || 1;
  let mine = 0;
  try { mine = readJson(path.join(PETS, 'config.json')).bundleVersion || 1; } catch {}
  let bak = null;
  if (mine && mine < bundled) {
    bak = PETS + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
    try { fs.renameSync(PETS, bak); } catch (e) { console.error('upgrade', e.message); bak = null; }   // Windows: a file in it is open; next start tries again
  }
  copyDir(BUNDLED, PETS);
  if (bak) try { carryOver(bak); } catch (e) { console.error('carry over', e.message); }
}

// Keep the user's tuning across a bundle upgrade: placement, size, binding, and each
// character's offset / scale / text boxes (a pose's box only when its image file is unchanged).
function carryOver(bak) {
  const oldTop = readJson(path.join(bak, 'config.json'));
  const top = readJson(path.join(PETS, 'config.json'));
  for (const k of ['anchor', 'x', 'y', 'display', 'shiftY', 'gap', 'scale', 'zoom', 'locked']) if (oldTop.rail && k in oldTop.rail) top.rail[k] = oldTop.rail[k];
  for (const k of ['bind', 'display', 'server', 'lang', 'showQuotaEmptyPose']) {
    if (k === 'bind' && (oldTop.bundleVersion || 1) < 5) continue;   // v4 shipped an example binding
    if (k in oldTop) top[k] = oldTop[k];
  }
  if (top.bind && (oldTop.bundleVersion || 1) < 6) top.bind.hideDelaySec = 0.2;   // v5 waited 1.5 s
  writeJson(path.join(PETS, 'config.json'), top);
  for (const id of top.characters || []) {
    const f = path.join(PETS, 'characters', id, 'character.json'), of = path.join(bak, 'characters', id, 'character.json');
    if (!fs.existsSync(of)) continue;
    const ch = readJson(f), old = readJson(of);
    if (old.agent) ch.agent = old.agent;
    if (old.offset) ch.offset = old.offset;
    if (old.scale) ch.scale = old.scale;
    const oldNormal = old.poses && old.poses.normal && old.poses.normal.img;
    if (old.textBox && oldNormal && ch.poses.normal && ch.poses.normal.img === oldNormal) ch.textBox = old.textBox;
    for (const [name, p] of Object.entries(ch.poses || {})) {
      const op = old.poses && old.poses[name];
      if (op && op.textBox && op.img === p.img) p.textBox = op.textBox;
    }
    writeJson(f, ch);
  }
}

// Alpha mask of an image at 1/8 size, so clicks on transparent pixels fall through.
const MASK_STEP = 8;
function alphaMask(url) {
  const img = nativeImage.createFromPath(fileURLToPath(url.split('?')[0]));
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const w = Math.max(1, Math.round(width / MASK_STEP)), h = Math.max(1, Math.round(height / MASK_STEP));
  const bmp = img.resize({ width: w, height: h, quality: 'good' }).toBitmap();   // BGRA
  const a = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) a[i] = bmp[i * 4 + 3];
  return { w, h, alpha: Buffer.from(a).toString('base64') };
}

function loadConfig() {
  const c = readJson(path.join(PETS, 'config.json'));
  c.chars = [];
  for (const id of c.characters || []) {
    const dir = path.join(PETS, 'characters', id);
    try {
      const ch = readJson(path.join(dir, 'character.json'));
      ch.id = id;
      ch.base = pathToFileURL(dir).href + '/';
      c.chars.push(ch);
    } catch (e) { console.error('character', id, e.message); }
  }
  // changes when a picture file changes, so the strip loads its pictures again only then
  c.version = c.chars.flatMap(ch => Object.values(ch.poses || {}).flatMap(p => [p && p.img, p && p.front]).filter(Boolean).map(f => {
    const st = fs.statSync(path.join(PETS, 'characters', ch.id, f), { throwIfNoEntry: false });
    return st ? st.mtimeMs + st.size : 0;
  })).reduce((a, n) => (a * 31 + Math.round(n)) % 1e12, 7);
  c.langResolved = langOf(c);
  c.strings = STR[c.langResolved];
  return c;
}

function saveConfig(next) {
  suppressWatchUntil = Date.now() + 1500;
  const { chars, version, langResolved, strings, ...top } = next;
  writeJson(path.join(PETS, 'config.json'), top);
  for (const ch of chars) {
    const { id, base, ...rest } = ch;
    writeJson(path.join(PETS, 'characters', id, 'character.json'), rest);
  }
  cfg = loadConfig();
}

function watchPets() {
  let t;
  try {
    fs.watch(PETS, { recursive: true }, () => {
      if (Date.now() < suppressWatchUntil) return;
      clearTimeout(t);
      t = setTimeout(reload, 300);
    });
  } catch (e) { console.error('watch', e.message); }
}

function reload() {
  const { server } = cfg;
  try { cfg = loadConfig(); } catch (e) { console.error('config', e.message); send('toast', t('err.read', { f: 'config.json' })); return; }
  if (cfg.server !== server) data = noData();
  send('config', cfg);
  restartPolling();
}

// ---------- demo data (server: "demo"): cycles through calm / busy / empty / idle every 15 s ----------
function demoData() {
  const lost = (cfg.characters || []).filter(id => !cfg.chars.some(ch => ch.id === id));
  if (lost.length) send('toast', t('err.read', { f: lost.join(', ') + '/character.json' }));
  registerHotkey();
  const now = Date.now(), t = Math.floor(now / 15000) % 4;
  const used = [[20, 35, 10, 5, 25, 15], [60, 80, 40, 30, 78, 60], [97, 99, 70, 50, 93, 100], [30, 45, 12, 8, 20, 40]][t];
  const state = [['working', 'idle', 'working', 'working'], ['working', 'working', 'idle', 'working'],
                 ['working', 'working', 'working', 'idle'], ['idle', 'sleeping', 'sleeping', 'idle']][t];
  const age = s => (s === 'working' ? 5 : 4000);
  const win = (id, u, h) => ({ id, used_pct: u, resets_at: now / 1000 + h * 3600 });
  return {
    quotaAt: now, agentsAt: now, error: null,
    quota: {
      claude: { ok: true, windows: [win('5h', used[0], 2.5), win('7d', used[1], 60)] },
      claude2: { ok: true, windows: [win('5h', used[2], 4), win('7d', used[3], 100)] },
      codex: { ok: true, windows: [win('7d', used[4], 90)] },
      grok: { ok: true, windows: [win('7d', used[5], 50)] },
    },
    agents: [['cli:claude', 0], ['cli:codex', 1], ['cli:grok', 2], ['cli:qwen', 3]].map(([id, i]) =>
      ({ id, state: state[i], last_activity_age_sec: age(state[i]), doing: state[i] === 'working' ? 'demo task' : '' })),
  };
}
const isDemo = () => !cfg.server || cfg.server === 'demo';

// ---------- data server ----------
async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
async function pollQuota() {
  if (isDemo()) { Object.assign(data, demoData()); send('data', data); return; }
  const into = data;
  try { const j = await getJson(cfg.server + '/api/quota'); into.quota = j.quota; into.quotaAt = Date.now(); into.error = null; }
  catch (e) {
    into.error = String(e.message || e);
    // the network comes up some seconds after a login or a wake-up: do not wait a whole period
    clearTimeout(retry); retry = setTimeout(pollQuota, RETRY_SEC * 1000);
  }
  send('data', data);
const RETRY_SEC = 5;
}
async function pollAgents() {
  if (isDemo()) return;
  const into = data;
  try { const j = await getJson(cfg.server + '/api/agents'); into.agents = j.agents; into.agentsAt = Date.now(); }
  catch (e) { into.error = String(e.message || e); }
  send('data', data);
}
function restartPolling() {
  timers.forEach(clearInterval); clearTimeout(retry);
  pollQuota(); pollAgents();
  timers = [setInterval(pollQuota, (isDemo() ? 5 : cfg.pollQuotaSec || 60) * 1000), setInterval(pollAgents, (cfg.pollAgentsSec || 20) * 1000)];
}

// ---------- window placement ----------
function send(ch, v) { if (win && !win.isDestroyed()) win.webContents.send(ch, v); }

function anchorPos(anchor, w, disp) {
  const b = disp.bounds;
  if (anchor === 'top-left') return { x: b.x, y: b.y };
  return { x: Math.round(b.x + (b.width - w) / 2), y: b.y };
}
function place(size) {
  const r = cfg.rail;
  const [w, h] = size || win.getSize();
  const all = screen.getAllDisplays();
  let { x, y } = r;
  const free = r.anchor === 'free';
  // a free position on a monitor that is gone: top centre until the monitor is back
  if (!free || !all.some(({ bounds: b }) => x < b.x + b.width && x + w > b.x && y < b.y + b.height && y + h > b.y)) {
    const a = anchorPos(r.anchor, w, all.find(d => d.id === r.display) || screen.getPrimaryDisplay());
    x = a.x + (free ? 0 : r.x); y = a.y + (free ? 0 : r.y);
  }
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
}

let drag = null;
function dragTick() {
  if (!drag) return;
  const p = screen.getCursorScreenPoint();
  const [w, h] = win.getSize();
  win.setBounds({ x: p.x - drag.dx, y: p.y - drag.dy, width: w, height: h });
}
function dragEnd() {
  if (!drag) return;
  clearInterval(drag.timer); drag = null;
  const [x, y] = win.getPosition(), [w] = win.getSize();
  const disp = screen.getDisplayNearestPoint({ x: x + w / 2, y });
  const SNAP = 48;
  const r = cfg.rail;
  r.display = disp.id;
  let snapped = false;
  for (const anchor of ['top-center', 'top-left']) {
    const a = anchorPos(anchor, w, disp);
    if (Math.abs(x - a.x) < SNAP && Math.abs(y - a.y) < SNAP) { r.anchor = anchor; r.x = 0; r.y = 0; snapped = true; break; }
  }
  if (!snapped) {
    r.anchor = 'free';
    r.x = x; r.y = Math.max(disp.bounds.y, y);   // top edge stays on screen; use offsets to push heads out
  }
  place();
  saveConfig(cfg);
  send('config', cfg);
}

// ---------- window binding: show only while a chosen window is in front / open ----------
// The native window stays shown from start to quit. Hiding only blanks the page (renderer
// event 'shown') and makes the window click-through. Do not go back to win.hide() /
// win.showInactive() here: they ran on every foreground change, right while Windows was
// activating the bound window, and on Windows 10 that flashed the screen on every window
// switch (2026-11-13). The Windows Terminal IME icon ⊗ seen then also occurs with this app
// not running (measured 2026-11-25), so it is not a reason for this rule.
function setShown(on) {
  shown = on;
  if (!on && !editing) win.setIgnoreMouseEvents(true, { forward: true });
  send('shown', on);
}

function applyVisibility() {
  if (!win || win.isDestroyed()) return;
  const want = editing ? true : binder.shouldShow(cfg.bind);
  if (want === null) return;
  if (want) {
    clearTimeout(hideTimer); hideTimer = null;
    if (!shown) setShown(true);
  } else if (shown && !hideTimer) {
    hideTimer = setTimeout(() => { hideTimer = null; setShown(false); }, ((cfg.bind && cfg.bind.hideDelaySec) ?? 0.2) * 1000);
  }
}

function saveBind(change) {
  cfg.bind = Object.assign({ enabled: false, mode: 'foreground', match: [], hideDelaySec: 0.2 }, cfg.bind);
  change(cfg.bind);
  saveConfig(cfg);
  send('config', cfg);
  applyVisibility();
}

function ruleLabel(r) {
  if (r.hwnd) return `${r.process || t('bind.window')} "${String(r.title || '').slice(0, 30)}"`;
  return [r.process && t('bind.allWindows', { p: r.process }), r.title && t('bind.titleHas', { x: r.title })].filter(Boolean).join(' ');
}

// Bind or unbind one window (by handle). Used by the hotkey and the menu.
function toggleWindow(w) {
  if (!w) return;
  let bound = false;
  saveBind(x => {
    const i = x.match.findIndex(r => r.hwnd && Number(r.hwnd) === Number(w.hwnd));
    if (i >= 0) x.match.splice(i, 1);
    else { x.match.push({ hwnd: w.hwnd, process: w.proc, title: w.title }); x.enabled = true; bound = true; }
  });
  send('toast', t(bound ? 'bind.bound' : 'bind.unbound', { x: `${w.proc || ''} ${String(w.title || '').slice(0, 24)}` }));
}

function bindMenu() {
  const b = Object.assign({ enabled: false, mode: 'foreground', match: [] }, cfg.bind);
  const hot = b.hotkey || 'Ctrl+Alt+B';
  const items = [
    { label: t('bind.only'), type: 'checkbox', checked: !!b.enabled, click: m => saveBind(x => { x.enabled = m.checked; }) },
    { label: t('bind.modeFg'), type: 'radio', checked: b.mode !== 'open', click: () => saveBind(x => { x.mode = 'foreground'; }) },
    { label: t('bind.modeOpen'), type: 'radio', checked: b.mode === 'open', click: () => saveBind(x => { x.mode = 'open'; }) },
    { label: t('bind.hotkey', { key: hot }), enabled: false },
    { type: 'separator' },
  ];
  if (b.match.length) {
    b.match.forEach((r, i) => items.push({
      label: t('bind.remove', { x: ruleLabel(r) }) + (binder.isOpen(r) ? '' : t('bind.closed')),
      click: () => saveBind(x => { x.match.splice(i, 1); }),
    }));
    if (b.match.some(r => !binder.isOpen(r)) && process.platform === 'win32')
      items.push({ label: t('bind.clearClosed'), click: () => saveBind(x => { x.match = x.match.filter(r => !r.hwnd || binder.isOpen(r)); }) });
  } else items.push({ label: t('bind.none'), enabled: false });

  const wins = binder.windows(), progs = binder.programs();
  const none = [{ label: t(process.platform === 'win32' ? 'bind.loading' : 'bind.winOnly'), enabled: false }];
  items.push({ type: 'separator' },
    { label: t('bind.single'), submenu: wins.length ? wins.map(w => ({
        label: `${w.proc} — ${String(w.title).slice(0, 50)}`, type: 'checkbox',
        checked: b.match.some(r => r.hwnd && Number(r.hwnd) === Number(w.hwnd)),
        click: () => toggleWindow(w) })) : none },
    { label: t('bind.program'), submenu: progs.length ? progs.map(p => ({
        label: p, type: 'checkbox',
        checked: b.match.some(r => !r.hwnd && r.process && r.process.toLowerCase() === p.toLowerCase()),
        click: m => saveBind(x => {
          x.match = x.match.filter(r => r.hwnd || !r.process || r.process.toLowerCase() !== p.toLowerCase());
          if (m.checked) { x.match.push({ process: p }); x.enabled = true; }
        }) })) : none });
  return items;
}

function registerHotkey() {
  globalShortcut.unregisterAll();
  if (process.platform !== 'win32') return;
  const key = (cfg.bind && cfg.bind.hotkey) || 'Ctrl+Alt+B';
  try {
    if (!globalShortcut.register(key.replace(/Ctrl/i, 'CommandOrControl'), () => toggleWindow(binder.lastOther)))
      console.error('hotkey taken', key);
  } catch (e) { console.error('hotkey', e.message); }
}

// ---------- menus ----------
function menu() {
  return Menu.buildFromTemplate([
    { label: t(editing ? 'menu.endAdjust' : 'menu.adjust'), click: () => setEditing(!editing) },
    { label: t('menu.lock'), type: 'checkbox', checked: !!cfg.rail.locked, click: (m) => { cfg.rail.locked = m.checked; saveConfig(cfg); send('config', cfg); } },
    { label: t('menu.quotaEmptyPose'), type: 'checkbox', checked: cfg.showQuotaEmptyPose !== false,
      click: (m) => { cfg.showQuotaEmptyPose = m.checked; saveConfig(cfg); send('config', cfg); } },
    { label: t('menu.size'), submenu: [50, 60, 70, 80, 90, 100, 120, 150].map(p => ({ label: p + '%', type: 'radio',
        checked: Math.round((cfg.rail.zoom || 1) * 100) === p, click: () => send('zoom', p / 100) })) },
    { label: t('menu.bind'), submenu: bindMenu() },
    { label: t('menu.lang'), submenu: [['auto', t('menu.langAuto')], ['zh-TW', '繁體中文'], ['en', 'English']].map(([v, l]) => ({
        label: l, type: 'radio', checked: (cfg.lang || 'auto') === v, click: () => { cfg.lang = v; saveConfig(cfg); tray.setToolTip(t('app.title')); send('config', cfg); } })) },
    { type: 'separator' },
    { label: t('menu.refresh'), click: async () => {
        if (!isDemo()) try { await fetch(cfg.server + '/api/refresh', { method: 'POST' }); } catch {}
        setTimeout(pollQuota, 1500); pollAgents(); } },
    { label: t('menu.reload'), click: reload },
    { label: t('menu.folder'), click: () => shell.openPath(PETS) },
    { type: 'separator' },
    { label: t('menu.login'), type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (m) => app.setLoginItemSettings({ openAtLogin: m.checked }) },
    { label: t('menu.devtools'), click: () => win.webContents.openDevTools({ mode: 'detach' }) },
    { label: t('menu.quit'), click: () => app.quit() },
  ]);
}
function setEditing(on) {
  editing = on;
  win.setIgnoreMouseEvents(!on, { forward: true });
  if (on) win.focus();
  send('editing', on);
  if (binder) applyVisibility();
}

// ---------- boot ----------
app.whenReady().then(() => {
  PETS = path.join(app.getPath('userData'), 'pets');
  installPets();
  cfg = loadConfig();

  win = new BrowserWindow({
    width: 600, height: 300, transparent: true, frame: false, resizable: false, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, maximizable: false, fullscreenable: false, show: false,
    backgroundColor: '#00000000', title: '額度小人',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { win.showInactive(); });
  win.setIgnoreMouseEvents(true, { forward: true });

  const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip(t('app.title'));
  tray.on('click', () => tray.popUpContextMenu(menu()));
  tray.on('right-click', () => tray.popUpContextMenu(menu()));

  ipcMain.handle('init', () => ({ cfg, data, editing, shown }));
  ipcMain.handle('mask', (_e, url) => { try { return alphaMask(url); } catch { return null; } });
  ipcMain.on('size', (_e, w, h) => place([Math.ceil(w), Math.ceil(h)]));
  ipcMain.on('hit', (_e, over) => { if (!editing) win.setIgnoreMouseEvents(!(over && shown), { forward: true }); });
  ipcMain.on('menu', () => menu().popup({ window: win }));
  ipcMain.on('drag-start', (_e, cx, cy) => {
    if (cfg.rail.locked || editing) return;
    const [x, y] = win.getPosition();
    const p = screen.getCursorScreenPoint();
    drag = { dx: p.x - x, dy: p.y - y, timer: setInterval(dragTick, 16) };
  });
  ipcMain.on('drag-end', dragEnd);
  ipcMain.on('save', (_e, next, { lock } = {}) => {
    if (lock) next.rail.locked = true;
    saveConfig(next);
    if (lock) setEditing(false);
    send('config', cfg);
  });
  ipcMain.on('edit', (_e, on) => { if (!on) cfg = loadConfig(); setEditing(on); send('config', cfg); });

  binder = new WinBind(app.getPath('userData'), applyVisibility);
  binder.start();
  registerHotkey();
  app.on('before-quit', () => { binder.stop(); globalShortcut.unregisterAll(); });
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => place());
  watchPets();
  restartPolling();
});

app.on('window-all-closed', () => app.quit());
}).catch(e => {   // without this nothing appears, and the lock makes every further start do nothing either
  dialog.showErrorBox(t('app.title'), t('err.start', { e: e.message, dir: PETS }));
  app.exit(1);
