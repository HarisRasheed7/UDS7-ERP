'use strict';

const { registerAccountingRoutes } = require('./api/accounting.routes');
const accountingService = require('./application/accounting.service');
const accountingDomain = require('./domain');

module.exports = {
  registerAccountingRoutes,
  accountingService,
  accountingDomain
};
