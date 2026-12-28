// Integration tests for main.cjs: bundle install, the menu checkbox (persist + config
// event), restart persistence, and bundle-upgrade carryOver of showQuotaEmptyPose.
// Runs the real main.cjs in a vm sandbox with a stubbed electron module.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'app');
const BUNDLED = path.join(APP, 'pets');
const STR = require(path.join(APP, 'i18n.json'));
const VERSION = JSON.parse(fs.readFileSync(path.join(BUNDLED, 'config.json'), 'utf8')).bundleVersion;

function makeElectronStub(userData, opts) {
  const sent = [];
  const handlers = {};
  const trayHandlers = {}, screenHandlers = {};
  let menuTemplate = null;
  const calls = [];               // native window operations, in order
  const win = {
    isDestroyed: () => false,
    webContents: { send: (ch, v) => sent.push([ch, v]), openDevTools() {} },
    setAlwaysOnTop: () => calls.push(['setAlwaysOnTop']), setVisibleOnAllWorkspaces() {}, loadFile() {},
    once() {}, setIgnoreMouseEvents: (ignore) => calls.push(['setIgnoreMouseEvents', ignore]), setBounds: b => calls.push(['setBounds', b.x, b.y]),
    getSize: () => [600, 300], getPosition: () => [0, 0],
    showInactive: () => calls.push(['showInactive']), hide: () => calls.push(['hide']),
    show: () => calls.push(['show']), focus: () => calls.push(['focus']),
  };
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const electron = {
    app: {
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      getPath: () => userData,
      getLocale: () => 'en-US',
      getLoginItemSettings: () => ({ openAtLogin: false }),
      setLoginItemSettings() {},
      quit() {}, exit: code => calls.push(['exit', code]),
      on() {},
    },
    dialog: { showErrorBox: (title, text) => calls.push(['errorBox', text]) },
    BrowserWindow: function () { return win; },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: (ch, fn) => { handlers[ch] = fn; } },
    screen: {
      getAllDisplays: () => opts.displays || [display], getPrimaryDisplay: () => opts.displays?.[0] || display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      getDisplayNearestPoint: () => display,
      on: (ev, fn) => { screenHandlers[ev] = fn; },
    },
    Menu: { buildFromTemplate: t => { menuTemplate = t; return { __template: t, popup() {} }; } },
    Tray: function () {
      return { setToolTip() {}, on: (ev, cb) => { trayHandlers[ev] = cb; }, popUpContextMenu() {} };
    },
    shell: { openPath() {} },
    nativeImage: {
      createFromPath: () => ({ isEmpty: () => true, resize: () => ({}) }),
      createEmpty: () => ({}),
    },
    globalShortcut: { unregisterAll() {}, register: key => calls.push(['hotkey', key]) },
  };
  return { electron, window: win, sent, calls, handlers, trayHandlers, screenHandlers, getMenuTemplate: () => menuTemplate };
}

// Boot the real main.cjs against a throwaway userData dir.
// opts.shouldShow: what the fake window binder answers (default null = no data yet);
// stub.onBind() runs main's binder callback, as a foreground change on Windows would.
async function bootMain(userData, opts = {}) {
  const stub = makeElectronStub(userData, opts);
  const realFs = require('fs');
  const fsStub = Object.create(realFs);
  fsStub.watch = () => {};
  Object.assign(fsStub, opts.fs);
  const sandbox = {
    console,
    process: opts.platform ? Object.create(process, { platform: { value: opts.platform } }) : process,
    Buffer, AbortController, fetch: opts.fetch,
    Date,
    setTimeout: opts.setTimeout || setTimeout, clearTimeout: opts.clearTimeout || clearTimeout,
    setInterval: opts.setInterval || (() => 0), clearInterval: opts.clearInterval || (() => {}),
    __dirname: APP,
    require: name => {
      if (name === 'electron') return stub.electron;
      if (name === 'fs') return fsStub;
      if (name.endsWith('winbind.cjs')) return {
        WinBind: class {
          constructor(_dir, onChange) { stub.onBind = onChange; } start() {} stop() {}
          shouldShow() { return opts.shouldShow ? opts.shouldShow() : null; } windows() { return []; } programs() { return []; }
          isOpen() { return true; }
        },
      };
      if (name.startsWith('./')) return require(path.join(APP, name));
      return require(name);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(APP, 'main.cjs'), 'utf8'), sandbox, { filename: 'main.cjs' });
  for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r));   // let app.whenReady() and its catch fire
  return stub;
}

const readCfg = userData => JSON.parse(fs.readFileSync(path.join(userData, 'pets', 'config.json'), 'utf8'));

function menuItem(stub, key) {
  const t = stub.getMenuTemplate();
  assert.ok(t, 'menu template was built');
  const item = t.find(i => i.label === STR.en[key]);
  assert.ok(item, `menu item "${STR.en[key]}" exists`);
  return item;
}

const dirs = [];              // 20 MB of pictures each
process.on('exit', () => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));
function tmpDir() {
  dirs.push(fs.mkdtempSync(path.join(os.tmpdir(), 'qp-test-')));
  return dirs.at(-1);
}

test('fresh install: the current bundle with showQuotaEmptyPose on', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const cfg = readCfg(dir);
  assert.equal(cfg.bundleVersion, VERSION);
  assert.equal(cfg.showQuotaEmptyPose, true);
});

