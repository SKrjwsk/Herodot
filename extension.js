'use strict';
// VS Code entry point: the "Log streams" view over local herodot copies. Clicking only opens local
// files; downloading (Pull) and deleting a local copy are separate, explicit inline buttons.
const vscode = require('vscode');
const { HerodotModel } = require('./herodot-model');
const { HerodotTree } = require('./herodot-tree');
const { HerodotPuller } = require('./herodot-pull');
const { deleteLocal } = require('./herodot-delete');

const WATCH_DEBOUNCE_MS = 500;

// Rescans after changes in any .herodot folder (sources.json edited, files pulled from the terminal).
function watchHerodotFolders(context, model) {
  let timer;
  const scheduleRescan = () => {
    clearTimeout(timer);
    timer = setTimeout(() => model.rescan(), WATCH_DEBOUNCE_MS);
  };

  const watcher = vscode.workspace.createFileSystemWatcher('**/.herodot/**');
  context.subscriptions.push(
    { dispose: () => clearTimeout(timer) },
    watcher,
    watcher.onDidCreate(scheduleRescan),
    watcher.onDidChange(scheduleRescan),
    watcher.onDidDelete(scheduleRescan),
  );
}

function activate(context) {
  const model = new HerodotModel();
  context.subscriptions.push({ dispose: () => model.dispose() });
  context.subscriptions.push(vscode.window.createTreeView('herodotStreams', {
    treeDataProvider: new HerodotTree(model, context),
  }));

  const puller = new HerodotPuller(model, context.extensionPath);
  context.subscriptions.push(
    vscode.commands.registerCommand('herodot.refresh', () => model.rescan()),
    vscode.commands.registerCommand('herodot.pull', (node) => puller.pullNode(node)),
    vscode.commands.registerCommand('herodot.deleteLocal', (node) => deleteLocal(node, model)),
    vscode.commands.registerCommand('herodot.openFile', (file) => vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file))),
  );

  watchHerodotFolders(context, model);
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => model.rescan()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('herodot')) {
        model.rescan();
      }
    }),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
