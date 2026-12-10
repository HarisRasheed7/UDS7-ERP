'use strict';

const { registerSalesRoutes } = require('./api/sales.routes');
const salesService = require('./application/sales.service');
const salesDomain = require('./domain/engine');

module.exports = {
  registerSalesRoutes,
  salesService,
  salesDomain
};