test('menu checkbox: toggling off persists false and sends a config event', async () => {
  const dir = tmpDir();
  const stub = await bootMain(dir);
  stub.trayHandlers.click();
  let item = menuItem(stub, 'menu.quotaEmptyPose');
  assert.equal(item.type, 'checkbox');
  assert.equal(item.checked, true);

  item.click({ checked: false });
  assert.equal(readCfg(dir).showQuotaEmptyPose, false);
  const last = stub.sent.filter(([ch]) => ch === 'config').pop();
  assert.ok(last, 'a config event was sent');
  assert.equal(last[1].showQuotaEmptyPose, false);

  // re-open the menu: the checkbox now reads false from the saved config
  stub.trayHandlers.click();
  item = menuItem(stub, 'menu.quotaEmptyPose');
  assert.equal(item.checked, false);
  item.click({ checked: true });
  assert.equal(readCfg(dir).showQuotaEmptyPose, true);
});

test('restart: a saved false survives a relaunch', async () => {
  const dir = tmpDir();
  const stub = await bootMain(dir);
  stub.trayHandlers.click();
  menuItem(stub, 'menu.quotaEmptyPose').click({ checked: false });

  const stub2 = await bootMain(dir);
  const cfg2 = stub2.handlers.init();
  assert.equal(cfg2.cfg.showQuotaEmptyPose, false);
  stub2.trayHandlers.click();
  assert.equal(menuItem(stub2, 'menu.quotaEmptyPose').checked, false);
});

test('bundle upgrade carryOver: keeps other tuning; the used-up pose, which now waits for an empty quota, is on again after the redraw, and stays off from then on', async () => {
  const dir = tmpDir();
  const pets = path.join(dir, 'pets');
  fs.cpSync(BUNDLED, pets, { recursive: true });
  // Simulate an old user copy: bundle v9, crying face off, row moved.
  const old = JSON.parse(fs.readFileSync(path.join(pets, 'config.json'), 'utf8'));
  old.bundleVersion = 9;
  old.showQuotaEmptyPose = false;
  old.rail.x = 42;
  fs.writeFileSync(path.join(pets, 'config.json'), JSON.stringify(old, null, 2) + '\n');

  await bootMain(dir);
  const cfg = readCfg(dir);
  assert.equal(cfg.bundleVersion, VERSION);
  assert.equal(cfg.showQuotaEmptyPose, true, 'the switch belonged to a face that cried from 90 % on');
  assert.equal(cfg.rail.x, 42, 'other tuning carried over');

  setCfg(dir, c => { c.showQuotaEmptyPose = false; });    // from here on it is said about this pose
  const newer = { readFileSync: (p, ...a) => (p === path.join(BUNDLED, 'config.json') ? JSON.stringify({ bundleVersion: VERSION + 1 }) : fs.readFileSync(p, ...a)) };
  await bootMain(dir, { fs: newer });
  assert.equal(fs.readdirSync(dir).filter(f => f.startsWith('pets.bak-')).length, 2, 'a second upgrade');
  assert.equal(readCfg(dir).showQuotaEmptyPose, false);
});

test('an upgrade takes along the boxes the user moved; the ones left as they were shipped follow the new build', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const at = (id, name) => path.join(dir, 'pets', 'characters', id, name), read = (id, name = 'character.json') => JSON.parse(fs.readFileSync(at(id, name), 'utf8'));
  const shipped = id => JSON.parse(fs.readFileSync(path.join(BUNDLED, 'characters', id, 'character.json'), 'utf8'));
  assert.deepEqual(read('codex', 'shipped.json'), shipped('codex'));
  // As if an earlier build had brought lower boxes; one of them the user has moved, and codex follows another agent.
  for (const id of ['codex', 'neon']) for (const name of ['shipped.json', 'character.json']) {
    const c = read(id, name);
    for (const b of [c, ...Object.values(c.poses)]) if (b.textBox) b.textBox.h = 50;
    if (name === 'character.json') { if (id === 'neon') c.poses.normal.textBox.x += 9; else c.agent = 'cli:mine'; }
    fs.writeFileSync(at(id, name), JSON.stringify(c));
  }
  const newer = { readFileSync: (p, ...a) => (p === path.join(BUNDLED, 'config.json') ? JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), bundleVersion: VERSION + 1 }) : fs.readFileSync(p, ...a)) };
  await bootMain(dir, { fs: newer });
  const { agent, ...codex } = read('codex'), { agent: _, ...fresh } = shipped('codex');
  assert.deepEqual(codex, fresh); assert.equal(agent, 'cli:mine');
  const neon = read('neon'), box = shipped('neon').poses.normal.textBox;
  assert.deepEqual(neon.poses.normal.textBox, { ...box, x: box.x + 9, h: 50 }, 'moved by hand: stays as it is');
  assert.deepEqual(neon.poses.working, shipped('neon').poses.working);
  assert.deepEqual(read('codex', 'shipped.json'), shipped('codex'), 'the next upgrade compares with this build');
});

