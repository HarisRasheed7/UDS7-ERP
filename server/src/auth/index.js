'use strict';

const crypto = require('./crypto');
const totp = require('./totp');
const serializer = require('./serializer');
const repository = require('./repository');
const service = require('./service');

module.exports = {
  ...crypto,
  ...totp,
  ...serializer,
  authRepository: repository,
  ...service
};
