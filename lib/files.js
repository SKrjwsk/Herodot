'use strict';
// Opening and writing files in .herodot that a sandboxed agent may have prepared. herodot runs outside the
// agent's sandbox, so a link must not make it read a file the agent itself cannot read, nor write where
// the agent cannot write. Writes check the path again right before they happen: the agent may swap a
// directory for a link at any moment, also while herodot is running.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HerodotError } = require('./errors');

const COPY_CHUNK_BYTES = 1024 * 1024;

// Returns a read-only fd of a plain file. Refused: a symlink (O_NOFOLLOW), a hard link (link() needs
// no read access to its target), anything but a regular file; O_NONBLOCK keeps a FIFO from blocking open().
// `what` prefixes error messages, e.g. "sources.json".
function openPlainFile(file, what) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ELOOP') {
      throw new HerodotError(what + ': symlink not allowed: ' + file);
    }
    throw new HerodotError(what + ': cannot read ' + file + ': ' + error.code);
  }

  const stat = fs.fstatSync(fd);
  const problem = !stat.isFile() ? 'not a regular file' : stat.nlink > 1 ? 'hard link not allowed' : null;
  if (problem !== null) {
    fs.closeSync(fd);
    throw new HerodotError(what + ': ' + problem + ': ' + file);
  }
  return fd;
}

// All regular files below a directory, depth first; links and special files are skipped.
function listFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }
  return files;
}

// Every directory from below projectDir down to `directory` must be a real directory, never a link.
// Missing ones are created one at a time, so no link can sit anywhere on the path.
function ensureRealDirectory(projectDir, directory) {
  const relative = path.relative(projectDir, directory);
  if (relative === '' || relative.split(path.sep).includes('..') || path.isAbsolute(relative)) {
    throw new HerodotError('outside the project: ' + directory);
  }
  let current = projectDir;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    assertRealDirectory(current);
  }
}

function assertRealDirectory(directory) {
  let stat = lstatOrNull(directory);
  if (stat === null) {
    try {
      fs.mkdirSync(directory);
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error;
      }
    }
    stat = fs.lstatSync(directory);
  }
  if (stat.isSymbolicLink()) {
    throw new HerodotError('symlink in .herodot: ' + directory);
  }
  if (!stat.isDirectory()) {
    throw new HerodotError('not a directory in .herodot: ' + directory);
  }
}

// A path herodot may replace: nothing there, or a plain file without other links.
function assertReplaceable(file) {
  const stat = lstatOrNull(file);
  if (stat === null) {
    return;
  }
  if (stat.isSymbolicLink()) {
    throw new HerodotError('symlink in .herodot: ' + file);
  }
  if (!stat.isFile()) {
    throw new HerodotError('not a regular file in .herodot: ' + file);
  }
  if (stat.nlink > 1) {
    throw new HerodotError('hard link in .herodot: ' + file);
  }
}

// Returns a write fd of a new file at `file`; a plain file already there is replaced, a link is refused.
// O_CREAT | O_EXCL never follows a link, also one that appears between the check and open().
function createPlainFile(projectDir, file) {
  ensureRealDirectory(projectDir, path.dirname(file));
  assertReplaceable(file);
  fs.rmSync(file, { force: true });
  try {
    return fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === 'EEXIST' || error.code === 'ELOOP') {
      throw new HerodotError('link appeared in .herodot: ' + file);
    }
    throw error;
  }
}

// Moves a file from herodot's private directory to `target` inside the project. rename() replaces the
// entry at the target and never follows a link there; the directories are checked right before it.
function moveIntoProject(projectDir, source, target) {
  ensureRealDirectory(projectDir, path.dirname(target));
  assertReplaceable(target);
  try {
    fs.renameSync(source, target);
  } catch (error) {
    if (error.code !== 'EXDEV') {
      throw error;
    }
    copyIntoProject(projectDir, source, target);
  }
}

// The private directory is on another file system ($TMPDIR on tmpfs): copy into a new file next to
// the target, then rename it over the target.
function copyIntoProject(projectDir, source, target) {
  const partial = path.join(path.dirname(target), '.' + path.basename(target) + '.herodot-partial');
  const targetFd = createPlainFile(projectDir, partial);
  try {
    const sourceFd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      copyContent(sourceFd, targetFd);
      const stat = fs.fstatSync(sourceFd);
      fs.futimesSync(targetFd, stat.atime, stat.mtime);
    } finally {
      fs.closeSync(sourceFd);
    }
  } catch (error) {
    fs.closeSync(targetFd);
    fs.rmSync(partial, { force: true });
    throw error;
  }
  fs.closeSync(targetFd);
  ensureRealDirectory(projectDir, path.dirname(target));
  assertReplaceable(target);
  fs.renameSync(partial, target);
}

function copyContent(sourceFd, targetFd) {
  const buffer = Buffer.alloc(COPY_CHUNK_BYTES);
  for (;;) {
    const bytesRead = fs.readSync(sourceFd, buffer, 0, buffer.length, null);
    if (bytesRead === 0) {
      return;
    }
    fs.writeSync(targetFd, buffer, 0, bytesRead);
  }
}

// Copies a plain file of the project (opened with openPlainFile's checks) into herodot's private
// directory, keeping its modification time.
function copyFromProject(file, target) {
  const sourceFd = openPlainFile(file, '.herodot/data');
  try {
    const targetFd = fs.openSync(target, 'wx');
    try {
      copyContent(sourceFd, targetFd);
      const stat = fs.fstatSync(sourceFd);
      fs.futimesSync(targetFd, stat.atime, stat.mtime);
    } finally {
      fs.closeSync(targetFd);
    }
  } finally {
    fs.closeSync(sourceFd);
  }
}

// A new 0700 directory for herodot alone, under ~/.cache/herodot: a sandboxed agent (same user) can
// write $TMPDIR, while ~/.cache is outside a typical sandbox's write list; $TMPDIR is only the fallback.
function makePrivateDir(prefix) {
  try {
    const base = path.join(os.homedir(), '.cache', 'herodot');
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    return fs.mkdtempSync(path.join(base, prefix));
  } catch (error) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  }
}

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

module.exports = {
  openPlainFile, listFiles, ensureRealDirectory, createPlainFile, moveIntoProject, copyFromProject, makePrivateDir,
};
