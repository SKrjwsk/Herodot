'use strict';
// Opening files in .herodot that a sandboxed agent may have prepared. herodot runs outside the
// agent's sandbox, so a link must not make it read a file the agent itself cannot read.
const fs = require('fs');
const path = require('path');
const { HerodotError } = require('./errors');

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

module.exports = { openPlainFile, listFiles };
