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
    document: { getElementById() {}, body: { classList: { toggle() {} } }, createElement: () => ({ style: {}, classList: { add() {}, remove() {} } }) },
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
  const style = new Proxy({}, { set(obj, key, value) { if (key !== 'fontSize') counts.style++; obj[key] = value; return true; } });
  const e = {
    media: { back: ch.poses.normal.img, front: null }, back: { append() {} },
    tb: { style, clientHeight: 60, clientWidth: 142 },
    inner: { style: {}, scrollHeight: 40, scrollWidth: 125, offsetHeight: 20, set innerHTML(v) { counts.html++; } },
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
  const box = QP.resolvePose(app.cfg.chars[0], 'normal').textBox;
  assert.equal(e.tb.style.fontSize, Math.min(box.fontSize, box.h * 0.86) * 0.48 + 'px');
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

test('a long low sign is one line, a wide one has two rows side by side, a sheet of paper has them below each other', () => {
  const { app, e, row, QP } = strip();
  const ch = app.cfg.chars[0], pose = QP.resolvePose(ch, 'normal');
  const paint = (w, h, items) => { ch.quota = items; e.box = ''; app.view.paintText(0, { ...pose, textBox: { ...pose.textBox, w, h } }, app.ctxOf(0)); return e.inner.className; };
  const one = [{ provider: 'codex', window: '7d', label: 'Week' }], two = [...one, { provider: 'codex', window: '5h', label: '5h' }];
  assert.equal(paint(850, 240, two), 'tb-in side');
  assert.equal(paint(850, 240, one), 'tb-in');
  assert.equal(paint(590, 250, two), 'tb-in');
  assert.match(e.html, /class="foot"/, 'the small print stands below');
  assert.equal(paint(850, 120, one), 'tb-in line');
  assert.match(e.html, /<span class="mid"><span class="bar"><i [^>]*><\/i><\/span><small>↻ (1h 5\dm|2h 0m)<\/small><\/span><em>/, 'one row: the bar between the words, and under it when it starts again');
  assert.equal(e.html.split('↻').length, 2, 'said once');
  assert.equal(paint(850, 120, two), 'tb-in line');
  assert.doesNotMatch(e.html, /<small>|class="foot"|class="mid"/, 'two rows need the room for themselves');
});

test('a pose with the same sign keeps the words as they were fitted; a new size, a new text or another sign fits them again', () => {
  const { app, e, QP } = strip();
  const ch = app.cfg.chars[0], ctx = app.ctxOf(0), one = QP.resolvePose(ch, 'normal'), box = { ...one.textBox, w: 800, h: 100, fontSize: 90 };
  let wide = 284; Object.defineProperty(e.inner, 'scrollWidth', { get: () => wide });      // twice as long as the sign: half as large
  const paint = (key, over = {}) => { app.view.paintText(0, { ...one, key, blink: null, textBox: { ...box, ...over } }, ctx); return e.tb.style.fontSize; };
  const fitted = paint('warning');
  assert.equal(fitted, 100 * 0.86 * 0.24 / 2 + 'px');
  assert.equal(paint('pat'), fitted, 'patted'); assert.equal(paint('working'), fitted, 'at work'); assert.equal(paint('normal'), fitted, 'and back');
  wide = 100; assert.equal(paint('pat', { w: 900 }), 100 * 0.86 * 0.24 + 'px');
  e.inner.offsetHeight = 100 * 0.24 * 1.25; assert.equal(paint('working', { w: 901 }), 100 * 0.86 * 0.24 / 1.25 + 'px', 'bars under the words: higher than the sign, so smaller');
});

test('somebody asleep takes the room of her small picture; the others move up and the window keeps its size', () => {
  const { app, QP } = strip();
  const ch = id => ({ id, size: { w: 1000, h: 750 }, offset: { x: 0, y: 0 } });
  const cfg = { chars: [ch('a'), ch('b'), ch('c')], rail: { scale: 0.2, gap: 10, anchor: 'free' } };
  const small = { w: 500, h: 440 };
  const all = QP.layout(cfg), one = QP.layout(cfg, [null, small, null]);
  assert.deepEqual([...all.slots].map(s => [s.left, s.w, s.h]), [[4, 200, 150], [214, 200, 150], [424, 200, 150]]);
  assert.deepEqual([...one.slots].map(s => [s.left, s.w, s.h]), [[4, 200, 150], [214, 100, 88], [324, 200, 150]]);
  assert.deepEqual([one.width, one.height], [all.width, all.height], 'the window does not jump while they move');
  const middle = QP.layout({ ...cfg, rail: { ...cfg.rail, anchor: 'top-center' } }, [null, small, null]);
  assert.equal(middle.slots[0].left - 4, 50, 'a centred row stays centred');

  // a pose with a size of its own changes the row once, when her picture is up
  let placed = 0;
  app.view.cfg = cfg; app.view.els = [{}, {}, {}]; app.view.placeAll = glide => { placed++; assert.equal(glide, true); };
  app.view.arrive(1, { size: null }); assert.equal(placed, 0);
  app.view.arrive(1, { size: small }); app.view.arrive(1, { size: { ...small } }); assert.equal(placed, 1);
  app.view.arrive(1, { size: null }); assert.equal(placed, 2);
});

test('a row that is longer than its room gets smaller, a shorter one keeps the zoom', () => {
  const { QP } = strip();
  const chars = ['a', 'b', 'c', 'd'].map(id => ({ id, size: { w: 1000, h: 750 }, offset: { x: 0, y: 0 } }));
  const cfg = { chars, rail: { scale: 0.2, gap: 10, anchor: 'free', zoom: 1 } };
  assert.equal(QP.layout(cfg, null, 2000).z, 1);
  assert.equal(QP.layout(cfg, null, 0).z, 1, 'no room known: as it was');
  const tight = QP.layout(cfg, null, 600);
  assert.ok(tight.z < 1 && tight.width <= 600 && tight.width > 590, String(tight.width));
  const small = { w: 400, h: 380 };
  assert.equal(QP.layout(cfg, [null, small, small, small], 600).z, 1, 'there is room when three of them sleep');
  assert.equal(QP.layout(cfg, null, 20).z, 0.3, 'never smaller than the smallest zoom');
});

test('the numbers of somebody without a sign, in a few words', () => {
  const { app, QP } = strip();
  const ctx = app.ctxOf(0);
  assert.equal(QP.numbers(ctx), 'Week 35%　↻ 2h 0m'.replace('Week', ctx.rows[0].label));
  assert.equal(QP.numbers(ctx, 'left'), `${ctx.rows[0].label} 65%　↻ 2h 0m`);
  assert.equal(QP.numbers({ rows: [], agentState: 'sleeping' }), QP.strings['state.sleeping']);
});

test('the picture with the eyes shut stands at its place, shows for a moment, and is gone with the pose it belongs to', () => {
  const { app, e } = strip();
  const v = app.view, seen = new Set(), later = [];
  const lid = { style: {}, complete: true, hidden: false, classList: { add: c => seen.add(c), remove: c => seen.delete(c) } };
  Object.assign(e, { lid, back: { append() {} } }); app.cfg.version = 5; app.cfg.chars[0].base = 'file:///pets/codex/';
  v.lid(0, { img: 'normal-blink.png', x: 200, y: 300, w: 400, h: 100 }, 0.25);
  assert.equal(lid.src, 'file:///pets/codex/normal-blink.png?v=5');
  assert.deepEqual([lid.style.left, lid.style.top, lid.style.width, lid.style.height], ['50px', '75px', '100px', '25px']);
  v.blink(0); assert.ok(seen.has('shut'));
  seen.clear(); lid.complete = false; v.blink(0); assert.equal(seen.size, 0, 'a picture that is not there yet is not shown');
  lid.complete = true; v.lid(0, null, 0.25); assert.equal(lid.hidden, true); v.blink(0); assert.equal(seen.size, 0, 'no eyes shut over another pose');
  app.view.els = []; v.blink(3);
});

function desktop() {
  const cfg = structuredClone(require('../app/pets/config.json'));
  cfg.chars = cfg.cast.map(id => ({ id, ...structuredClone(require('../app/pets/characters/' + id + '/character.json')) }));
  Object.assign(cfg.rail, { anchor: 'free', x: 573, y: 0, zoom: 0.7 });
  return cfg;
}

test('125% desktop: all 64 sleep combinations fit the same window, including every bubble', () => {
  const { QP } = strip(), cfg = desktop(), room = 1920 / 1.25 - 573 - 140;
  for (const anchor of ['free', 'top-left', 'top-center']) {
    cfg.rail.anchor = anchor;
    const full = QP.layout(cfg, null, room);
    for (let bits = 0; bits < 64; bits++) {
      const sizes = cfg.chars.map((c, i) => bits & (1 << i) ? c.poses.idle.size : null);
      const lay = QP.layout(cfg, sizes, room);
      assert.deepEqual([lay.width, lay.height], [room, full.height], anchor + ' ' + bits);
      assert.ok(lay.bubbleTop + 60 <= lay.height);
      assert.ok(lay.slots.every(s => s.left >= 3.999 && s.left + s.w < room && s.top + s.h + 64 <= full.height));
      if (anchor === 'top-center') {
        const first = lay.slots[0], last = lay.slots.at(-1);
        assert.ok(Math.abs(first.left + last.left + last.w - room) < 0.01);
      }
      if (bits === 63) assert.equal(lay.z, 0.7);
      if (!bits) assert.ok(lay.z < 0.7);
    }
  }
});

function movingStrip() {
  const { app, QP } = strip(), v = app.view;
  app.cfg = v.cfg = desktop();
  v.room = 823;
  const box = () => ({ style: {} });
  v.root = box();
  v.ledge = box();
  v.els = app.cfg.chars.map(ch => ({
    media: { back: ch.poses.normal.img, front: null }, back: box(), front: box(), lid: box(), bubble: box(),
    tb: { style: {}, clientWidth: 100 }, inner: { style: {}, scrollWidth: 160, offsetHeight: 10 },
  }));
  v.placeAll();
  const show = (i, key) => {
    const p = QP.resolvePose(v.cfg.chars[i], key);
    v.els[i].media.back = p.img;
    v.paint(i, p, app.ctxOf(i));
  };
  v.els.forEach((_, i) => show(i, 'normal'));
  return { app, v, show, QP };
}

test('a newly arrived pose immediately rescales its neighbours’ paper, type and eyelids in both directions', () => {
  const { v, show } = movingStrip(), ch = v.cfg.chars[0], e = v.els[0];
  const geometry = () => [e.tb.style.width, e.lid.style.left, e.tb.style.fontSize];
  const initial = geometry();
  show(1, 'idle');
  const k = v.lay.slots[0].s;
  assert.deepEqual(geometry(), [ch.textBox.w * k + 'px', ch.poses.normal.blink.x * k + 'px', ch.textBox.fontSize * k / 1.6 + 'px']);
  show(1, 'normal');
  assert.deepEqual(geometry(), initial);
});

test('another decode during a glide starts at the visible frame and a zoom terminates both layers', () => {
  const { v, show } = movingStrip(), e = v.els.at(-1);
  const animations = [];
  for (const frame of [e.back, e.front]) {
    frame.getBoundingClientRect = () => ({ left: 620, top: 2, width: 130 });
    frame.animate = frames => {
      const a = { frames, playState: 'running', cancel() { this.playState = 'idle'; } };
      animations.push(a);
      return a;
    };
  }
  show(1, 'idle');
  assert.equal(animations.length, 2);
  v.root.getBoundingClientRect = () => ({ left: 573, top: 1 });      // a preview page shows the strip where it stands on his screen
  show(2, 'idle');
  assert.equal(animations.length, 4);
  for (const a of animations.slice(0, 2)) assert.equal(a.playState, 'idle');
  for (const a of animations.slice(2)) {
    assert.equal(a.frames[0].transform, 'translate(47px, 1px) scale(' + 130 / v.lay.slots.at(-1).w + ')');
  }
  v.cfg.rail.zoom = 0.5;
  v.placeAll();
  assert.ok(animations.every(a => a.playState === 'idle'));
  assert.equal(e.back.style.transform, e.front.style.transform);
});

test('an adjusted image follows the cursor at the fitted zoom, even when the menu zoom is larger', () => {
  const { app, v } = movingStrip();
  app.editor.sel = { i: 0, part: 'img' };
  app.editor.changed = () => v.placeAll();
  const initial = v.lay.slots[0].left;
  app.editor.dragBy(40, 12);
  assert.ok(Math.abs(v.lay.slots[0].left - initial - 40) < 0.01);
  assert.ok(Math.abs(v.lay.slots[0].top - 12) < 0.01);
  assert.equal(v.cfg.rail.zoom, 0.7);
});

test('a bubble clamped at either edge stays inside the strip while neighbours wake up', () => {
  const { v, show } = movingStrip();
  for (const i of [0, v.els.length - 1]) {
    const bubble = v.els[i].bubble;
    bubble.offsetWidth = 240;
    bubble.classList = { add() {}, remove() {}, contains: () => true };
    v.say(i, 'Week 42%　↻ 2h 0m', 3);
    const inside = () => {
      const x = parseFloat(bubble.style.left);
      assert.ok(x >= 122 && x <= v.lay.width - 122, 'bubble at ' + x);
    };
    inside();
    show(1, 'idle');
    inside();
    show(1, 'normal');
    inside();
  }
});