test('window binding: hiding blanks the page and never hides or reshows the native window', async () => {
  const dir = tmpDir();
  let want = true;
  const stub = await bootMain(dir, { shouldShow: () => want });
  assert.equal(stub.handlers.init().shown, true);

  // the bound window leaves the foreground: after hideDelaySec the page is blanked
  want = false;
  stub.onBind();
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(stub.sent.filter(([ch]) => ch === 'shown').pop(), ['shown', false]);
  assert.deepEqual(stub.calls.filter(([op]) => op === 'setIgnoreMouseEvents').pop(), ['setIgnoreMouseEvents', true],
    'hidden strip is click-through');
  assert.equal(stub.handlers.init().shown, false);

  // while hidden, hovering where a character would be must not make the window catch clicks
  stub.handlers.hit({}, true);
  assert.deepEqual(stub.calls.filter(([op]) => op === 'setIgnoreMouseEvents').pop(), ['setIgnoreMouseEvents', true]);

  // the bound window comes back to the front
  want = true;
  stub.onBind();
  assert.deepEqual(stub.sent.filter(([ch]) => ch === 'shown').pop(), ['shown', true]);
  stub.handlers.hit({}, true);
  assert.deepEqual(stub.calls.filter(([op]) => op === 'setIgnoreMouseEvents').pop(), ['setIgnoreMouseEvents', false]);

  const native = stub.calls.filter(([op]) => ['hide', 'show', 'showInactive', 'setAlwaysOnTop', 'focus'].includes(op));
  assert.deepEqual(native.filter(([op]) => op !== 'setAlwaysOnTop'), [], 'no native hide/show/focus on foreground changes');
  assert.equal(native.length, 1, 'setAlwaysOnTop only once, at window creation');
});

test('broken config.json at start: says which file and ends, instead of a running app with nothing on screen', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  fs.writeFileSync(path.join(dir, 'pets', 'config.json'), '{ "server": "demo", }');
  const stub = await bootMain(dir);
  const box = stub.calls.find(([op]) => op === 'errorBox');
  assert.ok(box, 'an error box was shown');
  assert.match(box[1], /config\.json: /);
  assert.deepEqual(stub.calls.pop(), ['exit', 1], 'the lock is free for the next start');
});

test('config.json with a byte order mark (Notepad, PowerShell) is read', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const f = path.join(dir, 'pets', 'config.json');
  fs.writeFileSync(f, '\uFEFF' + fs.readFileSync(f, 'utf8'));
  assert.equal((await bootMain(dir)).handlers.init().cfg.bundleVersion, VERSION);
});

test('a save that fails halfway (full disk) leaves the old config.json whole', async () => {
  const dir = tmpDir();
  let full = false;
  const stub = await bootMain(dir, { fs: { writeFileSync(f, text, o) {
    fs.writeFileSync(f, full ? text.slice(0, 40) : text, o);
    if (full) throw new Error('ENOSPC');
  } } });
  full = true;
  stub.trayHandlers.click();
  menuItem(stub, 'menu.lock').click({ checked: false });
  assert.match(last(stub, 'toast'), /Cannot save/);
  assert.equal(readCfg(dir).rail.locked, true);
  assert.equal(stub.handlers.init().cfg.rail.locked, true);
});

test('a held destination keeps its old contents and the unsaved draft stays in adjust mode', async () => {
  const dir = tmpDir();
  let held = true;
  const stub = await bootMain(dir, { fs: { renameSync(from, to) {
    if (held) throw Object.assign(new Error('file in use'), { code: 'EPERM' });
    fs.renameSync(from, to);
  } } });
  stub.handlers.edit({}, true);
  const draft = structuredClone(stub.handlers.init().cfg);
  draft.rail.gap = 80;
  const oldGap = readCfg(dir).rail.gap;
  stub.handlers.save({}, draft, { lock: true });
  assert.equal(readCfg(dir).rail.gap, oldGap);
  assert.equal(stub.handlers.init().editing, true);
  assert.match(last(stub, 'toast'), /Cannot save.*EPERM/);
  held = false;
  stub.handlers.save({}, draft, { lock: true });
  assert.equal(readCfg(dir).rail.gap, 80);
  assert.equal(stub.handlers.init().editing, false);
});

test('Exit adjust (discard) sends back the last saved configuration, just like Esc', async () => {
  const stub = await bootMain(tmpDir());
  stub.trayHandlers.click();
  menuItem(stub, 'menu.adjust').click();
  stub.trayHandlers.click();
  menuItem(stub, 'menu.endAdjust').click();
  assert.equal(last(stub, 'editing'), false);
  assert.equal(last(stub, 'config').rail.gap, stub.handlers.init().cfg.rail.gap);
});

const setCfg = (dir, change) => {
  const c = readCfg(dir); change(c);
  fs.writeFileSync(path.join(dir, 'pets', 'config.json'), JSON.stringify(c));
};
const tick = () => new Promise(r => setTimeout(r, 0));
const last = (stub, ch) => stub.sent.filter(([c]) => c === ch).pop()?.[1];

test('reload: a file that does not parse is named on the strip', async () => {
  const dir = tmpDir();
  const stub = await bootMain(dir);
  stub.trayHandlers.click();
  const ch = path.join(dir, 'pets', 'characters', 'grok', 'character.json'), good = fs.readFileSync(ch);
  fs.writeFileSync(ch, '{,}');
  menuItem(stub, 'menu.reload').click();
  assert.equal(last(stub, 'toast'), 'Cannot read grok/character.json');
  fs.writeFileSync(ch, good);
  fs.writeFileSync(path.join(dir, 'pets', 'config.json'), '{,}');
  menuItem(stub, 'menu.reload').click();
  assert.equal(last(stub, 'toast'), 'Cannot read config.json');
});

