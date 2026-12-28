// Quota pets: a transparent always-on-top strip of characters that show AI subscription quota.
// Main process owns the window, the pets folder (config + art), polling and the menus.
const { app, BrowserWindow, dialog, ipcMain, screen, Menu, Tray, shell, nativeImage, globalShortcut } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const { isDeepStrictEqual } = require('util');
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
const noData = () => ({ quota: null, agents: null, quotaAt: 0, agentsAt: 0, error: null, agentsError: null });
let data = noData();
let timers = [], retry;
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
// Beside each character lies shipped.json, as this build brought it: the next upgrade sees by it what the user changed.
function install(dst) {
  copyDir(BUNDLED, dst);
  for (const id of fs.readdirSync(path.join(BUNDLED, 'characters'))) {
    const to = path.join(dst, 'characters', id, 'shipped.json');
    if (!fs.existsSync(to)) fs.copyFileSync(path.join(BUNDLED, 'characters', id, 'character.json'), to);
  }
}
function readJson(p) {
  const text = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');   // Notepad and PowerShell may put a BOM first
  try { return JSON.parse(text); } catch (e) { throw new Error(path.basename(p) + ': ' + e.message); }
}
// Never truncate the original if Windows refuses the rename (for example, a file in use).
function writeJson(p, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  const tmp = p + '.tmp';
  try {
    fs.writeFileSync(tmp, text, { flush: true });
    fs.renameSync(tmp, p);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    throw e;
  }
}

