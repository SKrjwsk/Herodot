'use strict';
// Turns the output of one CLI pull run into messages for the user. Free of the vscode module.

const NO_MATCH_MARKER = 'no file matches';
const ERROR_TAIL_LINES = 3;
const CLI_PREFIX = 'herodot: ';
// Budget refusals of the CLI (size limit, dry run too long or unreadable): the user may rerun with --allow-large.
const LIMIT_MARKERS = ['pull would fetch', 'rsync dry run for', 'cannot read rsync dry-run output'];
const LIMIT_HINT = 'The panel never skips the size limit; to pull anyway, run the pull in a terminal with --allow-large.';

function lines(text) {
  return String(text).split('\n').map((line) => line.trim()).filter((line) => line !== '');
}

// Only the CLI's own report lines ("-- <env> <stream>: no file matches ..."), so a log line echoed by
// rsync cannot pose as one.
function noMatchLines(stdout) {
  return lines(stdout)
    .filter((line) => line.startsWith('-- ') && line.includes(': ' + NO_MATCH_MARKER))
    .map((line) => line.slice(line.indexOf(NO_MATCH_MARKER)));
}

// Text from the server ends up in notifications, which render markdown links and command: URIs;
// only the link sequence "](" is broken, ordinary parentheses stay readable.
function escapeMarkdown(text) {
  return text.replace(/\]\(/g, '] (');
}

// The CLI ends a failed pull with one "herodot: ..." line that names every failed host and its cause.
// Without it stderr is something else (a stack trace): its first line is the reason, not the "at ..." tail.
// Failed pairs reported on stdout are the fallback.
function failureDetail(stdout, stderr, fallback) {
  const errorLines = lines(stderr);
  const summary = errorLines.filter((line) => line.startsWith(CLI_PREFIX)).pop();
  const text = summary !== undefined ? summary.replace(CLI_PREFIX, '')
    : errorLines.length > 0 ? errorLines[0]
      : lines(stdout).filter((line) => line.startsWith('!!')).slice(-ERROR_TAIL_LINES).join('\n') || fallback;
  return LIMIT_MARKERS.some((marker) => text.includes(marker)) ? text + '\n' + LIMIT_HINT : text;
}

function noMatchMessage(label, matches) {
  return 'Herodot: nothing pulled for ' + escapeMarkdown(label) + ' — ' + escapeMarkdown(matches.join('; '));
}

function failureMessage(failures) {
  return 'Herodot: pull failed for ' + failures.map((failure) => escapeMarkdown(failure.label + '\n' + failure.detail)).join('\n');
}

module.exports = { noMatchLines, failureDetail, noMatchMessage, failureMessage };
