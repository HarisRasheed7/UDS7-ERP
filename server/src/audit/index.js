'use strict';

const service = require('./service');
const repository = require('./repository');

module.exports = {
  ...service,
  auditRepository: repository
};