test('reload: a new server starts without the numbers of the old one, and a new hotkey counts at once', async () => {
  const dir = tmpDir();
  const stub = await bootMain(dir, { platform: 'win32', fetch: async () => { throw new Error('refused'); }, setTimeout: () => 0 });
  assert.ok(stub.handlers.init().data.quota.claude, 'demo numbers');
  setCfg(dir, c => { c.server = 'http://typo'; c.bind.hotkey = 'Ctrl+Alt+Q'; });
  stub.trayHandlers.click();
  menuItem(stub, 'menu.reload').click();
  await tick();
  assert.equal(stub.handlers.init().data.quota, null);
  assert.equal(stub.handlers.init().data.agents, null);
  assert.deepEqual(stub.calls.filter(([op]) => op === 'hotkey').map(x => x[1]), ['CommandOrControl+Alt+B', 'CommandOrControl+Alt+Q']);
});

test('a failed quota read is tried again after seconds, not after a whole period', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  setCfg(dir, c => { c.server = 'http://pc'; });
  let up = false;
  const waits = [];
  const stub = await bootMain(dir, {
    fetch: async () => { if (!up) throw new Error('refused'); return { ok: true, json: async () => ({ quota: { claude: { ok: true } }, agents: [] }) }; },
    setTimeout: (fn, ms) => { if (ms !== 8000) waits.push([fn, ms]); return 0; },
  });
  await tick();
  assert.equal(waits.length, 1);
  assert.equal(waits[0][1], 5000);
  up = true;
  await waits[0][0]();
  assert.ok(stub.handlers.init().data.quota.claude);
  assert.equal(waits.length, 1, 'no more retries once it answers');
});

// No sockets or wall-clock waits. Drive the two periodic reads and their timeouts separately.
async function liveServer(fetch) {
  const dir = tmpDir(), periods = new Map(), waits = new Map();
  await bootMain(dir);
  setCfg(dir, c => { c.server = 'http://pc'; });
  const stub = await bootMain(dir, {
    fetch, setInterval(fn, ms) { periods.set(ms, fn); },
    setTimeout(fn, ms) { waits.set(fn, ms); return fn; }, clearTimeout(fn) { waits.delete(fn); },
  });
  stub.trayHandlers.click();
  return { dir, stub, data: () => stub.handlers.init().data, periods, waits };
}
const reply = body => ({ ok: true, json: async () => body });

test('an optional agents failure never invalidates quota; malformed quota keeps the last good sample', async () => {
  let payload = { quota: { claude: { ok: true } } };
  const { data, periods, waits } = await liveServer(async url => {
    if (url.endsWith('/agents')) throw new Error('no agents here');
    return reply(payload);
  });
  await periods.get(20000)();
  assert.equal(data().error, null);
  const good = data().quota, at = data().quotaAt;
  for (payload of [{}, { quota: null }, { quota: [] }]) {
    await periods.get(60000)();
    assert.ok(data().error);
    assert.strictEqual(data().quota, good);
    assert.equal(data().quotaAt, at);
    assert.deepEqual([...waits.values()], [5000]);
  }
  payload = { quota: {} }; // a valid server with no active plans
  await periods.get(60000)();
  assert.equal(data().error, null);
  assert.deepEqual(data().quota, {});
  assert.equal(waits.size, 0, 'success also cancels a retry due just after this period');
});

test('a late reply cannot replace a manual refresh or schedule a retry against another server', async () => {
  let count = 0, finish, fail;
  const { dir, stub, data, periods, waits } = await liveServer(async url => {
    if (url.endsWith('/agents')) return reply({ agents: [] });
    if (url.endsWith('/refresh')) return { ok: true };
    if (++count === 1) return new Promise(resolve => { finish = resolve; });
    if (count === 3) return new Promise((_, reject) => { fail = reject; });
    return reply({ quota: { n: count } });
  });
  await periods.get(60000)();
  assert.equal(count, 1, 'a slow periodic read does not pile up');
  await menuItem(stub, 'menu.refresh').click();
  const reread = [...waits].find(([, ms]) => ms === 1500)[0];
  waits.delete(reread);
  await reread();
  finish(reply({ quota: { n: 1 } }));
  await tick();
  assert.equal(data().quota.n, 2);
  const slow = periods.get(60000)();
  setCfg(dir, c => { c.server = 'http://new'; });
  menuItem(stub, 'menu.reload').click();
  assert.equal(last(stub, 'data').quota, null, 'the renderer drops the previous server immediately');
  fail(new Error('old server offline'));
  await slow;
  await tick();
  assert.equal(data().quota.n, 4);
  assert.equal(data().error, null);
  assert.equal(waits.size, 0);
});

