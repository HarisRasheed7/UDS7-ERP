'use strict';

const { registerInventoryRoutes } = require('./api/inventory.routes');
const inventoryService = require('./application/inventory.service');
const inventoryDomain = require('./domain/engine');

module.exports = {
  registerInventoryRoutes,
  inventoryService,
  inventoryDomain
};
