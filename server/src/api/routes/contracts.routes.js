'use strict';

const { HTTP_STATUS, ERROR_CODES, PAGINATION_DEFAULTS, API_HEADERS } = require('@platform/shared');
const { sendSuccess } = require('../responses/envelope');
const { buildOpenApiSpec } = require('../documentation/openapi');

/**
 * Exposes read-only API contract discovery endpoints under /api/v1/contracts.
 * @param {import('fastify').FastifyInstance} fastify
 */
async function registerContractRoutes(fastify) {
  const openApiSpec = buildOpenApiSpec();

  fastify.get('/contracts/openapi.json', async (_request, reply) => {
    return reply.code(HTTP_STATUS.OK).send(openApiSpec);
  });

  fastify.get('/contracts/conventions', async (request, reply) => {
    return sendSuccess(reply, request, {
      version: 'v1',
      basePath: '/api/v1',
      headers: API_HEADERS,
      pagination: PAGINATION_DEFAULTS,
      errorCodes: Object.values(ERROR_CODES)
    });
  });
}

module.exports = { registerContractRoutes };
