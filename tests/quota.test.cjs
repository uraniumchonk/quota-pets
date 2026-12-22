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