test('a hung refresh POST times out and still triggers a fresh read', async () => {
  let n = 0;
  const { stub, waits, data } = await liveServer(async (url, opts) => {
    if (url.endsWith('/agents')) return reply({ agents: [] });
    if (opts.method === 'POST') return new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
    });
    return reply({ quota: { n: ++n } });
  });
  const posted = menuItem(stub, 'menu.refresh').click();
  assert.deepEqual([...waits.values()], [8000]);
  waits.keys().next().value();
  await posted;
  await tick();
  assert.deepEqual([...waits.values()], [1500]);
  await waits.keys().next().value();
  assert.equal(data().quota.n, 2);
});

test('a monitor that goes away: the strip comes to the main one, and goes back when the monitor returns', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  setCfg(dir, c => { Object.assign(c.rail, { anchor: 'free', x: 2500, y: 30 }); });
  const one = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, two = { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } };
  const opts = { displays: [one, two] };
  const stub = await bootMain(dir, opts);
  const at = () => stub.calls.filter(([op]) => op === 'setBounds').pop();
  stub.handlers.size({}, 600, 300);
  assert.deepEqual(at(), ['setBounds', 2500, 30]);
  opts.displays = [one];
  stub.screenHandlers['display-removed']();
  assert.deepEqual(at(), ['setBounds', 660, 0]);
  opts.displays = [one, two];
  stub.screenHandlers['display-added']();
  assert.deepEqual(at(), ['setBounds', 2500, 30]);
});

test('after adjust mode the window lets clicks through again until the pointer is over a character', async () => {
  const stub = await bootMain(tmpDir());
  const ignore = () => stub.calls.filter(([op]) => op === 'setIgnoreMouseEvents').pop()[1];
  stub.handlers.edit({}, true);
  assert.equal(ignore(), false);
  stub.handlers.edit({}, false);
  assert.equal(ignore(), true);
});

test('a save keeps the picture version, a replaced picture changes it', async () => {
  const dir = tmpDir();
  const stub = await bootMain(dir);
  stub.trayHandlers.click();
  const first = stub.handlers.init().cfg.version;
  await new Promise(r => setTimeout(r, 5));
  menuItem(stub, 'menu.lock').click({ checked: false });
  assert.equal(last(stub, 'config').version, first);
  fs.appendFileSync(path.join(dir, 'pets', 'characters', 'codex', 'idle.png'), 'x');
  menuItem(stub, 'menu.reload').click();
  assert.notEqual(last(stub, 'config').version, first);
});

test('a menu change only writes config; a position edit only writes the moved character', async () => {
  const dir = tmpDir(), written = [];
  const stub = await bootMain(dir, { fs: { writeFileSync(file, ...args) {
    written.push(path.relative(path.join(dir, 'pets'), file));
    fs.writeFileSync(file, ...args);
  } } });
  const codex = path.join('characters', 'codex', 'character.json');
  const file = path.join(dir, 'pets', codex);
  const outside = JSON.parse(fs.readFileSync(file));
  outside.agent = 'custom';
  fs.writeFileSync(file, JSON.stringify(outside)); // just before the delayed watcher
  stub.trayHandlers.click();
  menuItem(stub, 'menu.lock').click({ checked: false });
  assert.deepEqual(written, ['config.json.tmp']);
  assert.equal(JSON.parse(fs.readFileSync(file)).agent, 'custom');
  written.length = 0;
  const next = structuredClone(stub.handlers.init().cfg);
  next.chars[1].offset.x = 7;
  stub.handlers.save({}, next);
  assert.deepEqual(written, [codex + '.tmp']);
  assert.equal(JSON.parse(fs.readFileSync(file)).offset.x, 7);
});

test('self-writes do not restart polling, but a real edit immediately after a save is seen', async () => {
  let notify, flush;
  const dir = tmpDir();
  const stub = await bootMain(dir, {
    fs: { watch(_dir, _opts, listener) { notify = listener; } },
    setTimeout(fn, ms) { if (ms === 300) flush = fn; },
  });
  stub.trayHandlers.click();
  menuItem(stub, 'menu.lock').click({ checked: false });
  stub.sent.length = 0;
  notify('change', 'config.json');
  assert.ok(flush);
  flush();
  assert.deepEqual(stub.sent, []);
  setCfg(dir, c => { c.pollAgentsSec = 31; });
  notify('change', 'config.json');
  flush();
  assert.equal(last(stub, 'config').pollAgentsSec, 31);
});

test('bundle upgrade: keeps the agent a character follows; a folder Windows will not rename does not stop the start', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const f = path.join(dir, 'pets', 'characters', 'qwen', 'character.json');
  const ch = JSON.parse(fs.readFileSync(f, 'utf8')); ch.agent = 'my:agent';
  fs.writeFileSync(f, JSON.stringify(ch));
  setCfg(dir, c => { c.bundleVersion = 9; });
  const held = await bootMain(dir, { fs: { renameSync() { throw new Error('EPERM'); } } });
  assert.equal(held.handlers.init?.().cfg.bundleVersion, 9);
  const stub = await bootMain(dir);
  assert.equal(stub.handlers.init().cfg.bundleVersion, VERSION);
  assert.equal(stub.handlers.init().cfg.chars.find(c => c.id === 'qwen').agent, 'my:agent');
});

