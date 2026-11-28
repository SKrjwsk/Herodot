'use strict';
// Smoke test of the VS Code extension with a stubbed `vscode` module. Usage: node smoke.test.js <REPO> <tmp>
const Module = require('module');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const repo = process.argv[2] || path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(process.argv[3] || require('os').tmpdir(), 'smoke-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- vscode stub ---
const registered = {};
const executed = [];
const errors = [];
const treeViews = {};
const watchers = [];
const warnings = [];
const infos = [];
const progressTokens = [];
let warningAnswer;
let settings = { maxDepth: 5, excludeDirs: [] };
class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return { dispose() {} };
    };
  }
  fire(value) {
    this.listeners.forEach((listener) => listener(value));
  }
  dispose() {}
}
class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}
const event = () => () => ({ dispose() {} });
const vscodeStub = {
  EventEmitter,
  TreeItem,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class { constructor(id) { this.id = id; } },
  Uri: { file: (fsPath) => ({ fsPath }) },
  window: {
    createTreeView: (id, options) => {
      treeViews[id] = options.treeDataProvider;
      return { dispose() {} };
    },
    showErrorMessage: (message) => errors.push(message),
    showWarningMessage: async (message, options, ...actions) => {
      warnings.push({ message, options, actions });
      return warningAnswer;
    },
    showInformationMessage: (message) => infos.push(message),
    withProgress: (options, task) => {
      const token = {
        isCancellationRequested: false,
        listeners: [],
        onCancellationRequested: (listener) => {
          token.listeners.push(listener);
          return { dispose() {} };
        },
        cancel: () => {
          token.isCancellationRequested = true;
          token.listeners.forEach((listener) => listener());
        },
      };
      progressTokens.push(token);
      return task({ report() {} }, token);
    },
  },
  ProgressLocation: { Notification: 15 },
  commands: {
    registerCommand: (id, handler) => {
      registered[id] = handler;
      return { dispose() {} };
    },
    executeCommand: async (...args) => executed.push(args),
  },
  workspace: {
    isTrusted: true,
    workspaceFolders: [{ uri: { fsPath: path.join(tmp, 'ws') } }],
    getConfiguration: () => ({ get: (key) => settings[key] }),
    createFileSystemWatcher: (glob) => {
      const watcher = { glob, handlers: {}, dispose() {} };
      for (const name of ['onDidCreate', 'onDidChange', 'onDidDelete']) {
        watcher[name] = (handler) => {
          watcher.handlers[name] = handler;
          return { dispose() {} };
        };
      }
      watchers.push(watcher);
      return watcher;
    },
    onDidChangeWorkspaceFolders: event(),
    onDidChangeConfiguration: event(),
  },
};
const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  return request === 'vscode' ? vscodeStub : originalLoad.call(this, request, ...rest);
};

// --- fixtures: two projects (one broken), dated stream on two hosts, rotated stream with ".1" ---
const workspace = path.join(tmp, 'ws');
const shop = path.join(workspace, 'shop');
const broken = path.join(workspace, 'broken');
const writeSources = (dir, content) => {
  fs.mkdirSync(path.join(dir, '.herodot'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.herodot', 'sources.json'), content);
};
writeSources(shop, JSON.stringify({ streams: [
  { env: 'prod', name: 'import', hosts: ['deploy@web1', 'web2'], path: '/srv/shop/logs/{date}-import.log', format: 'datetime', description: 'nightly import' },
  { env: 'prod', name: 'api', hosts: ['web1'], path: '/srv/shop/shared/log/api.log', format: 'text' },
  { env: 'test', name: 'api', hosts: ['test1'], path: '/srv/shop/shared/log/api.log', format: 'text', description: 'staging api' },
] }));
writeSources(broken, '{"streams": [ {"env": "prod"');

const now = new Date(2026, 10, 25, 15, 0);
const todayAt = (hour, minute) => new Date(2026, 10, 25, hour, minute);
const writeLog = (dir, name, bytes, mtime) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, Buffer.alloc(bytes, 'x'));
  fs.utimesSync(file, mtime, mtime);
  return file;
};
const data = (...parts) => path.join(shop, '.herodot', 'data', ...parts);
const web1Today = writeLog(data('prod', 'web1', 'import'), '2026-11-25-import.log', 1536, todayAt(9, 5));
writeLog(data('prod', 'web2', 'import'), '2026-11-25-import.log', 2048, todayAt(9, 7));
const web1Old = writeLog(data('prod', 'web1', 'import'), '2026-11-23-import.log', 300, new Date(2026, 10, 23, 22, 40));
const apiToday = writeLog(data('prod', 'web1', 'api'), 'api.log', 5 * 1024 * 1024, todayAt(14, 30));
writeLog(data('prod', 'web1', 'api'), 'api.log.1', 12, todayAt(0, 4));

