'use strict';
// Unit tests: each section asserts and prints "<name> ok". Usage: node unit.test.js <REPO> <tmp>
const assert = require('assert');
const path = require('path');

const repo = process.argv[2] || path.resolve(__dirname, '..');

assert.ok(repo.length > 0);
console.log('skeleton ok');

// --- sources ---
{
  const fs = require('fs');
  const tmp = process.argv[3] || require('os').tmpdir();
  const { loadSources, selectStreams, HerodotError } = require(path.join(repo, 'lib', 'sources.js'));

  let caseNo = 0;
  const write = (content) => {
    const dir = path.join(tmp, 'sources-' + (caseNo++));
    fs.mkdirSync(path.join(dir, '.herodot'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'),
      typeof content === 'string' ? content : JSON.stringify(content));
    return dir;
  };
  const good = () => ({
    env: 'prod', name: 'app-api', hosts: ['deploy@web1.example.com'],
    path: '/var/www/app/shared/log/api.log', format: 'text',
  });
  const rejects = (stream, fragment) => {
    assert.throws(
      () => loadSources(write({ streams: [stream] })),
      (e) => e instanceof HerodotError && e.message.startsWith('sources.json: stream #1') && e.message.includes(fragment),
      JSON.stringify(stream) + ' should be rejected with ' + fragment
    );
  };

  const ok = loadSources(write({ streams: [
    good(),
    { env: 'test', name: 'import', hosts: ['h1', 'h2.example.com'], path: '/srv/x/logs/{date}-import.log',
      format: 'datetime', description: 'daily import' },
  ] }));
  assert.strictEqual(ok.length, 2);
  assert.strictEqual(ok[0].dated, false);
  assert.strictEqual(ok[1].dated, true);
  assert.strictEqual(ok[1].description, 'daily import');
  assert.deepStrictEqual(ok[1].hosts, ['h1', 'h2.example.com']);

  rejects({ ...good(), env: 'pr od' }, 'env');
  rejects({ ...good(), name: 'a..b' }, 'name');
  rejects({ ...good(), name: 'a/b' }, 'name');
  rejects({ ...good(), hosts: ['-oProxyCommand=x'] }, 'host');
  rejects({ ...good(), hosts: ['a@b,c'] }, 'host');
  rejects({ ...good(), hosts: ['ok', 'a b'] }, 'host');
  rejects({ ...good(), hosts: ['-oProxyCommand@h'] }, 'host');
  rejects({ ...good(), hosts: ['-ecat@h'] }, 'host');
  rejects({ ...good(), name: '-rf' }, 'name');
  rejects({ ...good(), name: '.' }, 'name');
  rejects({ ...good(), env: '-x' }, 'env');
  assert.throws(
    () => loadSources(write({ streams: [good(), { ...good(), format: 'json' }] })),
    (e) => e instanceof HerodotError && e.message.includes('stream #2')
  );
  rejects({ ...good(), hosts: [] }, 'hosts');
  const noHosts = good(); delete noHosts.hosts;
  rejects(noHosts, 'hosts');
  rejects({ ...good(), path: '/etc/passwd' }, 'path');
  rejects({ ...good(), path: '/var/log/../etc/x' }, 'path');
  rejects({ ...good(), path: 'var/log/x.log' }, 'path');
  rejects({ ...good(), path: '/var/log/x; rm' }, 'path');
  rejects({ ...good(), format: 'json' }, 'format');
  rejects({ ...good(), path: '/var/log/*/app.log' }, 'wildcards only in the file name');
  rejects({ ...good(), path: '/var/log/{date}/app.log' }, 'wildcards only in the file name');
  rejects({ ...good(), path: '/var/lo*/log/app.log' }, 'wildcards only in the file name');
  assert.strictEqual(loadSources(write({ streams: [{ ...good(), path: '/var/log/app-*.log' }] }))[0].path, '/var/log/app-*.log');
  rejects({ ...good(), hosts: ['rsync'], path: '//daemon.example.com/log/x.log' }, 'path');
  assert.throws(
    () => loadSources(write({ streams: [good(), { ...good(), env: 'test' }, { ...good(), hosts: ['web2'] }] })),
    (e) => e instanceof HerodotError && e.message === 'sources.json: stream #3 (prod app-api): duplicate of stream #1'
  );
  rejects({ ...good(), description: 5 }, 'description');
  rejects({ ...good(), hosts: ['deploy@web1', 'web1'] }, 'hosts must differ');
  rejects({ ...good(), hosts: ['a@web1', 'b@web1'] }, 'hosts must differ');
  rejects({ ...good(), path: '/var/log/app/' }, 'invalid path');
  rejects({ ...good(), path: '/var/log/{date}/' }, 'invalid path');
  rejects(5, 'object');

  // sources.json must be the project's own file: no symlink, no hard link
  const sourcesTarget = path.join(tmp, 'sources-target.json');
  fs.writeFileSync(sourcesTarget, JSON.stringify({ streams: [good()] }));
  const symlinked = write('{}');
  fs.rmSync(path.join(symlinked, '.herodot', 'sources.json'));
  fs.symlinkSync(sourcesTarget, path.join(symlinked, '.herodot', 'sources.json'));
  assert.throws(() => loadSources(symlinked), (e) => e instanceof HerodotError && e.message.startsWith('sources.json: symlink not allowed: '));
  const hardLinked = write('{}');
  fs.rmSync(path.join(hardLinked, '.herodot', 'sources.json'));
  fs.linkSync(sourcesTarget, path.join(hardLinked, '.herodot', 'sources.json'));
  assert.throws(() => loadSources(hardLinked), (e) => e instanceof HerodotError && e.message.startsWith('sources.json: hard link not allowed: '));

  assert.throws(() => loadSources(write('{ nope')),
    (e) => e instanceof HerodotError && e.message.startsWith('sources.json: invalid JSON: '));
  assert.throws(() => loadSources(write({ nostreams: 1 })),
    (e) => e instanceof HerodotError && e.message.includes('streams'));
  assert.throws(() => loadSources(path.join(tmp, 'does-not-exist')), HerodotError);

  const many = loadSources(write({ streams: [
    { ...good(), name: 'app-api' }, { ...good(), name: 'app-web' }, { ...good(), name: 'import' },
    { ...good(), env: 'test', name: 'app-api' },
  ] }));
  assert.deepStrictEqual(selectStreams(many, 'prod', 'app-*').map((s) => s.name), ['app-api', 'app-web']);
  assert.deepStrictEqual(selectStreams(many, 'prod').length, 3);
  assert.deepStrictEqual(selectStreams(many, 'prod', 'import').length, 1);
  assert.throws(() => selectStreams(many, 'prod', 'app.api'), HerodotError); // '.' is literal
  assert.throws(() => selectStreams(many, 'prod', 'app'), HerodotError);     // anchored
  const noStreams = (args, message) => assert.throws(() => selectStreams(many, ...args),
    (e) => e instanceof HerodotError && e.message === message, message);
  noStreams(['nope'], 'no streams for env "nope" (envs in sources.json: prod, test)');
  noStreams(['nope', 'app-*'], 'no streams for env "nope" and stream "app-*" (envs in sources.json: prod, test)');
  noStreams(['prod', 'zzz'], 'no streams for env "prod" and stream "zzz" (streams in prod: app-api, app-web, import)');

  console.log('sources ok');
}

// --- files: only plain, unlinked files are opened (sources.json, text files read by check and show) ---
{
  const fs = require('fs');
  const { execFileSync } = require('child_process');
  const tmp = fs.mkdtempSync(path.join(process.argv[3] || require('os').tmpdir(), 'files-'));
  const { openPlainFile } = require(path.join(repo, 'lib', 'files.js'));
  const { loadSources, HerodotError } = require(path.join(repo, 'lib', 'sources.js'));

  const plain = path.join(tmp, 'plain.log');
  fs.writeFileSync(plain, 'x\n');
  const fd = openPlainFile(plain, 'test');
  assert.strictEqual(fs.readFileSync(fd, 'utf8'), 'x\n');
  fs.closeSync(fd);

  const refuses = (file, message) => assert.throws(() => openPlainFile(file, 'test'),
    (e) => e instanceof HerodotError && e.message === 'test: ' + message + ': ' + file);
  fs.symlinkSync(plain, path.join(tmp, 'symlink.log'));
  refuses(path.join(tmp, 'symlink.log'), 'symlink not allowed');
  fs.linkSync(plain, path.join(tmp, 'hardlink.log'));
  refuses(path.join(tmp, 'hardlink.log'), 'hard link not allowed');
  refuses(tmp, 'not a regular file');
  execFileSync('mkfifo', [path.join(tmp, 'fifo.log')]);
  refuses(path.join(tmp, 'fifo.log'), 'not a regular file'); // would block forever without O_NONBLOCK

  // a FIFO as sources.json does not hang the CLI or the VS Code tree
  fs.mkdirSync(path.join(tmp, 'project', '.herodot'), { recursive: true });
  execFileSync('mkfifo', [path.join(tmp, 'project', '.herodot', 'sources.json')]);
  assert.throws(() => loadSources(path.join(tmp, 'project')),
    (e) => e instanceof HerodotError && e.message.startsWith('sources.json: not a regular file: '));
  console.log('files ok');
}

// --- dates ---
{
  const { isoDay, lastDays, parseTime, nginxAccessDay, nginxErrorDay } = require(path.join(repo, 'lib', 'dates.js'));
  const { HerodotError } = require(path.join(repo, 'lib', 'sources.js'));

  assert.strictEqual(isoDay(new Date(2026, 10, 1, 23, 59)), '2026-11-01');
  assert.deepStrictEqual(lastDays(new Date(2026, 10, 1, 0, 30), 2), ['2026-11-01', '2026-10-31', '2026-10-30']);
  assert.deepStrictEqual(lastDays(new Date(2026, 10, 1), 0), ['2026-11-01']);

  const now = new Date(2026, 10, 25, 12, 0, 0);
  assert.strictEqual(parseTime('10m', now).getTime(), now.getTime() - 10 * 60000);
  assert.strictEqual(parseTime('2h', now).getTime(), now.getTime() - 2 * 3600000);
  assert.strictEqual(parseTime('3d', now).getTime(), now.getTime() - 3 * 86400000);
  assert.strictEqual(parseTime('2026-10-27', now).getTime(), new Date(2026, 9, 27, 0, 0, 0).getTime());
  assert.strictEqual(parseTime('2026-10-27 14:00', now).getTime(), new Date(2026, 9, 27, 14, 0, 0).getTime());
  assert.strictEqual(parseTime('2026-10-27 14:05:09', now).getTime(), new Date(2026, 9, 27, 14, 5, 9).getTime());
  for (const bad of ['', 'abc', '10x', '2026-13-45', '2026-10-27 25:00', '-5m']) {
    assert.throws(() => parseTime(bad, now),
      (e) => e instanceof HerodotError && e.message.startsWith('unknown time format: ' + bad + ' (e.g. 10m'), bad);
  }

  assert.strictEqual(nginxAccessDay('2026-11-09'), '09/Nov/2026');
  assert.strictEqual(nginxAccessDay('2026-01-01'), '01/Jan/2026');
  assert.strictEqual(nginxErrorDay('2026-11-09'), '2026/11/09');

  console.log('dates ok');
}

// --- layout ---
{
  const fs = require('fs');
  const { execFileSync } = require('child_process');
  const tmp = process.argv[3] || require('os').tmpdir();
  const { findProject, dataDir, streamDir, assertNoLinks, prepareDataDir } = require(path.join(repo, 'lib', 'layout.js'));
  const { HerodotError } = require(path.join(repo, 'lib', 'sources.js'));

  let n = 0;
  const mkProject = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'layout-' + (n++) + '-')));
    fs.mkdirSync(path.join(dir, '.herodot'));
    fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'), '{}');
    return dir;
  };
  const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });

  // findProject
  const proj = mkProject();
  fs.mkdirSync(path.join(proj, 'a', 'b'), { recursive: true });
  assert.strictEqual(findProject(proj), proj);
  assert.strictEqual(findProject(path.join(proj, 'a', 'b')), proj);
  const lone = fs.mkdtempSync(path.join(tmp, 'layout-none-'));
  assert.throws(() => findProject(lone),
    (e) => e instanceof HerodotError && e.message.startsWith('no .herodot/sources.json in ') &&
      e.message.endsWith(' or its parents — use -C <dir>'));

  // paths
  assert.strictEqual(dataDir('/p'), path.join('/p', '.herodot', 'data'));
  assert.strictEqual(streamDir('/p', 'prod', 'deploy@web1.example.com', 'app-api'),
    path.join('/p', '.herodot', 'data', 'prod', 'web1.example.com', 'app-api'));
  assert.strictEqual(streamDir('/p', 'prod', 'web1', 'x'), path.join('/p', '.herodot', 'data', 'prod', 'web1', 'x'));

  // prepareDataDir without git
  const plain = mkProject();
  prepareDataDir(plain);
  assert.ok(fs.statSync(path.join(plain, '.herodot', 'data')).isDirectory());
  assert.strictEqual(fs.readFileSync(path.join(plain, '.herodot', '.gitignore'), 'utf8'), 'data/\n');
  prepareDataDir(plain); // idempotent
  assert.strictEqual(fs.readFileSync(path.join(plain, '.herodot', '.gitignore'), 'utf8'), 'data/\n');

  // existing .gitignore lacking data/ -> append, keep lines
  const partial = mkProject();
  fs.writeFileSync(path.join(partial, '.herodot', '.gitignore'), 'keep-me\n');
  prepareDataDir(partial);
  assert.strictEqual(fs.readFileSync(path.join(partial, '.herodot', '.gitignore'), 'utf8'), 'keep-me\ndata/\n');
  const noNewline = mkProject();
  fs.writeFileSync(path.join(noNewline, '.herodot', '.gitignore'), 'keep-me');
  prepareDataDir(noNewline);
  assert.strictEqual(fs.readFileSync(path.join(noNewline, '.herodot', '.gitignore'), 'utf8'), 'keep-me\ndata/\n');

  // git repo: ignored properly
  const repoOk = mkProject();
  git(repoOk, 'init', '-q');
  prepareDataDir(repoOk);
  git(repoOk, 'check-ignore', '-q', '.herodot/data/');

  // git repo: a negation after the data/ line defeats the ignore -> error
  const repoNeg = mkProject();
  git(repoNeg, 'init', '-q');
  fs.writeFileSync(path.join(repoNeg, '.herodot', '.gitignore'), 'data/\n!data/\n');
  assert.throws(() => prepareDataDir(repoNeg),
    (e) => e instanceof HerodotError && e.message === '.herodot/data is not ignored by git — check .herodot/.gitignore');

  // symlinks
  const linkData = mkProject();
  const outside = fs.mkdtempSync(path.join(tmp, 'outside-'));
  fs.symlinkSync(outside, path.join(linkData, '.herodot', 'data'));
  assert.throws(() => prepareDataDir(linkData),
    (e) => e instanceof HerodotError && e.message.startsWith('symlink in .herodot: '));
  assert.deepStrictEqual(fs.readdirSync(outside), []);

  const linkDeep = mkProject();
  fs.mkdirSync(path.join(linkDeep, '.herodot', 'data', 'prod'), { recursive: true });
  fs.symlinkSync(outside, path.join(linkDeep, '.herodot', 'data', 'prod', 'web1'));
  assert.throws(() => assertNoLinks(linkDeep), /^HerodotError: symlink in .herodot: |symlink in .herodot: /);
  assert.throws(() => prepareDataDir(linkDeep), HerodotError);

  const linkRoot = mkProject();
  const realHerodot = path.join(linkRoot, 'real');
  fs.renameSync(path.join(linkRoot, '.herodot'), realHerodot);
  fs.symlinkSync(realHerodot, path.join(linkRoot, '.herodot'));
  assert.throws(() => assertNoLinks(linkRoot), HerodotError);

  // no .herodot/data yet: fine
  assertNoLinks(mkProject());

  // hard links: a file linked into data/ or as .herodot/.gitignore is refused, its target stays unchanged
  const victim = path.join(outside, 'victim.txt');
  fs.writeFileSync(victim, 'keep\n');
  const hardData = mkProject();
  fs.mkdirSync(path.join(hardData, '.herodot', 'data', 'prod', 'web1', 'api'), { recursive: true });
  fs.linkSync(victim, path.join(hardData, '.herodot', 'data', 'prod', 'web1', 'api', 'api.log'));
  assert.throws(() => prepareDataDir(hardData), (e) => e instanceof HerodotError && e.message.startsWith('hard link in .herodot: '));
  const hardIgnore = mkProject();
  fs.linkSync(victim, path.join(hardIgnore, '.herodot', '.gitignore'));
  assert.throws(() => prepareDataDir(hardIgnore), (e) => e instanceof HerodotError && e.message.startsWith('hard link in .herodot: '));
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep\n');

  // git check fails closed: an unexpected git error is not "not a repo"
  const withPath = (dirs, fn) => {
    const saved = process.env.PATH;
    process.env.PATH = dirs;
    try {
      return fn();
    } finally {
      process.env.PATH = saved;
    }
  };
  const fakeGitDir = fs.mkdtempSync(path.join(tmp, 'fake-git-'));
  fs.writeFileSync(path.join(fakeGitDir, 'git'),
    '#!/bin/sh\necho "fatal: detected dubious ownership in repository at \'/x\'" >&2\nexit 128\n', { mode: 0o755 });
  assert.throws(() => withPath(fakeGitDir, () => prepareDataDir(mkProject())),
    (e) => e instanceof HerodotError && e.message === "git check failed: fatal: detected dubious ownership in repository at '/x'");
  // git not installed -> treated as "not a repo"
  const emptyBin = fs.mkdtempSync(path.join(tmp, 'empty-bin-'));
  const noGit = mkProject();
  withPath(emptyBin, () => prepareDataDir(noGit));
  assert.ok(fs.statSync(path.join(noGit, '.herodot', 'data')).isDirectory());
  // a translated "not a git repository" is still "not a repo"
  const savedLocale = process.env.LC_ALL;
  process.env.LC_ALL = 'de_DE.UTF-8';
  try {
    prepareDataDir(mkProject());
  } finally {
    if (savedLocale === undefined) {
      delete process.env.LC_ALL;
    } else {
      process.env.LC_ALL = savedLocale;
    }
  }

  // git calls must not run core.fsmonitor from the repo config (code execution outside the sandbox)
  const repoMon = mkProject();
  git(repoMon, 'init', '-q');
  fs.writeFileSync(path.join(repoMon, 'tracked.txt'), 'x');
  git(repoMon, 'add', 'tracked.txt');
  git(repoMon, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  const monMarker = path.join(repoMon, 'fsmonitor-ran');
  const monScript = path.join(repoMon, 'fsmonitor.sh');
  fs.writeFileSync(monScript, '#!/bin/sh\ntouch "' + monMarker + '"\nexit 0\n', { mode: 0o755 });
  git(repoMon, 'config', 'core.fsmonitor', monScript);
  prepareDataDir(repoMon);
  assert.ok(!fs.existsSync(monMarker), 'core.fsmonitor command was executed');

  // data already committed under .herodot/data/ -> refuse (check-ignore must consult the index)
  const repoTracked = mkProject();
  git(repoTracked, 'init', '-q');
  fs.writeFileSync(path.join(repoTracked, '.herodot', '.gitignore'), 'data/\n');
  fs.mkdirSync(path.join(repoTracked, '.herodot', 'data'));
  fs.writeFileSync(path.join(repoTracked, '.herodot', 'data', 'a.txt'), 'x');
  git(repoTracked, 'add', '-f', '.herodot/data/a.txt');
  assert.throws(() => prepareDataDir(repoTracked),
    (e) => e instanceof HerodotError && e.message === '.herodot/data is not ignored by git — check .herodot/.gitignore');

  console.log('layout ok');
}

