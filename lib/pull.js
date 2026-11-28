'use strict';
// Pulls log files from servers into .herodot/data with rsync. The CLI runs outside AI agents' sandbox
// while sources.json is edited by agents, so two rules hold here:
// - rsync direction is only server -> local; buildRsyncArgs is the single place rsync args are built
// - a size budget, checked from a dry run before anything is fetched, stops a bad entry from pulling too much
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { loadSources, selectStreams, HerodotError } = require('./sources');
const { lastDays } = require('./dates');
const { dataDir, streamDir, assertNoLinks, prepareDataDir } = require('./layout');
const { guardChildren } = require('./interrupt');
const { formatSize } = require('./format');

const MAX_FILES_PER_STREAM = 20;
const MAX_BYTES_PER_PULL = 1024 ** 3;
const DEFAULT_DAYS = 1;
const RSYNC_STDERR_LINES = 5;
// Output kept in memory per rsync run (its tail). A dry run longer than this lists far more files than the
// limit allows, so it is refused rather than counted from a partial list.
const MAX_RSYNC_STDOUT_BYTES = 1024 ** 2;
const MAX_RSYNC_STDERR_BYTES = 64 * 1024;
// The same agent may edit sources.json and run the CLI: skipping the limit is the user's call, not the agent's.
const ASK_USER_HINT = ' — narrow the path pattern in sources.json, or ask the user to rerun with --allow-large';
const LIMIT_HINT = ' (limit ' + MAX_FILES_PER_STREAM + ' files per stream, 1 GiB per pull)' + ASK_USER_HINT;

const DRY_RUN_OPTIONS = ['--dry-run', '--out-format=%l %n'];
const FORBIDDEN_OPTION = /^(--delete|--remove-source-files|--server|-e|--rsh|--rsync-path)/;
const HOST_PATTERN = /^([A-Za-z0-9_][A-Za-z0-9._-]*@)?[A-Za-z0-9][A-Za-z0-9.-]*$/;

// Which file names (rsync include patterns, relative to the remote directory) a pull fetches.
function rsyncPlan(stream, { days, date }, now) {
  const fileName = path.posix.basename(stream.path);

  if (stream.dated) {
    const dayList = date !== undefined ? [date] : lastDays(now, days === undefined ? DEFAULT_DAYS : days);
    return { includes: dayList.map((day) => fileName.split('{date}').join(day)) };
  }

  // Rotated stream: the current file holds today, logrotate's ".1" holds yesterday.
  if (date === undefined) {
    const withRotated = (days === undefined ? DEFAULT_DAYS : days) > 0;
    return { includes: withRotated ? [fileName, fileName + '.1'] : [fileName] };
  }
  const [today, yesterday] = lastDays(now, 1);
  if (date === today) {
    return { includes: [fileName] };
  }
  if (date === yesterday) {
    return { includes: [fileName + '.1'] };
  }
  return { includes: [], skipped: 'rotated stream ' + stream.name + ': only today and yesterday are available' };
}

function buildRsyncArgs({ projectDir, host, dir, includes, dest, dryRun }) {
  if (!HOST_PATTERN.test(host)) {
    throw new HerodotError('rsync: invalid host ' + host);
  }
  if (!path.posix.isAbsolute(dir) || dir.startsWith('//') || dir.split('/').includes('..') || /[*{}]/.test(dir)) {
    throw new HerodotError('rsync: invalid remote directory ' + dir);
  }
  if (includes.length === 0 || includes.some((name) => name === '' || /[/\n]/.test(name))) {
    throw new HerodotError('rsync: invalid include list');
  }

  // "--exclude=*/" first: no directory is ever entered, even when a file-name pattern like "*" matches one.
  const options = ['-rtv', '--exclude=*/', ...includes.map((name) => '--include=' + name), '--exclude=*', ...(dryRun ? DRY_RUN_OPTIONS : [])];
  const source = host + ':' + dir.replace(/\/+$/, '') + '/';
  const target = path.resolve(dest) + '/';
  const args = [...options, '--', source, target];

  assertServerToLocal(args, { projectDir, host, dest });
  return args;
}

// Last line of defence before spawning rsync: a remote source, a local target inside .herodot/data,
// and only options from the fixed list.
function assertServerToLocal(args, { projectDir, host, dest }) {
  const separator = args.indexOf('--');
  if (separator !== args.length - 3) {
    throw new HerodotError('rsync: operands must follow "--"');
  }
  if (!args[separator + 1].startsWith(host + ':/') || args[separator + 1].includes('://')) {
    throw new HerodotError('rsync: source must be ' + host + ':/…');
  }
  const dataRoot = dataDir(projectDir) + path.sep;
  if (!path.isAbsolute(dest) || !path.resolve(dest).startsWith(dataRoot) || path.resolve(dest) + path.sep === dataRoot) {
    throw new HerodotError('rsync: destination must be inside ' + dataRoot + ': ' + dest);
  }
  for (const option of args.slice(0, separator)) {
    const allowed = option === '-rtv' || option === '--exclude=*/' || option === '--exclude=*' || DRY_RUN_OPTIONS.includes(option) ||
      option.startsWith('--include=');
    if (!allowed || FORBIDDEN_OPTION.test(option)) {
      throw new HerodotError('rsync: option not allowed: ' + option);
    }
  }
}

