'use strict';

const {
  PERMISSIONS,
  createFavoriteSchema,
  recordRecentItemSchema,
  searchQuerySchema,
  searchSuggestQuerySchema,
  syncSearchIndexSchema,
  uuidParamSchema
} = require('@platform/shared');
const { sendCreated, sendPaginated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ServiceUnavailableError } = require('../../../utils/errors');
const { createSearchAdapterRegistry } = require('../infrastructure/adapters/searchAdapter');
const searchService = require('../application/search.service');

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool, request) {
  const activePool = pool ?? request?.serverDbPool;
  if (!activePool) {
    throw new ServiceUnavailableError('Database pool is not configured for search.');
  }
  return activePool;
}

/**
 * Registers Phase 20 Universal Search, Suggestions, Favorites, Recents, Command Center,
 * and Index Sync APIs under `/api/v1`.
 */
async function registerSearchRoutes(fastify, options = {}) {
  const { config = {}, pool = null, tenantCache = null, searchEngineAdapter = null } = options;
  const searchAdapter = createSearchAdapterRegistry({ externalAdapter: searchEngineAdapter });

  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });

  // 1. Permission-Aware Universal Search & Autocomplete Suggestions
  fastify.get(
    '/search',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY),
        validateRequest({ query: searchQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.globalSearch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        searchAdapter,
        query: request.query
      });
      return sendPaginated(reply, request, result);
    }
  );

  fastify.get(
    '/search/suggest',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY),
        validateRequest({ query: searchSuggestQuerySchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.suggestSearch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 2. Search Index Health & Reconciliation Controls
  fastify.get(
    '/search/index/status',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.SEARCH_INDEX_MANAGE)]
    },
    async (request, reply) => {
      const result = await searchService.getIndexStatus({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        searchAdapter
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/search/index/sync',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_INDEX_MANAGE),
        validateRequest({ body: syncSearchIndexSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.syncOrRebuildIndex({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        searchAdapter,
        mode: request.body.mode,
        simulateFailure: request.body.simulateFailure,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 3. Favorites & Permission-Verified Bookmark Open
  fastify.get(
    '/favorites',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY)]
    },
    async (request, reply) => {
      const result = await searchService.listFavorites({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/favorites',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_PREFERENCES_MANAGE),
        validateRequest({ body: createFavoriteSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.addFavorite({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/favorites/:id/open',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.openFavorite({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        favoriteId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.delete(
    '/favorites/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_PREFERENCES_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.removeFavorite({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        favoriteId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 4. Recent Items & Search History
  fastify.get(
    '/recents',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY)]
    },
    async (request, reply) => {
      const result = await searchService.listRecents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.post(
    '/recents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_PREFERENCES_MANAGE),
        validateRequest({ body: recordRecentItemSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.recordRecentItem({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        payload: request.body
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.delete(
    '/recents/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_PREFERENCES_MANAGE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await searchService.removeRecent({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        recentId: request.params.id
      });
      return sendSuccess(reply, request, result);
    }
  );

  fastify.delete(
    '/recents',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SEARCH_PREFERENCES_MANAGE)
      ]
    },
    async (request, reply) => {
      const result = await searchService.clearRecents({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext
      });
      return sendSuccess(reply, request, result);
    }
  );

  // 5. Permission-Aware Command Center Discovery Payload
  fastify.get(
    '/command-center',
    {
      preHandler: [requireAuth, requireTenant, requirePermission(PERMISSIONS.SEARCH_GLOBAL_QUERY)]
    },
    async (request, reply) => {
      const result = await searchService.getCommandCenter({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache
      });
      return sendSuccess(reply, request, result);
    }
  );
}

module.exports = { registerSearchRoutes };
