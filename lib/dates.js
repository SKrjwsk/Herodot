'use strict';
// Date helpers. "Today" is the local time of the machine; every function takes `now` explicitly.
const { HerodotError } = require('./errors');
const { pad2 } = require('./format');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const UNIT_MILLISECONDS = { m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 };

function isoDay(date) {
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
}

// Today and `count` previous days, newest first.
function lastDays(now, count) {
  const days = [];
  for (let offset = 0; offset <= count; offset++) {
    days.push(isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)));
  }
  return days;
}

function parseTime(text, now) {
  const relative = /^(\d+)([mhd])$/.exec(text);
  if (relative) {
    return new Date(now.getTime() - Number(relative[1]) * UNIT_MILLISECONDS[relative[2]]);
  }

  const absolute = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (absolute) {
    const [year, month, day, hour = 0, minute = 0, second = 0] = absolute.slice(1).map((part) => (part === undefined ? undefined : Number(part)));
    const date = new Date(year, month - 1, day, hour, minute, second);
    // Date() rolls invalid parts over (month 13, hour 25); reject anything that did not round-trip.
    const roundTrips = date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day &&
      date.getHours() === hour && date.getMinutes() === minute && date.getSeconds() === second;
    if (roundTrips) {
      return date;
    }
  }

  throw new HerodotError('unknown time format: ' + text + ' (e.g. 10m, 2h, 3d, "2026-10-27 14:00")');
}

// 'YYYY-MM-DD' -> 'DD/Mon/YYYY'
function nginxAccessDay(day) {
  const [year, month, dayOfMonth] = day.split('-');
  return dayOfMonth + '/' + MONTHS[Number(month) - 1] + '/' + year;
}

// 'YYYY-MM-DD' -> 'YYYY/MM/DD'
function nginxErrorDay(day) {
  return day.replace(/-/g, '/');
}

module.exports = { isoDay, lastDays, parseTime, nginxAccessDay, nginxErrorDay };
