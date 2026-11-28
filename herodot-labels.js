'use strict';
// Text shown in the tree, free of the vscode module so tests can call it directly.
const { isoDay } = require('./lib/dates');
const { pad2, formatSize } = require('./lib/format');

// "updated 09:07" today, "updated 2026-11-23 22:40" on another day (local time of the machine).
// rsync -t keeps the server's modification time, so this is when the server last wrote the log, not when it was pulled.
function updatedLabel(mtimeMs, now) {
  const date = new Date(mtimeMs);
  const time = pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  return isoDay(date) === isoDay(now) ? 'updated ' + time : 'updated ' + isoDay(date) + ' ' + time;
}

// Newest file time and total size of the files; rotated streams say which kind of file the day holds.
function filesDescription(files, now, { rotatedStream = false } = {}) {
  const newest = Math.max(...files.map((file) => file.mtimeMs));
  const size = files.reduce((sum, file) => sum + file.size, 0);
  const kind = rotatedStream ? (files.every((file) => file.rotated) ? 'rotated .1 · ' : 'current file · ') : '';
  return kind + updatedLabel(newest, now) + ' · ' + formatSize(size);
}

// Stream line without expanding it: the newest local day tells whether today's log is there.
function streamSummary(days, now) {
  if (days.length === 0) {
    return 'not pulled';
  }
  const newest = days[0];
  if (newest.day === isoDay(now)) {
    const newestFile = Math.max(...newest.files.map((file) => file.mtimeMs));
    const size = newest.files.reduce((sum, file) => sum + file.size, 0);
    return 'today · ' + updatedLabel(newestFile, now) + ' · ' + formatSize(size);
  }
  return 'last ' + newest.day;
}

module.exports = { updatedLabel, filesDescription, streamSummary };
