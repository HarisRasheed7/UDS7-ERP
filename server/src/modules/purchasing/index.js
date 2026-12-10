'use strict';

const { registerPurchasingRoutes } = require('./api/purchasing.routes');
const purchasingService = require('./application/purchasing.service');
const purchasingDomain = require('./domain/engine');

module.exports = {
  registerPurchasingRoutes,
  purchasingService,
  purchasingDomain
};
