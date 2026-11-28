'use strict';
// "Delete local copy" of a day (files of all its hosts) or one host file. Logs hold personal data, so
// files are removed permanently (no OS trash), and only regular files inside .herodot/data are touched.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { dataDir } = require('./lib/layout');
const { formatSize } = require('./lib/format');

function filesOf(node) {
  return node.kind === 'day' ? node.day.files : [node.file];
}

// Every path is checked before anything is deleted: one symlink or path outside data/ stops all of them.
// Returns the resolved paths to delete, or the first refused path. unlinkSync resolves its path again,
// so a parent directory swapped for a symlink between this check and the delete is not excluded; the
// resolved path narrows that window, it does not close it.
function resolveDeletable(files, projectDir) {
  const dataRoot = fs.realpathSync(dataDir(projectDir)) + path.sep;
  const resolved = [];
  for (const file of files) {
    const realPath = fs.realpathSync(file.path);
    if (fs.lstatSync(file.path).isSymbolicLink() || !realPath.startsWith(dataRoot)) {
      return { refused: file.path };
    }
    resolved.push(realPath);
  }
  return { resolved };
}

async function deleteLocal(node, model) {
  const files = filesOf(node);
  const projectDir = node.project.dir;
  const names = files.map((file) => path.relative(dataDir(projectDir), file.path));
  const totalSize = formatSize(files.reduce((sum, file) => sum + file.size, 0));
  const title = node.kind === 'day'
    ? 'Delete the local copy of ' + node.entry.stream.env + ' ' + node.entry.stream.name + ', ' + node.day.day + '?'
    : 'Delete the local copy of ' + node.file.host + '?';
  const answer = await vscode.window.showWarningMessage(
    title,
    { modal: true, detail: files.length + (files.length === 1 ? ' file, ' : ' files, ') + totalSize + ' — removed from disk, not moved to the Trash:\n' + names.join('\n') },
    'Delete',
  );
  if (answer !== 'Delete') {
    return;
  }

  try {
    const { refused, resolved } = resolveDeletable(files, projectDir);
    if (refused !== undefined) {
      vscode.window.showErrorMessage('Herodot: not deleted — ' + refused + ' is a symlink or lies outside .herodot/data');
      return;
    }
    resolved.forEach((realPath) => fs.unlinkSync(realPath));
  } catch (error) {
    vscode.window.showErrorMessage('Herodot: delete failed — ' + error.message);
  } finally {
    model.rescan();
  }
}

module.exports = { deleteLocal };