test('bundle upgrade: a character the user made comes along, with her place on the strip', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const at = (...p) => path.join(dir, 'pets', 'characters', ...p);
  for (const id of ['mimi', 'coco']) {
    fs.mkdirSync(at(id));
    fs.writeFileSync(at(id, 'normal.png'), id);
    fs.writeFileSync(at(id, 'character.json'), JSON.stringify({ name: id, agent: 'my:' + id, size: { w: 10, h: 10 }, scale: 2, quota: [], rules: [{ pose: 'normal' }], poses: { normal: { img: 'normal.png' } } }));
  }
  setCfg(dir, c => { c.bundleVersion = 9; c.characters.push('mimi'); });
  const cfg = (await bootMain(dir)).handlers.init().cfg;
  assert.equal(cfg.bundleVersion, VERSION);
  assert.deepEqual([cfg.characters.includes('mimi'), cfg.characters.includes('coco')], [true, false], 'who stood there stands there, the other one waits in the menu');
  assert.ok(cfg.cast.includes('mimi') && cfg.cast.includes('coco'));
  assert.deepEqual([cfg.chars.at(-1).agent, cfg.chars.at(-1).scale], ['my:mimi', 2]);
  assert.equal(fs.readFileSync(at('coco', 'normal.png'), 'utf8'), 'coco');
});

test('who is on the strip: one leaves, comes back to her own place, and the last one cannot leave', async () => {
  const dir = tmpDir();
  let stub = await bootMain(dir);
  const cast = () => { stub.trayHandlers.click(); return menuItem(stub, 'menu.cast').submenu; };
  const all = readCfg(dir).characters;
  assert.deepEqual(cast().map(i => [i.type, i.checked, i.enabled]), all.map(() => ['checkbox', true, true]));
  cast()[1].click({ checked: false });
  assert.deepEqual(readCfg(dir).characters, all.filter((_, i) => i !== 1));
  assert.equal(stub.sent.filter(([ch]) => ch === 'config').pop()[1].chars.length, all.length - 1);
  stub = await bootMain(dir);                                      // she is still away after a restart, and listed
  assert.equal(cast().filter(i => !i.checked).length, 1);
  cast().find(i => !i.checked).click({ checked: true });
  assert.deepEqual([...readCfg(dir).characters].sort(), [...all].sort());
  for (let n = all.length; n > 1; n--) cast().find(i => i.checked).click({ checked: false });
  assert.deepEqual(cast().filter(i => i.checked).map(i => i.enabled), [false], 'the last one stays');
});

test('how much of the screen a row may use: from its left edge to the window buttons', async () => {
  const dir = tmpDir();
  let stub = await bootMain(dir);
  assert.equal(stub.handlers.init().room, 1920 - 280, 'centred: the buttons count on both sides');
  setCfg(dir, c => { Object.assign(c.rail, { anchor: 'free', x: 573, y: 0 }); });
  stub = await bootMain(dir);
  assert.equal(stub.handlers.init().room, 1920 - 573 - 140);
  stub.handlers.size({}, 600, 300);
  assert.equal(stub.sent.filter(([ch]) => ch === 'room').length, 0, 'nothing new, nothing sent');
  setCfg(dir, c => { c.rail.y = 400; });
  stub = await bootMain(dir);
  assert.equal(stub.handlers.init().room, 1920 - 573, 'away from the top edge the whole width counts');
});

async function oldDesktop() {
  const dir = tmpDir();
  await bootMain(dir);
  setCfg(dir, c => {
    c.bundleVersion = 10;
    c.server = 'http://house';
    c.bind = { enabled: true, mode: 'foreground', match: [{ process: 'WindowsTerminal' }] };
    Object.assign(c.rail, { anchor: 'free', x: 573, y: 0, zoom: 0.7, gap: -36, shiftY: -12, scale: 0.24 });
    c.characters = ['claude', 'codex', 'grok', 'qwen', 'mine'];
  });
  const pets = path.join(dir, 'pets'), mine = path.join(pets, 'characters', 'mine');
  fs.mkdirSync(mine);
  fs.writeFileSync(path.join(mine, 'character.json'), '{"name":"Mine","poses":{}}');
  fs.writeFileSync(path.join(mine, 'art.png'), 'hand drawn');
  fs.writeFileSync(path.join(pets, 'characters', 'codex', 'normal.png'), 'old picture');
  return { dir, pets, mine, old: readCfg(dir) };
}
const homeServer = async () => reply({ quota: {}, agents: [] });
test('upgrade: a failed copy or carry-over leaves the old desktop usable and retries on restart', async () => {
  for (const fail of ['normal.png', 'art.png', 'config.json.tmp']) {
    const { dir, pets, mine, old } = await oldDesktop();
    const check = f => { if (path.basename(f) === fail) throw new Error('ENOSPC ' + fail); };
    const stub = await bootMain(dir, { fetch: homeServer, fs: {
      copyFileSync(from, to) { check(to); fs.copyFileSync(from, to); },
      writeFileSync(f, ...args) { check(f); fs.writeFileSync(f, ...args); },
    } });
    assert.deepEqual(readCfg(dir), old, fail);
    assert.equal(stub.handlers.init().cfg.bundleVersion, 10);
    assert.equal(fs.readFileSync(path.join(mine, 'art.png'), 'utf8'), 'hand drawn');
    assert.equal(fs.readFileSync(path.join(pets, 'characters', 'codex', 'normal.png'), 'utf8'), 'old picture');
    assert.deepEqual(fs.readdirSync(dir), ['pets']);
    const next = (await bootMain(dir, { fetch: homeServer })).handlers.init().cfg;
    assert.equal(next.bundleVersion, VERSION);
    assert.equal(next.server, old.server);
    assert.deepEqual(next.bind, old.bind);
    const { anchor, x, y, zoom, gap, shiftY, scale } = next.rail;
    assert.deepEqual([anchor, x, y, zoom, gap, shiftY, scale], ['free', 573, 0, 0.7, 8, 0, 0.27]);
    assert.equal(next.chars.at(-1).name, 'Mine');
  }
});