(async () => {
  // package.json contributes the container, view, commands and settings the code uses
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
  assert.strictEqual(manifest.contributes.viewsContainers.activitybar[0].id, 'herodot');
  assert.strictEqual(manifest.contributes.viewsContainers.activitybar[0].icon, 'media/icon.svg');
  assert.deepStrictEqual(manifest.contributes.views.herodot, [{ id: 'herodotStreams', name: 'Log streams' }]);
  assert.deepStrictEqual(manifest.contributes.commands.map((command) => command.command),
    ['herodot.refresh', 'herodot.pull', 'herodot.deleteLocal', 'herodot.openFile']);
  const inline = manifest.contributes.menus['view/item/context'];
  assert.deepStrictEqual(inline.map((entry) => [entry.command, entry.when, entry.group]), [
    ['herodot.pull', 'view == herodotStreams && viewItem =~ /^herodot(Project|Env|Stream)$/ && isWorkspaceTrusted', 'inline'],
    ['herodot.deleteLocal', 'view == herodotStreams && viewItem =~ /^herodot(Day|HostFile)$/', 'inline'],
    ['herodot.pull', 'view == herodotStreams && viewItem =~ /^herodot(Project|Env|Stream)$/ && isWorkspaceTrusted', '1_herodot'],
    ['herodot.deleteLocal', 'view == herodotStreams && viewItem =~ /^herodot(Day|HostFile)$/', '1_herodot'],
  ]);
  assert.ok(manifest.contributes.viewsWelcome.some((entry) => entry.when === 'workbenchState == empty'));
  assert.ok(manifest.contributes.viewsWelcome.some((entry) => entry.when === 'workbenchState != empty'));
  assert.strictEqual(manifest.publisher, 'skrjwsk');
  assert.strictEqual(manifest.contributes.commands.find((command) => command.command === 'herodot.deleteLocal').icon, '$(trash)');
  assert.ok(manifest.contributes.menus.commandPalette.some((entry) => entry.command === 'herodot.deleteLocal' && entry.when === 'false'));
  assert.strictEqual(manifest.contributes.configuration.properties['herodot.nodePath'].default, 'node');
  assert.strictEqual(manifest.contributes.configuration.properties['herodot.pullTimeoutSeconds'].default, 300);
  assert.strictEqual(manifest.version, '0.1.5');
  assert.strictEqual(manifest.contributes.configuration.properties['herodot.maxDepth'].default, 5);
  assert.deepStrictEqual(manifest.contributes.configuration.properties['herodot.excludeDirs'].default, ['vendor', 'var', 'dist', 'build', 'target', 'coverage']);
  // a workspace file must not choose the program that Pull runs
  assert.strictEqual(manifest.contributes.configuration.properties['herodot.nodePath'].scope, 'machine');
  const { description: untrustedDescription, ...untrusted } = manifest.capabilities.untrustedWorkspaces;
  assert.deepStrictEqual(untrusted, { supported: 'limited', restrictedConfigurations: ['herodot.nodePath'] });
  assert.ok(untrustedDescription.includes('Pull is disabled'), untrustedDescription);
  assert.ok(Object.entries(manifest.contributes.configuration.properties).every(([key, value]) => key === 'herodot.nodePath' || value.scope === undefined));
  assert.ok(fs.readFileSync(path.join(repo, 'media', 'icon.svg'), 'utf8').includes('stroke="currentColor"'));
  console.log('manifest ok');

  // activation registers the view, commands and a watcher, everything disposable through the context
  const context = { subscriptions: [], extensionPath: repo };
  require(path.join(repo, 'extension.js')).activate(context);
  assert.ok(treeViews.herodotStreams, 'tree view registered');
  assert.ok(registered['herodot.refresh'] && registered['herodot.openFile'] && registered['herodot.pull'] && registered['herodot.deleteLocal']);
  assert.deepStrictEqual(watchers.map((watcher) => watcher.glob), ['**/.herodot/**']);
  assert.ok(context.subscriptions.length >= 4);

  // tree with a fixed clock
  const { HerodotTree } = require(path.join(repo, 'herodot-tree.js'));
  const { HerodotModel } = require(path.join(repo, 'herodot-model.js'));
  const model = new HerodotModel();
  const tree = new HerodotTree(model, { subscriptions: [] }, { now: () => now });
  const item = (element) => tree.getTreeItem(element);

  const projects = tree.getChildren();
  assert.deepStrictEqual(projects.map((element) => item(element).label), ['broken', 'shop']);
  const brokenItem = item(projects[0]);
  assert.strictEqual(brokenItem.contextValue, 'herodotProjectInvalid');
  assert.strictEqual(brokenItem.description, 'invalid sources.json');
  assert.ok(brokenItem.tooltip.startsWith('sources.json: invalid JSON'), brokenItem.tooltip);
  assert.deepStrictEqual(tree.getChildren(projects[0]), []);
  assert.strictEqual(item(projects[1]).contextValue, 'herodotProject');
  console.log('projects ok (broken sources.json shown, others work)');

  const envs = tree.getChildren(projects[1]);
  assert.deepStrictEqual(envs.map((element) => [item(element).label, item(element).contextValue]), [['prod', 'herodotEnv'], ['test', 'herodotEnv']]);

  const prodStreams = tree.getChildren(envs[0]);
  assert.deepStrictEqual(prodStreams.map((element) => [item(element).label, item(element).contextValue]), [['import', 'herodotStream'], ['api', 'herodotStream']]);
  assert.strictEqual(item(prodStreams[0]).description, 'today · updated 09:07 · 3.5 KiB');
  assert.ok(item(prodStreams[0]).tooltip.startsWith('nightly import\n'), item(prodStreams[0]).tooltip);
  const testStreams = tree.getChildren(envs[1]);
  assert.strictEqual(item(testStreams[0]).description, 'not pulled');
  assert.ok(item(testStreams[0]).tooltip.includes('staging api\n'), item(testStreams[0]).tooltip);
  assert.ok(item(testStreams[0]).tooltip.startsWith('Not pulled yet'), item(testStreams[0]).tooltip);
  assert.strictEqual(item(testStreams[0]).collapsibleState, vscodeStub.TreeItemCollapsibleState.None);

  // dated stream: days from both hosts merged, newest first; a day on two hosts expands to host files
  const importDays = tree.getChildren(prodStreams[0]);
  assert.deepStrictEqual(importDays.map((element) => item(element).label), ['2026-11-25', '2026-11-23']);
  const mergedDay = item(importDays[0]);
  assert.strictEqual(mergedDay.contextValue, 'herodotDay');
  assert.strictEqual(mergedDay.description, 'updated 09:07 · 3.5 KiB');
  assert.strictEqual(mergedDay.collapsibleState, vscodeStub.TreeItemCollapsibleState.Collapsed);
  assert.strictEqual(mergedDay.command, undefined);
  const hostFiles = tree.getChildren(importDays[0]);
  assert.deepStrictEqual(hostFiles.map((element) => [item(element).label, item(element).description]),
    [['deploy@web1', 'updated 09:05 · 1.5 KiB'], ['web2', 'updated 09:07 · 2 KiB']]);
  assert.deepStrictEqual(item(hostFiles[0]).command.arguments, [web1Today]);
  const oldDay = item(importDays[1]);
  assert.strictEqual(oldDay.description, 'updated 2026-11-23 22:40 · 300 B');
  assert.deepStrictEqual(oldDay.command.arguments, [web1Old]);
  assert.deepStrictEqual(tree.getChildren(importDays[1]), []);
  console.log('dated stream ok (two hosts merged)');

  // rotated stream: days are the days of the last write
  const apiDays = tree.getChildren(prodStreams[1]);
  assert.deepStrictEqual(apiDays.map((element) => [item(element).label, item(element).description]),
    [['2026-11-25', 'current file · updated 14:30 · 5 MiB'], ['2026-11-24', 'rotated .1 · updated 00:04 · 12 B']]);
  assert.strictEqual(item(prodStreams[1]).description, 'today · updated 14:30 · 5 MiB');
  console.log('rotated stream ok');

  // clicking a local day opens the file and never pulls
  const click = item(apiDays[0]).command;
  await registered[click.command](...click.arguments);
  assert.deepStrictEqual(executed, [['vscode.open', { fsPath: apiToday }]]);
  console.log('open file ok');

  // invalid settings fall back to defaults (maxDepth 5, no extra excluded dirs)
  settings = { maxDepth: 0, excludeDirs: null };
  model.projects = [];
  model.rescan();
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(model.projects.map((project) => project.label), ['broken', 'shop']);
  settings = { maxDepth: 2.5, excludeDirs: 'shop' };
  model.rescan();
  assert.deepStrictEqual(model.projects.map((project) => project.label), ['broken', 'shop']);
  settings = { maxDepth: 5, excludeDirs: [] };
  console.log('settings normalized ok');

  // a broken element never breaks the view
  // (the error is logged, not thrown; silenced here so the run output stays clean)
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (message) => logged.push(message);
  try {
    assert.deepStrictEqual(tree.getChildren({ kind: 'stream', entry: null }), []);
  } finally {
    console.error = originalConsoleError;
  }
  assert.strictEqual(logged.length, 1);
  assert.ok(logged[0].startsWith('Herodot: '), logged[0]);

  // watcher: a new project appears after the debounce
  const viewTree = treeViews.herodotStreams;
  assert.strictEqual(viewTree.getChildren().length, 2);
  writeSources(path.join(workspace, 'later'), '{"streams": []}');
  watchers[0].handlers.onDidCreate({ fsPath: path.join(workspace, 'later', '.herodot', 'sources.json') });
  assert.strictEqual(viewTree.getChildren().length, 2);
  await sleep(700);
  assert.strictEqual(viewTree.getChildren().length, 3);
  console.log('watcher refresh ok');

  // symlinked and hard-linked sources.json are refused by loadSources: shown as invalid projects, not a crash
  const realSources = path.join(workspace, 'shop', '.herodot', 'sources.json');
  fs.mkdirSync(path.join(workspace, 'linked', '.herodot'), { recursive: true });
  fs.symlinkSync(realSources, path.join(workspace, 'linked', '.herodot', 'sources.json'));
  fs.mkdirSync(path.join(workspace, 'hard', '.herodot'), { recursive: true });
  fs.linkSync(realSources, path.join(workspace, 'hard', '.herodot', 'sources.json'));
  model.rescan();
  assert.deepStrictEqual(errors, []);
  for (const label of ['linked', 'hard']) {
    const element = tree.getChildren().find((candidate) => item(candidate).label === label);
    assert.ok(element, label + ' project listed');
    const linkedItem = item(element);
    assert.strictEqual(linkedItem.contextValue, 'herodotProjectInvalid');
    assert.strictEqual(linkedItem.collapsibleState, vscodeStub.TreeItemCollapsibleState.None);
    assert.ok(/symlink|hard link/.test(linkedItem.tooltip), linkedItem.tooltip);
    assert.deepStrictEqual(tree.getChildren(element), []);
  }
  fs.rmSync(path.join(workspace, 'linked'), { recursive: true });
  fs.rmSync(path.join(workspace, 'hard'), { recursive: true });
  model.rescan();
  console.log('linked sources.json ok');

  // --- pull: the bundled CLI runs with the fake rsync first on PATH, through a wrapper that logs each run ---
  const pulls = path.join(workspace, 'pulls');
  writeSources(pulls, JSON.stringify({ streams: [
    { env: 'prod', name: 'import', hosts: ['web1'], path: '/srv/app/logs/{date}-import.log', format: 'datetime' },
    { env: 'prod', name: 'api', hosts: ['web1'], path: '/srv/app/shared/log/api.log', format: 'text' },
    { env: 'test', name: 'api', hosts: ['test1'], path: '/srv/app/shared/log/api.log', format: 'text' },
  ] }));
  const rsyncLog = path.join(tmp, 'rsync-calls.log');
  const cliLog = path.join(tmp, 'cli-runs.log');
  const wrapper = path.join(tmp, 'node-wrapper.sh');
  fs.writeFileSync(wrapper, '#!/bin/sh\necho "start $*" >> "' + cliLog + '"\n"' + process.execPath + '" "$@"\ncode=$?\necho end >> "' + cliLog + '"\nexit $code\n');
  fs.chmodSync(wrapper, 0o755);
  process.env.PATH = path.join(repo, 'tests', 'fake-bin') + path.delimiter + process.env.PATH;
  process.env.HERODOT_TEST_LOG = rsyncLog;
  settings = { maxDepth: 5, excludeDirs: [], nodePath: wrapper, pullTimeoutSeconds: 60 };
  const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
  const resetLogs = () => [rsyncLog, cliLog].forEach((file) => fs.rmSync(file, { force: true }));
  const filesBelow = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()) : []);
  const pullsData = path.join(pulls, '.herodot', 'data');
  const today = require(path.join(repo, 'lib', 'dates.js')).isoDay(new Date());
  const pullsNodes = () => {
    const project = viewTree.getChildren().find((element) => element.project.dir === pulls);
    const envNodes = viewTree.getChildren(project);
    return { project, envNodes, prodStreams: viewTree.getChildren(envNodes[0]) };
  };

  await registered['herodot.refresh']();
  assert.strictEqual(viewTree.getTreeItem(pullsNodes().project).contextValue, 'herodotProject');

  // untrusted workspace: sources.json would pick the hosts ssh connects to with the user's keys, so no CLI run
  vscodeStub.workspace.isTrusted = false;
  warningAnswer = 'Manage Workspace Trust';
  await registered['herodot.pull'](pullsNodes().project);
  assert.deepStrictEqual(readLines(cliLog), []);
  assert.strictEqual(progressTokens.length, 0);
  assert.strictEqual(warnings.length, 1);
  assert.ok(warnings[0].message.startsWith('Herodot: Pull is disabled in Restricted Mode.'), warnings[0].message);
  assert.deepStrictEqual(executed[executed.length - 1], ['workbench.trust.manage']);
  assert.ok(viewTree.getChildren(pullsNodes().envNodes[0]).length > 0, 'the tree stays browsable');
  vscodeStub.workspace.isTrusted = true;
  warningAnswer = undefined;
  warnings.length = 0;
  console.log('pull blocked in untrusted workspace ok');

  // budget exceeded: the CLI's message reaches the user, nothing is fetched
  process.env.HERODOT_FAKE_RSYNC_FILES = JSON.stringify(Array.from({ length: 21 }, (_, i) => ({ name: 'f' + i + '.log', size: 10 })));
  await registered['herodot.pull'](pullsNodes().prodStreams[0]);
  delete process.env.HERODOT_FAKE_RSYNC_FILES;
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.ok(errors[0].includes('pull would fetch 21 files') && errors[0].includes('--allow-large'), errors[0]);
  assert.deepStrictEqual(filesBelow(pullsData), []);
  errors.length = 0;
  resetLogs();
  console.log('pull budget error ok');

  // pull on a stream: today only, that stream only; the tree shows the new day afterwards
  await registered['herodot.pull'](pullsNodes().prodStreams[0]);
  assert.deepStrictEqual(errors, []);
  assert.deepStrictEqual(readLines(cliLog), ['start ' + path.join(repo, 'bin', 'herodot') + ' -C ' + pulls + ' pull prod --date ' + today + ' --stream import', 'end']);
  const streamCalls = readLines(rsyncLog).map((line) => JSON.parse(line));
  assert.ok(streamCalls.length > 0 && streamCalls.every((call) => call.includes('--include=' + today + '-import.log')), JSON.stringify(streamCalls));
  assert.ok(!streamCalls.flat().includes('--allow-large'));
  const importNode = pullsNodes().prodStreams[0];
  assert.deepStrictEqual(viewTree.getChildren(importNode).map((element) => viewTree.getTreeItem(element).label), [today]);
  resetLogs();
  console.log('pull stream ok');

  // pull on a project: one CLI run per env, in sources order, one after another
  await registered['herodot.pull'](pullsNodes().project);
  assert.deepStrictEqual(errors, []);
  const runs = readLines(cliLog);
  assert.deepStrictEqual(runs.map((line) => line.split(' ')[0]), ['start', 'end', 'start', 'end']);
  assert.ok(runs[0].endsWith(' pull prod --date ' + today) && runs[2].endsWith(' pull test --date ' + today), runs.join('\n'));
  resetLogs();
  console.log('pull project ok');

  // a second pull on a node already running is ignored
  const envNode = pullsNodes().envNodes[1];
  await Promise.all([registered['herodot.pull'](envNode), registered['herodot.pull'](envNode)]);
  assert.deepStrictEqual(readLines(cliLog).filter((line) => line.startsWith('start')).length, 1);
  resetLogs();
  console.log('pull already running ok');

  // node missing
  settings.nodePath = path.join(tmp, 'no-such-node');
  await registered['herodot.pull'](pullsNodes().envNodes[1]);
  assert.deepStrictEqual(errors, ['Herodot: Node.js not found — set its full path in herodot.nodePath (e.g. /opt/homebrew/bin/node)']);
  errors.length = 0;
  settings.nodePath = wrapper;
  console.log('pull node missing ok');

  // project pull: a failed env does not stop the others; one message lists every failed env
  process.env.HERODOT_FAKE_RSYNC_FAIL_HOST = 'web1';
  fs.rmSync(pullsData, { recursive: true, force: true });
  await registered['herodot.pull'](pullsNodes().project);
  delete process.env.HERODOT_FAKE_RSYNC_FAIL_HOST;
  assert.deepStrictEqual(readLines(cliLog).map((line) => line.split(' ')[0]), ['start', 'end', 'start', 'end']);
  assert.deepStrictEqual(errors, ['Herodot: pull failed for prod\n2 pull(s) failed: ' +
    'prod import ← web1 (fake rsync: connection to web1 failed); prod api ← web1 (fake rsync: connection to web1 failed)']);
  assert.ok(fs.existsSync(path.join(pullsData, 'test', 'test1', 'api', 'api.log')));
  errors.length = 0;
  resetLogs();
  console.log('pull project continues after a failed env ok');

  // slow transfer: cancel and timeout stop the CLI, which stops its rsync before exiting
  const pidFile = path.join(tmp, 'rsync.pid');
  const rsyncStopped = () => assert.throws(() => process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0), { code: 'ESRCH' });
  process.env.HERODOT_FAKE_RSYNC_SLEEP_MS = '3000';
  process.env.HERODOT_FAKE_RSYNC_PID_FILE = pidFile;
  settings.nodePath = process.execPath; // the shell wrapper would take the kill instead of node

  const cancelled = registered['herodot.pull'](pullsNodes().prodStreams[1]);
  while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, 'utf8') === '') {
    await sleep(20);
  }
  progressTokens[progressTokens.length - 1].cancel();
  await cancelled;
  assert.deepStrictEqual(infos, ['Herodot: pull cancelled']);
  assert.deepStrictEqual(errors, []);
  rsyncStopped();
  fs.rmSync(pidFile);
  console.log('pull cancel ok');

  settings.pullTimeoutSeconds = 0.5;
  await registered['herodot.pull'](pullsNodes().prodStreams[1]);
  assert.deepStrictEqual(errors, ['Herodot: pull failed for prod api\nstopped after 0.5 s — see herodot.pullTimeoutSeconds']);
  rsyncStopped();
  errors.length = 0;
  delete process.env.HERODOT_FAKE_RSYNC_SLEEP_MS;
  settings.pullTimeoutSeconds = 60;
  settings.nodePath = wrapper;
  console.log('pull timeout ok');

  // --- delete the local copy of a day (two hosts) ---
  await registered['herodot.refresh']();
  const shopImport = () => {
    const shopNode = viewTree.getChildren().find((element) => element.project.dir === shop);
    return viewTree.getChildren(viewTree.getChildren(shopNode)[0])[0];
  };
  const twoHostDay = viewTree.getChildren(shopImport())[0];
  assert.strictEqual(twoHostDay.day.day, '2026-11-25');
  const web2Today = twoHostDay.day.files[1].path;

  // cancel: nothing deleted
  warningAnswer = undefined;
  await registered['herodot.deleteLocal'](twoHostDay);
  assert.strictEqual(warnings.length, 1);
  assert.strictEqual(warnings[0].options.modal, true);
  assert.deepStrictEqual(warnings[0].actions, ['Delete']);
  assert.strictEqual(warnings[0].message, 'Delete the local copy of prod import, 2026-11-25?');
  assert.ok(warnings[0].options.detail.includes('2026-11-25-import.log') && warnings[0].options.detail.startsWith('2 files, 3.5 KiB'), warnings[0].options.detail);
  assert.ok(fs.existsSync(web1Today) && fs.existsSync(web2Today));
  console.log('delete cancel ok');

  // a path swapped for a symlink outside data/: error, nothing deleted, the target untouched
  const outside = path.join(tmp, 'outside.log');
  fs.writeFileSync(outside, 'keep me');
  fs.renameSync(web2Today, web2Today + '.bak');
  fs.symlinkSync(outside, web2Today);
  warningAnswer = 'Delete';
  await registered['herodot.deleteLocal'](twoHostDay);
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.ok(errors[0].includes(web2Today), errors[0]);
  assert.strictEqual(fs.readFileSync(outside, 'utf8'), 'keep me');
  assert.ok(fs.existsSync(web1Today) && fs.lstatSync(web2Today).isSymbolicLink());
  errors.length = 0;
  fs.unlinkSync(web2Today);
  fs.renameSync(web2Today + '.bak', web2Today);
  console.log('delete symlink refused ok');

  // confirm: both hosts' files gone, the day disappears from the tree
  await registered['herodot.deleteLocal'](twoHostDay);
  assert.deepStrictEqual(errors, []);
  assert.ok(!fs.existsSync(web1Today) && !fs.existsSync(web2Today));
  assert.deepStrictEqual(viewTree.getChildren(shopImport()).map((element) => element.day.day), ['2026-11-23']);
  console.log('delete day ok');

  // one host file of a two-host day: only that file goes
  const web1Earlier = writeLog(data('prod', 'web1', 'import'), '2026-11-24-import.log', 10, todayAt(8, 0));
  const web2Earlier = writeLog(data('prod', 'web2', 'import'), '2026-11-24-import.log', 20, todayAt(8, 0));
  await registered['herodot.refresh']();
  const earlierDay = viewTree.getChildren(shopImport()).find((element) => element.day.day === '2026-11-24');
  const web2File = viewTree.getChildren(earlierDay).find((element) => element.file.path === web2Earlier);
  assert.strictEqual(viewTree.getTreeItem(web2File).contextValue, 'herodotHostFile');
  await registered['herodot.deleteLocal'](web2File);
  assert.deepStrictEqual(errors, []);
  assert.ok(warnings[warnings.length - 1].options.detail.includes(path.join('prod', 'web2', 'import', '2026-11-24-import.log')));
  assert.ok(fs.existsSync(web1Earlier) && !fs.existsSync(web2Earlier));
  console.log('delete host file ok');

  context.subscriptions.forEach((subscription) => subscription.dispose());
  assert.deepStrictEqual(errors, []);
  console.log('SMOKE OK');
})().catch((error) => {
  console.error('FAIL', error);
  process.exit(1);
});
