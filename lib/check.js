'use strict';
// check: counts suspicious lines per stream for one day in the LOCAL copy (no network).
// Result files go to data/<env>/check_<day>/<stream>.log with lines "<host>/<stream>/<file>:<line no>:<line>".
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { loadSources, selectStreams, HerodotError } = require('./sources');
const { openPlainFile, listFiles } = require('./files');
const { nginxAccessDay, nginxErrorDay, isoDay } = require('./dates');
const { dataDir, streamDir, prepareDataDir } = require('./layout');

const SUSPICIOUS = /error|fail|exception|fatal|critical/i;
const ZERO_COUNTER = /([^0-9]|^)0 (failed|failures?|errors?)([^a-z]|$)|(failed|failures?|errors?)[=:] ?0([^0-9]|$)/i;
const NUMBERED_ENTRY = /^[0-9]+:[0-9]{4}-[0-9]{2}-[0-9]{2} /;
const NGINX_ACCESS_SERVER_ERROR = /" 5[0-9]{2} /;
const NGINX_ERROR_LEVEL = /\[(error|crit|alert|emerg)\]/;

const READ_CHUNK_BYTES = 64 * 1024;
const WRITE_BATCH_LINES = 1000;

// Calls onLine(line, lineNumber) for every line of a file, without loading the file into memory.
// A trailing newline does not start a new line; a final line without newline still counts.
function forEachLine(file, onLine) {
  const fd = openPlainFile(file, '.herodot/data');
  try {
    const buffer = Buffer.alloc(READ_CHUNK_BYTES);
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let lineNumber = 0;
    for (;;) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) {
        break;
      }
      const parts = (pending + decoder.write(buffer.subarray(0, bytesRead))).split('\n');
      pending = parts.pop();
      for (const line of parts) {
        onLine(line, ++lineNumber);
      }
    }
    pending += decoder.end();
    if (pending !== '') {
      onLine(pending, ++lineNumber);
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Decides whether a line belongs to the day. A file with the day in its name is taken whole.
function dayMatcher(file, day, format) {
  if (path.basename(file).includes(day)) {
    return () => true;
  }
  if (format === 'nginx-access') {
    const marker = '[' + nginxAccessDay(day) + ':';
    return (line) => line.includes(marker);
  }
  if (format === 'nginx-error') {
    const prefix = nginxErrorDay(day) + ' ';
    return (line) => line.startsWith(prefix);
  }
  if (format === 'text') {
    return () => false;
  }
  return (line) => line.startsWith(day);
}

function isSuspicious(line, lineNumber, format) {
  if (format === 'nginx-access') {
    return NGINX_ACCESS_SERVER_ERROR.test(line);
  }
  if (format === 'nginx-error') {
    return NGINX_ERROR_LEVEL.test(line);
  }
  const numbered = lineNumber + ':' + line;
  if (format !== 'text' && !NUMBERED_ENTRY.test(numbered)) {
    return false;
  }
  return SUSPICIOUS.test(numbered) && !ZERO_COUNTER.test(numbered);
}

function removeOldResults(checkDir) {
  for (const name of fs.readdirSync(checkDir)) {
    if (name.endsWith('.log')) {
      fs.rmSync(path.join(checkDir, name), { force: true });
    }
  }
}

// The pull that fetches `day`; `command` is how the CLI was called ("herodot" or "herodot -C '<dir>'").
function pullHint(command, env, day) {
  return command + ' pull ' + env + (day === isoDay(new Date()) ? ' --days 0' : ' --date ' + day);
}

// Scans one stream and writes its suspicious lines to matchesPath; returns the counts.
function scanStream(projectDir, stream, day, matchesPath) {
  let lines = 0;
  let suspicious = 0;
  // A new file, never an existing one: "w" would write through a hard link planted at this path.
  fs.rmSync(matchesPath, { force: true });
  const matchesFd = fs.openSync(matchesPath, 'wx');
  try {
    let batch = [];
    const flush = () => {
      if (batch.length > 0) {
        fs.writeSync(matchesFd, batch.join(''));
        batch = [];
      }
    };

    for (const host of stream.hosts) {
      const directory = streamDir(projectDir, stream.env, host, stream.name);
      if (!fs.existsSync(directory)) {
        continue;
      }
      const hostDirectory = path.dirname(directory);
      const envDirectory = path.dirname(hostDirectory);
      for (const file of listFiles(directory).sort()) {
        const inDay = dayMatcher(file, day, stream.format);
        const label = path.relative(envDirectory, file).split(path.sep).join('/');
        forEachLine(file, (line, lineNumber) => {
          if (!inDay(line)) {
            return;
          }
          lines++;
          if (isSuspicious(line, lineNumber, stream.format)) {
            suspicious++;
            batch.push(label + ':' + lineNumber + ':' + line + '\n');
            if (batch.length >= WRITE_BATCH_LINES) {
              flush();
            }
          }
        });
      }
    }
    flush();
  } finally {
    fs.closeSync(matchesFd);
  }
  return { lines, suspicious };
}

function check(projectDir, env, day, options) {
  const all = Boolean(options && options.all);
  const streams = selectStreams(loadSources(projectDir), env);

  prepareDataDir(projectDir); // results hold log lines: data/ must stay git-ignored
  const envDirectory = path.join(dataDir(projectDir), env);
  const checkDir = path.join(envDirectory, 'check_' + day);
  fs.mkdirSync(checkDir, { recursive: true });
  removeOldResults(checkDir);

  const rows = [];
  for (const stream of streams) {
    const matchesPath = path.join(checkDir, stream.name + '.log');
    const { lines, suspicious } = scanStream(projectDir, stream, day, matchesPath);
    if (suspicious === 0) {
      fs.rmSync(matchesPath, { force: true });
    }
    rows.push({ name: stream.name, lines, suspicious });
  }
  if (fs.readdirSync(checkDir).length === 0) {
    fs.rmdirSync(checkDir);
  }

  const flagged = rows.filter((row) => row.lines > 0 && row.suspicious > 0).sort((a, b) => b.suspicious - a.suspicious);
  const clean = rows.filter((row) => row.lines > 0 && row.suspicious === 0);
  const empty = rows.filter((row) => row.lines === 0);
  if (flagged.length + clean.length === 0) {
    throw new HerodotError('no files from ' + day + ' in .herodot/data/' + env + ' — run: ' +
      pullHint((options && options.command) || 'herodot', env, day));
  }

  const summary = flagged.length + ' with suspicious, ' + clean.length + ' without, ' + empty.length + ' with no lines from ' + day;
  const shown = all ? [...flagged, ...clean, ...empty] : flagged;
  return {
    rows: [...flagged, ...clean, ...empty],
    shown,
    summary,
    checkDir: flagged.length > 0 ? checkDir : null,
    flaggedCount: flagged.length,
  };
}

// Text for the terminal: table, blank line, summary and pointers.
function formatCheck(result, projectDir, env, day, all) {
  const width = Math.max(...result.rows.map((row) => row.name.length));
  const lines = [];
  for (const row of result.shown) {
    const name = row.name.padEnd(width);
    if (row.lines === 0) {
      lines.push(name + '  ' + 'none'.padStart(7));
    } else if (row.suspicious === 0) {
      lines.push(name + '  ' + String(row.lines).padStart(7) + ' lines  ' + '-'.padStart(6));
    } else {
      lines.push(name + '  ' + String(row.lines).padStart(7) + ' lines  ' + String(row.suspicious).padStart(6) + ' suspicious');
    }
  }
  lines.push('', result.summary);
  if (result.checkDir !== null) {
    lines.push('suspicious lines: ' + path.relative(projectDir, result.checkDir).split(path.sep).join('/') + '/');
  }
  if (!all) {
    lines.push('full list: herodot check ' + env + ' ' + day + ' --all');
  }
  return lines.join('\n') + '\n';
}

module.exports = { check, formatCheck };
