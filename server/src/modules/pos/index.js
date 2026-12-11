'use strict';

const { registerPosRoutes } = require('./api/pos.routes');
const posService = require('./application/pos.service');
const posDomain = require('./domain/engine');

module.exports = {
  registerPosRoutes,
  posService,
  posDomain
};
