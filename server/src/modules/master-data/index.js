'use strict';

const { registerMasterDataRoutes } = require('./api/masterData.routes');
const masterDataService = require('./application/masterData.service');
const masterDataDomain = require('./domain/validation');

module.exports = {
  registerMasterDataRoutes,
  masterDataService,
  masterDataDomain
};
