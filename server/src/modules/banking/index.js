'use strict';

const { registerBankingRoutes } = require('./api/banking.routes');
const bankingService = require('./application/banking.service');
const bankingDomain = require('./domain');

module.exports = {
  registerBankingRoutes,
  bankingService,
  bankingDomain
};