// --- pull ---
{
  const fs = require('fs');
  const { spawnSync } = require('child_process');
  const tmp = process.argv[3] || require('os').tmpdir();
  const { rsyncPlan, buildRsyncArgs, parseDryRun, tailBuffer } = require(path.join(repo, 'lib', 'pull.js'));

  // tailBuffer keeps only the last bytes
  const tail = tailBuffer(10);
  assert.strictEqual(tail.truncated(), false);
  tail.push(Buffer.from('0123456789abc'));
  tail.push(Buffer.from('defghijklmnopqrstuvwxyz'));
  assert.strictEqual(tail.text(), 'qrstuvwxyz');
  assert.strictEqual(tail.truncated(), true);
  const short = tailBuffer(10);
  short.push(Buffer.from('abc'));
  assert.deepStrictEqual([short.text(), short.truncated()], ['abc', false]);

  // parseDryRun on real macOS openrsync output (protocol 29): the "./" directory line is neither a file nor bytes
  const openrsyncDryRun = 'Transfer starting: 2 files\n4096 ./\n51661 error.log\n\n' +
    'sent 58 bytes  received 87 bytes  1450000 bytes/sec\ntotal size is 51661  speedup is 356.28\n';
  assert.deepStrictEqual(parseDryRun(openrsyncDryRun), { files: [{ name: 'error.log', size: 51661 }], reportedBytes: 51661 });
  assert.strictEqual(parseDryRun('total size is 1,234,567  speedup is 1.00\n').reportedBytes, 1234567);
  assert.strictEqual(parseDryRun('total size is ,  speedup is 1.00\n').reportedBytes, null);
  assert.strictEqual(parseDryRun('total size is .5  speedup is 1.00\n').reportedBytes, null);
  assert.strictEqual(parseDryRun('total size is 2.147.483.648  speedup is 1.00\n').reportedBytes, null);
  assert.strictEqual(parseDryRun('total size is 51661\n').reportedBytes, 51661);
  assert.strictEqual(parseDryRun('51661 error.log\n').reportedBytes, null);
  const { HerodotError } = require(path.join(repo, 'lib', 'sources.js'));
  const { isoDay } = require(path.join(repo, 'lib', 'dates.js'));

  // rsyncPlan
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const dated = { env: 'prod', name: 'import', hosts: ['web1'], path: '/srv/app/logs/{date}-import.log', format: 'datetime', dated: true };
  const rotated = { env: 'prod', name: 'api', hosts: ['web1'], path: '/var/log/app/api.log', format: 'text', dated: false };
  assert.deepStrictEqual(rsyncPlan(dated, { days: 1 }, now), { includes: ['2026-11-25-import.log', '2026-11-24-import.log'] });
  assert.deepStrictEqual(rsyncPlan(dated, {}, now), { includes: ['2026-11-25-import.log', '2026-11-24-import.log'] });
  assert.deepStrictEqual(rsyncPlan(dated, { date: '2026-11-20' }, now), { includes: ['2026-11-20-import.log'] });
  assert.deepStrictEqual(rsyncPlan(rotated, { days: 0 }, now), { includes: ['api.log'] });
  assert.deepStrictEqual(rsyncPlan(rotated, { days: 1 }, now), { includes: ['api.log', 'api.log.1'] });
  assert.deepStrictEqual(rsyncPlan(rotated, { date: '2026-11-25' }, now), { includes: ['api.log'] });
  assert.deepStrictEqual(rsyncPlan(rotated, { date: '2026-11-24' }, now), { includes: ['api.log.1'] });
  assert.deepStrictEqual(rsyncPlan(rotated, { date: '2026-11-23' }, now),
    { includes: [], skipped: 'rotated stream api: only today and yesterday are available' });

  // buildRsyncArgs
  const dest = path.join('/p', '.herodot', 'data', 'prod', 'web1', 'api');
  const base = { projectDir: '/p', host: 'deploy@web1', dir: '/var/log/app', includes: ['api.log', 'api.log.1'], dest };
  assert.deepStrictEqual(buildRsyncArgs({ ...base, dryRun: false }),
    ['-rtv', '--exclude=*/', '--include=api.log', '--include=api.log.1', '--exclude=*', '--', 'deploy@web1:/var/log/app/', dest + '/']);
  assert.deepStrictEqual(buildRsyncArgs({ ...base, dryRun: true }),
    ['-rtv', '--exclude=*/', '--include=api.log', '--include=api.log.1', '--exclude=*', '--dry-run', '--out-format=%l %n', '--',
      'deploy@web1:/var/log/app/', dest + '/']);
  // a "*" file name must not pull subdirectories: the directory exclude comes before every include
  const wildcardArgs = buildRsyncArgs({ ...base, includes: ['*'], dryRun: false });
  assert.ok(wildcardArgs.indexOf('--exclude=*/') >= 0 && wildcardArgs.indexOf('--exclude=*/') < wildcardArgs.indexOf('--include=*'));
  const refuses = (override) => assert.throws(() => buildRsyncArgs({ ...base, dryRun: false, ...override }), HerodotError,
    JSON.stringify(override));
  refuses({ dest: '/tmp/x' });
  refuses({ dest: '/p/.herodot/data' });
  refuses({ dest: '/p/.herodot/data/../x' });
  refuses({ dest: 'p/.herodot/data/x' });
  refuses({ dir: 'var/log/app' });
  refuses({ dir: '/var/log/../etc' });
  refuses({ host: 'rsync', dir: '//daemon.example.com/log' });
  refuses({ host: '-e' });
  refuses({ host: 'a:b' });
  refuses({ includes: ['sub/api.log'] });
  refuses({ includes: [''] });
  refuses({ includes: [] });

  // CLI with the fake rsync
  const herodot = path.join(repo, 'bin', 'herodot');
  const fakeBin = path.join(repo, 'tests', 'fake-bin');
  let projectNo = 0;
  const mkProject = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'pull-' + (projectNo++) + '-')));
    fs.mkdirSync(path.join(dir, '.herodot'));
    fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'), JSON.stringify({ streams: [
      { env: 'prod', name: 'api', hosts: ['deploy@web1', 'web2'], path: '/var/www/app/shared/log/api.log', format: 'text' },
      { env: 'prod', name: 'import', hosts: ['web1'], path: '/srv/app/logs/{date}-import.log', format: 'datetime' },
      { env: 'test', name: 'api', hosts: ['test1'], path: '/var/www/app/shared/log/api.log', format: 'text' },
    ] }));
    return dir;
  };
  const run = (project, args, extraEnv = {}) => {
    const log = path.join(project, 'rsync-calls.log');
    const result = spawnSync(process.execPath, [herodot, '-C', project, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: fakeBin + path.delimiter + process.env.PATH, HERODOT_TEST_LOG: log, ...extraEnv },
    });
    result.calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
    return result;
  };
  const isDry = (call) => call.includes('--dry-run');
  const today = isoDay(new Date());

  // pull --date today: dry runs for every host first, then real runs
  const p1 = mkProject();
  const r1 = run(p1, ['pull', 'prod', '--date', today, '--stream', 'api']);
  assert.strictEqual(r1.status, 0, r1.stderr);
  const dest1 = path.join(p1, '.herodot', 'data', 'prod', 'web1', 'api');
  assert.deepStrictEqual(r1.calls.map(isDry), [true, true, false, false]);
  assert.deepStrictEqual(r1.calls[2], ['-rtv', '--exclude=*/', '--include=api.log', '--exclude=*', '--',
    'deploy@web1:/var/www/app/shared/log/', dest1 + '/']);
  assert.strictEqual(r1.calls[3][r1.calls[3].length - 2], 'web2:/var/www/app/shared/log/');
  assert.ok(fs.existsSync(path.join(p1, '.herodot', '.gitignore')));
  assert.ok(fs.existsSync(path.join(dest1, 'api.log')));
  assert.ok(fs.existsSync(path.join(p1, '.herodot', 'data', 'prod', 'web2', 'api', 'api.log')));
  assert.ok(r1.stdout.includes('== prod api ← deploy@web1'), r1.stdout);
  assert.ok(r1.stdout.endsWith('\npulled prod: 2 files, 200 B\n'), r1.stdout);

  // no file on the server: said per host, no transfer run, a summary line, exit 0
  const p1b = mkProject();
  const r1b = run(p1b, ['pull', 'prod', '--stream', 'api'], { HERODOT_FAKE_RSYNC_FILES: '[]' });
  assert.strictEqual(r1b.status, 0, r1b.stderr);
  assert.strictEqual(r1b.stdout, [
    '-- prod api: no file matches /var/www/app/shared/log/{api.log,api.log.1} on deploy@web1',
    '-- prod api: no file matches /var/www/app/shared/log/{api.log,api.log.1} on web2',
    'pulled prod: 0 files, 0 B; 2 hosts without a matching file',
    '',
  ].join('\n'));
  assert.ok(r1b.calls.every(isDry));
  const r1c = run(p1b, ['pull', 'prod', '--stream', 'import', '--date', today], { HERODOT_FAKE_RSYNC_FILES: '[]' });
  assert.ok(r1c.stdout.includes('-- prod import: no file matches /srv/app/logs/' + today + '-import.log on web1\n'), r1c.stdout);
  assert.ok(r1c.stdout.endsWith('pulled prod: 0 files, 0 B; 1 host without a matching file\n'), r1c.stdout);

  // one host fails -> the other is still pulled, exit 1
  const p2 = mkProject();
  const r2 = run(p2, ['pull', 'prod', '--stream', 'api'], { HERODOT_FAKE_RSYNC_FAIL_HOST: 'web2' });
  assert.strictEqual(r2.status, 1);
  assert.strictEqual(r2.stderr, [
    '!! prod api ← web2: rsync exited with code 23',
    '!!   fake rsync: connection to web2 failed',
    'herodot: 1 pull(s) failed: prod api ← web2 (fake rsync: connection to web2 failed)',
    '',
  ].join('\n'));
  assert.ok(!r2.stdout.includes('!!'), r2.stdout);
  assert.ok(r2.stdout.endsWith('\npulled prod: 2 files, 200 B; 1 failed\n'), r2.stdout);
  // long stderr: only its last lines are shown
  const r2b = run(p2, ['pull', 'test'], { HERODOT_FAKE_RSYNC_FAIL_HOST: 'test1', HERODOT_FAKE_RSYNC_FAIL_NOISE: '9' });
  assert.deepStrictEqual(r2b.stderr.split('\n').filter((line) => line.startsWith('!!   ')),
    ['!!   noise 6', '!!   noise 7', '!!   noise 8', '!!   noise 9', '!!   fake rsync: connection to test1 failed']);
  // stderr over 64 KiB: the tail is kept, the cause is still there
  const r2c = run(p2, ['pull', 'test'], { HERODOT_FAKE_RSYNC_FAIL_HOST: 'test1', HERODOT_FAKE_RSYNC_FAIL_NOISE: '20000' });
  assert.ok(r2c.stderr.endsWith('herodot: 1 pull(s) failed: test api ← test1 (fake rsync: connection to test1 failed)\n'), r2c.stderr.slice(-300));
  assert.ok(r2c.stderr.includes('!!   noise 19999\n'));
  // dry-run output over 1 MiB: refused, nothing fetched
  const r2d = run(mkProject(), ['pull', 'test'], { HERODOT_FAKE_RSYNC_DRY_LINES: '50000' });
  assert.strictEqual(r2d.status, 1);
  assert.ok(r2d.stderr.startsWith('herodot: rsync dry run for test api printed over 1 MiB — budget not verified (limit 20 files'), r2d.stderr);
  assert.ok(r2d.calls.every(isDry));
  assert.ok(fs.existsSync(path.join(p2, '.herodot', 'data', 'prod', 'web1', 'api', 'api.log.1')));
  assert.ok(!r2.calls.some((call) => !isDry(call) && call.includes('web2:/var/www/app/shared/log/')));

  // budget: 21 files in one stream -> nothing fetched
  const manyFiles = JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ name: 'f' + i + '-import.log', size: 10 })));
  const p3 = mkProject();
  const r3 = run(p3, ['pull', 'prod', '--stream', 'import'], { HERODOT_FAKE_RSYNC_FILES: manyFiles });
  assert.strictEqual(r3.status, 1);
  assert.ok(r3.stderr.includes('herodot: pull would fetch 21 files / 210 B for prod import (limit 20 files per stream, 1 GiB per pull)' +
    ' — narrow the path pattern in sources.json, or ask the user to rerun with --allow-large'), r3.stderr);
  assert.ok(r3.calls.length > 0 && r3.calls.every(isDry));
  assert.deepStrictEqual(fs.readdirSync(path.join(p3, '.herodot', 'data')), []);

  // budget: 2 GiB in total -> nothing fetched; --allow-large -> fetched
  const bigFiles = JSON.stringify([{ name: 'a-import.log', size: 1024 ** 3 }, { name: 'b-import.log', size: 1024 ** 3 }]);
  const p4 = mkProject();
  const r4 = run(p4, ['pull', 'prod', '--stream', 'import'], { HERODOT_FAKE_RSYNC_FILES: bigFiles });
  assert.strictEqual(r4.status, 1);
  assert.ok(r4.stderr.includes('herodot: pull would fetch 2 files / 2 GiB in total (crossed at prod import)' +
    ' (limit 20 files per stream, 1 GiB per pull) — narrow the path pattern in sources.json, or ask the user to rerun with --allow-large'), r4.stderr);
  assert.ok(r4.calls.every(isDry));
  const r5 = run(p4, ['pull', 'prod', '--stream', 'import', '--allow-large'], { HERODOT_FAKE_RSYNC_FILES: bigFiles });
  assert.strictEqual(r5.status, 0, r5.stderr);
  assert.ok(fs.existsSync(path.join(p4, '.herodot', 'data', 'prod', 'web1', 'import', 'b-import.log')));

  // exactly 20 files next to the "4096 ./" directory line: within the limit, so the directory is not counted
  const twentyFiles = JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ name: 'g' + i + '-import.log', size: 1 })));
  const p11 = mkProject();
  const r11 = run(p11, ['pull', 'prod', '--stream', 'import'], { HERODOT_FAKE_RSYNC_FILES: twentyFiles });
  assert.strictEqual(r11.status, 0, r11.stderr);
  assert.ok(fs.existsSync(path.join(p11, '.herodot', 'data', 'prod', 'web1', 'import', 'g19-import.log')));

  // file limit is per stream, summed across hosts: 2 hosts x 11 files
  const elevenFiles = JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ name: 'api.log.' + i, size: 10 })));
  const p8 = mkProject();
  const r8 = run(p8, ['pull', 'prod', '--stream', 'api'], { HERODOT_FAKE_RSYNC_FILES: elevenFiles });
  assert.strictEqual(r8.status, 1);
  assert.ok(r8.stderr.includes('herodot: pull would fetch 22 files / 220 B for prod api (limit'), r8.stderr);
  assert.ok(r8.calls.every(isDry));

  // dry run without the "total size is" summary -> budget not verified, nothing fetched
  const p9 = mkProject();
  const r9 = run(p9, ['pull', 'prod', '--stream', 'import'], { HERODOT_FAKE_RSYNC_NO_TOTAL: '1' });
  assert.strictEqual(r9.status, 1);
  assert.ok(r9.stderr.startsWith('herodot: cannot read rsync dry-run output — budget not verified — narrow the path pattern') && r9.stderr.includes('ask the user to rerun with --allow-large'), r9.stderr);
  assert.ok(r9.calls.length > 0 && r9.calls.every(isDry));
  assert.deepStrictEqual(fs.readdirSync(path.join(p9, '.herodot', 'data')), []);
  const r9b = run(p9, ['pull', 'prod', '--stream', 'import', '--allow-large'], { HERODOT_FAKE_RSYNC_NO_TOTAL: '1' });
  assert.strictEqual(r9b.status, 0, r9b.stderr);

  // summary total over the limit while the %l lines are small -> refused
  const p10 = mkProject();
  const r10 = run(p10, ['pull', 'prod', '--stream', 'import'], { HERODOT_FAKE_RSYNC_TOTAL: String(2 * 1024 ** 3) });
  assert.strictEqual(r10.status, 1);
  assert.ok(r10.stderr.includes('in total (crossed at prod import)'), r10.stderr);
  assert.ok(r10.calls.every(isDry));
  assert.deepStrictEqual(fs.readdirSync(path.join(p10, '.herodot', 'data')), []);

  // rsync runs in the C locale: a "." thousands separator would turn 2 GiB into "2" bytes
  const p10b = mkProject();
  const r10b = run(p10b, ['pull', 'prod', '--stream', 'import'],
    { HERODOT_FAKE_RSYNC_TOTAL: String(2 * 1024 ** 3), HERODOT_FAKE_RSYNC_LOCALE_DOTS: '1', LC_ALL: 'de_DE.UTF-8' });
  assert.strictEqual(r10b.status, 1);
  assert.ok(r10b.stderr.includes('in total (crossed at prod import)'), r10b.stderr);
  assert.ok(r10b.calls.every(isDry));

  // rotated stream with an older --date is skipped without calling rsync
  const p6 = mkProject();
  const r6 = run(p6, ['pull', 'prod', '--stream', 'api', '--date', '2020-01-01']);
  assert.strictEqual(r6.status, 0, r6.stderr);
  assert.ok(r6.stdout.includes('rotated stream api: only today and yesterday are available'), r6.stdout);
  assert.deepStrictEqual(r6.calls, []);

  // argument errors
  const p7 = mkProject();
  const errorOf = (args) => {
    const result = run(p7, args);
    assert.strictEqual(result.status, 1, args.join(' '));
    assert.deepStrictEqual(result.calls, []);
    return result.stderr;
  };
  assert.ok(errorOf(['pull', 'prod', '--days', '1', '--date', today]).startsWith('herodot: '));
  assert.ok(errorOf(['pull', 'prod', '--days', 'x']).startsWith('herodot: '));
  assert.strictEqual(errorOf(['pull', 'prod', '--days', '32']), 'herodot: --days must be between 0 and 31\n');
  assert.strictEqual(errorOf(['pull', 'prod', '--date', '2026-13-01']), 'herodot: --date needs a real day as YYYY-MM-DD: 2026-13-01\n');
  assert.strictEqual(errorOf(['pull', 'prod', '--date', '13.01.2026']), 'herodot: --date needs a real day as YYYY-MM-DD: 13.01.2026\n');
  assert.ok(errorOf(['show', 'prod']).endsWith(" — pull newer logs: herodot -C '" + p7 + "' pull prod --days 0\n"));
  assert.strictEqual(errorOf(['pull', 'prod', '-C', p7]), 'herodot: -C goes before the command: herodot -C <dir> <command> ...\n');
  assert.ok(errorOf(['pull']).startsWith('herodot: '));
  assert.ok(errorOf(['pull', 'prod', '--bogus']).startsWith('herodot: '));
  assert.ok(errorOf(['pull', 'nope']).startsWith('herodot: no streams for env "nope"'));
  assert.ok(errorOf(['show', 'prod']).startsWith('herodot: no entries since '));
  assert.ok(errorOf(['bogus']).startsWith('herodot: '));

  // list, list --json, help
  const listed = run(p7, ['list', '--json']);
  assert.strictEqual(listed.status, 0, listed.stderr);
  assert.deepStrictEqual(JSON.parse(listed.stdout).map((s) => s.env + ' ' + s.name), ['prod api', 'prod import', 'test api']);
  const plainList = run(p7, ['list']);
  assert.strictEqual(plainList.status, 0, plainList.stderr);
  assert.ok(plainList.stdout.startsWith('project: ' + p7 + '\n'), plainList.stdout);
  assert.ok(plainList.stdout.includes('deploy@web1,web2'), plainList.stdout);
  const help = run(p7, ['--help']);
  assert.strictEqual(help.status, 0);
  assert.ok(help.stdout.startsWith('Usage: herodot'), help.stdout);

  console.log('pull ok');
}

