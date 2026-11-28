'use strict';
// Command line entry: argument parsing and error reporting. Exit codes: 0 ok, 1 user error or failed pull, 2 bug.
const { loadSources, HerodotError } = require('./sources');
const { findProject } = require('./layout');
const { parseTime, isoDay } = require('./dates');
const { check, formatCheck } = require('./check');
const { pull } = require('./pull');
const { show } = require('./show');

const MAX_DAYS = 31;

const USAGE = `Usage: herodot [-C <project dir>] <command> ...

  list [--json]                         streams from .herodot/sources.json
  pull <env> [--days N | --date YYYY-MM-DD] [--stream S] [--allow-large]
                                        rsync log files from the servers into .herodot/data
                                        --days N: today and N previous days (default 1, max 31)
                                        --date D: only that day
                                        a path without {date} is a rotated file: the current file,
                                        and with N > 0 also .1 (logrotate); --date only today or yesterday
                                        --allow-large: skip the size limit (20 files per stream, 1 GiB per pull)
  check <env> [YYYY-MM-DD] [--all]      count suspicious lines per stream for one day (default today)
                                        in the local copy, no network; details in data/<env>/check_<day>/
  show <env> [--since T] [--until T] [--stream S]
                                        entries since T (default 1h) from the local copy into
                                        data/<env>/show[_<stream>].log; T: 10m, 2h, 3d, "YYYY-MM-DD HH:MM"
                                        needs lnav for datetime-like formats

  --stream: a name or a pattern, e.g. 'app-*'
`;

async function main(argv) {
  try {
    return await run(argv);
  } catch (error) {
    if (error instanceof HerodotError) {
      process.stderr.write('herodot: ' + error.message + '\n');
      return 1;
    }
    process.stderr.write((error && error.stack ? error.stack : String(error)) + '\n');
    return 2;
  }
}

async function run(argv) {
  let args = argv.slice();
  let startDir = process.cwd();
  let projectGiven = false;
  if (args[0] === '-C') {
    if (args.length < 2) {
      throw new HerodotError('-C needs a directory');
    }
    startDir = args[1];
    projectGiven = true;
    args = args.slice(2);
  }
  // Commands suggested in messages must work when copied, also from another directory.
  const commandFor = (projectDir) => (projectGiven ? 'herodot -C ' + shellQuote(projectDir) : 'herodot');

  const [command, ...rest] = args;
  if (command === undefined) {
    process.stderr.write(USAGE);
    return 1;
  }
  if (command === '-h' || command === '--help' || command === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }

  switch (command) {
    case 'list':
      return listCommand(findProject(startDir), rest);
    case 'pull':
      return pullCommand(findProject(startDir), rest);
    case 'check':
      return checkCommand(findProject(startDir), rest, commandFor);
    case 'show':
      return showCommand(findProject(startDir), rest, commandFor);
    default:
      throw new HerodotError('unknown command: ' + command + ' (see herodot --help)');
  }
}

