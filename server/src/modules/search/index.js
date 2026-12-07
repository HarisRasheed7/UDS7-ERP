'use strict';

const { registerSearchRoutes } = require('./api/search.routes');
const searchService = require('./application/search.service');
const searchProjection = require('./domain/projection');
const { createSearchAdapterRegistry } = require('./infrastructure/adapters/searchAdapter');

module.exports = {
  registerSearchRoutes,
  searchService,
  searchProjection,
  syncEntityInTx: searchService.syncEntityInTx,
  removeEntityInTx: searchService.removeEntityInTx,
  createSearchAdapterRegistry
};
