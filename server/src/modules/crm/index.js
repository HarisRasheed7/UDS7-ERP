'use strict';

const { registerCrmRoutes } = require('./api/crm.routes');
const crmService = require('./application/crm.service');
const crmDomain = require('./domain');

module.exports = {
  registerCrmRoutes,
  crmService,
  crmDomain
};