// --- format ---
{
  const { formatSize } = require(path.join(repo, 'lib', 'format.js'));
  assert.strictEqual(formatSize(12), '12 B');
  assert.strictEqual(formatSize(1536), '1.5 KiB');
  assert.strictEqual(formatSize(1024 ** 2), '1 MiB');
  assert.strictEqual(formatSize(3 * 1024 ** 3), '3 GiB');
  console.log('format ok');
}

// --- check ---
{
  const fs = require('fs');
  const { spawnSync } = require('child_process');
  const tmp = process.argv[3] || require('os').tmpdir();
  const { check } = require(path.join(repo, 'lib', 'check.js'));
  const { HerodotError } = require(path.join(repo, 'lib', 'sources.js'));
  const herodot = path.join(repo, 'bin', 'herodot');
  const day = '2026-10-27';

  const project = path.join(tmp, 'check-project');
  fs.mkdirSync(path.join(project, '.herodot'), { recursive: true });
  const stream = (name, format, logPath) => ({ env: 'prod', name, hosts: ['deploy@web1'], path: logPath, format });
  fs.writeFileSync(path.join(project, '.herodot', 'sources.json'), JSON.stringify({ streams: [
    stream('journal', 'datetime', '/srv/log/journal.log'),
    stream('txt', 'text', '/srv/log/run-{date}.log'),
    stream('acc', 'nginx-access', '/srv/log/access.log'),
    stream('err', 'nginx-error', '/srv/log/error.log'),
    stream('quiet', 'datetime', '/srv/log/quiet.log'),
    stream('gone', 'text', '/srv/log/gone.log'),
  ] }));
  const put = (name, file, lines) => {
    const dir = path.join(project, '.herodot', 'data', 'prod', 'web1', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, file), lines.join('\n') + '\n');
  };
  put('journal', 'journal.log', [
    '2026-10-27 10:00:00 ERROR boom',
    '{"exception":"continuation, not an entry"}',
    '2026-10-26 10:00:00 ERROR yesterday',
    '2026-10-27 10:01:00 INFO ok',
  ]);
  put('txt', 'run-2026-10-27.log', ['all fine', '0 failed', '1 failed', 'Errors: 0']);
  put('txt', 'run-2026-10-26.log', ['fatal from another day']);
  put('acc', 'access.log', [
    '1.2.3.4 - - [27/Oct/2026:10:00:00 +0000] "GET / HTTP/1.1" 500 12',
    '1.2.3.4 - - [27/Oct/2026:10:00:01 +0000] "GET /x HTTP/1.1" 404 12',
    '1.2.3.4 - - [27/Oct/2026:10:00:02 +0000] "GET /y HTTP/1.1" 502 12',
    '1.2.3.4 - - [26/Oct/2026:10:00:00 +0000] "GET / HTTP/1.1" 500 12',
  ]);
  put('err', 'error.log', [
    '2026/10/27 10:00:00 [error] 1#1: *1 boom',
    '2026/10/27 10:00:01 [warn] 1#1: *2 careful',
    '2026/10/26 10:00:00 [error] 1#1: *3 yesterday',
  ]);
  put('quiet', 'quiet.log', ['2026-10-27 10:00:00 INFO fine']);

  const result = check(project, 'prod', day, { all: true });
  const byName = Object.fromEntries(result.rows.map((row) => [row.name, row]));
  assert.deepStrictEqual(result.rows.map((row) => row.name), ['acc', 'journal', 'txt', 'err', 'quiet', 'gone']);
  assert.deepStrictEqual([byName.journal.lines, byName.journal.suspicious], [2, 1]);
  assert.deepStrictEqual([byName.txt.lines, byName.txt.suspicious], [4, 1]);
  assert.deepStrictEqual([byName.acc.lines, byName.acc.suspicious], [3, 2]);
  assert.deepStrictEqual([byName.err.lines, byName.err.suspicious], [2, 1]);
  assert.deepStrictEqual([byName.quiet.lines, byName.quiet.suspicious], [1, 0]);
  assert.deepStrictEqual([byName.gone.lines, byName.gone.suspicious], [0, 0]);
  assert.ok(result.summary.startsWith('4 with suspicious, 1 without, 1 with no lines from ' + day), result.summary);

  const checkDir = path.join(project, '.herodot', 'data', 'prod', 'check_' + day);
  assert.strictEqual(result.checkDir, checkDir);
  assert.deepStrictEqual(fs.readdirSync(checkDir).sort(), ['acc.log', 'err.log', 'journal.log', 'txt.log']);
  assert.strictEqual(fs.readFileSync(path.join(checkDir, 'journal.log'), 'utf8'),
    'web1/journal/journal.log:1:2026-10-27 10:00:00 ERROR boom\n');
  assert.strictEqual(fs.readFileSync(path.join(checkDir, 'txt.log'), 'utf8'),
    'web1/txt/run-2026-10-27.log:3:1 failed\n');
  assert.strictEqual(fs.readFileSync(path.join(checkDir, 'acc.log'), 'utf8').split('\n').length, 3);
  assert.ok(fs.readFileSync(path.join(checkDir, 'err.log'), 'utf8').startsWith('web1/err/error.log:1:2026/10/27 10:00:00 [error]'));

  // rerun removes stale result files
  fs.writeFileSync(path.join(checkDir, 'stale.log'), 'old\n');
  check(project, 'prod', day, {});
  assert.ok(!fs.existsSync(path.join(checkDir, 'stale.log')));

  // no files from that day: error, no leftover directory
  assert.throws(() => check(project, 'prod', '2026-01-01', {}),
    (e) => e instanceof HerodotError && e.message === 'no files from 2026-01-01 in .herodot/data/prod — run: herodot pull prod --date 2026-01-01');
  // the hint repeats -C (quoted) when the CLI got it, and uses --days 0 for today
  const { isoDay } = require(path.join(repo, 'lib', 'dates.js'));
  assert.throws(() => check(project, 'prod', isoDay(new Date()), { command: "herodot -C '/a b/it'\\''s'" }),
    (e) => e instanceof HerodotError && e.message.endsWith(" — run: herodot -C '/a b/it'\\''s' pull prod --days 0"), 'today hint');
  assert.ok(!fs.existsSync(path.join(project, '.herodot', 'data', 'prod', 'check_2026-01-01')));

  // a symlink in data/ stops the command
  const linked = path.join(tmp, 'check-linked');
  fs.mkdirSync(path.join(linked, '.herodot', 'data'), { recursive: true });
  fs.copyFileSync(path.join(project, '.herodot', 'sources.json'), path.join(linked, '.herodot', 'sources.json'));
  fs.symlinkSync(tmp, path.join(linked, '.herodot', 'data', 'prod'));
  assert.throws(() => check(linked, 'prod', day, {}), (e) => e instanceof HerodotError && e.message.startsWith('symlink in .herodot'));

  // a result path hard-linked to a file elsewhere stops the command, the file stays unchanged
  const checkVictim = path.join(tmp, 'check-victim.txt');
  fs.writeFileSync(checkVictim, 'keep\n');
  fs.rmSync(path.join(checkDir, 'journal.log'));
  fs.linkSync(checkVictim, path.join(checkDir, 'journal.log'));
  assert.throws(() => check(project, 'prod', day, {}), (e) => e instanceof HerodotError && e.message.startsWith('hard link in .herodot'));
  assert.strictEqual(fs.readFileSync(checkVictim, 'utf8'), 'keep\n');
  fs.rmSync(path.join(checkDir, 'journal.log'));

  // in a git repo where data/ is not ignored, check writes nothing
  const unignored = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'check-unignored-')));
  fs.cpSync(path.join(project, '.herodot'), path.join(unignored, '.herodot'), { recursive: true });
  fs.rmSync(path.join(unignored, '.herodot', 'data', 'prod', 'check_' + day), { recursive: true, force: true });
  fs.writeFileSync(path.join(unignored, '.herodot', '.gitignore'), 'data/\n!data/\n');
  require('child_process').execFileSync('git', ['init', '-q'], { cwd: unignored });
  assert.throws(() => check(unignored, 'prod', day, {}),
    (e) => e instanceof HerodotError && e.message === '.herodot/data is not ignored by git — check .herodot/.gitignore');
  assert.ok(!fs.existsSync(path.join(unignored, '.herodot', 'data', 'prod', 'check_' + day)));

  // CLI: table, summary, --all, errors
  const cli = (args) => spawnSync(process.execPath, [herodot, '-C', project, ...args], { encoding: 'utf8' });
  const plain = cli(['check', 'prod', day]);
  assert.strictEqual(plain.status, 0, plain.stderr);
  assert.strictEqual(plain.stdout, [
    'acc            3 lines       2 suspicious',
    'journal        2 lines       1 suspicious',
    'txt            4 lines       1 suspicious',
    'err            2 lines       1 suspicious',
    '',
    '4 with suspicious, 1 without, 1 with no lines from ' + day,
    'suspicious lines: .herodot/data/prod/check_' + day + '/',
    'full list: herodot check prod ' + day + ' --all',
    '',
  ].join('\n'));
  const full = cli(['check', 'prod', day, '--all']);
  assert.ok(full.stdout.includes('quiet          1 lines       -\n'), full.stdout);
  assert.ok(full.stdout.includes('gone        none\n'), full.stdout);
  assert.ok(!full.stdout.includes('full list:'), full.stdout);
  const badDay = cli(['check', 'prod', '27.10.2026']);
  assert.strictEqual(badDay.status, 1);
  assert.strictEqual(badDay.stderr, 'herodot: date must be YYYY-MM-DD: 27.10.2026\n');
  assert.strictEqual(cli(['check', 'prod', '2026-13-01']).status, 1);
  assert.ok(cli(['check']).stderr.startsWith('herodot: '));
  assert.ok(cli(['check', 'prod', day, 'extra']).stderr.startsWith('herodot: unexpected argument'));
  assert.ok(cli(['check', 'prod', '--bogus']).stderr.startsWith('herodot: unknown option'));
  assert.ok(cli(['check', 'nope']).stderr.startsWith('herodot: no streams for env "nope"'));
  assert.strictEqual(cli(['check', 'prod', '2026-01-01']).stderr,
    "herodot: no files from 2026-01-01 in .herodot/data/prod — run: herodot -C '" + project + "' pull prod --date 2026-01-01\n");

  console.log('check ok');
}

