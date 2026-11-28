'use strict';
// Project layout and the safety barrier for .herodot/data: production logs hold personal data,
// so data/ must be git-ignored before anything is written, and links must never redirect reads or writes.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { HerodotError } = require('./errors');

const DATA_IGNORE_LINE = 'data/';

function findProject(startDir) {
  let current = path.resolve(startDir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.herodot', 'sources.json'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new HerodotError('no .herodot/sources.json in ' + startDir + ' or its parents — use -C <dir>');
    }
    current = parent;
  }
}

function dataDir(projectDir) {
  return path.join(projectDir, '.herodot', 'data');
}

function streamDir(projectDir, env, host, name) {
  const hostWithoutUser = host.slice(host.lastIndexOf('@') + 1);
  return path.join(dataDir(projectDir), env, hostWithoutUser, name);
}

function isSymlink(target) {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

// A hard link needs no read access to its target, so a sandboxed agent could link a file from
// outside its sandbox into data/ and have herodot (running outside the sandbox) read or overwrite it.
function assertNotHardLinked(file) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return;
    }
    throw error;
  }
  if (stat.isFile() && stat.nlink > 1) {
    throw new HerodotError('hard link in .herodot: ' + file);
  }
}

function assertNoLinksInTree(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) {
      throw new HerodotError('symlink in .herodot: ' + entryPath);
    }
    if (entry.isDirectory()) {
      assertNoLinksInTree(entryPath);
    } else {
      assertNotHardLinked(entryPath);
    }
  }
}

function assertNoLinks(projectDir) {
  const herodotDir = path.join(projectDir, '.herodot');
  const data = dataDir(projectDir);
  for (const target of [herodotDir, data]) {
    if (isSymlink(target)) {
      throw new HerodotError('symlink in .herodot: ' + target);
    }
  }
  if (fs.existsSync(data)) {
    assertNoLinksInTree(data);
  }
}

function ensureDataIgnoreLine(projectDir) {
  const gitignorePath = path.join(projectDir, '.herodot', '.gitignore');
  if (isSymlink(gitignorePath)) {
    throw new HerodotError('symlink in .herodot: ' + gitignorePath);
  }
  assertNotHardLinked(gitignorePath);

  let current = '';
  try {
    current = fs.readFileSync(gitignorePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  if (current.split(/\r?\n/).some((line) => line.trim() === DATA_IGNORE_LINE)) {
    return;
  }

  const separator = current === '' || current.endsWith('\n') ? '' : '\n';
  fs.writeFileSync(gitignorePath, current + separator + DATA_IGNORE_LINE + '\n');
}

// The repo config may be writable by sandboxed agents, but herodot runs outside the sandbox:
// never let git execute core.fsmonitor commands or hooks from it.
const GIT_SAFETY_OPTIONS = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];

// C locale: "not a git repository" below is matched in English, and git translates its messages.
function gitOptions(projectDir) {
  return { cwd: projectDir, stdio: 'pipe', env: { ...process.env, LC_ALL: 'C' } };
}

// Runs git without a shell; returns the exit status, or null when git is not installed.
function gitStatus(projectDir, args) {
  try {
    execFileSync('git', [...GIT_SAFETY_OPTIONS, ...args], gitOptions(projectDir));
    return 0;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    return typeof error.status === 'number' ? error.status : 1;
  }
}

// Fails closed: only "git not installed" and "not a git repository" mean "not a repo";
// any other git error (e.g. dubious ownership) stops the pull instead of skipping the ignore check.
function isInsideGitWorkTree(projectDir) {
  try {
    const output = execFileSync('git', [...GIT_SAFETY_OPTIONS, 'rev-parse', '--is-inside-work-tree'], gitOptions(projectDir));
    return output.toString().trim() === 'true';
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    const stderr = error.stderr ? error.stderr.toString() : '';
    if (stderr.includes('not a git repository')) {
      return false;
    }
    const firstLine = stderr.split('\n')[0].trim() || error.message;
    throw new HerodotError('git check failed: ' + firstLine);
  }
}

function prepareDataDir(projectDir) {
  assertNoLinks(projectDir);
  ensureDataIgnoreLine(projectDir);

  // Trailing slash: data/ does not exist yet, and git only matches the dir-only pattern `data/` for directories.
  if (isInsideGitWorkTree(projectDir) && gitStatus(projectDir, ['check-ignore', '-q', '.herodot/data/']) !== 0) {
    throw new HerodotError('.herodot/data is not ignored by git — check .herodot/.gitignore');
  }

  fs.mkdirSync(dataDir(projectDir), { recursive: true });
}

module.exports = { findProject, dataDir, streamDir, assertNoLinks, prepareDataDir };
