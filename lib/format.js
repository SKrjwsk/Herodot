'use strict';
// Formatting shared by the CLI and the extension.

function pad2(value) {
  return String(value).padStart(2, '0');
}

// Bytes in binary units: 300 B, 1.5 KiB, 12 MiB (whole numbers have no decimal).
function formatSize(bytes) {
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  if (bytes < 1024) {
    return bytes + ' B';
  }
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) {
      break;
    }
    value /= 1024;
    unit = next;
  }
  return (Number.isInteger(value) ? String(value) : value.toFixed(1)) + ' ' + unit;
}

module.exports = { pad2, formatSize };