// Build the whole upgrade alongside the live copy, including user art. Only the
// two directory renames below take the live name away. A crash between them
// leaves a known recovery path, distinguishable from a deliberate fresh install.
function installPets() {
  const previous = PETS + '.bak-pending';
  const archive = () => fs.renameSync(previous, PETS + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-'));
  if (fs.existsSync(previous) && !fs.existsSync(PETS)) fs.renameSync(previous, PETS);
  const bundled = readJson(path.join(BUNDLED, 'config.json')).bundleVersion || 1;
  let mine = 0;
  try { mine = readJson(path.join(PETS, 'config.json')).bundleVersion || 1; } catch {}
  if (!mine || mine >= bundled) { install(PETS); return; }

  let stage;
  try {
    if (fs.existsSync(previous)) archive();   // interrupted after publication
    stage = fs.mkdtempSync(PETS + '.new-');
    install(stage);
    carryOver(PETS, stage);
    fs.renameSync(PETS, previous);
    try {
      fs.renameSync(stage, PETS);
      stage = null;
    } catch (e) {
      fs.renameSync(previous, PETS);
      throw e;
    }
    archive();
  } catch (e) {
    if (!fs.existsSync(PETS)) throw e;   // restore failed too: leave previous for next launch
    console.error('upgrade', e.message); // the live copy is intact, retry next launch
  } finally {
    if (stage) try { fs.rmSync(stage, { recursive: true }); } catch (e) { console.error('staging', e.message); }
  }
}

// Keep the user's tuning across a bundle upgrade: placement, size, binding, and each
// character's offset / scale / text boxes (a pose's box only when its image file is unchanged).
// What stands there as it was shipped is nobody's tuning: there the new build knows better.
function carryOver(bak, dest) {
  const oldTop = readJson(path.join(bak, 'config.json'));
  const top = readJson(path.join(dest, 'config.json'));
  // v11 has new pictures with longer signs. Numbers tuned to the old ones would push ears off the
  // screen, so of an older copy only the place, the zoom and the settings of the app come along.
  const redrawn = (oldTop.bundleVersion || 1) < 11;
  for (const k of ['anchor', 'x', 'y', 'display', 'zoom', 'locked', ...(redrawn ? [] : ['shiftY', 'gap', 'scale'])]) if (oldTop.rail && k in oldTop.rail) top.rail[k] = oldTop.rail[k];
  // The used-up pose used to cry from 90 % on; since v11 it waits until nothing is left. An old "off" was said to the other one.
  for (const k of ['bind', 'display', 'server', 'lang', ...(redrawn ? [] : ['showQuotaEmptyPose'])]) {
    if (k === 'bind' && (oldTop.bundleVersion || 1) < 5) continue;   // v4 shipped an example binding
    if (k in oldTop) top[k] = oldTop[k];
  }
  if (top.bind && (oldTop.bundleVersion || 1) < 6) top.bind.hideDelaySec = 0.2;   // v5 waited 1.5 s
  // Characters the user made: no bundle has them, so their folders move along, and who stood on the strip stands there again.
  const theirs = path.join(bak, 'characters'), own = (fs.existsSync(theirs) ? fs.readdirSync(theirs) : []).filter(id => !fs.existsSync(path.join(dest, 'characters', id)) && fs.existsSync(path.join(bak, 'characters', id, 'character.json')));
  for (const id of own) copyDir(path.join(bak, 'characters', id), path.join(dest, 'characters', id));
  if (own.length) top.cast = [...new Set([...(top.cast || top.characters), ...own])];
  if (Array.isArray(oldTop.characters)) {
    // Restore the selection after copying custom folders. It may contain only custom pets.
    const here = oldTop.characters.filter(id => fs.existsSync(path.join(dest, 'characters', id, 'character.json')));
    if (redrawn) top.characters.push(...here.filter(id => own.includes(id) && !top.characters.includes(id)));
    else if (here.length) top.characters = here;
  }
  writeJson(path.join(dest, 'config.json'), top);
  for (const id of new Set([...(top.cast || []), ...(top.characters || [])])) {
    if (own.includes(id)) continue;   // copied verbatim, including unfinished drafts
    const f = path.join(dest, 'characters', id, 'character.json'), of = path.join(bak, 'characters', id, 'character.json');
    if (!fs.existsSync(of) || !fs.existsSync(f)) continue;
    const ch = readJson(f), old = readJson(of);
    let was = null;   // copies made before v12 have none: all their numbers come along
    try { was = readJson(path.join(path.dirname(of), 'shipped.json')); } catch {}
    const tuned = (now, shipped) => now && !(was && isDeepStrictEqual(now, shipped));
    if (tuned(old.agent, was?.agent) && !(redrawn && id === 'qwen' && old.agent === 'cli:qwen')) ch.agent = old.agent;
    if (redrawn) { writeJson(f, ch); continue; }
    if (tuned(old.offset, was?.offset)) ch.offset = old.offset;
    if (tuned(old.scale, was?.scale)) ch.scale = old.scale;
    const oldNormal = old.poses && old.poses.normal && old.poses.normal.img;
    if (tuned(old.textBox, was?.textBox) && oldNormal && ch.poses.normal && ch.poses.normal.img === oldNormal) ch.textBox = old.textBox;
    for (const [name, p] of Object.entries(ch.poses || {})) {
      const op = old.poses && old.poses[name];
      if (op && tuned(op.textBox, was?.poses?.[name]?.textBox) && op.img === p.img) p.textBox = op.textBox;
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
  c.version = c.chars.flatMap(ch => Object.values(ch.poses || {}).flatMap(p => [p && p.img, p && p.front, p && p.blink && p.blink.img]).filter(Boolean).map(f => {
    const st = fs.statSync(path.join(PETS, 'characters', ch.id, f), { throwIfNoEntry: false });
    return st ? st.mtimeMs + st.size : 0;
  })).reduce((a, n) => (a * 31 + Math.round(n)) % 1e12, 7);
  c.langResolved = langOf(c);
  c.strings = STR[c.langResolved];
  return c;
}

function topLevel(next) {
  const { chars, version, langResolved, strings, ...top } = next;
  return top;
}

function writeChanges(next) {
  // Menu and drag actions change only top-level settings in place. The editor sends a
  // separate copy. Do not overwrite an unrelated character between a file edit and watch.
  const top = topLevel(next);
  if (next === cfg || JSON.stringify(top) !== JSON.stringify(topLevel(cfg)))
    writeJson(path.join(PETS, 'config.json'), top);
  for (const ch of next.chars) {
    const previous = cfg.chars.find(other => other.id === ch.id);
    if (ch === previous || JSON.stringify(ch) === JSON.stringify(previous)) continue;
    const { id, base, ...rest } = ch;
    writeJson(path.join(PETS, 'characters', id, 'character.json'), rest);
  }
}

function saveConfig(next) {
  try {
    writeChanges(next);
    cfg = loadConfig();
    return true;
  } catch (e) {
    // A menu action may already have mutated cfg. Restore what is on disk, leaving
    // the renderer's draft alone if the user is still adjusting the row.
    try { cfg = loadConfig(); } catch {}
    send('toast', t('err.save', { reason: e.code || e.message }));
    return false;
  }
}

function watchPets() {
  let t;
  try {
    fs.watch(PETS, { recursive: true }, () => {
      clearTimeout(t);
      t = setTimeout(() => reload({ onlyIfChanged: true }), 300);
    });
  } catch (e) { console.error('watch', e.message); }
}

function reload({ onlyIfChanged } = {}) {
  const { server } = cfg;
  let next;
  try { next = loadConfig(); } catch (e) { console.error('config', e.message); send('toast', t('err.read', { f: 'config.json' })); return; }
  // Compare snapshots so an external edit immediately after our own save still reloads.
  if (onlyIfChanged && JSON.stringify(next) === JSON.stringify(cfg)) return;
  cfg = next;
  if (cfg.server !== server) data = noData();
  if (!data.quotaAt) send('data', data);  // clear the old sign before rendering a new source
  send('config', cfg);
  const lost = (cfg.characters || []).filter(id => !cfg.chars.some(ch => ch.id === id));
  if (lost.length) send('toast', t('err.read', { f: lost.join(', ') + '/character.json' }));
  registerHotkey();
  restartPolling();
}

// ---------- demo data (server: "demo"): cycles through calm / busy / empty / idle every 15 s ----------
function demoData() {
  const now = Date.now(), t = Math.floor(now / 15000) % 4;
  const used = [[20, 35, 10, 5, 25, 15, 12, 8, 30], [60, 80, 40, 30, 78, 60, 45, 92, 55], [97, 99, 70, 50, 93, 100, 60, 100, 96], [30, 45, 12, 8, 20, 40, 5, 12, 34]][t];
  const family = ['cli:claude', 'cli:codex', 'cli:grok', 'cli:antigravity', 'cli:vibe', 'local:main'];
  const agents = [...new Set([...family, ...cfg.chars.flatMap(ch => ch.agent || [])])];   // characters the user made play along
  const awake = ['101011', '110011', '111111', ' 1   1'][t];   // 1 at work, 0 awake, blank asleep
  const state = agents.map((_, i) => ({ 1: 'working', 0: 'idle' }[awake[i % 6]] || 'sleeping'));
  const age = s => ({ working: 5, idle: 300 }[s] || 9000);
  const win = (id, u, h) => ({ id, used_pct: u, resets_at: now / 1000 + h * 3600 });
  return {
    quotaAt: now, agentsAt: now, error: null,
    quota: {
      claude: { ok: true, windows: [win('5h', used[0], 2.5), win('7d', used[1], 60)] },
      claude2: { ok: true, windows: [win('5h', used[2], 4), win('7d', used[3], 100)] },
      codex: { ok: true, windows: [win('7d', used[4], 90)] },
      grok: { ok: true, windows: [win('7d', used[5], 50)] },
      antigravity: { ok: true, windows: [win('5h', used[6], 3), win('7d', used[7], 70)] },
      mistral: { ok: true, windows: [win('vibe_month', used[8], 200)] },
    },
    agents: agents.map((id, i) =>
      ({ id, state: state[i], last_activity_age_sec: age(state[i]), doing: state[i] === 'working' ? 'demo task' : '' })),
  };
}
const isDemo = () => !cfg.server || cfg.server === 'demo';

// ---------- data server ----------
// Only one read per endpoint. A manual refresh can supersede a slow read. Check identity
// even after abort: an old response may already be queued when the server changes.
const pending = new Map();
let afterRefresh;
async function request(name, done, force = false) {
  if (pending.has(name) && !force) return;
  pending.get(name)?.abort();
  const ctl = new AbortController();
  pending.set(name, ctl);
  const t = setTimeout(() => ctl.abort(), 8000);
  let result, error;
  try {
    const method = name === 'refresh' ? 'POST' : 'GET';
    const r = await fetch(cfg.server + '/api/' + name, { method, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if (method === 'GET') result = (await r.json())?.[name];
  } catch (e) { error = String(e.message || e); }
  finally { clearTimeout(t); }
  if (pending.get(name) !== ctl) return;
  pending.delete(name);
  done(result, error);
}
const RETRY_SEC = 5;
function pollQuota(force = false) {
  if (isDemo()) { Object.assign(data, demoData()); send('data', data); return; }
  clearTimeout(retry);
  return request('quota', (quota, error) => {
    if (quota && typeof quota === 'object' && !Array.isArray(quota)) {
      data.quota = quota; data.quotaAt = Date.now(); data.error = null;
    } else {
      data.error = error || 'Invalid quota response';
      // The network may come up seconds after a login or a wake-up.
      retry = setTimeout(pollQuota, RETRY_SEC * 1000);
    }
    send('data', data);
  }, force);
}
function pollAgents(force = false) {
  if (isDemo()) return;
  return request('agents', (agents, error) => {
    if (Array.isArray(agents)) {
      data.agents = agents; data.agentsAt = Date.now(); data.agentsError = null;
    } else data.agentsError = error || 'Invalid agents response';
    send('data', data);
  }, force);
}
function refresh() {
  if (isDemo()) return pollQuota();
  clearTimeout(afterRefresh);
  // POST is optional. Re-read even after a 404 or timeout.
  return request('refresh', () => {
    afterRefresh = setTimeout(() => pollQuota(true), 1500);
    pollAgents(true);
  });
}
function restartPolling() {
  timers.forEach(clearInterval); clearTimeout(retry); clearTimeout(afterRefresh);
  for (const ctl of pending.values()) ctl.abort();
  pending.clear();
  pollQuota(); pollAgents();
  timers = [setInterval(pollQuota, (isDemo() ? 5 : cfg.pollQuotaSec || 60) * 1000)];
  if (!isDemo()) timers.push(setInterval(pollAgents, (cfg.pollAgentsSec || 20) * 1000));
}

// ---------- window placement ----------
function send(ch, v) { if (win && !win.isDestroyed()) win.webContents.send(ch, v); }

function anchorPos(anchor, w, disp) {
  const b = disp.bounds;
  if (anchor === 'top-left') return { x: b.x, y: b.y };
  return { x: Math.round(b.x + (b.width - w) / 2), y: b.y };
}
// Where a strip of this size stands, and how much of the screen it may use from there: a
// longer row gets smaller. At the top edge the last pixels belong to the buttons of a window.
const BUTTONS = 140;
let room = 0;
function spot([w, h]) {
  const r = cfg.rail;
  const all = screen.getAllDisplays();
  const free = r.anchor === 'free';
  // Choose the display by the saved point, never by the current width. Otherwise
  // growing the window can put it back on a disconnected screen to the left.
  const at = free && all.find(({ bounds: b }) =>
    r.x >= b.x && r.x < b.x + b.width && r.y >= b.y && r.y < b.y + b.height);
  const display = at || all.find(d => d.id === r.display) || screen.getPrimaryDisplay();
  const b = display.bounds, a = anchorPos(r.anchor, w, display);
  const dx = free ? 0 : r.x;
  let x = at ? r.x : a.x + dx;
  const y = Math.max(b.y, Math.min(at ? r.y : a.y + (free ? 0 : r.y), b.y + b.height - h));
  const keep = y - b.y < 40 ? BUTTONS : 0;
  const right = b.x + b.width - keep;
  const available = at || r.anchor === 'top-left' ? right - x : b.width - 2 * Math.max(-dx, dx + keep);
  // The minimum zoom (or the editor) can still be wider. Move only this
  // window, never the saved point or the room used to compute the next size.
  x = Math.max(b.x, Math.min(x, right - w));
  return { x, y, room: Math.max(1, Math.round(available)) };
}
// A stationary mouse produces no move event when the strip comes back under it.
function reportCursor() {
  if (!shown || editing) return;
  const p = screen.getCursorScreenPoint(), [x, y] = win.getPosition(), [w, h] = win.getSize();
  const inside = p.x >= x && p.x < x + w && p.y >= y && p.y < y + h;
  send('cursor', inside ? { x: p.x - x, y: p.y - y } : null);
}
function place(size) {
  if (drag) return dragTick(size);
  const [w, h] = size = size || win.getSize();
  const at = spot(size);
  const x = Math.round(at.x), y = Math.round(at.y);
  const [px, py] = win.getPosition(), [pw, ph] = win.getSize();
  if (x !== px || y !== py || w !== pw || h !== ph) {
    win.setBounds({ x, y, width: w, height: h });
    reportCursor();
  }
  if (at.room !== room) send('room', room = at.room);
}

let drag = null;
function dragTick(size) {
  if (!drag) return;
  const p = screen.getCursorScreenPoint();
  if (!size && p.x === drag.x && p.y === drag.y) return;
  drag.x = p.x; drag.y = p.y;
  const [w, h] = size || win.getSize();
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
  if (!on) dragEnd();
  if (!on && !editing) win.setIgnoreMouseEvents(true, { forward: true });
  send('shown', on);
  if (on) reportCursor();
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
  if (!saveConfig(cfg)) return false;
  send('config', cfg);
  applyVisibility();
  return true;
}

function ruleLabel(r) {
  if (r.hwnd) return `${r.process || t('bind.window')} "${String(r.title || '').slice(0, 30)}"`;
  return [r.process && t('bind.allWindows', { p: r.process }), r.title && t('bind.titleHas', { x: r.title })].filter(Boolean).join(' ');
}

// Bind or unbind one window (by handle). Used by the hotkey and the menu.
function toggleWindow(w) {
  if (!w) return;
  let bound = false;
  const saved = saveBind(x => {
    const i = x.match.findIndex(r => r.hwnd && Number(r.hwnd) === Number(w.hwnd));
    if (i >= 0) x.match.splice(i, 1);
    else { x.match.push({ hwnd: w.hwnd, process: w.proc, title: w.title }); x.enabled = true; bound = true; }
  });
  if (saved) send('toast', t(bound ? 'bind.bound' : 'bind.unbound', { x: `${w.proc || ''} ${String(w.title || '').slice(0, 24)}` }));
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
// Everybody in the pets folder may stand on the strip: "cast" in config.json is the order they stand in, others come after it by name.
function castMenu() {
  let ids = [];
  try { ids = fs.readdirSync(path.join(PETS, 'characters'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort(); } catch {}
  const order = [...new Set([...(cfg.cast || []), ...(cfg.characters || []), ...ids])].filter(id => ids.includes(id));
  const on = new Set(cfg.characters || []);
  const loaded = new Set(cfg.chars.map(ch => ch.id));
  return order.map(id => {
    let ch = cfg.chars.find(c => c.id === id);
    if (!ch) try { ch = readJson(path.join(PETS, 'characters', id, 'character.json')); } catch {}
    const name = ch?.name && typeof ch.name === 'object' ? ch.name[cfg.langResolved] || Object.values(ch.name)[0] : ch?.name;
    // An unreadable draft can be unchecked, but does not count as the last pet.
    const enabled = on.has(id) ? on.size > 1 && !(loaded.has(id) && loaded.size === 1) : !!ch;
    return { label: name || id, type: 'checkbox', checked: on.has(id), enabled,
      click: m => {
        on[m.checked ? 'add' : 'delete'](id);
        cfg.characters = order.filter(x => on.has(x));
        if (!saveConfig(cfg)) return;
        send('config', cfg);   // saveConfig already reloaded the characters
        if (isDemo()) pollQuota();   // only demo data depends on the cast
      } };
  });
}

function menu() {
  return Menu.buildFromTemplate([
    { label: t(editing ? 'menu.endAdjust' : 'menu.adjust'), enabled: editing || cfg.chars.length > 0, click: () => setEditing(!editing) },
    { label: t('menu.lock'), type: 'checkbox', checked: !!cfg.rail.locked, click: (m) => { cfg.rail.locked = m.checked; saveConfig(cfg); send('config', cfg); } },
    { label: t('menu.quotaEmptyPose'), type: 'checkbox', checked: cfg.showQuotaEmptyPose !== false,
      click: (m) => { cfg.showQuotaEmptyPose = m.checked; saveConfig(cfg); send('config', cfg); } },
    { label: t('menu.size'), submenu: [50, 60, 70, 80, 90, 100, 120, 150].map(p => ({ label: p + '%', type: 'radio',
        checked: Math.round((cfg.rail.zoom || 1) * 100) === p, click: () => send('zoom', p / 100) })) },
    { label: t('menu.cast'), submenu: castMenu() },
    { label: t('menu.bind'), submenu: bindMenu() },
    { label: t('menu.lang'), submenu: [['auto', t('menu.langAuto')], ['zh-TW', '繁體中文'], ['en', 'English']].map(([v, l]) => ({
        label: l, type: 'radio', checked: (cfg.lang || 'auto') === v, click: () => { cfg.lang = v; saveConfig(cfg); tray.setToolTip(t('app.title')); send('config', cfg); } })) },
    { type: 'separator' },
    { label: t('menu.refresh'), click: refresh },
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
  if (on) dragEnd();
  editing = on;
  win.setIgnoreMouseEvents(!on, { forward: true });
  if (on) win.focus();
  send('editing', on);
  if (!on) send('config', cfg);  // discard the renderer's draft, including when leaving from the tray
  if (!on) reportCursor();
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

  ipcMain.handle('init', () => ({ cfg, data, editing, shown, room: room = spot(win.getSize()).room }));
  ipcMain.handle('mask', (_e, url) => { try { return alphaMask(url); } catch { return null; } });
  ipcMain.on('size', (_e, w, h) => place([Math.ceil(w), Math.ceil(h)]));
  ipcMain.on('hit', (_e, over) => { if (!editing && !drag) win.setIgnoreMouseEvents(!(over && shown), { forward: true }); });
  ipcMain.on('menu', () => menu().popup({ window: win }));
  ipcMain.on('drag-start', (_e, cx, cy) => {
    if (drag || !shown || cfg.rail.locked || editing) return;
    const [x, y] = win.getPosition();
    const p = screen.getCursorScreenPoint();
    drag = { dx: p.x - x, dy: p.y - y, timer: setInterval(dragTick, 16) };
  });
  ipcMain.on('drag-end', dragEnd);
  ipcMain.on('save', (_e, next, { lock } = {}) => {
    if (lock) next.rail.locked = true;
    if (!saveConfig(next)) { if (!editing) send('config', cfg); return; }
    if (lock) setEditing(false);
    else send('config', cfg);
  });
  ipcMain.on('edit', (_e, on) => setEditing(on));

  binder = new WinBind(app.getPath('userData'), applyVisibility);
  binder.start();
  registerHotkey();
  app.on('before-quit', () => { binder.stop(); globalShortcut.unregisterAll(); });
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => place());
  watchPets();
  restartPolling();
}).catch(e => {   // without this nothing appears, and the lock makes every further start do nothing either
  dialog.showErrorBox(t('app.title'), t('err.start', { e: e.message, dir: PETS }));
  app.exit(1);
});

app.on('window-all-closed', () => app.quit());
