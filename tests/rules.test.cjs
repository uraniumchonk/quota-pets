// Tests for the quota-empty (crying face) pose switch: QP.pickPose(ch, ctx, cfg).
// Runs the real renderer files (quota.js + rules.js) in a vm sandbox.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP = path.join(__dirname, '..', 'app');

function loadRenderer(files) {
  const sandbox = {};
  sandbox.window = sandbox;      // renderer scripts attach to window.*
  sandbox.console = console;
  vm.createContext(sandbox);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(APP, 'renderer', 'js', f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

const QP = loadRenderer(['quota.js', 'rules.js']).QP;

const IDS = JSON.parse(fs.readFileSync(path.join(APP, 'pets', 'config.json'), 'utf8')).cast;
const CHARS = IDS.map(id => JSON.parse(
  fs.readFileSync(path.join(APP, 'pets', 'characters', id, 'character.json'), 'utf8')));

// A context where the character's quota is used up.
function criticalCtx(over = {}) {
  const base = {
    rows: [], worstRow: null,
    severity: 'critical', minLeft: 0,
    source: 'ok',
    agentState: 'working', agentDoing: 'task',
    idleSec: 5,
    hour: 12, now: Date.now(),
  };
  return Object.assign(base, over);
}

const ON = { showQuotaEmptyPose: true };
const OFF = { showQuotaEmptyPose: false };

test('default (no cfg): used up shows the used-up pose', () => {
  for (const ch of CHARS) assert.equal(QP.pickPose(ch, criticalCtx()), 'critical');
});

test('showQuotaEmptyPose: true keeps the crying face', () => {
  for (const ch of CHARS) assert.equal(QP.pickPose(ch, criticalCtx(), ON), 'critical');
});

test('showQuotaEmptyPose: false skips the crying face, keeps working pose', () => {
  for (const ch of CHARS) assert.equal(QP.pickPose(ch, criticalCtx(), OFF), 'working');
});

test('showQuotaEmptyPose: false + long idle still shows the idle pose', () => {
  for (const ch of CHARS)
    assert.equal(QP.pickPose(ch, criticalCtx({ agentState: 'idle', idleSec: 2000 }), OFF), 'idle');
});

test('showQuotaEmptyPose: false + offline still shows the offline pose', () => {
  for (const ch of CHARS)
    assert.equal(QP.pickPose(ch, criticalCtx({ source: 'offline', agentState: 'unknown', idleSec: null }), OFF), 'offline');
});

test('showQuotaEmptyPose: false + unknown agent falls through to the warning pose', () => {
  for (const ch of CHARS)
    assert.equal(QP.pickPose(ch, criticalCtx({ agentState: 'unknown', idleSec: 100 }), OFF), 'warning');
});

test('re-enabling brings the crying face back', () => {
  const ch = CHARS[0];
  assert.equal(QP.pickPose(ch, criticalCtx(), OFF), 'working');
  assert.equal(QP.pickPose(ch, criticalCtx(), ON), 'critical');
  assert.equal(QP.pickPose(ch, criticalCtx(), { showQuotaEmptyPose: false }), 'working');
  assert.equal(QP.pickPose(ch, criticalCtx(), {}), 'critical');   // missing key = on
});

test('pickPose never mutates the context', () => {
  const ch = CHARS[0];
  for (const cfg of [undefined, ON, OFF]) {
    const ctx = criticalCtx();
    const before = JSON.stringify(ctx);
    QP.pickPose(ch, ctx, cfg);
    assert.equal(JSON.stringify(ctx), before);
  }
});

test('nearly out is not used up: she works on, and looks worried when she has nothing to do', () => {
  for (const ch of CHARS) {
    assert.equal(QP.pickPose(ch, criticalCtx({ minLeft: 3 })), 'working');
    assert.equal(QP.pickPose(ch, criticalCtx({ minLeft: 3, agentState: 'idle', idleSec: 60 })), 'warning');
    assert.equal(QP.pickPose(ch, criticalCtx({ minLeft: 0.6 })), 'working');
    assert.equal(QP.pickPose(ch, criticalCtx({ minLeft: 0.4 })), 'critical', 'what the sign rounds to 100 % is empty');
    assert.equal(QP.pickPose(ch, criticalCtx({ severity: 'warning', minLeft: 20, agentState: 'idle', idleSec: 60 })), 'normal');
  }
});

test('the other poses are untouched by the switch', () => {
  const ch = CHARS[0];
  const warn = criticalCtx({ minLeft: 6, agentState: 'unknown', idleSec: 100 });
  assert.equal(QP.pickPose(ch, warn), 'warning');
  assert.equal(QP.pickPose(ch, warn, OFF), 'warning');
  const calm = criticalCtx({ severity: 'normal', minLeft: 80 });
  assert.equal(QP.pickPose(ch, calm, OFF), 'working');
});

test('no matching rule: falls back to normal, switch off or on', () => {
  const ch = { rules: [{ if: { severity: 'critical' }, pose: 'critical' }, { pose: 'normal' }] };
  assert.equal(QP.pickPose(ch, criticalCtx()), 'critical');
  assert.equal(QP.pickPose(ch, criticalCtx(), OFF), 'normal');
  assert.equal(QP.pickPose(ch, criticalCtx({ severity: 'normal' }), OFF), 'normal');
});

test('the optional agents feed may be absent; only a known idle duration puts the sign away', () => {
  const now = Date.now(), ch = CHARS[0], quota = { claude: { ok: true, windows: [{ id: '7d', used_pct: 100 }] } };
  const state = (age, extra = {}) => QP.buildContext(ch, {
    quota, quotaAt: now, agentsAt: now,
    agents: [{ id: ch.agent, state: 'idle', last_activity_age_sec: age }], ...extra,
  }, {}, now);
  assert.equal(QP.pickPose(ch, state(null, { agents: null })), 'critical');
  assert.equal(QP.pickPose(ch, state(null)), 'critical');
  assert.equal(QP.pickPose(ch, state(1799)), 'critical');
  assert.equal(QP.pickPose(ch, state(1800)), 'idle');
  assert.equal(QP.pickPose(ch, { ...state(1800), clickedAgo: 5 }), 'critical');
});

test('failed agents reads let an old task expire after three periods without taking quota offline', () => {
  const now = Date.now(), ch = CHARS[0];
  const data = { quotaAt: now, agentsAt: now, agentsError: 'timeout',
    agents: [null, { id: ch.agent, state: 'working', doing: 'task', last_activity_age_sec: 4 }] };
  const at = seconds => QP.buildContext(ch, data, { pollAgentsSec: 7 }, now + seconds * 1000);
  assert.equal(at(20).agentState, 'working');
  assert.equal(at(21).agentState, 'unknown');
  assert.equal(at(21).agentDoing, '');
  assert.equal(at(21).idleSec, null);
  assert.equal(at(21).source, 'ok');
  data.agentsAt += 22000;
  data.agentsError = null;
  assert.equal(at(23).agentDoing, 'task');
});
