'use strict';
// Tests of the extension's pure logic (scan, labels, message parsing, process stop), run without vscode.
// Usage: node extension.test.js <REPO> <tmp>
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const repo = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const tmp = process.argv[3] || require('os').tmpdir();
const lib = (name) => require(path.join(repo, name));

// --- scan: wildcard matching without backtracking ---
{
  const { compileFileName } = lib('lib/scan.js');

  const started = process.hrtime.bigint();
  const matcher = compileFileName('a*a*a*a*a*a*b');
  assert.strictEqual(matcher('a'.repeat(100)), null);
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(elapsedMs < 50, 'six "*" against 100 characters took ' + elapsedMs + ' ms');

  assert.notStrictEqual(compileFileName('worker-*.log')('worker-12.log'), null);
  assert.strictEqual(compileFileName('worker-*.log')('worker-12.log.1'), null);
  assert.notStrictEqual(compileFileName('*')('anything'), null);
  assert.notStrictEqual(compileFileName('a*b*c')('a--b--c'), null);
  assert.strictEqual(compileFileName('a*b*c')('a--c--b'), null);
  assert.strictEqual(compileFileName('ab*ba')('aba'), null);
  assert.deepStrictEqual(compileFileName('{date}-import.log')('2026-11-25-import.log'), { date: '2026-11-25' });
  assert.deepStrictEqual(compileFileName('app-{date}-*.log')('app-2026-11-25-x.log'), { date: '2026-11-25' });
  assert.strictEqual(compileFileName('{date}-import.log')('2026-1-25-import.log'), null);
  assert.strictEqual(compileFileName('a.log')('aXlog'), null);
  console.log('scan matcher ok');
}