// Killing the CLI (VS Code's cancel or timeout, Ctrl+C) must not leave rsync writing into data/:
// the guard stops the running rsync and waits for it, and no new one starts.
async function pull(projectDir, env, options, io) {
  const guard = guardChildren();
  try {
    return await pullStreams(projectDir, env, options, { ...io, guard });
  } finally {
    guard.release();
  }
}

async function pullStreams(projectDir, env, { days, date, stream, allowLarge }, { now, log, logError, guard }) {
  const streams = selectStreams(loadSources(projectDir), env, stream);
  prepareDataDir(projectDir);

  const jobs = [];
  for (const selected of streams) {
    const plan = rsyncPlan(selected, { days, date }, now);
    if (plan.skipped) {
      log('skipped: ' + plan.skipped);
      continue;
    }
    for (const host of selected.hosts) {
      jobs.push({ stream: selected, host, includes: plan.includes, dest: streamDir(projectDir, selected.env, host, selected.name) });
    }
  }

  const failures = [];
  const reachable = [];
  for (const job of jobs) {
    const result = await runRsync(projectDir, job, true, guard);
    if (result.code !== 0) {
      failures.push(reportFailure(job, result, logError));
      continue;
    }
    forwardWarnings(result, logError);
    reachable.push({ ...job, ...parseDryRun(result.output), outputTruncated: result.outputTruncated });
  }

  if (!allowLarge) {
    assertWithinBudget(reachable);
  }

  const pulled = { files: 0, bytes: 0, withoutMatch: 0 };
  for (const job of reachable) {
    // A pull that fetched nothing must say so: "not written yet today" and "wrong path" look the same otherwise.
    if (job.files.length === 0 && job.reportedBytes === 0) {
      log('-- ' + streamLabel(job.stream) + ': no file matches ' + remotePattern(job) + ' on ' + job.host);
      pulled.withoutMatch++;
      continue;
    }
    log('== ' + jobLabel(job));
    fs.mkdirSync(job.dest, { recursive: true });
    const result = await runRsync(projectDir, job, false, guard);
    if (result.outputTruncated) {
      log('... (rsync output shortened to its last ' + formatSize(MAX_RSYNC_STDOUT_BYTES) + ')');
    }
    if (result.output !== '') {
      log(result.output.replace(/\n$/, ''));
    }
    if (result.code !== 0) {
      failures.push(reportFailure(job, result, logError));
      continue;
    }
    forwardWarnings(result, logError);
    pulled.files += job.files.length;
    pulled.bytes += sumSizes(job.files);
  }

  log(summaryLine(env, pulled, failures.length));
  return { failures };
}

// The remote file names a job asks for, e.g. "/srv/app/logs/{app.log,app.log.1}".
function remotePattern(job) {
  const names = job.includes.length === 1 ? job.includes[0] : '{' + job.includes.join(',') + '}';
  return path.posix.join(path.posix.dirname(job.stream.path), names);
}

// Last stdout line of every pull, e.g. "pulled prod: 2 files, 12.4 MiB; 1 host without a matching file; 1 failed".
function summaryLine(env, pulled, failedCount) {
  let line = 'pulled ' + env + ': ' + plural(pulled.files, 'file') + ', ' + formatSize(pulled.bytes);
  if (pulled.withoutMatch > 0) {
    line += '; ' + plural(pulled.withoutMatch, 'host') + ' without a matching file';
  }
  if (failedCount > 0) {
    line += '; ' + failedCount + ' failed';
  }
  return line;
}

function plural(count, noun) {
  return count + ' ' + noun + (count === 1 ? '' : 's');
}

function jobLabel(job) {
  return job.stream.env + ' ' + job.stream.name + ' ← ' + job.host;
}

// The exit code alone says little ("23"), so a failure carries rsync's (or ssh's) own last stderr lines;
// the returned cause is the last of them, for the one-line summary.
function reportFailure(job, result, logError) {
  const stderrLines = printableLines(result.stderr);
  logError('!! ' + jobLabel(job) + ': rsync exited with code ' + result.code);
  stderrLines.slice(-RSYNC_STDERR_LINES).forEach((line) => logError('!!   ' + line));
  return { label: jobLabel(job), cause: stderrLines.length > 0 ? stderrLines[stderrLines.length - 1] : 'rsync exited with code ' + result.code };
}

function forwardWarnings(result, logError) {
  printableLines(result.stderr).forEach((line) => logError(line));
}

// Non-empty, trimmed lines without control characters (stderr comes from a remote server).
function printableLines(text) {
  return text.split('\n').map((line) => line.replace(/[\x00-\x1f\x7f]/g, '?').trim()).filter((line) => line !== '');
}

