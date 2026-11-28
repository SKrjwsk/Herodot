'use strict';
// show: writes the entries since a point in time from the LOCAL copy (no network) to one file.
// Datetime-like formats go through lnav (which filters by timestamp); `text` files have no timestamps,
// so whole files changed since then are appended after the lnav output.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { loadSources, selectStreams, HerodotError } = require('./sources');
const { openPlainFile, listFiles } = require('./files');
const { pad2 } = require('./format');
const { parseTime } = require('./dates');
const { dataDir, streamDir, prepareDataDir } = require('./layout');
const { guardChildren } = require('./interrupt');

const DEFAULT_SINCE = '1h';
const LNAV_DIR = path.join(__dirname, '..', 'lnav');

// Local time as 'YYYY-MM-DD HH:MM:SS', the form lnav's hide-lines commands take.
function formatLocal(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + ' ' +
    pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds());
}

function filesNewerThan(directory, since) {
  if (!fs.existsSync(directory)) {
    return [];
  }
  return listFiles(directory).sort().filter((file) => fs.statSync(file).mtimeMs > since.getTime());
}

// Newest file in data/<env>/<host>/<stream>/..., or null; used only for the "no entries" message.
function newestFileTime(envDir) {
  let newest = null;
  if (!fs.existsSync(envDir)) {
    return null;
  }
  for (const hostEntry of fs.readdirSync(envDir, { withFileTypes: true })) {
    if (!hostEntry.isDirectory()) {
      continue;
    }
    const hostDir = path.join(envDir, hostEntry.name);
    for (const streamEntry of fs.readdirSync(hostDir, { withFileTypes: true })) {
      if (!streamEntry.isDirectory()) {
        continue;
      }
      for (const file of listFiles(path.join(hostDir, streamEntry.name))) {
        const mtimeMs = fs.statSync(file).mtimeMs;
        if (newest === null || mtimeMs > newest) {
          newest = mtimeMs;
        }
      }
    }
  }
  return newest === null ? null : new Date(newest);
}

function selectFiles(projectDir, streams, since) {
  const logFiles = [];
  const textFiles = [];
  for (const stream of streams) {
    for (const host of stream.hosts) {
      const files = filesNewerThan(streamDir(projectDir, stream.env, host, stream.name), since);
      (stream.format === 'text' ? textFiles : logFiles).push(...files);
    }
  }
  return { logFiles, textFiles };
}

// Pipes a readable into the output without ending it; resolves when the readable is finished.
function pipeInto(readable, output, counter) {
  return new Promise((resolve, reject) => {
    readable.on('data', (chunk) => {
      for (const byte of chunk) {
        if (byte === 0x0a) {
          counter.lines++;
        }
      }
    });
    readable.on('error', reject);
    readable.on('end', resolve);
    readable.pipe(output, { end: false });
  });
}

// lnav runs format converters and .sql files found in its config dirs, so each run gets a fresh, empty
// HOME and no XDG dirs. A sandboxed agent (same user) can write $TMPDIR and could plant files in a new
// dir there before lnav starts; ~/.cache is outside a typical sandbox's write list, $TMPDIR is only the fallback.
async function runLnav(args, baseEnv, output, counter) {
  const lnavHome = fs.mkdtempSync(path.join(lnavHomeBase(), 'herodot-lnav-'));
  const removeHome = () => fs.rmSync(lnavHome, { recursive: true, force: true });
  const env = { ...baseEnv, HOME: lnavHome };
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  const guard = guardChildren(removeHome);
  try {
    await spawnLnav(args, env, output, counter, guard);
  } finally {
    guard.release();
    removeHome();
  }
}

function lnavHomeBase() {
  const base = path.join(os.homedir(), '.cache', 'herodot');
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    return base;
  } catch (error) {
    return os.tmpdir();
  }
}

function spawnLnav(args, env, output, counter, guard) {
  return new Promise((resolve, reject) => {
    const child = spawn('lnav', args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    guard.track(child);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      reject(error.code === 'ENOENT' ? new HerodotError('lnav not found — install lnav to use show') : error);
    });
    const piped = pipeInto(child.stdout, output, counter);
    child.on('close', (code) => {
      piped.then(() => {
        if (code !== 0) {
          reject(new HerodotError('lnav failed (exit ' + code + '): ' + stderr.trim().split('\n')[0]));
        } else {
          resolve();
        }
      }, reject);
    });
  });
}

function endStream(output) {
  return new Promise((resolve, reject) => {
    output.on('error', reject);
    output.end(resolve);
  });
}

function lnavArguments(since, until, logFiles) {
  const args = ['-n', '-I', LNAV_DIR, '-c', ':hide-lines-before ' + formatLocal(since)];
  if (until !== null) {
    args.push('-c', ':hide-lines-after ' + formatLocal(until));
  }
  args.push('-c', ':write-view-to -', ...logFiles);
  return args;
}

function headerLine(env, options, since, until) {
  return '# herodot show ' + env +
    (options.stream !== undefined ? ' --stream ' + options.stream : '') +
    ' --since "' + formatLocal(since) + '"' +
    (until !== null ? ' --until "' + formatLocal(until) + '"' : '');
}

// Returns {output, lines}; `lines` excludes the header line. `extra.processEnv` replaces the environment passed to lnav,
// `extra.command` is how the CLI was called, for the hint ("herodot" or "herodot -C '<dir>'").
async function show(projectDir, env, options, now, extra = {}) {
  const since = parseTime(options.since === undefined ? DEFAULT_SINCE : options.since, now);
  const until = options.until === undefined ? null : parseTime(options.until, now);

  const streams = selectStreams(loadSources(projectDir), env, options.stream);
  const { logFiles, textFiles } = selectFiles(projectDir, streams, since);
  const envDir = path.join(dataDir(projectDir), env);

  if (logFiles.length + textFiles.length === 0) {
    const newest = newestFileTime(envDir);
    throw new HerodotError('no entries since ' + formatLocal(since) + ' in the local copy (newest file: ' +
      (newest === null ? 'no files' : formatLocal(newest)) + ') — pull newer logs: ' + (extra.command || 'herodot') + ' pull ' + env + ' --days 0');
  }

  prepareDataDir(projectDir); // results hold log lines: data/ must stay git-ignored
  const outputName = 'show' + (options.stream !== undefined ? '_' + options.stream.replace(/\*/g, 'all') : '') + '.log';
  const outputPath = path.join(envDir, outputName);
  // A new file, never an existing one: "w" would write through a hard link planted at this path.
  fs.rmSync(outputPath, { force: true });
  const output = fs.createWriteStream(outputPath, { flags: 'wx' });
  const counter = { lines: 0 };

  try {
    output.write(headerLine(env, options, since, until) + '\n');
    if (logFiles.length > 0) {
      await runLnav(lnavArguments(since, until, logFiles), extra.processEnv || process.env, output, counter);
    }
    for (const file of textFiles) {
      output.write('== ' + path.relative(dataDir(projectDir), file).split(path.sep).join('/') + '\n');
      counter.lines++;
      await pipeInto(fs.createReadStream(null, { fd: openPlainFile(file, '.herodot/data') }), output, counter);
    }
  } catch (error) {
    output.destroy();
    throw error;
  }
  await endStream(output);

  return { output: outputPath, lines: counter.lines };
}

module.exports = { show };
