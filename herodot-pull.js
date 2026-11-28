'use strict';
// "Pull today" on a project, env or stream: runs the bundled herodot CLI, which validates sources.json,
// refuses symlinks and enforces the size budget. Never a shell, never --allow-large.
const vscode = require('vscode');
const path = require('path');
const { execFile } = require('child_process');
const { isoDay } = require('./lib/dates');
const { noMatchLines, failureDetail, noMatchMessage, failureMessage } = require('./herodot-messages');
const { terminate } = require('./herodot-process');

const DEFAULT_NODE_PATH = 'node';
const DEFAULT_TIMEOUT_SECONDS = 300;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const TRUST_ACTION = 'Manage Workspace Trust';
const UNTRUSTED_MESSAGE = 'Herodot: Pull is disabled in Restricted Mode. The hosts in sources.json come from this workspace, '
  + 'and ssh would connect to them with your keys. Trust the workspace to pull; local copies stay available.';

// process.execPath in the VS Code host is Electron, not node, so node comes from the settings.
function pullSettings() {
  const config = vscode.workspace.getConfiguration('herodot');
  const nodePath = config.get('nodePath');
  const timeoutSeconds = config.get('pullTimeoutSeconds');
  return {
    nodePath: typeof nodePath === 'string' && nodePath.trim() !== '' ? nodePath : DEFAULT_NODE_PATH,
    timeoutMs: (typeof timeoutSeconds === 'number' && timeoutSeconds > 0 ? timeoutSeconds : DEFAULT_TIMEOUT_SECONDS) * 1000,
  };
}

// CLI runs of a node: a project pulls each of its envs in sources order, one after another.
function pullRuns(node) {
  const project = node.project;
  switch (node.kind) {
    case 'project':
      return [...new Set(project.streams.map((entry) => entry.stream.env))].map((env) => ({ env }));
    case 'env':
      return [{ env: node.env }];
    case 'stream':
      return [{ env: node.entry.stream.env, stream: node.entry.stream.name }];
    default:
      return [];
  }
}

function nodeKey(node) {
  switch (node.kind) {
    case 'project': return node.project.dir;
    case 'env': return node.project.dir + '\n' + node.env;
    default: return node.project.dir + '\n' + node.entry.stream.env + '\n' + node.entry.stream.name;
  }
}

function runLabel(run) {
  return run.stream === undefined ? run.env : run.env + ' ' + run.stream;
}

class HerodotPuller {
  constructor(model, extensionPath) {
    this.model = model;
    this.cliPath = path.join(extensionPath, 'bin', 'herodot');
    this.running = new Set();
  }

  async pullNode(node) {
    if (!vscode.workspace.isTrusted) {
      const answer = await vscode.window.showWarningMessage(UNTRUSTED_MESSAGE, TRUST_ACTION);
      if (answer === TRUST_ACTION) {
        vscode.commands.executeCommand('workbench.trust.manage');
      }
      return;
    }
    const key = nodeKey(node);
    if (this.running.has(key)) {
      return;
    }
    this.running.add(key);
    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Herodot: pulling ' + node.project.label, cancellable: true },
        (progress, token) => this.runAll(node, progress, token),
      );
    } finally {
      this.running.delete(key);
      this.model.rescan();
    }
  }

  // A failed env does not stop the others (successful ones stay pulled); all failures end up in one message,
  // runs the server had no file for in another. Cancelling or a missing node stops at once.
  async runAll(node, progress, token) {
    const today = isoDay(new Date());
    const failures = [];
    const noMatches = [];
    for (const run of pullRuns(node)) {
      progress.report({ message: runLabel(run) });
      const result = await this.runCli(node.project.dir, run, today, token);
      if (result.outcome === 'cancelled') {
        vscode.window.showInformationMessage('Herodot: pull cancelled');
        return;
      }
      if (result.outcome === 'nodeMissing') {
        const answer = await vscode.window.showErrorMessage(
          'Herodot: Node.js not found — set its full path in herodot.nodePath (e.g. /opt/homebrew/bin/node)', 'Open Settings');
        if (answer === 'Open Settings') {
          vscode.commands.executeCommand('workbench.action.openSettings', 'herodot.nodePath');
        }
        return;
      }
      if (result.outcome === 'failed') {
        failures.push({ label: runLabel(run), detail: result.detail });
      } else if (result.noMatches.length > 0) {
        noMatches.push(noMatchMessage(runLabel(run), result.noMatches));
      }
    }
    if (noMatches.length > 0) {
      vscode.window.showInformationMessage(noMatches.join('\n'));
    }
    if (failures.length > 0) {
      vscode.window.showErrorMessage(failureMessage(failures));
    }
  }

  // The CLI stops its rsync on SIGTERM before exiting, so stopping it on cancel or timeout stops the transfer.
  runCli(projectDir, run, today, token) {
    const { nodePath, timeoutMs } = pullSettings();
    const args = [this.cliPath, '-C', projectDir, 'pull', run.env, '--date', today];
    if (run.stream !== undefined) {
      args.push('--stream', run.stream);
    }

    return new Promise((resolve) => {
      let stoppedBy = null;
      const child = execFile(nodePath, args, { maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
        cancellation.dispose();
        clearTimeout(timeoutTimer);
        resolve(runResult(error, stdout, stderr, stoppedBy, timeoutMs));
      });
      const stop = (reason) => {
        stoppedBy = stoppedBy || reason;
        terminate(child);
      };
      const timeoutTimer = setTimeout(() => stop('timeout'), timeoutMs);
      const cancellation = token.onCancellationRequested(() => stop('cancelled'));
    });
  }
}

function runResult(error, stdout, stderr, stoppedBy, timeoutMs) {
  if (stoppedBy === 'cancelled') {
    return { outcome: 'cancelled' };
  }
  if (stoppedBy === 'timeout') {
    return { outcome: 'failed', detail: 'stopped after ' + timeoutMs / 1000 + ' s — see herodot.pullTimeoutSeconds' };
  }
  if (!error) {
    return { outcome: 'ok', noMatches: noMatchLines(stdout) };
  }
  if (error.code === 'ENOENT') {
    return { outcome: 'nodeMissing' };
  }
  return { outcome: 'failed', detail: failureDetail(stdout, stderr, error.message) };
}

module.exports = { HerodotPuller };
