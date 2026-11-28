'use strict';
// Killing the CLI (VS Code's cancel or timeout, Ctrl+C) must not leave a child process behind:
// while a guard is active, SIGINT/SIGTERM stop the tracked child, run the cleanup and exit.

// Exit codes of a shell for a process stopped by the signal.
const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143 };
// A child that ignores SIGTERM (e.g. rsync stuck on a dead connection) is killed after this long.
const KILL_GRACE_MS = 2000;

function guardChildren(cleanup = () => {}) {
  const guard = { child: null, interrupted: false };
  const handlers = Object.entries(SIGNAL_EXIT_CODES).map(([signal, exitCode]) => [signal, () => interrupt(guard, exitCode, cleanup)]);
  handlers.forEach(([signal, handler]) => process.on(signal, handler));

  guard.track = (child) => {
    guard.child = child;
    child.on('exit', () => {
      if (guard.child === child) {
        guard.child = null;
      }
    });
  };
  guard.release = () => handlers.forEach(([signal, handler]) => process.off(signal, handler));
  return guard;
}

async function interrupt(guard, exitCode, cleanup) {
  guard.interrupted = true;
  if (guard.child !== null) {
    await stopChild(guard.child);
  }
  cleanup();
  process.stderr.write('herodot: interrupted\n');
  process.exit(exitCode);
}

// Waits for 'exit', not 'close': rsync forks a receiver and ssh, which inherit its pipes and keep them
// open after rsync itself is gone, so 'close' can come minutes later. Those grandchildren are not
// killed here: that needs a separate process group (detached), which cuts ssh off the terminal and
// its prompts. Orphans left to end on their own are the accepted trade-off.
function stopChild(child) {
  return new Promise((resolve) => {
    const killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    child.once('exit', () => {
      clearTimeout(killTimer);
      [child.stdout, child.stderr].forEach((stream) => stream && stream.destroy());
      resolve();
    });
    child.kill('SIGTERM');
  });
}

module.exports = { guardChildren, KILL_GRACE_MS };
