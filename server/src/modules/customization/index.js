'use strict';

const { registerCustomizationRoutes } = require('./api/customization.routes');
const customizationService = require('./application/customization.service');
const customizationDomain = require('./domain/validation');
const customizationSandbox = require('./domain/sandbox');

module.exports = {
  registerCustomizationRoutes,
  customizationService,
  customizationDomain,
  customizationSandbox
};