test('upgrade: an open old folder never gets a mixture of old and new files', async () => {
  const { dir, pets } = await oldDesktop();
  const missing = path.join(pets, 'characters', 'codex', 'pat.png');
  fs.unlinkSync(missing);
  const stub = await bootMain(dir, { fetch: homeServer, fs: { renameSync(from, to) {
    if (from === pets) throw new Error('EBUSY');
    fs.renameSync(from, to);
  } } });
  assert.equal(stub.handlers.init().cfg.bundleVersion, 10);
  assert.equal(fs.existsSync(missing), false);
});

test('upgrade: failed publication rolls back, even a second failure is recoverable on startup', async () => {
  for (const interrupted of [false, true]) {
    const { dir, pets, old } = await oldDesktop();
    let attempts = 0;
    const stub = await bootMain(dir, { fetch: homeServer, fs: { renameSync(from, to) {
      if (to === pets && (++attempts === 1 || interrupted)) throw new Error('EPERM');
      fs.renameSync(from, to);
    } } });
    assert.equal(attempts, 2);
    if (!interrupted) {
      assert.deepEqual(readCfg(dir), old);
      assert.equal(stub.handlers.init().cfg.bundleVersion, 10);
    } else {
      assert.deepEqual(stub.calls.at(-1), ['exit', 1]);
      assert.equal(fs.existsSync(pets), false);
    }
    const next = (await bootMain(dir, { fetch: homeServer })).handlers.init().cfg;
    assert.equal(next.bundleVersion, VERSION);
    assert.equal(next.server, old.server);
    const backup = fs.readdirSync(dir).filter(n => n.startsWith('pets.bak-'));
    assert.equal(backup.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, backup[0], 'config.json'))), old);
  }
});

test('a second press, a size report and a lost foreground during a drag cannot leave a timer or snap back', async () => {
  const dir = tmpDir(), running = new Set();
  await bootMain(dir);
  setCfg(dir, c => { c.rail.locked = false; });
  let hide;
  const stub = await bootMain(dir, {
    shouldShow: () => false,
    setTimeout(fn, ms) { if (ms === 200) hide = fn; },
    setInterval(fn, ms) { const timer = { fn }; if (ms === 16) running.add(timer); return timer; },
    clearInterval(fn) { running.delete(fn); },
  });
  const { size, hit, 'drag-start': start, 'drag-end': end } = stub.handlers;
  hit({}, true);
  start(); start();
  assert.equal(running.size, 1);
  stub.electron.screen.getCursorScreenPoint = () => ({ x: 100, y: 200 });
  size({}, 400, 250);
  assert.deepEqual(stub.calls.at(-1), ['setBounds', 100, 200]);
  hit({}, false);
  assert.equal(stub.calls.filter(c => c[0] === 'setIgnoreMouseEvents').at(-1)[1], false);
  stub.onBind(); hide();
  assert.equal(running.size, 0);
  assert.equal(stub.calls.filter(c => c[0] === 'setIgnoreMouseEvents').at(-1)[1], true);
  end(); start();
  assert.equal(running.size, 0, 'a delayed drag-start from the blank page is ignored');
});

test('an unchanged size report skips the native resize', async () => {
  const stub = await bootMain(tmpDir());
  stub.handlers.size({}, 800, 230);
  stub.window.getSize = () => [800, 230];
  stub.window.getPosition = () => [560, 0];
  stub.handlers.size({}, 800, 230);
  assert.equal(stub.calls.filter(c => c[0] === 'setBounds').length, 1);
});

test('on return to Terminal the strip gets the cursor even if the mouse did not move', async () => {
  let want = false, hide;
  const stub = await bootMain(tmpDir(), { shouldShow: () => want, setTimeout(fn) { hide = fn; } });
  stub.window.getPosition = () => [573, 0];
  stub.electron.screen.getCursorScreenPoint = () => ({ x: 605, y: 30 });
  stub.onBind(); hide();
  want = true; stub.onBind();
  assert.deepEqual(last(stub, 'cursor'), { x: 32, y: 30 });
  assert.equal(stub.calls.filter(c => c[0] === 'setBounds').length, 0);
});

test('the v10 default agent exception applies only to Qwen', async () => {
  const { dir, pets } = await oldDesktop();
  const f = path.join(pets, 'characters', 'codex', 'character.json');
  const edit = JSON.parse(fs.readFileSync(f));
  edit.agent = 'cli:qwen';
  fs.writeFileSync(f, JSON.stringify(edit));
  const q = path.join(pets, 'characters', 'qwen', 'character.json');
  fs.writeFileSync(q, JSON.stringify({ ...JSON.parse(fs.readFileSync(q)), agent: 'cli:qwen' }));
  const first = (await bootMain(dir, { fetch: homeServer })).handlers.init().cfg;
  assert.equal(first.chars.find(c => c.id === 'codex').agent, 'cli:qwen');
  assert.deepEqual([...first.chars.find(c => c.id === 'qwen').agent], ['local:main', 'cli:qwen']);
});

