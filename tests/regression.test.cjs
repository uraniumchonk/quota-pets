// Regression tests for the rv-quota-pets FIXES blocks (2026-11-29), run against the real
// renderer files in a vm sandbox, in the style of the existing tests/*.test.cjs:
//   block 1  quota.js  QP.buildContext survives malformed payload shapes
//   block 2  app.js    App.tick() isolates a single character's error
//   block 4  app.js    App.setConfig() fills missing offset / size / rail.scale
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const JS = path.join(__dirname, '..', 'app', 'renderer', 'js');

// Loads the given renderer files into one sandbox whose global object plays `window`.
function loadRenderer(files) {
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.console = console;
  sandbox.addEventListener = () => {};          // app.js registers a DOMContentLoaded listener
  sandbox.document = {
    getElementById: () => ({ style: {} }),
    documentElement: { lang: '' },
    body: { classList: { toggle() {} } },
    addEventListener() {},
    elementsFromPoint: () => [],
  };
  sandbox.host = { init: async () => ({}), on() {}, save() {}, size() {}, say() {}, menu() {} };
  vm.createContext(sandbox);
  for (const f of files)
    vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), sandbox, { filename: f });
  return sandbox;
}

// quota.js + rules.js (+ view.js when its QP.layout is needed) with the DOM-building
// QP.View / QP.Editor replaced by fakes, then app.js on top. Returns the sandbox and App.
function bootApp(withView) {
  const files = ['quota.js', 'rules.js'];
  if (withView) files.push('view.js');
  const sandbox = loadRenderer(files);
  sandbox.QP.View = class {
    constructor() { this.els = []; this.lay = { width: 0, height: 0 }; this.paints = []; }
    build(cfg) { this.cfg = cfg; this.els = (cfg.chars || []).map(() => ({})); }
    placeAll() { this.lay = { width: 100, height: 50 }; }
    paint(i) { this.paints.push(i); }
  };
  sandbox.QP.Editor = class { constructor() {} start() {} stop() {} render() {} };
  vm.runInContext(fs.readFileSync(path.join(JS, 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  return { sandbox, App: vm.runInContext('App', sandbox) };
}

test('block 1: buildContext reads malformed payload shapes as missing instead of throwing', () => {
  const QP = loadRenderer(['quota.js']).QP;
  const now = Date.UTC(2026, 10, 29, 4, 0, 0);
  const cfg = { thresholds: { warning: 75, critical: 90 } };
  const ch = { quota: [{ provider: 'claude', window: '5h' }], agent: 'cli:claude' };

  // windows sent as an object instead of an array: no TypeError, the row is "missing"
  const bad = QP.buildContext(ch, { quota: { claude: { ok: true, windows: {} } } }, cfg, now);
  assert.strictEqual(bad.rows.length, 1);
  assert.strictEqual(bad.rows[0].missing, true);
  assert.strictEqual(bad.rows[0].used, null);

  // ch.quota not an array: rows is []. Per-field strictEqual only: objects built inside
  // the vm sandbox belong to another realm, so deepStrictEqual's prototype check fails
  // even for structurally equal values.
  const noRows = QP.buildContext({ quota: {}, agent: 'x' }, {}, cfg, now).rows;
  assert.strictEqual(noRows.length, 0);

  // data.agents not an array: the agent is unknown, not a crash
  const noAgents = QP.buildContext({ quota: [], agent: 'cli:claude' }, { agents: {} }, cfg, now);
  assert.strictEqual(noAgents.agentState, 'unknown');
  assert.strictEqual(noAgents.idleSec, null);

  // data itself null: a full context still comes back
  assert.strictEqual(QP.buildContext({ quota: [], agent: 'x' }, null, cfg, now).agentState, 'unknown');

  // a well-formed payload keeps its exact meaning
  const good = QP.buildContext(ch, {
    quota: { claude: { ok: true, windows: [{ id: '5h', used_pct: 50 }] } },
    agents: [{ id: 'cli:claude', state: 'working' }],
    agentsAt: now,
  }, cfg, now);
  assert.strictEqual(good.rows[0].missing, false);
  assert.strictEqual(good.rows[0].used, 50);
  assert.strictEqual(good.rows[0].left, 50);
  assert.strictEqual(good.agentState, 'working');
});

test('block 2: tick isolates one character\'s error and keeps painting the rest', () => {
  const { sandbox, App } = bootApp(false);
  const QP = sandbox.QP;
  const app = new App();

  app.cfg = {
    thresholds: { warning: 75, critical: 90 },
    chars: [
      { id: 'boom', quota: [{ provider: 'p', window: '5h' }], rules: [] },
      { id: 'ok',   quota: [{ provider: 'p', window: '5h' }], rules: [] },
    ],
  };
  app.view.build(app.cfg);
  app.data = { quota: { p: { ok: true, windows: [{ id: '5h', used_pct: 50 }] } }, quotaAt: Date.now(), agents: [] };

  // the payload is valid; pickPose is patched to throw for 'boom' only, so this isolates
  // the missing per-character error boundary in tick()
  const realPick = QP.pickPose;
  QP.pickPose = (ch, ctx, cfg) => { if (ch.id === 'boom') throw new Error('boom'); return realPick(ch, ctx, cfg); };
  try {
    app.tick();
    assert.deepStrictEqual(app.view.paints, [1]);               // char 1 was still painted
    assert.strictEqual(app.view.els[1].lastPose, 'normal');     // and its pose recorded
  } finally {
    QP.pickPose = realPick;
  }
});

test('block 4: setConfig fills missing offset / size / rail.scale and keeps existing values', () => {
  const { sandbox, App } = bootApp(true);
  const app = new App();

  const cfg = {
    chars: [
      { id: 'a' },                                                 // offset and size both missing
      { id: 'b', offset: { x: 5 } },                              // half-filled offset
      { id: 'c', offset: { x: 1, y: 2 }, size: { w: 100, h: 80 } } // complete: untouched
    ],
    rail: {},                                                      // rail present, scale missing
  };
  app.setConfig(cfg);

  // Per-field strictEqual only: setConfig runs in the vm sandbox, so the offset / size
  // objects it creates have another realm's prototype and deepStrictEqual rejects them
  // ("same structure but are not reference-equal") even when every value matches.
  assert.strictEqual(cfg.chars[0].offset.x, 0);
  assert.strictEqual(cfg.chars[0].offset.y, 0);
  assert.strictEqual(cfg.chars[0].size.w, 0);
  assert.strictEqual(cfg.chars[0].size.h, 0);
  assert.strictEqual(cfg.chars[1].offset.x, 5);
  assert.strictEqual(cfg.chars[1].offset.y, 0);
  assert.strictEqual(cfg.chars[1].size.w, 0);
  assert.strictEqual(cfg.chars[1].size.h, 0);
  assert.strictEqual(cfg.chars[2].offset.x, 1);
  assert.strictEqual(cfg.chars[2].offset.y, 2);
  assert.strictEqual(cfg.chars[2].size.w, 100);
  assert.strictEqual(cfg.chars[2].size.h, 80);
  assert.strictEqual(cfg.rail.scale, 1);

  // QP.layout (view.js) reads rail.scale, ch.size.w/h and ch.offset.x/y without guards;
  // after setConfig everything it returns is finite, not NaN.
  const lay = sandbox.QP.layout(cfg);
  assert.ok(Number.isFinite(lay.width) && Number.isFinite(lay.height));
  assert.ok(lay.slots.every(s => [s.x, s.w, s.h, s.left, s.top].every(Number.isFinite)));
});

test('offline uses the last known rows with a warning, preserving first run, custom messages and agent-only pets', () => {
  for (const lang of ['en', 'zh-TW']) {
    const { QP } = loadRenderer(['quota.js', 'rules.js', 'view.js']);
    QP.lang = lang;
    QP.strings = require('../app/i18n.json')[lang];
    const claude = require('../app/pets/characters/claude/character.json');
    const qwen = require('../app/pets/characters/qwen/character.json');
    const now = 1800000000000;
    const data = { quotaAt: now - 181000, error: 'down', quota: { claude: {
      ok: true, windows: [{ id: '7d', used_pct: 94, resets_at: now / 1000 + 7200 }],
    } } };
    function paint(ch, sample, override) {
      const view = new QP.View(null);
      view.cfg = { chars: [ch] };
      view.lay = { slots: [{ s: 1 }] };
      view.els = [{ tb: { style: {} }, inner: { style: {} }, lid: { style: {} } }];
      const ctx = QP.buildContext(ch, sample, {}, now);
      const pose = QP.resolvePose(ch, QP.pickPose(ch, ctx));
      view.paintText(0, Object.assign(pose, override), ctx);
      return view.els[0].html;
    }
    const html = paint(claude, data);
    assert.ok(html.includes('94%') && html.includes(QP.t('offlineShort')), 'one line: the short word for it');
    const sheet = paint(claude, data, { textBox: { x: 0, y: 0, w: 400, h: 240 } });
    assert.ok(sheet.includes('94%') && sheet.includes(QP.t('offlineFoot')), 'a sheet of paper has room for the sentence');
    assert.doesNotMatch(html, /resets in|後重置/);
    for (const ch of [claude, qwen]) {
      const message = QP.loc(ch.poses.offline.text);
      assert.ok(paint(ch, {}).includes(message));
      assert.ok(paint(ch, data, { showQuota: false }).includes(message));
    }
    assert.ok(paint(qwen, data).includes(QP.loc(qwen.poses.offline.text)));
    assert.equal(paint(claude, data, { text: 'custom' }), '<div class="tb-msg">custom</div>');
  }
});
