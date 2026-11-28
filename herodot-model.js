'use strict';
// Herodot projects found in the workspace, with their streams and the days downloaded locally.
// Reads only the local disk: nothing here contacts a server.
const vscode = require('vscode');
const path = require('path');
const { loadSources } = require('./lib/sources');
const { findProjects, localDays } = require('./lib/scan');

const DEFAULT_MAX_DEPTH = 5;

// Settings come from user-edited JSON: anything but a positive integer / an array of names falls back.
function settings() {
  const config = vscode.workspace.getConfiguration('herodot');
  const maxDepth = config.get('maxDepth');
  const excludeDirs = config.get('excludeDirs');
  return {
    maxDepth: Number.isInteger(maxDepth) && maxDepth > 0 ? maxDepth : DEFAULT_MAX_DEPTH,
    excludeDirs: Array.isArray(excludeDirs) ? excludeDirs.filter((name) => typeof name === 'string') : [],
  };
}

// A broken sources.json (or an unreadable stream directory) is kept on the project or stream,
// so one bad entry never hides the other projects.
function buildProject(dir, label) {
  let streams;
  try {
    streams = loadSources(dir);
  } catch (error) {
    return { dir, label, error: error.message, streams: [] };
  }
  return { dir, label, streams: streams.map((stream) => buildStream(dir, stream)) };
}

function buildStream(projectDir, stream) {
  try {
    return { stream, days: localDays(projectDir, stream) };
  } catch (error) {
    return { stream, days: [], error: error.message };
  }
}

// Project path below its workspace folder; the folder name itself only for the root and in multi-root windows.
function projectLabel(workspaceFolders, dir) {
  const folder = workspaceFolders.find((candidate) => dir === candidate || dir.startsWith(candidate + path.sep));
  if (folder === undefined || dir === folder) {
    return path.basename(dir);
  }
  const relative = path.relative(folder, dir);
  return workspaceFolders.length > 1 ? path.join(path.basename(folder), relative) : relative;
}

class HerodotModel {
  constructor() {
    this.projects = [];
    this.started = false;
    this.emitter = new vscode.EventEmitter();
    this.onDidChange = this.emitter.event;
  }

  ensureStarted() {
    if (!this.started) {
      this.started = true;
      this.rescan();
    }
  }

  rescan() {
    try {
      const folders = (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
      this.projects = findProjects(folders, settings())
        .map((dir) => buildProject(dir, projectLabel(folders, dir)))
        .sort((a, b) => a.label.localeCompare(b.label));
    } catch (error) {
      vscode.window.showErrorMessage('Herodot: ' + error.message);
    }
    this.emitter.fire();
  }

  dispose() {
    this.emitter.dispose();
  }
}

module.exports = { HerodotModel };
