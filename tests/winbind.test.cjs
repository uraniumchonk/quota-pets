// winbind.cjs with a stand-in for child_process: nothing is started.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');

const FILE = path.join(__dirname, '..', 'app', 'winbind.cjs');

test('PowerShell that cannot be started is tried again and does not end the app', () => {
  const started = [], waits = [], mod = { exports: {} };
  const spawn = () => { const p = new EventEmitter(); p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} }); p.stderr = new EventEmitter(); started.push(p); return p; };
  vm.runInNewContext(fs.readFileSync(FILE, 'utf8'), {
    module: mod, process: { platform: 'win32', pid: 1 }, console: { error() {} }, setTimeout: fn => waits.push(fn),
    require: name => (name === 'child_process' ? { spawn } : require(name)),
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qp-test-'));
  const b = new mod.exports.WinBind(dir, () => {});
  b.start();
  started[0].emit('error', new Error('spawn EACCES'));
  assert.equal(waits.length, 1);
  waits[0]();
  assert.equal(started.length, 2);
  fs.rmSync(dir, { recursive: true });
});
