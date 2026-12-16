'use strict';

const { registerArRoutes } = require('./api/ar.routes');
const arService = require('./application/ar.service');
const arDomain = require('./domain');

module.exports = {
  registerArRoutes,
  arService,
  arDomain
};