test('a later bundle keeps an all-custom selection', async () => {
  const { dir } = await oldDesktop();
  await bootMain(dir, { fetch: homeServer });
  setCfg(dir, c => { c.characters = ['mine']; });
  const fsNew = { readFileSync(p, ...args) {
    const text = fs.readFileSync(p, ...args);
    if (p !== path.join(BUNDLED, 'config.json')) return text;
    return JSON.stringify({ ...JSON.parse(text), bundleVersion: VERSION + 1 });
  } };
  const next = (await bootMain(dir, { fs: fsNew, fetch: homeServer })).handlers.init().cfg;
  assert.deepEqual([...next.characters], ['mine']);
  assert.equal(next.chars[0].name, 'Mine');
});

test('an unfinished user character in the menu comes along verbatim without blocking the upgrade', async () => {
  const { dir, pets } = await oldDesktop();
  const folder = path.join(pets, 'characters', 'unfinished');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'character.json'), '{');
  const cfg = (await bootMain(dir, { fetch: homeServer })).handlers.init().cfg;
  assert.equal(cfg.bundleVersion, VERSION);
  assert.equal(fs.readFileSync(path.join(folder, 'character.json'), 'utf8'), '{');
  assert.deepEqual([...cfg.chars.find(c => c.id === 'qwen').agent], ['local:main', 'cli:qwen']);
});

test('an unreadable character cannot displace the last usable one in the cast menu', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const draft = path.join(dir, 'pets', 'characters', 'unfinished');
  fs.mkdirSync(draft);
  fs.writeFileSync(path.join(draft, 'character.json'), '{');
  setCfg(dir, c => { c.characters = ['claude', 'unfinished']; });
  const stub = await bootMain(dir);
  const cast = () => { stub.trayHandlers.click(); return menuItem(stub, 'menu.cast').submenu; };
  assert.equal(cast().find(c => c.label === 'Claude').enabled, false);
  const pending = cast().find(c => c.label === 'unfinished');
  assert.ok(pending.enabled);
  pending.click({ checked: false });
  assert.ok(!cast().find(c => c.label === 'unfinished')?.enabled);
  assert.deepEqual(readCfg(dir).characters, ['claude']);
});

test('a cast toggle does not cancel an in-flight manual refresh or restart the live polling cycle', async () => {
  const reads = [];
  const { stub, waits } = await liveServer(async url => {
    reads.push(url);
    return reply({ quota: {}, agents: [] });
  });
  await menuItem(stub, 'menu.refresh').click();
  await tick();
  assert.deepEqual([...waits.values()], [1500]);
  const before = reads.length;
  menuItem(stub, 'menu.cast').submenu[0].click({ checked: false });
  assert.equal(reads.length, before);
  assert.deepEqual([...waits.values()], [1500]);
  assert.equal(last(stub, 'config').chars.length, 5);
});

test('125% screen: a free position reserves the buttons even when the minimum zoom no longer fits', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  const home = { id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 } };
  const opts = { displays: [home] };
  const free = x => setCfg(dir, c => Object.assign(c.rail, { display: 1, anchor: 'free', zoom: 0.7, x, y: 0 }));
  free(573);
  let stub = await bootMain(dir, opts);
  const at = () => stub.calls.filter(c => c[0] === 'setBounds').at(-1).slice(1);
  assert.equal(stub.handlers.init().room, 823);
  stub.handlers.size({}, 823, 207);
  assert.deepEqual(at(), [573, 0]);
  for (const x of [1300, 1450]) {
    free(x);
    stub = await bootMain(dir, opts);
    const room = stub.handlers.init().room;
    assert.ok(room > 0 && room <= 96);
    stub.handlers.size({}, 449, 207);
    assert.deepEqual(at(), [1396 - 449, 0]);
    assert.equal(readCfg(dir).rail.x, x);
    assert.equal(stub.sent.filter(c => c[0] === 'room').length, 0);
  }
});

test('a missing monitor on the left cannot reclaim the row when the initial width grows past the join', async () => {
  const dir = tmpDir();
  await bootMain(dir);
  setCfg(dir, c => Object.assign(c.rail, { display: 2, anchor: 'free', x: -800, y: 0 }));
  const opts = { displays: [{ id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 } }] };
  const stub = await bootMain(dir, opts);
  assert.equal(stub.handlers.init().room, 1536 - 280);
  const at = () => stub.calls.filter(c => c[0] === 'setBounds').at(-1).slice(1);
  stub.handlers.size({}, 1036, 207);
  assert.deepEqual(at(), [250, 0]);
  assert.equal(stub.sent.filter(c => c[0] === 'room').length, 0);
  opts.displays.push({ id: 2, bounds: { x: -1536, y: 0, width: 1536, height: 864 } });
  stub.screenHandlers['display-added']();
  assert.deepEqual(at(), [-800, 0]);
  assert.equal(last(stub, 'room'), 660);
});
