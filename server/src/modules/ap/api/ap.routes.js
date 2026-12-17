'use strict';

const { registerApBillRoutes } = require('./apBill.routes');
const { registerApPaymentRoutes } = require('./apPayment.routes');
const { registerApReportingDebitRoutes } = require('./apReportingDebit.routes');

async function registerApRoutes(fastify, options = {}) {
  await registerApBillRoutes(fastify, options);
  await registerApPaymentRoutes(fastify, options);
  await registerApReportingDebitRoutes(fastify, options);
}

module.exports = { registerApRoutes };
