'use strict';

const { HTTP_STATUS, ERROR_CODES } = require('@platform/shared');
const { sendSuccess, sendError } = require('../responses/envelope');

/**
 * Registers foundational platform health and readiness endpoints under /api/v1.
 * Readiness checks live PostgreSQL connectivity when checkDatabase is provided.
 *
 * @param {import('fastify').FastifyInstance} fastify
 * @param {{ config: object, checkDatabase?: () => Promise<{ connected: boolean, status: string }> }} options
 */
async function registerHealthRoutes(fastify, options) {
  const { config, checkDatabase, telemetryTracker = null } = options;

  async function evaluateReadiness() {
    let databaseState = {
      configured: Boolean(config.DATABASE_URL && !config.DATABASE_URL.includes('CHANGE_ME')),
      status: 'pending_phase_05_db_foundation'
    };

    if (typeof checkDatabase === 'function') {
      const result = await checkDatabase();
      databaseState = {
        configured: true,
        status: result.status,
        connected: result.connected
      };
      return { ready: Boolean(result.connected), databaseState };
    }

    return { ready: true, databaseState };
  }

  fastify.get('/health', async (request, reply) => {
    const { ready, databaseState } = await evaluateReadiness();
    if (!ready) {
      return sendError(reply, request, {
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message: 'Database dependency is not ready.',
        details: [databaseState]
      });
    }

    return sendSuccess(reply, request, {
      status: 'healthy',
      environment: config.NODE_ENV,
      database: databaseState,
      timestamp: new Date().toISOString()
    });
  });

  fastify.get('/health/live', async (request, reply) => {
    return sendSuccess(reply, request, {
      status: 'alive',
      environment: config.NODE_ENV,
      timestamp: new Date().toISOString()
    });
  });

  fastify.get('/health/ready', async (request, reply) => {
    const { ready, databaseState } = await evaluateReadiness();

    if (!ready) {
      return sendError(reply, request, {
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        message: 'Database dependency is not ready.',
        details: [databaseState]
      });
    }

    return sendSuccess(reply, request, {
      status: 'ready',
      environment: config.NODE_ENV,
      database: databaseState,
      ...(telemetryTracker ? { telemetry: telemetryTracker.getSummary() } : {}),
      timestamp: new Date().toISOString()
    });
  });
}

module.exports = { registerHealthRoutes };