function listCommand(projectDir, args) {
  const json = args.length === 1 && args[0] === '--json';
  if (args.length > 0 && !json) {
    throw new HerodotError('unknown argument for list: ' + args[0]);
  }

  const streams = loadSources(projectDir);
  if (json) {
    process.stdout.write(JSON.stringify(streams, null, 2) + '\n');
    return 0;
  }

  const rows = streams.map((stream) => [stream.env, stream.name, stream.hosts.join(','), stream.path, stream.format]);
  const widths = rows.reduce((max, row) => row.map((cell, i) => Math.max(max[i] || 0, cell.length)), []);
  process.stdout.write('project: ' + projectDir + '\n');
  for (const row of rows) {
    process.stdout.write(row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ') + '\n');
  }
  return 0;
}

async function pullCommand(projectDir, args) {
  const options = { allowLarge: false };
  let env;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = () => {
      if (i + 1 >= args.length) {
        throw new HerodotError(arg + ' needs a value');
      }
      return args[++i];
    };
    if (arg === '--days') {
      const days = value();
      if (!/^\d+$/.test(days) || Number(days) > MAX_DAYS) {
        throw new HerodotError('--days must be between 0 and ' + MAX_DAYS);
      }
      options.days = Number(days);
    } else if (arg === '--date') {
      options.date = parseDay(value());
    } else if (arg === '--stream') {
      options.stream = value();
    } else if (arg === '--allow-large') {
      options.allowLarge = true;
    } else if (arg.startsWith('-')) {
      throw unknownOption(arg);
    } else if (env !== undefined) {
      throw new HerodotError('unexpected argument: ' + arg + ' (pull <env> [--days N | --date D] [--stream S])');
    } else {
      env = arg;
    }
  }
  if (env === undefined) {
    throw new HerodotError('pull needs an environment, e.g. herodot pull test');
  }
  if (options.days !== undefined && options.date !== undefined) {
    throw new HerodotError('use either --days or --date, not both');
  }

  const { failures } = await pull(projectDir, env, options, {
    now: new Date(),
    log: (line) => process.stdout.write(line + '\n'),
    logError: (line) => process.stderr.write(line + '\n'),
  });
  if (failures.length > 0) {
    // Every failed host and its cause in one line: callers such as the VS Code extension show only the last line.
    throw new HerodotError(failures.length + ' pull(s) failed: ' +
      failures.map((failure) => failure.label + ' (' + failure.cause + ')').join('; '));
  }
  return 0;
}

function checkCommand(projectDir, args, commandFor) {
  let all = false;
  const positional = [];
  for (const arg of args) {
    if (arg === '--all') {
      all = true;
    } else if (arg.startsWith('-')) {
      throw unknownOption(arg);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length === 0) {
    throw new HerodotError('check needs an environment, e.g. herodot check test 2026-10-27');
  }
  if (positional.length > 2) {
    throw new HerodotError('unexpected argument: ' + positional[2] + ' (check <env> [YYYY-MM-DD] [--all])');
  }

  const [env, dayArgument] = positional;
  const day = dayArgument === undefined ? isoDay(new Date()) : dayArgument;
  assertValidDay(day);

  const result = check(projectDir, env, day, { all, command: commandFor(projectDir) });
  process.stdout.write(formatCheck(result, projectDir, env, day, all));
  return 0;
}

async function showCommand(projectDir, args, commandFor) {
  const options = {};
  let env;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const value = () => {
      if (i + 1 >= args.length) {
        throw new HerodotError(arg + ' needs a value');
      }
      return args[++i];
    };
    if (arg === '--since') {
      options.since = value();
    } else if (arg === '--until') {
      options.until = value();
    } else if (arg === '--stream') {
      options.stream = value();
    } else if (arg.startsWith('-')) {
      throw unknownOption(arg);
    } else if (env !== undefined) {
      throw new HerodotError('unexpected argument: ' + arg + ' (show <env> [--since T] [--until T] [--stream S])');
    } else {
      env = arg;
    }
  }
  if (env === undefined) {
    throw new HerodotError('show needs an environment, e.g. herodot show test --since 10m');
  }

  const { output, lines } = await show(projectDir, env, options, new Date(), { command: commandFor(projectDir) });
  process.stdout.write('saved: ' + output + ' (' + lines + ' lines)\n');
  return 0;
}

function assertValidDay(day) {
  const message = 'date must be YYYY-MM-DD: ' + day;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new HerodotError(message);
  }
  try {
    parseTime(day, new Date()); // rejects impossible dates such as 2026-13-01
  } catch (error) {
    throw new HerodotError(message);
  }
}

function parseDay(text) {
  const message = '--date needs a real day as YYYY-MM-DD: ' + text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new HerodotError(message);
  }
  try {
    parseTime(text, new Date()); // rejects impossible dates such as 2026-13-01
  } catch (error) {
    throw new HerodotError(message);
  }
  return text;
}

function unknownOption(arg) {
  if (arg === '-C') {
    return new HerodotError('-C goes before the command: herodot -C <dir> <command> ...');
  }
  return new HerodotError('unknown option: ' + arg);
}

function shellQuote(text) {
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

module.exports = { main };
