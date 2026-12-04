'use strict';

const { registerConfigurationRoutes } = require('./api/configuration.routes');
const configurationService = require('./application/configuration.service');
const configurationEngine = require('./domain/engine');

module.exports = {
  registerConfigurationRoutes,
  configurationService,
  configurationEngine
};
