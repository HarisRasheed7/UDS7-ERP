'use strict';

const { registerSupplierRoutes } = require('./api/suppliers.routes');
const suppliersService = require('./application/suppliers.service');
const suppliersDomain = require('./domain/engine');

module.exports = {
  registerSupplierRoutes,
  suppliersService,
  suppliersDomain
};
