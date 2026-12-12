'use strict';

const { registerPosRoutes } = require('./api/pos.routes');
const { registerPosHardwareRoutes } = require('./api/posHardware.routes');
const posService = require('./application/pos.service');
const posHardwareService = require('./application/posHardware.service');
const posDomain = require('./domain/engine');
const posHardwareDomain = require('./domain/hardwareEngine');

module.exports = {
  registerPosRoutes,
  registerPosHardwareRoutes,
  posService,
  posHardwareService,
  posDomain,
  posHardwareDomain
};
