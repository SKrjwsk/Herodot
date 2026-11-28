'use strict';
// Stopping a child process. Free of the vscode module so tests can run it against a real process.

const KILL_GRACE_MS = 5000;

// SIGTERM first (the CLI stops its rsync on it); a process still alive after the grace period gets SIGKILL.
function terminate(child, graceMs = KILL_GRACE_MS) {
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }, graceMs);
  timer.unref();
  child.once('exit', () => clearTimeout(timer));
}

module.exports = { terminate, KILL_GRACE_MS };
