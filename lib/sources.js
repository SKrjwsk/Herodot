'use strict';
// Reads and validates .herodot/sources.json. This file is edited by AI agents while the CLI runs
// outside their sandbox, so every value is validated strictly: nothing may become an rsync option
// or escape a log directory.
const fs = require('fs');
const path = require('path');
const { HerodotError } = require('./errors');
const { openPlainFile } = require('./files');

// No value may start with "-" (rsync option injection, e.g. a user part like "-ecat@host").
const ENV_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;
const NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const HOST_PATTERN = /^([A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/;
// No leading "//": with the host "rsync" the source "rsync://host/..." would reach any rsync daemon without ssh.
const PATH_PATTERN = /^\/(?!\/)[A-Za-z0-9._/{}*+-]+$/;
const FORMATS = ['text', 'datetime', 'nginx-access', 'nginx-error'];

function loadSources(projectDir) {
  const file = path.join(projectDir, '.herodot', 'sources.json');

  const raw = readOwnFile(file);

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new HerodotError('sources.json: invalid JSON: ' + error.message);
  }

  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.streams)) {
    throw new HerodotError('sources.json: "streams" must be an array');
  }

  // Index in messages is 1-based: it is what a human counts in the file.
  const streams = parsed.streams.map((stream, index) => validateStream(stream, index + 1));
  assertUniqueNames(streams);
  return streams;
}

// Two entries with the same env and name would write into the same directories and each get
// their own file limit.
function assertUniqueNames(streams) {
  const firstByKey = new Map();
  streams.forEach((stream, index) => {
    const key = stream.env + ' ' + stream.name;
    if (firstByKey.has(key)) {
      throw new HerodotError('sources.json: stream #' + (index + 1) + ' (' + key + '): duplicate of stream #' + firstByKey.get(key));
    }
    firstByKey.set(key, index + 1);
  });
}

// A linked sources.json could make herodot read a file the agent cannot: parse errors quote the content.
function readOwnFile(file) {
  const fd = openPlainFile(file, 'sources.json');
  try {
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function validateStream(stream, number) {
  if (stream === null || typeof stream !== 'object' || Array.isArray(stream)) {
    throw new HerodotError('sources.json: stream #' + number + ': must be an object');
  }

  const fail = (problem) => {
    throw new HerodotError(
      'sources.json: stream #' + number + ' (' + label(stream.env) + ' ' + label(stream.name) + '): ' + problem
    );
  };

  if (!matches(ENV_PATTERN, stream.env)) {
    fail('invalid env (allowed: letters, digits, _ and -)');
  }
  if (!matches(NAME_PATTERN, stream.name) || stream.name.includes('..')) {
    fail('invalid name (allowed: letters, digits, _ . -, no "..")');
  }
  if (!Array.isArray(stream.hosts) || stream.hosts.length === 0) {
    fail('hosts must be a non-empty array');
  }
  for (const host of stream.hosts) {
    if (!matches(HOST_PATTERN, host)) {
      fail('invalid host ' + label(host));
    }
  }
  const dataDirectories = new Set(stream.hosts.map((host) => host.slice(host.lastIndexOf('@') + 1)));
  if (dataDirectories.size !== stream.hosts.length) {
    fail('hosts must differ after removing "user@" (same host would share one data directory)');
  }
  if (
    !matches(PATH_PATTERN, stream.path) ||
    stream.path.includes('..') ||
    stream.path.endsWith('/') ||
    !(stream.path.includes('/log/') || stream.path.includes('/logs/'))
  ) {
    fail('invalid path (absolute, ending in a file name, allowed characters only, no "..", must contain /log/ or /logs/)');
  }
  // A wildcard in a directory would let one entry pull arbitrary subtrees; the directory part also
  // reaches the remote shell as part of "host:dir/", so it stays plain.
  if (/[*{}]/.test(path.posix.dirname(stream.path))) {
    fail('wildcards only in the file name (* and {date} are not allowed in directories)');
  }
  if (!FORMATS.includes(stream.format)) {
    fail('invalid format (allowed: ' + FORMATS.join(', ') + ')');
  }
  if (stream.description !== undefined && typeof stream.description !== 'string') {
    fail('description must be a string');
  }

  const result = {
    env: stream.env,
    name: stream.name,
    hosts: stream.hosts.slice(),
    path: stream.path,
    format: stream.format,
    dated: stream.path.includes('{date}'),
  };
  if (stream.description !== undefined) {
    result.description = stream.description;
  }
  return result;
}

function matches(pattern, value) {
  return typeof value === 'string' && pattern.test(value);
}

// Printable, bounded form of an untrusted value for error messages.
function label(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 60);
}

// Only "*" is a wildcard; everything else is literal; the match is anchored.
function selectStreams(streams, env, pattern) {
  let matcher = null;
  if (pattern !== undefined) {
    const source = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    matcher = new RegExp('^' + source + '$');
  }

  const selected = streams.filter(
    (stream) => stream.env === env && (matcher === null || matcher.test(stream.name))
  );
  if (selected.length === 0) {
    throw new HerodotError(noStreamsMessage(streams, env, pattern));
  }
  return selected;
}

function noStreamsMessage(streams, env, pattern) {
  const inEnv = streams.filter((stream) => stream.env === env);
  if (pattern === undefined || inEnv.length === 0) {
    const envs = [...new Set(streams.map((stream) => stream.env))];
    return 'no streams for env "' + env + '"' + (pattern !== undefined ? ' and stream "' + pattern + '"' : '') +
      ' (envs in sources.json: ' + (envs.length > 0 ? envs.join(', ') : 'none') + ')';
  }
  return 'no streams for env "' + env + '" and stream "' + pattern + '" (streams in ' + env + ': ' +
    inEnv.map((stream) => stream.name).join(', ') + ')';
}

module.exports = { loadSources, selectStreams, HerodotError };
