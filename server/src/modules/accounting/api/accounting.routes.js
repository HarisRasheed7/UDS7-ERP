'use strict';

const { registerCoaPeriodRoutes } = require('./coaPeriod.routes');
const { registerJournalLedgerRoutes } = require('./journalLedger.routes');

async function registerAccountingRoutes(fastify, options = {}) {
  await registerCoaPeriodRoutes(fastify, options);
  await registerJournalLedgerRoutes(fastify, options);
}

module.exports = { registerAccountingRoutes };
