// Real renderer, simulated clock and DOM. The counters measure JavaScript assignments.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const APP = path.join(__dirname, '..', 'app');

function strip() {
  let now = 1800000000000, timer;
  const counts = { style: 0, html: 0, contexts: 0 };
  const env = {
    Date: class extends Date { static now() { return now; } }, console,
    addEventListener() {}, setInterval(fn) { timer = fn; return 1; }, clearInterval() { timer = null; },
    setTimeout() {}, clearTimeout() {},
    document: { getElementById() {}, body: { classList: { toggle() {} } } },
  };
  env.window = env;
  vm.createContext(env);
  for (const f of ['quota', 'rules', 'view', 'editor', 'app'])
    vm.runInContext(fs.readFileSync(path.join(APP, 'renderer', 'js', f + '.js'), 'utf8'), env);
  const app = vm.runInContext('new App()', env);
  const { QP } = env;
  QP.strings = require('../app/i18n.json').en;
  QP.lang = 'en';
  const context = QP.buildContext;
  QP.buildContext = (...args) => { counts.contexts++; return context(...args); };
  const ch = structuredClone(require('../app/pets/characters/codex/character.json'));
  app.cfg = app.view.cfg = { chars: [ch], rail: { scale: 0.24 } };
  app.view.lay = QP.layout(app.cfg);
  const row = { id: '7d', used_pct: 35, resets_at: now / 1000 + 7200 };
  app.data = { quotaAt: now, quota: { codex: { windows: [row] } },
    agentsAt: now, agents: [{ id: ch.agent, state: 'idle', last_activity_age_sec: 1 }] };
  const style = new Proxy({}, { set(obj, key, value) { counts.style++; obj[key] = value; return true; } });
  const e = {
    media: { back: ch.poses.normal.img, front: null },
    tb: { style, clientHeight: 60, clientWidth: 142 },
    inner: { style: {}, scrollHeight: 40, scrollWidth: 125, set innerHTML(v) { counts.html++; } },
  };
  app.view.els = [e];
  app.tick();
  return { app, counts, e, row, QP, advance() { now += 1000; app.tick(); }, clock: () => timer };
}

test('ten minutes on the same paper: the countdown changes, the text box stays put', () => {
  const { app, counts, e, advance, QP } = strip();
  const initial = counts.style;
  for (let i = 0; i < 600; i++) advance();
  assert.equal(counts.html, 11);
  assert.match(e.html, /1h 50m/);
  assert.equal(counts.style, initial, 'no repeat assignments to sign geometry');
  const working = QP.resolvePose(app.cfg.chars[0], 'working');
  app.view.paintText(0, working, app.ctxOf(0));
  assert.equal(e.tb.style.left, working.textBox.x * 0.24 + 'px', 'same slot, different paper');
  app.cfg.rail.zoom = 2;
  app.view.lay = QP.layout(app.cfg);
  app.tick();
  assert.equal(e.tb.style.fontSize, 46 * 0.48 + 'px');
});

test('hidden strip keeps the latest data, skips clock and data repaints, catches up on show', () => {
  const { app, counts, e, row, clock } = strip();
  app.setShown(false);
  const before = counts.contexts;
  for (let i = 0; i < 30; i++) { row.used_pct++; app.tick(); }
  assert.equal(counts.contexts, before);
  assert.ok(!clock());
  app.setShown(true);
  assert.match(e.html, /65%/);
  assert.ok(clock());
  app.setShown(false);
  assert.ok(!clock());
});

test('finishing a decode after a character reload cannot put old text in a new frame', async () => {
  const { app, e } = strip();
  e.pending = Promise.resolve();
  app.tick();
  let writes = 0;
  app.view.els[0] = {};
  app.view.paintText = () => writes++;
  await e.pending;
  assert.equal(writes, 0);
});
