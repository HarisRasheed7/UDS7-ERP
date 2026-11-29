'use strict';

const evaluator = require('./evaluator');
const repository = require('./repository');
const service = require('./service');

module.exports = {
  ...evaluator,
  authorizationRepository: repository,
  ...service
};
