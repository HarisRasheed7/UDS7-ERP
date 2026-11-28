'use strict';

const context = require('./context');
const adapters = require('./adapters');

module.exports = {
  ...context,
  ...adapters
};
