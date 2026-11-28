'use strict';
// Sidebar tree: project → env → stream → day → host file. Only days with a local copy are shown;
// clicking one opens the local file and never contacts a server.
const vscode = require('vscode');
const path = require('path');
const { filesDescription, streamSummary } = require('./herodot-labels');

function openFileCommand(file) {
  return { command: 'herodot.openFile', title: 'Open log file', arguments: [file] };
}

function envsOf(project) {
  return [...new Set(project.streams.map((entry) => entry.stream.env))];
}

// A project without streams (broken or empty sources.json) has nothing to expand: a click opens the file to fix.
function projectTreeItem(project, projectCount) {
  const empty = project.error !== undefined || project.streams.length === 0;
  const state = empty ? vscode.TreeItemCollapsibleState.None
    : projectCount === 1 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed;
  const item = new vscode.TreeItem(project.label, state);
  item.id = project.dir;
  if (empty) {
    item.contextValue = 'herodotProjectInvalid';
    item.description = project.error !== undefined ? 'invalid sources.json' : 'no streams in sources.json';
    item.tooltip = (project.error !== undefined ? project.error : 'sources.json lists no streams') + '\nClick to open sources.json';
    item.iconPath = new vscode.ThemeIcon('warning');
    item.command = openFileCommand(path.join(project.dir, '.herodot', 'sources.json'));
    return item;
  }
  item.contextValue = 'herodotProject';
  item.description = project.streams.length === 1 ? '1 stream' : project.streams.length + ' streams';
  item.tooltip = project.dir;
  item.iconPath = new vscode.ThemeIcon('folder');
  return item;
}

function envTreeItem(project, env) {
  const item = new vscode.TreeItem(env, vscode.TreeItemCollapsibleState.Expanded);
  item.id = project.dir + '\n' + env;
  item.contextValue = 'herodotEnv';
  item.iconPath = new vscode.ThemeIcon('server-environment');
  return item;
}

function streamTreeItem(project, entry, now) {
  const { stream, days } = entry;
  const collapsible = days.length > 0 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
  const item = new vscode.TreeItem(stream.name, collapsible);
  item.id = project.dir + '\n' + stream.env + '\n' + stream.name;
  item.contextValue = 'herodotStream';
  item.iconPath = new vscode.ThemeIcon('output');
  if (entry.error !== undefined) {
    item.description = 'cannot read local copy';
    item.tooltip = entry.error;
    return item;
  }
  item.description = streamSummary(days, now);
  const location = stream.path + '\n' + stream.hosts.join(', ');
  const details = stream.description !== undefined ? stream.description + '\n' + location : location;
  item.tooltip = days.length === 0 ? 'Not pulled yet — Pull today (cloud button or right-click)\n' + details : details;
  return item;
}

// A day with several files (hosts) expands to one row per file; a day with one file opens it directly.
function dayTreeItem(project, entry, day, now) {
  const multiHost = day.files.length > 1;
  const item = new vscode.TreeItem(day.day, multiHost ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
  item.id = project.dir + '\n' + entry.stream.env + '\n' + entry.stream.name + '\n' + day.day;
  item.contextValue = 'herodotDay';
  item.description = filesDescription(day.files, now, { rotatedStream: !entry.stream.dated });
  item.tooltip = day.files.map((file) => file.path).join('\n');
  item.iconPath = new vscode.ThemeIcon('calendar');
  if (!multiHost) {
    item.command = openFileCommand(day.files[0].path);
  }
  return item;
}

function hostFileTreeItem(file, now, rotatedStream) {
  const item = new vscode.TreeItem(file.host, vscode.TreeItemCollapsibleState.None);
  item.id = file.path;
  item.contextValue = 'herodotHostFile';
  item.description = filesDescription([file], now, { rotatedStream });
  item.tooltip = file.path;
  item.iconPath = new vscode.ThemeIcon('file');
  item.command = openFileCommand(file.path);
  return item;
}

class HerodotTree {
  constructor(model, context, { now = () => new Date() } = {}) {
    this.model = model;
    this.now = now;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this.emitter.event;
    context.subscriptions.push(this.emitter, model.onDidChange(() => this.emitter.fire()));
  }

  // Never throws: an error in one element leaves that element empty instead of breaking the view.
  getChildren(element) {
    try {
      return this.childrenOf(element);
    } catch (error) {
      console.error('Herodot: ' + error.message);
      return [];
    }
  }

  childrenOf(element) {
    this.model.ensureStarted();
    if (!element) {
      return this.model.projects.map((project) => ({ kind: 'project', project }));
    }
    const { project } = element;
    switch (element.kind) {
      case 'project':
        return envsOf(project).map((env) => ({ kind: 'env', project, env }));
      case 'env':
        return project.streams.filter((entry) => entry.stream.env === element.env).map((entry) => ({ kind: 'stream', project, entry }));
      case 'stream':
        return element.entry.days.map((day) => ({ kind: 'day', project, entry: element.entry, day }));
      case 'day':
        return element.day.files.length > 1 ? element.day.files.map((file) => ({ kind: 'hostFile', project, stream: element.entry.stream, file })) : [];
      default:
        return [];
    }
  }

  getTreeItem(element) {
    const now = this.now();
    switch (element.kind) {
      case 'project': return projectTreeItem(element.project, this.model.projects.length);
      case 'env': return envTreeItem(element.project, element.env);
      case 'stream': return streamTreeItem(element.project, element.entry, now);
      case 'day': return dayTreeItem(element.project, element.entry, element.day, now);
      default: return hostFileTreeItem(element.file, now, !element.stream.dated);
    }
  }
}

module.exports = { HerodotTree };
