// Tests for the renderer App (app.js): poseOf / tick pass cfg to QP.pickPose,
// and forcePose still previews the crying face while the switch is off.
// Runs the real quota.js + rules.js + app.js in a vm sandbox with stubbed View/Editor.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'app');

function bootApp() {
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.console = console;
  sandbox.addEventListener = () => {};
  sandbox.document = {
    getElementById: () => ({}),
    documentElement: { lang: '' },
    addEventListener: () => {},
    elementsFromPoint: () => [],
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(APP, 'renderer', 'js', 'quota.js'), 'utf8'), sandbox, { filename: 'quota.js' });
  vm.runInContext(fs.readFileSync(path.join(APP, 'renderer', 'js', 'rules.js'), 'utf8'), sandbox, { filename: 'rules.js' });
  sandbox.QP.View = class {
    constructor() { this.els = []; this.lay = { width: 0, height: 0 }; }
    build(cfg) { this.els = (cfg.chars || []).map(() => ({ lastPose: null })); }
    placeAll() {}
    paint() {}
  };
  sandbox.QP.Editor = class { start() {} stop() {} render() {} };
  vm.runInContext(fs.readFileSync(path.join(APP, 'renderer', 'js', 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  return { sandbox, App: vm.runInContext('App', sandbox) };
}

const IDS = JSON.parse(fs.readFileSync(path.join(APP, 'pets', 'config.json'), 'utf8')).cast;
const CHARS = IDS.map(id => JSON.parse(
  fs.readFileSync(path.join(APP, 'pets', 'characters', id, 'character.json'), 'utf8')));

// Exhausted quota for every provider the characters read, all agents working.
function allCriticalData() {
  const now = Date.now();
  const quota = {};
  for (const ch of CHARS)
    for (const item of ch.quota || [])
      quota[item.provider] = { ok: true, windows: [{ id: item.window, used_pct: 100, resets_at: now / 1000 + 3600 }] };
  return {
    quotaAt: now, agentsAt: now, error: null, quota,
    agents: CHARS.flatMap(c => c.agent || []).map(id => ({ id, state: 'working', last_activity_age_sec: 5, doing: 'task' })),
  };
}

function makeApp(cfgOver = {}) {
  const { sandbox, App } = bootApp();
  const app = new App();
  app.cfg = Object.assign({ chars: CHARS, rail: { zoom: 1 }, strings: {}, langResolved: 'en', bubble: {} }, cfgOver);
  app.data = allCriticalData();
  app.view.build(app.cfg);
  return app;
}

test('poseOf: switch off still lets forcePose preview the crying face', () => {
  const app = makeApp({ showQuotaEmptyPose: false });
  app.forcePose[0] = 'critical';
  assert.equal(app.poseOf(0), 'critical');
  delete app.forcePose[0];
  assert.equal(app.poseOf(0), 'working');
});

test('poseOf: switch on (and missing) shows the crying face automatically', () => {
  assert.equal(makeApp({ showQuotaEmptyPose: true }).poseOf(0), 'critical');
  assert.equal(makeApp({}).poseOf(0), 'critical');
});

test('tick: paints the working pose for every character when the switch is off', () => {
  const app = makeApp({ showQuotaEmptyPose: false });
  const painted = [];
  app.view.paint = (i, pose) => painted.push(pose.key);
  app.tick();
  assert.deepEqual(painted, CHARS.map(() => 'working'));
  assert.deepEqual(app.view.els.map(e => e.lastPose), CHARS.map(() => 'working'));
});

test('tick: paints the used-up pose for every character with an empty row when the switch is on', () => {
  const app = makeApp({ showQuotaEmptyPose: true });
  const painted = [];
  app.view.paint = (i, pose) => painted.push(pose.key);
  app.tick();
  const expected = CHARS.map(ch => (ch.quota || []).length ? 'critical' : 'working');
  assert.deepEqual(painted, expected);
  assert.ok(painted.includes('critical'));
});

test('tick: ctx numbers and severity are unchanged by the switch', () => {
  const off = makeApp({ showQuotaEmptyPose: false });
  const on = makeApp({ showQuotaEmptyPose: true });
  const data = allCriticalData();
  off.data = on.data = data;
  for (let i = 0; i < CHARS.length; i++) {
    const a = off.ctxOf(i), b = on.ctxOf(i);
    if ((CHARS[i].quota || []).length) assert.equal(a.severity, 'critical');
    assert.deepEqual(a.rows, b.rows);
    assert.equal(a.minLeft, b.minLeft);
    assert.equal(a.severity, b.severity);
  }
});

test('a click: she says what belongs to the pose she takes, and what fits the moment when the click has no pose', () => {
  const { sandbox, App } = bootApp();
  sandbox.setTimeout = () => 1; sandbox.clearTimeout = () => {};
  const app = new App(), said = [];
  const ch = { rules: [{ pose: 'normal' }], poses: { normal: {}, pat: {} }, quota: [], lines: { normal: ['hello'], pat: ['purr'] }, click: { say: true, pose: 'pat', ms: 10 } };
  app.cfg = { chars: [ch, { ...ch, click: { say: true } }], rail: {}, bubble: {} };
  app.data = { quota: {}, agents: [] };
  app.view.build(app.cfg); app.view.say = (i, text) => said.push([i, text]);
  app.react(0); app.react(1);
  assert.deepEqual(said, [[0, 'purr'], [1, 'hello']]);
});

test('setShown / bindPointer: a blanked strip never reports a hover hit, and showing again re-reports it', () => {
  const { sandbox, App } = bootApp();
  const listeners = {};
  const classes = new Set();
  sandbox.document.addEventListener = (ev, fn) => { listeners[ev] = fn; };
  sandbox.document.body = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const hits = [];
  sandbox.host = { hit: v => hits.push(v), menu() {}, dragStart() {}, dragEnd() {} };
  const app = new App();
  app.hitAt = () => ({ i: 0, part: 'frame' });          // the pointer is over a character
  app.bindPointer();

  app.setShown(false);
  assert.ok(classes.has('qp-hidden'));
  listeners.mousemove({ clientX: 5, clientY: 5 });
  assert.deepEqual(hits, [], 'no hit while hidden');

  app.setShown(true);
  assert.ok(!classes.has('qp-hidden'));
  listeners.mousemove({ clientX: 5, clientY: 5 });
  assert.deepEqual(hits, [true], 'hover is reported again after showing');
});

test('bindPointer: a drag ends when Windows takes the pointer away', () => {
  const { sandbox, App } = bootApp();
  const listeners = {}, sent = [];
  sandbox.document.addEventListener = (ev, fn) => { listeners[ev] = fn; };
  sandbox.document.body = { classList: { add() {}, remove() {}, toggle() {} } };
  sandbox.host = { hit() {}, menu() {}, dragStart: () => sent.push('start'), dragEnd: () => sent.push('end') };
  const app = new App();
  app.cfg = { rail: { locked: false } };
  app.hitAt = () => ({ i: 0, part: 'img' });
  app.react = () => sent.push('react');
  app.bindPointer();
  listeners.pointerdown({ button: 0, screenX: 0, screenY: 0, target: {} });
  listeners.pointermove({ screenX: 9, screenY: 0 });
  listeners.pointercancel({ type: 'pointercancel' });
  assert.deepEqual(sent, ['start', 'end']);
  listeners.pointerdown({ button: 0, screenX: 0, screenY: 0, target: {} });
  listeners.pointercancel({ type: 'pointercancel' });
  assert.deepEqual(sent, ['start', 'end'], 'a cancelled press is no click');
});

test('a delayed zoom save cannot commit a new adjustment or a replacement config', () => {
  const { sandbox, App } = bootApp();
  let saveLater, saved = 0, stops = 0;
  sandbox.setTimeout = f => { saveLater = f; };
  sandbox.clearTimeout = () => {};
  sandbox.host = { save: () => saved++ };
  const app = new App();
  app.relayout = app.view.say = () => {};
  app.editor.stop = () => stops++;
  app.cfg = { rail: {} };
  app.setZoom(1.1);
  saveLater();
  assert.equal(saved, 1);
  app.setZoom(1.2);
  sandbox.QP.editing = true;
  saveLater();
  assert.equal(saved, 1);
  app.save(true);
  assert.equal(stops, 0, 'wait for the main process to confirm a successful lock');
  sandbox.QP.editing = false;
  app.setZoom(1.3);
  app.cfg = { rail: {} };
  saveLater();
  assert.equal(saved, 2);
});

test('losing capture or blanking during a press ends the drag exactly once and never pats', () => {
  const { sandbox, App } = bootApp(), listeners = {}, sent = [];
  sandbox.document.addEventListener = (name, fn) => { listeners[name] = fn; };
  sandbox.document.body = { classList: { add() {}, remove() {}, toggle() {} } };
  sandbox.clearInterval = sandbox.clearTimeout = () => {};
  sandbox.host = { hit() {}, dragStart: () => sent.push('start'), dragEnd: () => sent.push('end') };
  const app = new App();
  app.cfg = { rail: { locked: false } };
  app.hitAt = () => ({ i: 0, part: 'img' });
  app.react = () => sent.push('pat');
  app.bindPointer();
  const press = { button: 0, pointerId: 1, screenX: 0, screenY: 0, target: {} };
  const drag = () => { listeners.pointerdown(press); listeners.pointermove({ ...press, screenX: 5 }); };
  drag();
  listeners.pointerup({ type: 'pointerup', pointerId: 2 });
  assert.deepEqual(sent, ['start'], 'a different pointer cannot end this drag');
  listeners.lostpointercapture({ type: 'lostpointercapture', pointerId: 1 });
  assert.deepEqual(sent, ['start', 'end']);
  drag(); app.setShown(false);
  assert.deepEqual(sent, ['start', 'end', 'start', 'end']);
  listeners.pointerdown(press);
  listeners.pointerup({ type: 'pointerup', pointerId: 1 });
  assert.deepEqual(sent, ['start', 'end', 'start', 'end']);
});

function pointing() {
  const { sandbox, App } = bootApp(), listeners = {}, hits = [], timeouts = new Map(), frames = [];
  sandbox.document.body = { classList: { add() {}, remove() {}, toggle() {} } };
  sandbox.document.addEventListener = (name, fn) => { listeners[name] = fn; };
  sandbox.atob = atob;
  sandbox.host = { hit: x => hits.push(x), dragStart() {}, dragEnd() {} };
  sandbox.setTimeout = (fn, ms) => { timeouts.set(fn, ms); return fn; };
  sandbox.clearTimeout = fn => timeouts.delete(fn);
  sandbox.clearInterval = sandbox.setInterval = () => {};
  sandbox.requestAnimationFrame = fn => frames.push(fn);
  const app = new App();
  app.cfg = { chars: [{ id: 'a' }, { id: 'b' }], rail: { locked: false } };
  app.view.build(app.cfg);
  app.bindPointer();
  const move = () => listeners.mousemove({ clientX: 8, clientY: 8 });
  return { app, sandbox, listeners, move, hits, timeouts, frames };
}

test('a late alpha mask releases a stationary pointer on clear pixels without waiting for a mousemove', async () => {
  const { app, sandbox, move, hits, timeouts } = pointing();
  const frame = { dataset: { i: 0 }, closest: sel => sel === '.frame' ? frame : null,
    classList: { contains: () => false }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  app.view.els[0].urls = { back: 'portrait.png' };
  sandbox.document.elementsFromPoint = () => [frame];
  sandbox.host.mask = async () => ({ w: 1, h: 1, alpha: 'AA==' });
  move();
  await new Promise(setImmediate);
  assert.equal(hits.at(-1), false);
  assert.equal(timeouts.size, 0, 'no hover on clear pixels');
});

test('a glide follows a resting cursor, releases it at the end and stops requesting frames', () => {
  const { app, move, hits, timeouts, frames } = pointing();
  const glide = { playState: 'running' };
  app.view.els[0].back = { glide };
  let at = { i: 0, part: 'img' };
  app.hitAt = () => at;
  move(); move();
  assert.equal(frames.length, 1);
  at = { i: 1, part: 'img' };
  frames.shift()();
  assert.equal(app.peekAt, 1);
  assert.equal(timeouts.size, 1);
  at = null;
  glide.playState = 'finished';
  frames.shift()();
  assert.deepEqual(hits, [true, false]);
  assert.equal(timeouts.size + frames.length, 0);
  at = { i: 0, part: 'img' };
  app.view.onGeometry();
  assert.equal(hits.at(-1), true, 'a new pose under the pointer is clickable');
  app.setShown(false);
  assert.equal(timeouts.size, 0);
  assert.equal(app.peekAt, null);
});

test('during a captured drag the pointer can cross transparent pixels before being released', () => {
  const { app, listeners, move, hits } = pointing();
  app.hitAt = () => ({ i: 0, part: 'img' });
  move();
  listeners.pointerdown({ button: 0, target: {}, screenX: 0, screenY: 0 });
  listeners.pointermove({ screenX: 5, screenY: 0 });
  listeners.mouseleave();
  assert.deepEqual(hits, [true]);
  listeners.pointerup({ type: 'pointerup' });
  assert.deepEqual(hits, [true, false]);
});

test('patting twice restarts the pose timer, and changing the cast cannot pat the replacement', () => {
  const { app, timeouts } = pointing();
  app.relayout = () => {};
  app.cfg.chars[0].click = { pose: 'pat', ms: 1800, say: false };
  app.react(0);
  const first = [...timeouts.keys()][0];
  app.react(0);
  assert.equal(timeouts.has(first), false);
  assert.equal(timeouts.size, 1);
  app.setConfig({ ...app.cfg, chars: [app.cfg.chars[1]] });
  assert.equal(timeouts.size, 0);
  assert.equal(app.poseOf(0), 'normal');
  assert.equal(app.ctxOf(0).clickedAgo, null);
});

test('removing pets during a press cancels it and keeps the selected character in range for adjustment', () => {
  const { app, listeners, move, timeouts } = pointing();
  app.relayout = () => {};
  app.editor.sel = { i: 1, part: 'text' };
  app.hitAt = () => ({ i: 1, part: 'img' });
  let pats = 0;
  app.react = () => pats++;
  move();
  listeners.pointerdown({ button: 0, target: {}, screenX: 0, screenY: 0 });
  app.setConfig({ ...app.cfg, chars: [app.cfg.chars[1]] });
  listeners.pointerup({ type: 'pointerup' });
  assert.equal(pats, 0);
  assert.deepEqual(app.editor.sel, { i: 0, part: 'text' });
  assert.equal(timeouts.size, 0);
});