// "--out-format=%l %n" lines: "<size> <name>"; -v adds other lines, directories end with "/".
// The "total size is N" summary is a second, independent byte count (rsync 3.1+ prints "1,234").
function parseDryRun(output) {
  const files = [];
  for (const line of output.split('\n')) {
    const match = /^(\d+) (.+)$/.exec(line);
    if (match && !match[2].endsWith('/')) {
      files.push({ name: match[2], size: Number(match[1]) });
    }
  }
  // Anchored at whitespace: "2.147.483.648" (a "." separator) must not read as 2; it fails, and the budget refuses.
  const summary = /^total size is (\d[\d,]*)(?=\s|$)/m.exec(output);
  const summaryBytes = summary ? Number(summary[1].replace(/,/g, '')) : NaN;
  // null = no usable summary; the budget then refuses the pull
  return { files, reportedBytes: Number.isFinite(summaryBytes) ? summaryBytes : null };
}

// Fails closed: an unreadable dry run means the budget is not verified, so nothing is fetched.
function assertWithinBudget(jobs) {
  const truncated = jobs.find((job) => job.outputTruncated);
  if (truncated !== undefined) {
    throw new HerodotError('rsync dry run for ' + streamLabel(truncated.stream) + ' printed over ' +
      formatSize(MAX_RSYNC_STDOUT_BYTES) + ' — budget not verified' + LIMIT_HINT);
  }
  if (jobs.some((job) => job.reportedBytes === null)) {
    throw new HerodotError('cannot read rsync dry-run output — budget not verified' + ASK_USER_HINT);
  }

  const perStream = new Map();
  for (const job of jobs) {
    const counted = perStream.get(job.stream) || { files: 0, bytes: 0 };
    counted.files += job.files.length;
    counted.bytes += sumSizes(job.files);
    perStream.set(job.stream, counted);
  }
  for (const [stream, counted] of perStream) {
    if (counted.files > MAX_FILES_PER_STREAM) {
      throw new HerodotError('pull would fetch ' + counted.files + ' files / ' + formatSize(counted.bytes) +
        ' for ' + streamLabel(stream) + LIMIT_HINT);
    }
  }

  let totalFiles = 0;
  let totalBytes = 0;
  for (const job of jobs) {
    totalFiles += job.files.length;
    totalBytes += Math.max(sumSizes(job.files), job.reportedBytes);
    if (totalBytes > MAX_BYTES_PER_PULL) {
      throw new HerodotError('pull would fetch ' + totalFiles + ' files / ' + formatSize(totalBytes) +
        ' in total (crossed at ' + streamLabel(job.stream) + ')' + LIMIT_HINT);
    }
  }
}

function streamLabel(stream) {
  return stream.env + ' ' + stream.name;
}

function sumSizes(files) {
  return files.reduce((sum, file) => sum + file.size, 0);
}

// Spawns rsync without a shell; stdout and stderr (ssh and rsync errors) are captured.
// Interactive ssh prompts (host key, password) use the terminal directly, not stderr.
function runRsync(projectDir, job, dryRun, guard) {
  const args = buildRsyncArgs({
    projectDir,
    host: job.host,
    dir: path.posix.dirname(job.stream.path),
    includes: job.includes,
    dest: job.dest,
    dryRun,
  });
  assertNoLinks(projectDir); // a link may appear between hosts

  return new Promise((resolve, reject) => {
    if (guard.interrupted) {
      return; // the process exits once the interrupted rsync has stopped
    }
    // C locale: rsync 3.x formats "total size is" with the locale's thousands separator, which may be "."
    const child = spawn('rsync', args, { env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'] });
    guard.track(child);
    const stdout = tailBuffer(MAX_RSYNC_STDOUT_BYTES);
    const stderr = tailBuffer(MAX_RSYNC_STDERR_BYTES);
    child.stdout.on('data', stdout.push);
    child.stderr.on('data', stderr.push);
    child.on('error', (error) => {
      reject(error.code === 'ENOENT' ? new HerodotError('rsync not found in PATH') : error);
    });
    child.on('close', (code, signal) => {
      if (guard.interrupted) {
        return; // stopped on purpose: no failure report, the process is exiting
      }
      resolve({
        code: code === null ? 'signal ' + signal : code,
        output: stdout.text(),
        outputTruncated: stdout.truncated(),
        stderr: stderr.text(),
      });
    });
  });
}

// Keeps the last maxBytes of a stream: a server or a bad pattern must not fill the memory.
function tailBuffer(maxBytes) {
  let chunks = [];
  let size = 0;
  let dropped = false;
  const trim = () => {
    if (size > maxBytes) {
      chunks = [Buffer.concat(chunks).subarray(size - maxBytes)];
      size = maxBytes;
      dropped = true;
    }
  };
  return {
    push: (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 2 * maxBytes) {
        trim();
      }
    },
    text: () => {
      trim();
      return Buffer.concat(chunks).toString();
    },
    truncated: () => {
      trim();
      return dropped;
    },
  };
}

module.exports = { rsyncPlan, buildRsyncArgs, parseDryRun, tailBuffer, pull };
