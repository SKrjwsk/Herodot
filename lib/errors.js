'use strict';

// An expected problem (bad input, refused operation): the CLI prints its message and exits 1.
class HerodotError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HerodotError';
  }
}

module.exports = { HerodotError };
