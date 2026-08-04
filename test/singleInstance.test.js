const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquireInstanceLock, releaseInstanceLock, getLockPath } = require('../src/singleInstance');

test('acquireInstanceLock writes the current pid and release removes the lock file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-lock-'));
  const lockPath = getLockPath(dir);

  acquireInstanceLock(dir);
  assert.equal(fs.readFileSync(lockPath, 'utf8').trim(), String(process.pid));

  releaseInstanceLock(dir);
  assert.equal(fs.existsSync(lockPath), false);
});
