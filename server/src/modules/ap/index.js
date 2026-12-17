'use strict';

const { registerApRoutes } = require('./api/ap.routes');
const apService = require('./application/ap.service');
const apDomain = require('./domain');

module.exports = {
  registerApRoutes,
  apService,
  apDomain
};
