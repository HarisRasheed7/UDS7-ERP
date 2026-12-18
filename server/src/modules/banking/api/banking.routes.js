'use strict';

const { registerBankAccountInstrumentRoutes } = require('./bankAccountInstrument.routes');
const { registerBankTransactionTransferRoutes } = require('./bankTransactionTransfer.routes');
const { registerBankReconciliationRoutes } = require('./bankReconciliation.routes');

async function registerBankingRoutes(fastify, options = {}) {
  await registerBankAccountInstrumentRoutes(fastify, options);
  await registerBankTransactionTransferRoutes(fastify, options);
  await registerBankReconciliationRoutes(fastify, options);
}

module.exports = { registerBankingRoutes };
