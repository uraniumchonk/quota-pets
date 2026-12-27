// QP.buildContext: a 5h row reads "no limit" only when agentstat marks no_5h_window (2026-11-14).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function qp() {
  const sandbox = {};
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer', 'js', 'quota.js'), 'utf8'), sandbox);
  return sandbox.QP;
}

const ch = { quota: [{ provider: 'claude', window: '5h', label: 'Main 5h' }, { provider: 'claude', window: '7d', label: 'Main 7d' }] };
const ctxOf = (claude) => qp().buildContext(ch, { quotaAt: Date.now(), quota: { claude } }, {}, Date.now());

test('no_5h_window: the missing 5h row is marked noLimit and stays out of minLeft', () => {
  const c = ctxOf({ ok: true, windows: [{ id: '7d', used_pct: 10 }], extras: { no_5h_window: true } });
  assert.strictEqual(c.rows[0].noLimit, true);
  assert.strictEqual(c.rows[0].missing, true);
  assert.strictEqual(c.rows[0].left, null);
  assert.strictEqual(c.rows[1].noLimit, false);
  assert.strictEqual(c.minLeft, 90);
  assert.strictEqual(c.worstRow.label, 'Main 7d');
});

test('no_5h_window: a line marked optional leaves the sign, but not when it is the only one', () => {
  const own = { ...ch, quota: [{ provider: 'claude', window: '5h', label: '5h', optional: true }, { provider: 'claude', window: '7d', label: 'Week' }] };
  const signOf = (c, claude) => qp().buildContext(c, { quotaAt: Date.now(), quota: { claude } }, {}, Date.now()).rows.map(r => r.label);
  const none = { ok: true, windows: [{ id: '7d', used_pct: 10 }], extras: { no_5h_window: true } };
  assert.deepEqual([...signOf(own, none)], ['Week']);
  assert.deepEqual([...signOf(own, { ok: true, windows: [{ id: '5h', used_pct: 3 }, { id: '7d', used_pct: 10 }] })], ['5h', 'Week']);
  assert.deepEqual([...signOf(own, { ok: false })], ['5h', 'Week'], 'a failed read keeps its dash');
  assert.deepEqual([...signOf({ ...own, quota: [own.quota[0]] }, none)], ['5h']);
});

test('no_5h_window: without the flag, a failed read, or a present 5h window, the row is not noLimit', () => {
  assert.strictEqual(ctxOf({ ok: true, windows: [{ id: '7d', used_pct: 10 }] }).rows[0].noLimit, false);
  assert.strictEqual(ctxOf({ ok: false, windows: [], extras: { no_5h_window: true } }).rows[0].noLimit, false);
  const both = ctxOf({ ok: true, windows: [{ id: '5h', used_pct: 3 }, { id: '7d', used_pct: 10 }], extras: { no_5h_window: true } });
  assert.strictEqual(both.rows[0].noLimit, false);
  assert.strictEqual(both.rows[0].used, 3);
  assert.strictEqual(ctxOf({ ok: true, windows: [{ id: '7d', used_pct: 10 }], extras: { no_5h_window: 'yes' } }).rows[0].noLimit, false);
});

test('a plan that ended, or that the server no longer lists, leaves the sign; a failed read keeps its dash', () => {
  const two = { quota: [...ch.quota, { provider: 'claude2', window: '5h', label: 'Alt 5h' }, { provider: 'claude2', window: '7d', label: 'Alt 7d' }] };
  const claude = { ok: true, windows: [{ id: '5h', used_pct: 3 }, { id: '7d', used_pct: 10 }] };
  const labels = (quota) => qp().buildContext(two, { quotaAt: Date.now(), quota }, {}, Date.now()).rows.map(r => r.label).join();
  assert.strictEqual(labels({ claude, claude2: { ok: null, enabled: false, windows: [] } }), 'Main 5h,Main 7d');
  assert.strictEqual(labels({ claude }), 'Main 5h,Main 7d');
  assert.strictEqual(labels({ claude, claude2: { ok: false, windows: [] } }), 'Main 5h,Main 7d,Alt 5h,Alt 7d');
  assert.strictEqual(labels({}), 'Main 5h,Main 7d,Alt 5h,Alt 7d');
  assert.strictEqual(labels({ claude2: { enabled: false } }), 'Main 5h,Main 7d,Alt 5h,Alt 7d');
});

