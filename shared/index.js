'use strict';

const { HTTP_STATUS } = require('./constants/httpStatus');
const { ERROR_CODES } = require('./constants/errorCodes');
const {
  serverEnvSchema,
  clientEnvSchema,
  parseServerEnv,
  parseClientEnv,
  resolveDatabaseUrl
} = require('./schemas/envSchema');
const money = require('./utils/money');
const apiContracts = require('./contracts/apiContracts');
const authSchemas = require('./contracts/authSchemas');
const organizationSchemas = require('./contracts/organizationSchemas');

module.exports = {
  HTTP_STATUS,
  ERROR_CODES,
  serverEnvSchema,
  clientEnvSchema,
  parseServerEnv,
  parseClientEnv,
  resolveDatabaseUrl,
  ...money,
  ...apiContracts,
  ...authSchemas,
  ...organizationSchemas
};
