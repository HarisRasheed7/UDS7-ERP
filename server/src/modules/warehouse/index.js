'use strict';

const { registerWarehouseRoutes } = require('./api/warehouse.routes');
const warehouseService = require('./application/warehouse.service');
const warehouseDomain = require('./domain/engine');

module.exports = {
  registerWarehouseRoutes,
  warehouseService,
  warehouseDomain
};
