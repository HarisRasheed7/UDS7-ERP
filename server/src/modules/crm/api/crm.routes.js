'use strict';

const { registerLeadContactRoutes } = require('./leadContact.routes');
const { registerOpportunityActivityRoutes } = require('./opportunityActivity.routes');

async function registerCrmRoutes(fastify, options = {}) {
  await registerLeadContactRoutes(fastify, options);
  await registerOpportunityActivityRoutes(fastify, options);
}

module.exports = { registerCrmRoutes };