// --- scan ---
{
  const fs = require('fs');
  const tmp = process.argv[3] || require('os').tmpdir();
  const { findProjects, localDays } = require(path.join(repo, 'lib', 'scan.js'));
  const { streamDir } = require(path.join(repo, 'lib', 'layout.js'));

  const root = fs.mkdtempSync(path.join(tmp, 'scan-'));
  const workspace = path.join(root, 'ws');
  const makeProject = (dir) => {
    fs.mkdirSync(path.join(dir, '.herodot'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'), '{"streams":[]}');
    return dir;
  };
  makeProject(workspace);
  makeProject(path.join(workspace, 'a'));
  makeProject(path.join(workspace, 'deep', 'x'));
  makeProject(path.join(workspace, 'deep', 'x', 'y'));
  makeProject(path.join(workspace, '.hidden', 'c'));
  makeProject(path.join(workspace, 'node_modules', 'd'));
  makeProject(path.join(workspace, 'excluded', 'e'));
  makeProject(path.join(workspace, 'a', '.herodot', 'data', 'z'));
  makeProject(path.join(root, 'outside'));
  fs.symlinkSync(path.join(root, 'outside'), path.join(workspace, 'link'));

  const found = findProjects([workspace, workspace, path.join(workspace, 'a')], { maxDepth: 2, excludeDirs: ['excluded'] });
  assert.deepStrictEqual(found, [workspace, path.join(workspace, 'a'), path.join(workspace, 'deep', 'x')]);
  assert.deepStrictEqual(findProjects([path.join(root, 'missing')], { maxDepth: 5, excludeDirs: [] }), []);

  // dated stream: days from file names of all hosts, newest first; directories, symlinks and other files skipped
  const project = path.join(workspace, 'a');
  const dated = { env: 'prod', name: 'import', hosts: ['deploy@web1', 'web2'], path: '/srv/app/logs/{date}-import.log', format: 'text', dated: true };
  const web1 = streamDir(project, 'prod', 'deploy@web1', 'import');
  const web2 = streamDir(project, 'prod', 'web2', 'import');
  fs.mkdirSync(web1, { recursive: true });
  fs.mkdirSync(web2, { recursive: true });
  fs.writeFileSync(path.join(web1, '2026-11-24-import.log'), 'a\n');
  fs.writeFileSync(path.join(web1, '2026-11-25-import.log'), 'bb\n');
  fs.writeFileSync(path.join(web1, 'notes.txt'), 'x\n');
  fs.mkdirSync(path.join(web1, '2026-11-23-import.log'));
  fs.symlinkSync(path.join(web1, 'notes.txt'), path.join(web1, '2026-11-22-import.log'));
  fs.writeFileSync(path.join(web2, '2026-11-25-import.log'), 'cccc\n');

  const days = localDays(project, dated);
  assert.deepStrictEqual(days.map((day) => day.day), ['2026-11-25', '2026-11-24']);
  assert.deepStrictEqual(days[0].files.map((file) => [file.host, file.path, file.size]), [
    ['deploy@web1', path.join(web1, '2026-11-25-import.log'), 3],
    ['web2', path.join(web2, '2026-11-25-import.log'), 5],
  ]);
  assert.strictEqual(typeof days[0].files[0].mtimeMs, 'number');

  // rotated stream: days are the days of the last write; ".1" is marked rotated, other rotations are ignored
  const rotated = { env: 'prod', name: 'api', hosts: ['web1'], path: '/var/www/app/shared/log/api.log', format: 'text', dated: false };
  const apiDir = streamDir(project, 'prod', 'web1', 'api');
  fs.mkdirSync(apiDir, { recursive: true });
  const writeAt = (name, content, mtime) => {
    fs.writeFileSync(path.join(apiDir, name), content);
    fs.utimesSync(path.join(apiDir, name), mtime, mtime);
  };
  writeAt('api.log.1', 'old\n', new Date(2026, 10, 24, 23, 59));
  writeAt('api.log.2.gz', 'older\n', new Date(2026, 10, 23, 23, 59));
  assert.deepStrictEqual(localDays(project, rotated).map((day) => day.day), ['2026-11-24']);
  writeAt('api.log', 'new\n', new Date(2026, 10, 25, 9, 0));
  assert.deepStrictEqual(localDays(project, rotated).map((day) => [day.day, day.files.map((file) => [path.basename(file.path), file.rotated])]),
    [['2026-11-25', [['api.log', false]]], ['2026-11-24', [['api.log.1', true]]]]);

  // wildcard in the file name; stream never pulled
  const wildcard = { ...rotated, name: 'workers', path: '/var/log/app/worker-*.log' };
  const workersDir = streamDir(project, 'prod', 'web1', 'workers');
  fs.mkdirSync(workersDir, { recursive: true });
  fs.writeFileSync(path.join(workersDir, 'worker-1.log'), '1\n');
  fs.writeFileSync(path.join(workersDir, 'worker-2.log'), '2\n');
  assert.deepStrictEqual(localDays(project, wildcard)[0].files.map((file) => path.basename(file.path)), ['worker-1.log', 'worker-2.log']);
  assert.deepStrictEqual(localDays(project, { ...rotated, name: 'never' }), []);

  // a file removed between readdir and stat is skipped, the rest of the stream still lists
  const originalStat = fs.statSync;
  fs.statSync = (file, ...rest) => {
    if (path.basename(file) === '2026-11-24-import.log') {
      throw Object.assign(new Error('ENOENT: vanished'), { code: 'ENOENT' });
    }
    return originalStat(file, ...rest);
  };
  try {
    assert.deepStrictEqual(localDays(project, dated).map((day) => day.day), ['2026-11-25']);
  } finally {
    fs.statSync = originalStat;
  }

  console.log('scan ok');
}

// --- show ---
(async () => {
  const fs = require('fs');
  const os = require('os');
  const { spawn, spawnSync } = require('child_process');
  const tmp = process.argv[3] || os.tmpdir();
  const { show } = require(path.join(repo, 'lib', 'show.js'));
  const { HerodotError } = require(path.join(repo, 'lib', 'sources.js'));

  const project = fs.mkdtempSync(path.join(tmp, 'show-'));
  fs.mkdirSync(path.join(project, '.herodot'), { recursive: true });
  const streamDef = (name, format) => ({ env: 'prod', name, hosts: ['deploy@web1'], path: '/var/log/' + name + '.log', format });
  fs.writeFileSync(path.join(project, '.herodot', 'sources.json'), JSON.stringify({ streams: [
    streamDef('journal', 'datetime'), streamDef('app-txt', 'text'), streamDef('app-old', 'datetime'),
  ] }));
  const envDir = path.join(project, '.herodot', 'data', 'prod');
  const data = path.join(envDir, 'web1');
  for (const name of ['journal', 'app-txt', 'app-old']) {
    fs.mkdirSync(path.join(data, name), { recursive: true });
  }
  fs.writeFileSync(path.join(data, 'journal', 'j.log'), '2026-11-25 10:00:00 one\n');
  fs.writeFileSync(path.join(data, 'app-txt', 't.log'), 'plain line\n');
  fs.writeFileSync(path.join(data, 'app-old', 'o.log'), 'old\n');
  const old = new Date(2026, 10, 20, 8, 0, 0);
  fs.utimesSync(path.join(data, 'app-old', 'o.log'), old, old);
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const fresh = new Date(2026, 10, 25, 11, 30, 0);
  fs.utimesSync(path.join(data, 'journal', 'j.log'), fresh, fresh);
  fs.utimesSync(path.join(data, 'app-txt', 't.log'), fresh, fresh);

  // lnav's HOME is created under $HOME/.cache/herodot: point $HOME at a test dir
  const savedHome = process.env.HOME;
  const testHome = fs.mkdtempSync(path.join(tmp, 'home-'));
  process.env.HOME = testHome;
  const baseEnv = process.env;
  const fakeEnv = { ...baseEnv, PATH: path.join(repo, 'tests', 'fake-bin') + path.delimiter + baseEnv.PATH };
  const noLnavEnv = { ...baseEnv, PATH: '/nonexistent' };
  const result = await show(project, 'prod', { since: '1h', until: '2026-11-25 11:45' }, now, { processEnv: fakeEnv });
  assert.strictEqual(result.output, path.join(envDir, 'show.log'));
  const lines = fs.readFileSync(result.output, 'utf8').split('\n');
  assert.strictEqual(lines[0], '# herodot show prod --since "2026-11-25 11:00:00" --until "2026-11-25 11:45:00"');
  const called = JSON.parse(lines[1]);
  assert.deepStrictEqual(called.args, ['-n', '-I', path.join(repo, 'lnav'),
    '-c', ':hide-lines-before 2026-11-25 11:00:00', '-c', ':hide-lines-after 2026-11-25 11:45:00',
    '-c', ':write-view-to -', path.join(data, 'journal', 'j.log')]);
  // lnav HOME: fresh and empty on every run, under ~/.cache/herodot, without XDG dirs, removed afterwards
  assert.ok(called.home.startsWith(path.join(testHome, '.cache', 'herodot', 'herodot-lnav-')), called.home);
  assert.strictEqual(fs.statSync(path.join(testHome, '.cache', 'herodot')).mode & 0o777, 0o700);
  assert.deepStrictEqual(called.homeEntries, []);
  assert.ok(!fs.existsSync(called.home));
  const again = await show(project, 'prod', { since: '1h', stream: 'journal' }, now, { processEnv: fakeEnv });
  const calledAgain = JSON.parse(fs.readFileSync(again.output, 'utf8').split('\n')[1]);
  assert.notStrictEqual(calledAgain.home, called.home);
  assert.ok(!fs.existsSync(calledAgain.home));
  const withXdg = await show(project, 'prod', { since: '1h', stream: 'journal' }, now,
    { processEnv: { ...fakeEnv, XDG_CONFIG_HOME: tmp, XDG_DATA_HOME: tmp } });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(withXdg.output, 'utf8').split('\n')[1]).xdg, [null, null]);
  // ~/.cache not writable -> $TMPDIR
  const homeIsFile = path.join(tmp, 'home-is-a-file');
  fs.writeFileSync(homeIsFile, '');
  process.env.HOME = homeIsFile;
  const fallback = await show(project, 'prod', { since: '1h', stream: 'journal' }, now, { processEnv: fakeEnv });
  process.env.HOME = testHome;
  assert.ok(JSON.parse(fs.readFileSync(fallback.output, 'utf8').split('\n')[1]).home.startsWith(path.join(os.tmpdir(), 'herodot-lnav-')));
  assert.strictEqual(lines[2], '2026-11-25 10:00:00 one');
  assert.strictEqual(lines[3], '== prod/web1/app-txt/t.log');
  assert.strictEqual(lines[4], 'plain line');
  assert.strictEqual(result.lines, 4);

  // --stream with *: name gets "all", no --until, a text-only selection does not spawn lnav
  const textOnly = await show(project, 'prod', { since: '1h', stream: 'app-*' }, now, { processEnv: noLnavEnv });
  assert.strictEqual(path.basename(textOnly.output), 'show_app-all.log');
  assert.strictEqual(fs.readFileSync(textOnly.output, 'utf8'),
    '# herodot show prod --stream app-* --since "2026-11-25 11:00:00"\n== prod/web1/app-txt/t.log\nplain line\n');

  // lnav missing
  await assert.rejects(() => show(project, 'prod', { since: '1h', stream: 'journal' }, now, { processEnv: noLnavEnv }),
    (e) => e instanceof HerodotError && e.message === 'lnav not found — install lnav to use show');

  // nothing newer than since
  await assert.rejects(() => show(project, 'prod', { since: '1m' }, new Date(2026, 10, 26), { processEnv: fakeEnv }),
    (e) => e instanceof HerodotError && e.message ===
      'no entries since 2026-11-25 23:59:00 in the local copy (newest file: 2026-11-25 11:30:00) — pull newer logs: herodot pull prod --days 0');

  // a symlink in data/ stops the command
  const linked = fs.mkdtempSync(path.join(tmp, 'show-linked-'));
  fs.mkdirSync(path.join(linked, '.herodot', 'data', 'prod', 'web1', 'journal'), { recursive: true });
  fs.copyFileSync(path.join(project, '.herodot', 'sources.json'), path.join(linked, '.herodot', 'sources.json'));
  fs.writeFileSync(path.join(linked, '.herodot', 'data', 'prod', 'web1', 'journal', 'j.log'), 'x\n');
  fs.symlinkSync(tmp, path.join(linked, '.herodot', 'data', 'prod', 'link'));
  await assert.rejects(() => show(linked, 'prod', { since: '1d' }, new Date(), { processEnv: fakeEnv }),
    (e) => e instanceof HerodotError && e.message.startsWith('symlink in .herodot'));

  // an output path hard-linked to a file elsewhere stops the command, the file stays unchanged
  const showVictim = path.join(tmp, 'show-victim.txt');
  fs.writeFileSync(showVictim, 'keep\n');
  fs.rmSync(path.join(envDir, 'show.log'));
  fs.linkSync(showVictim, path.join(envDir, 'show.log'));
  await assert.rejects(() => show(project, 'prod', { since: '1h' }, now, { processEnv: fakeEnv }),
    (e) => e instanceof HerodotError && e.message.startsWith('hard link in .herodot'));
  assert.strictEqual(fs.readFileSync(showVictim, 'utf8'), 'keep\n');
  fs.rmSync(path.join(envDir, 'show.log'));

  // in a git repo where data/ is not ignored, show writes nothing
  const unignored = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'show-unignored-')));
  fs.cpSync(path.join(project, '.herodot'), path.join(unignored, '.herodot'), { recursive: true });
  fs.rmSync(path.join(unignored, '.herodot', 'data', 'prod', 'show_app-all.log'), { force: true });
  fs.writeFileSync(path.join(unignored, '.herodot', '.gitignore'), 'data/\n!data/\n');
  spawnSync('git', ['init', '-q'], { cwd: unignored });
  await assert.rejects(() => show(unignored, 'prod', { since: '30d', stream: 'app-*' }, now, { processEnv: noLnavEnv }),
    (e) => e instanceof HerodotError && e.message === '.herodot/data is not ignored by git — check .herodot/.gitignore');
  assert.ok(!fs.existsSync(path.join(unignored, '.herodot', 'data', 'prod', 'show_app-all.log')));

  // CLI
  const herodot = path.join(repo, 'bin', 'herodot');
  const cli = (args) => spawnSync(process.execPath, [herodot, '-C', project, ...args], { encoding: 'utf8', env: fakeEnv });
  const run = cli(['show', 'prod', '--since', '2026-11-25 11:00', '--stream', 'app-txt']);
  assert.strictEqual(run.status, 0, run.stderr);
  assert.strictEqual(run.stdout, 'saved: ' + path.join(envDir, 'show_app-txt.log') + ' (2 lines)\n');
  assert.ok(cli(['show']).stderr.startsWith('herodot: show needs an environment'));
  assert.ok(cli(['show', 'prod', '--bogus']).stderr.startsWith('herodot: unknown option'));

  // interrupted show: lnav is stopped and its HOME removed before the CLI exits
  const homeFile = path.join(tmp, 'lnav-home.txt');
  const slowShow = spawn(process.execPath, [herodot, '-C', project, 'show', 'prod', '--since', '30d', '--stream', 'journal'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...fakeEnv, HERODOT_FAKE_LNAV_SLEEP_MS: '3000', HERODOT_FAKE_LNAV_HOME_FILE: homeFile },
  });
  let slowStderr = '';
  slowShow.stderr.on('data', (chunk) => { slowStderr += chunk; });
  const slowExit = new Promise((resolve) => slowShow.on('close', resolve));
  while (!fs.existsSync(homeFile) || fs.readFileSync(homeFile, 'utf8') === '') {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  slowShow.kill('SIGTERM');
  assert.strictEqual(await slowExit, 143);
  assert.strictEqual(slowStderr, 'herodot: interrupted\n');
  assert.ok(!fs.existsSync(fs.readFileSync(homeFile, 'utf8')));

  process.env.HOME = savedHome;
  console.log('show ok');
})().then(pullInterruptTest).then(() => console.log('UNIT OK'), (error) => { console.error(error); process.exit(1); });

