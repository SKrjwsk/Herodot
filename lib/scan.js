'use strict';
// Finds herodot projects below a set of folders and lists the days already downloaded for a stream.
// Read-only and free of the vscode module, so the extension and tests share it.
const fs = require('fs');
const path = require('path');
const { streamDir } = require('./layout');
const { isoDay } = require('./dates');

const ALWAYS_EXCLUDED_DIRS = ['node_modules'];
const DATE_SOURCE = '(\\d{4}-\\d{2}-\\d{2})';
const DATE_WIDTH = 10;

// Directories (roots included) that hold .herodot/sources.json, sorted and without duplicates.
// Hidden directories (.herodot among them, so its data/ is never entered), symlinks and directories
// on another device than their root (network mounts) are skipped.
function findProjects(roots, { maxDepth, excludeDirs }) {
  const excluded = new Set([...ALWAYS_EXCLUDED_DIRS, ...excludeDirs]);
  const found = new Set();

  const visit = (dir, depth, rootDevice) => {
    if (fs.existsSync(path.join(dir, '.herodot', 'sources.json'))) {
      found.add(dir);
    }
    if (depth >= maxDepth) {
      return;
    }
    for (const entry of readDirSafe(dir)) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || excluded.has(entry.name)) {
        continue;
      }
      const child = path.join(dir, entry.name);
      const stat = statSafe(child);
      if (stat !== null && stat.dev === rootDevice) {
        visit(child, depth + 1, rootDevice);
      }
    }
  };

  for (const root of roots) {
    const resolved = path.resolve(root);
    const stat = statSafe(resolved);
    if (stat !== null) {
      visit(resolved, 0, stat.dev);
    }
  }
  return [...found].sort();
}

// Days with a local copy, newest first. Dated streams: the day comes from the file name, files of all
// hosts merged per day. Rotated streams: the day is the day the file was last written (mtime), so
// `app.log` and `app.log.1` are labelled by what they hold; `rotated` marks logrotate's ".1".
function localDays(projectDir, stream) {
  const fileName = path.posix.basename(stream.path);
  const files = stream.hosts.flatMap((host) => localFiles(streamDir(projectDir, stream.env, host, stream.name), host));

  if (stream.dated) {
    return datedDays(files, compileFileName(fileName));
  }
  return rotatedDays(files, compileFileName(fileName), compileFileName(fileName + '.1'));
}

function datedDays(files, matches) {
  const byDay = new Map();
  for (const file of files) {
    const match = matches(path.basename(file.path));
    if (match === null || match.date === null) {
      continue;
    }
    addToDay(byDay, match.date, file);
  }
  return sortedDays(byDay);
}

// logrotate usually runs shortly after midnight, so ".1" is stamped with the same day as the new current
// file although it holds the previous day: per host, a ".1" not older than the current file's day is
// labelled with the day before it.
function rotatedDays(files, matchesCurrent, matchesRotated) {
  const kept = [];
  for (const file of files) {
    const name = path.basename(file.path);
    const rotated = matchesRotated(name) !== null;
    if (rotated || matchesCurrent(name) !== null) {
      kept.push({ ...file, rotated, day: isoDay(new Date(file.mtimeMs)) });
    }
  }

  const currentDayByHost = new Map(kept.filter((file) => !file.rotated).map((file) => [file.host, file.day]));
  const byDay = new Map();
  for (const { day, ...file } of kept) {
    const currentDay = currentDayByHost.get(file.host);
    const label = file.rotated && currentDay !== undefined && day >= currentDay ? previousDay(day) : day;
    addToDay(byDay, label, file);
  }
  return sortedDays(byDay);
}

function previousDay(day) {
  const [year, month, date] = day.split('-').map(Number);
  return isoDay(new Date(year, month - 1, date - 1));
}

function addToDay(byDay, day, file) {
  if (!byDay.has(day)) {
    byDay.set(day, []);
  }
  byDay.get(day).push(file);
}

function sortedDays(byDay) {
  return [...byDay.keys()].sort().reverse().map((day) => ({ day, files: byDay.get(day) }));
}

// Matcher of a file-name pattern: "*" matches any characters, "{date}" a YYYY-MM-DD day. Returns
// name => null | { date }. Works on "*"-separated segments of fixed width, so no regexp has a
// quantifier that could backtrack (a pattern with many "*" cannot make the matcher run away).
function compileFileName(fileName) {
  const segments = fileName.split('*').map((segment) => {
    const parts = segment.split('{date}');
    return {
      width: parts.reduce((sum, part) => sum + part.length, 0) + DATE_WIDTH * (parts.length - 1),
      hasDate: parts.length > 1,
      regExp: new RegExp(parts.map(escapeRegExp).join(DATE_SOURCE), 'y'),
    };
  });
  const first = segments[0];
  const last = segments[segments.length - 1];
  const middle = segments.slice(1, -1).filter((segment) => segment.width > 0);

  const matchAt = (segment, name, position) => {
    segment.regExp.lastIndex = position;
    return segment.regExp.exec(name);
  };

  return (name) => {
    let date = null;
    const take = (segment, match) => {
      if (date === null && segment.hasDate) {
        date = match[1];
      }
    };

    const firstMatch = matchAt(first, name, 0);
    if (firstMatch === null) {
      return null;
    }
    take(first, firstMatch);
    if (segments.length === 1) {
      return first.width === name.length ? { date } : null;
    }

    // leftmost match of each middle segment is enough: it leaves the most room for the rest
    let position = first.width;
    for (const segment of middle) {
      let match = null;
      let start = position;
      for (; start + segment.width <= name.length; start++) {
        match = matchAt(segment, name, start);
        if (match !== null) {
          break;
        }
      }
      if (match === null) {
        return null;
      }
      take(segment, match);
      position = start + segment.width;
    }

    const lastStart = name.length - last.width;
    const lastMatch = lastStart >= position ? matchAt(last, name, lastStart) : null;
    if (lastMatch === null) {
      return null;
    }
    take(last, lastMatch);
    return { date };
  };
}

function escapeRegExp(text) {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

// Regular files of one host's stream directory, sorted by name; symlinks, directories and files
// removed between readdir and stat (a pull or delete running meanwhile) are skipped.
function localFiles(dir, host) {
  const files = [];
  for (const name of readDirSafe(dir).filter((entry) => entry.isFile()).map((entry) => entry.name).sort()) {
    const file = path.join(dir, name);
    const stat = statSafe(file);
    if (stat !== null) {
      files.push({ host, path: file, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  return files;
}

const SKIPPED_ERRORS = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'];

function readDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (SKIPPED_ERRORS.includes(error.code)) {
      return [];
    }
    throw error;
  }
}

function statSafe(file) {
  try {
    return fs.statSync(file);
  } catch (error) {
    if (SKIPPED_ERRORS.includes(error.code)) {
      return null;
    }
    throw error;
  }
}

module.exports = { findProjects, localDays, compileFileName };