// --- scan: excluded directories, other devices, rotated day labels ---
{
  const { findProjects, localDays } = lib('lib/scan.js');
  const { streamDir } = lib('lib/layout.js');
  const root = fs.mkdtempSync(path.join(tmp, 'ext-scan-'));
  const makeProject = (dir) => {
    fs.mkdirSync(path.join(dir, '.herodot'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'), '{"streams":[]}');
    return dir;
  };
  makeProject(path.join(root, 'kept'));
  makeProject(path.join(root, 'bulk', 'p'));
  makeProject(path.join(root, 'mounted', 'p'));

  // a directory on another device is not entered (stat.dev differs from the root's)
  const originalStat = fs.statSync;
  fs.statSync = (file, ...rest) => {
    const stat = originalStat(file, ...rest);
    return path.basename(file) === 'mounted' ? Object.create(stat, { dev: { value: stat.dev + 1 } }) : stat;
  };
  try {
    assert.deepStrictEqual(findProjects([root], { maxDepth: 3, excludeDirs: ['bulk'] }), [path.join(root, 'kept')]);
  } finally {
    fs.statSync = originalStat;
  }
  assert.deepStrictEqual(findProjects([root], { maxDepth: 3, excludeDirs: [] }).length, 3);

  // rotated stream: labelled by the day of the last write, not by "today"/"yesterday"
  const project = path.join(root, 'kept');
  const stream = { env: 'prod', name: 'err', hosts: ['web1'], path: '/var/log/app/error.log', format: 'text', dated: false };
  const dir = streamDir(project, 'prod', 'web1', 'err');
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, mtime) => {
    fs.writeFileSync(path.join(dir, name), 'x\n');
    fs.utimesSync(path.join(dir, name), mtime, mtime);
  };
  write('error.log', new Date(2026, 10, 25, 9, 0));
  write('error.log.1', new Date(2026, 10, 24, 23, 59));
  write('error.log.2.gz', new Date(2026, 10, 23, 23, 59));
  const days = localDays(project, stream);
  assert.deepStrictEqual(days.map((day) => [day.day, day.files.map((file) => [path.basename(file.path), file.rotated])]), [
    ['2026-11-25', [['error.log', false]]],
    ['2026-11-24', [['error.log.1', true]]],
  ]);

  // logrotate ran at 00:04: ".1" has today's mtime but holds yesterday, and stays a separate day
  write('error.log.1', new Date(2026, 10, 25, 0, 4));
  const afterRotation = localDays(project, stream);
  assert.deepStrictEqual(afterRotation.map((day) => [day.day, day.files.map((file) => file.rotated)]),
    [['2026-11-25', [false]], ['2026-11-24', [true]]]);

  // stale current file (not pulled for days) with a fresh ".1": labelled by its own previous day
  write('error.log', new Date(2026, 10, 22, 9, 0));
  assert.deepStrictEqual(localDays(project, stream).map((day) => day.day), ['2026-11-24', '2026-11-22']);
  console.log('scan days ok');
}

// --- labels ---
{
  const { filesDescription, streamSummary } = lib('herodot-labels.js');
  const now = new Date(2026, 10, 25, 12, 0);
  const file = (day, hour, rotated) => ({ mtimeMs: new Date(2026, 10, day, hour, 7).getTime(), size: 2048, rotated });

  assert.strictEqual(streamSummary([], now), 'not pulled');
  assert.strictEqual(streamSummary([{ day: '2026-11-25', files: [file(25, 9)] }], now), 'today · updated 09:07 · 2 KiB');
  assert.strictEqual(streamSummary([{ day: '2026-11-23', files: [file(23, 9)] }], now), 'last 2026-11-23');
  assert.strictEqual(filesDescription([file(25, 9, false)], now, { rotatedStream: true }), 'current file · updated 09:07 · 2 KiB');
  assert.strictEqual(filesDescription([file(24, 23, true)], now, { rotatedStream: true }), 'rotated .1 · updated 2026-11-24 23:07 · 2 KiB');
  assert.strictEqual(filesDescription([file(24, 23)], now), 'updated 2026-11-24 23:07 · 2 KiB');
  console.log('labels ok');
}

// --- pull messages ---
{
  const { noMatchLines, failureDetail, noMatchMessage, failureMessage } = lib('herodot-messages.js');

  const stdout = '== prod app <- web1.example.test\n-- prod app: no file matches app-2026-11-25.log on web1.example.test\npulled prod: 0 files\n';
  assert.deepStrictEqual(noMatchLines(stdout, ''), ['no file matches app-2026-11-25.log on web1.example.test']);
  assert.deepStrictEqual(noMatchLines('pulled prod: 2 files\n', ''), []);
  assert.strictEqual(noMatchMessage('prod app', ['no file matches a.log on h']), 'Herodot: nothing pulled for prod app — no file matches a.log on h');

  assert.strictEqual(failureDetail('', 'TypeError: boom\n    at a (x.js:1:1)\n    at b (y.js:2:2)\n', 'fallback'), 'TypeError: boom');
  assert.strictEqual(failureDetail('!! prod app <- h: rsync exited with code 23\n', '', 'fallback'), '!! prod app <- h: rsync exited with code 23');
  assert.strictEqual(failureDetail('', '', 'Command failed'), 'Command failed');
  for (const text of ['herodot: cannot read rsync dry-run output — budget not verified', 'herodot: rsync dry run for prod app printed over 1 MiB']) {
    assert.ok(failureDetail('', text + '\n', 'x').endsWith('run the pull in a terminal with --allow-large.'), text);
  }

  // real CLI output samples: a pull where one host has no file, and a pull with a failed host
  const noMatchStdout = [
    '== prod app ← web1.example.test',
    '-- prod app: no file matches /srv/app/logs/app-2026-11-25.log on web1.example.test',
    'pulled prod: 0 files, 0 B; 1 host without a matching file',
    '',
  ].join('\n');
  assert.deepStrictEqual(noMatchLines(noMatchStdout, ''), ['no file matches /srv/app/logs/app-2026-11-25.log on web1.example.test']);
  const failedStderr = [
    '!! prod app ← web2.example.test: rsync exited with code 255',
    '!!   ssh: connect to host web2.example.test port 22: Connection refused',
    '!!   rsync: connection unexpectedly closed (0 bytes received so far) [Receiver]',
    'herodot: 1 pull(s) failed: prod app ← web2.example.test (rsync: connection unexpectedly closed (0 bytes received so far) [Receiver])',
    '',
  ].join('\n');
  assert.strictEqual(failureDetail('pulled prod: 0 files, 0 B; 1 failed\n', failedStderr, 'x'),
    '1 pull(s) failed: prod app ← web2.example.test (rsync: connection unexpectedly closed (0 bytes received so far) [Receiver])');
  assert.deepStrictEqual(noMatchLines('pulled prod: 2 files, 12.4 MiB\n'), []);
  // a line that merely contains the phrase (e.g. echoed from a log) is not a report line
  assert.deepStrictEqual(noMatchLines('GET /x: no file matches the route\n== prod app ← h\n'), []);

  // server text is escaped so notifications cannot render links or command: URIs
  assert.strictEqual(failureMessage([{ label: 'prod app', detail: 'x [click](command:evil)' }]),
    'Herodot: pull failed for prod app\nx [click] (command:evil)');
  assert.strictEqual(noMatchMessage('prod app', ['no file matches [a](b) on h']), 'Herodot: nothing pulled for prod app — no file matches [a] (b) on h');
  assert.ok(failureDetail('', 'pull would fetch 1 file, 2 GiB', 'x').includes('--allow-large'));
  assert.strictEqual(failureMessage([{ label: 'prod app', detail: 'boom' }, { label: 'test', detail: 'bang' }]),
    'Herodot: pull failed for prod app\nboom\ntest\nbang');
  console.log('messages ok');
}

// --- process: SIGTERM, then SIGKILL after the grace period ---
{
  const { terminate } = lib('herodot-process.js');
  const stubborn = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  stubborn.stdout.once('data', () => {
    const started = Date.now();
    terminate(stubborn, 200);
    stubborn.once('exit', (code, signal) => {
      assert.strictEqual(signal, 'SIGKILL');
      assert.ok(Date.now() - started >= 150, 'killed before the grace period');
      console.log('process ok');
      console.log('EXTENSION OK');
    });
  });
}
