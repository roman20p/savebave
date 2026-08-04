const fs = require('fs');
const path = require('path');

function getLockPath(rootDir = process.cwd()) {
  return path.join(rootDir, '.bot.lock');
}

function acquireInstanceLock(rootDir = process.cwd()) {
  const lockPath = getLockPath(rootDir);
  try {
    const existing = fs.readFileSync(lockPath, 'utf8').trim();
    if (existing && existing !== String(process.pid)) {
      throw new Error(`Another bot instance is already running (pid ${existing})`);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      if (err.message.includes('Another bot instance')) {
        throw err;
      }
    }
  }

  fs.writeFileSync(lockPath, String(process.pid), { encoding: 'utf8', flag: 'w' });
  return lockPath;
}

function releaseInstanceLock(rootDir = process.cwd()) {
  const lockPath = getLockPath(rootDir);
  try {
    fs.unlinkSync(lockPath);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      throw err;
    }
  }
}

process.on('exit', () => {
  try {
    releaseInstanceLock(process.cwd());
  } catch (err) {
    // ignore
  }
});

module.exports = { acquireInstanceLock, releaseInstanceLock, getLockPath };
