'use strict';

const { registerArInvoiceRoutes } = require('./arInvoice.routes');
const { registerArReceiptRoutes } = require('./arReceipt.routes');
const { registerArCollectionsRoutes } = require('./arCollections.routes');

async function registerArRoutes(fastify, options = {}) {
  await registerArInvoiceRoutes(fastify, options);
  await registerArReceiptRoutes(fastify, options);
  await registerArCollectionsRoutes(fastify, options);
}

module.exports = { registerArRoutes };