// --- pull interrupted: SIGTERM/SIGINT stop the running rsync before the CLI exits ---
async function pullInterruptTest() {
  const fs = require('fs');
  const os = require('os');
  const { spawn } = require('child_process');
  const { isoDay } = require(path.join(repo, 'lib', 'dates.js'));
  const tmp = process.argv[3] || os.tmpdir();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fakeBin = path.join(repo, 'tests', 'fake-bin');

  const interruptedPull = async (signal, extraEnv = {}) => {
    const project = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'interrupt-')));
    fs.mkdirSync(path.join(project, '.herodot'));
    fs.writeFileSync(path.join(project, '.herodot', 'sources.json'), JSON.stringify({ streams: [
      { env: 'prod', name: 'import', hosts: ['web1'], path: '/srv/app/logs/{date}-import.log', format: 'datetime' },
    ] }));
    const pidFile = path.join(project, 'rsync.pid');
    const child = spawn(process.execPath, [path.join(repo, 'bin', 'herodot'), '-C', project, 'pull', 'prod', '--date', isoDay(new Date())], {
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, PATH: fakeBin + path.delimiter + process.env.PATH, HERODOT_FAKE_RSYNC_SLEEP_MS: '3000', HERODOT_FAKE_RSYNC_PID_FILE: pidFile, ...extraEnv },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const exited = new Promise((resolve) => child.on('close', resolve));

    while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, 'utf8') === '') {
      await sleep(20);
    }
    const rsyncPid = Number(fs.readFileSync(pidFile, 'utf8'));
    child.kill(signal);
    const code = await exited;

    assert.strictEqual(stderr, 'herodot: interrupted\n');
    assert.throws(() => process.kill(rsyncPid, 0), { code: 'ESRCH' });
    await sleep(300);
    const data = path.join(project, '.herodot', 'data');
    assert.deepStrictEqual(fs.readdirSync(data, { recursive: true }).filter((name) => fs.statSync(path.join(data, name)).isFile()), []);
    return code;
  };

  assert.strictEqual(await interruptedPull('SIGTERM'), 143);
  assert.strictEqual(await interruptedPull('SIGINT'), 130);

  // an rsync that ignores SIGTERM is killed after the grace period, well before its own end
  const { KILL_GRACE_MS } = require(path.join(repo, 'lib', 'interrupt.js'));
  // monotonic clock: on macOS it stops while the machine sleeps, Date.now() does not
  const elapsedMs = (since) => Number(process.hrtime.bigint() - since) / 1e6;
  const started = process.hrtime.bigint();
  assert.strictEqual(await interruptedPull('SIGTERM', { HERODOT_FAKE_RSYNC_SLEEP_MS: '20000', HERODOT_FAKE_RSYNC_IGNORE_TERM: '1' }), 143);
  const took = elapsedMs(started);
  assert.ok(took >= KILL_GRACE_MS && took < KILL_GRACE_MS + 5000, String(took));

  // ... also when a grandchild (rsync's receiver, ssh) still holds rsync's pipes open
  const grandchildPidFile = path.join(tmp, 'grandchild.pid');
  const startedWithGrandchild = process.hrtime.bigint();
  assert.strictEqual(await interruptedPull('SIGTERM', {
    HERODOT_FAKE_RSYNC_SLEEP_MS: '20000', HERODOT_FAKE_RSYNC_IGNORE_TERM: '1', HERODOT_FAKE_RSYNC_GRANDCHILD_PID_FILE: grandchildPidFile,
  }), 143);
  const tookWithGrandchild = elapsedMs(startedWithGrandchild);
  try {
    process.kill(Number(fs.readFileSync(grandchildPidFile, 'utf8')), 'SIGKILL');
  } catch (error) {
    assert.strictEqual(error.code, 'ESRCH'); // already gone after its 30 s
  }
  assert.ok(tookWithGrandchild < KILL_GRACE_MS + 1500, String(tookWithGrandchild));
  console.log('pull interrupt ok');
}
