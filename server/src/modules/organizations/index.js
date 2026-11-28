'use strict';

const organizationService = require('./application/organization.service');
const { registerOrganizationRoutes } = require('./api/organizations.routes');

module.exports = {
  ...organizationService,
  registerOrganizationRoutes
};