// Exercise the actual sign markup too. The footer, rule and bar must refer to the same sample.
function signFixture(lang = 'en') {
  const env = {};
  env.window = env;
  vm.createContext(env);
  for (const f of ['quota', 'rules', 'view']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app', 'renderer', 'js', f + '.js'), 'utf8'), env);
  }
  env.QP.strings = require('../app/i18n.json')[lang];
  env.QP.lang = lang;
  return env;
}

test('the tightest window and leftBelow are chosen before rounding to whole percentages', () => {
  const { QP, signHtml } = signFixture();
  const now = 1800000000000;
  const claude = { windows: [
    { id: '5h', used_pct: 90.1, resets_at: now / 1000 + 600 },
    { id: '7d', used_pct: 90.4, resets_at: now / 1000 + 7200 },
  ] };
  const ctx = QP.buildContext(ch, { quotaAt: now, quota: { claude } }, {}, now);
  assert.equal(ctx.worstRow.label, 'Main 7d');
  assert.ok(QP.conditions.leftBelow(10, ctx));
  assert.match(signHtml({ footer: 'reset' }, ctx), /Main 7d resets in 2h 0m/);
});

test('the two display modes agree, including half points and almost full or empty windows', () => {
  const { signHtml } = signFixture();
  for (const [pct, used, left] of [[12.5, '13', '87'], [99.7, '&gt;99', '&lt;1'], [0.1, '&lt;1', '&gt;99'], [100, '100', '0'], [0, '0', '100']]) {
    const ctx = ctxOf({ windows: [{ id: '5h', used_pct: pct }] });
    assert.ok(signHtml(ch, ctx, 'used').includes('<em>' + used + '%</em>'));
    assert.ok(signHtml(ch, ctx, 'left').includes('<em>' + left + '%</em>'));
  }
});

test('at reset the previous window stops driving the sign and pose until fresh data arrives', () => {
  const { QP, signHtml } = signFixture('zh-TW');
  const now = 1800000000000;
  const five = { id: '5h', used_pct: 100, severity: 'critical', resets_at: now / 1000 + 20 };
  const data = { quotaAt: now, quota: { claude: { windows: [five, { id: '7d', used_pct: 54 }] } } };
  const at = ms => QP.buildContext(ch, data, {}, now + ms);
  const paper = { footer: 'reset' };
  assert.match(signHtml(paper, at(0)), /不到 1 分後重置/);
  assert.equal(at(19999).severity, 'critical');
  const reset = at(20000);
  assert.equal(reset.severity, 'normal');
  assert.equal(reset.minLeft, 46);
  assert.equal(reset.rows[0].noLimit, false);
  assert.match(signHtml(paper, reset), /<em>—<\/em>/);
  assert.doesNotMatch(signHtml(paper, reset), /100%|後重置/);
  Object.assign(five, { used_pct: 5, severity: 'normal', resets_at: now / 1000 + 18020 });
  assert.equal(at(21000).rows[0].used, 5);
});

test('bad rows do not mask good rows or produce NaN, and a disabled last plan contributes no old usage', () => {
  const { signHtml } = signFixture();
  for (const value of [null, 'n/a', false, -1, 200]) {
    const ctx = ctxOf({ windows: [null, { id: '5h', used_pct: value }, { id: '7d', used_pct: 80, resets_at: 'bad' }] });
    assert.equal(ctx.minLeft, 20);
    assert.equal(ctx.rows[0].used, null);
    assert.equal(ctx.worstRow.resetsAt, null);
    assert.doesNotMatch(signHtml(ch, ctx), /NaN/);
  }
  const ended = ctxOf({ enabled: false, windows: [{ id: '5h', used_pct: 100 }] });
  assert.equal(ended.minLeft, null);
  assert.equal(ended.severity, 'normal');
});

test('a character may follow a list of agents: the first one the server knows counts', () => {
  const own = { quota: [], agent: ['local:main', 'cli:qwen'] };
  const state = agents => qp().buildContext(own, { quotaAt: Date.now(), agentsAt: Date.now(), quota: {}, agents }, {}, Date.now()).agentState;
  assert.equal(state([{ id: 'cli:qwen', state: 'idle' }, { id: 'local:main', state: 'working' }]), 'working');
  assert.equal(state([{ id: 'cli:qwen', state: 'idle' }]), 'idle');
  assert.equal(state([{ id: 'cli:codex', state: 'idle' }]), 'unknown');
});
